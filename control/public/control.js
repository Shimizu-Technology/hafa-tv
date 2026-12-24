import { albumsScreen } from './albums.js'
import { gamesScreen } from './games-page.js'
import { gamePhotosPanel } from './game-photos.js'
import { accessChange, accessChooser, accessSummary, personScreen, roleName, switchLabel } from './people.js'
import { daysLeftText, leavesGamesText, photoChanges, photoDownload, photoIcon, photoImagePath, photoOrigin } from './photo-changes.js'
import { photoSelection } from './photo-select.js'
import { qrSvg } from './qr.js'
import { reviewScreen } from './review.js'
import { accessLine, can, readAccessLine, switches, withRight } from './rights.js'
import { tvScreen } from './tv-page.js'
import { uploadPanel } from './upload-page.js'
import { awayScreens } from './away.js'

const main = document.querySelector('main')
const nav = document.querySelector('nav')
const dialog = document.querySelector('dialog')
const notice = document.querySelector('#notice')
const footer = document.querySelector('footer')
const draftPrefix = 'hafa-control:'
if (location.pathname === '/' || location.pathname === '/albums') history.scrollRestoration = 'manual'
let viewer
let poll
let recheckSignIn = null
let toast
let changesTrying = 0
let inviteLink
let inviteExpiry
let screenGeneration = 0
let refreshSequence = 0
let devicesView
let photosView
let tvView
let gamesView
let albumsView
let discardDialogDraft
let dialogOpener
let dialogOpenerKey
let dialogBusy = false
let following = false // Whether a page is up that can follow a change of rights.
let blocked = false // Whether that page only says it isn't allowed.
let signedIn = false // What the last answer said about this device.
let asked = 0 // Requests so far, so that
let answered = 0 // an answer that was overtaken by a later one doesn't bring back old rights.
const pageNeeds = { '/albums': 'photos', '/tv': 'tv-apps', '/games': 'games', '/devices': 'owner' }

const problem = {
  'invalid-name': 'Enter a device name with up to 64 characters.',
  'invalid-invite': 'This invite link doesn’t work. Ask for a new link.',
  expired: 'This invite expired. Ask for a new link.',
  used: 'Someone already used this invite. Ask for a new link for this device.',
  cancelled: 'This invite was cancelled. Ask for a new link.',
  declined: 'This request was declined. Ask for a new invite if you still need access.',
  removed: 'This device’s access ended. Ask an owner for a new invite.',
  'last-owner': 'This is the only owner. Make somebody else an owner first.',
  'only-owner-here': 'This is the only browser where an owner is signed in. If it switched, nobody could manage people any more. Make somebody else an owner first.',
  'code-mismatch': 'The codes don’t match. Check the code on the other device.',
  'already-approved': 'This device already has access.',
  'join-unavailable': 'This request has changed. Refresh Devices to see who is waiting.',
  'device-unavailable': 'This device was already removed. Refresh Devices to see the current list.',
  'invite-unavailable': 'This invite is gone. Refresh Devices to see the current list.',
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
  'try-again': 'Something went wrong on Hafa TV. Try again.'
}

const away = awayScreens({
  node, box, panel, button, api, run, status, showDialog, showEntry, newNumber: () => changeNumber(), reload: () => void load(),
  place: () => viewer?.place,
  remember: key => { try { localStorage.setItem(draftPrefix + key, '1') } catch { /* The hint just shows again. */ } },
  recall: key => { try { return localStorage.getItem(draftPrefix + key) !== null } catch { return false } }
})

function node(tag, text, className) {
  const element = document.createElement(tag)
  if (text) element.textContent = text
  if (className) element.className = className
  return element
}

function box(...children) {
  const element = node('div', '', 'stack')
  element.append(...children)
  return element
}

function panel(...children) {
  const element = node('section', '', 'panel stack')
  element.append(...children)
  return element
}

function button(text, action, className) {
  const element = node('button', text, className)
  element.type = 'button'
  element.addEventListener('click', action)
  return element
}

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

function notify(message, announceOnly = false) {
  clearTimeout(toast)
  notice.classList.toggle('sr-only', announceOnly)
  notice.textContent = message
  toast = setTimeout(() => { notice.textContent = '' }, Math.max(4000, message.length * 90)) // Longer lines take longer to read.
}

const trying = node('p', '', 'trying')
trying.role = 'alert' // It appears together with its text, which a status line wouldn't announce.

function placeTrying() {
  if (trying.parentElement) trying.remove()
  if (!changesTrying) return
  (dialog.open ? dialog : document.body).append(trying) // Behind an open dialog nobody would see it.
  trying.textContent = 'Trying again…'
}

// An error without a status means no answer came, so a change may or may not have happened.
async function ask(path, options, patience = 10_000) {
  const request = ++asked
  let reply, value
  try {
    reply = await fetch(path, { ...options, signal: AbortSignal.timeout(patience) })
    value = reply.status === 204 ? {} : await reply.json()
    if (reply.status === 408) throw Error('request-timeout')
  } catch (error) {
    const code = navigator.onLine === false ? 'offline' : 'unreachable'
    throw Object.assign(Error(code), { reason: problem[code], dropped: error.name === 'TypeError' })
  }
  connectionWorks()
  if (request > answered) {
    answered = request
    followAccess(reply.headers.get('Hafa-Access'))
  }
  if (!reply.ok) throw Object.assign(Error(value.error), { status: reply.status, current: value.current, gamesBehind: value.gamesBehind })
  return value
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
  if (data === undefined) return ask(path)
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
const sendOnce = (path, data) => ask(path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Hafa-Change': changeNumber() },
  body: JSON.stringify(data)
}, 8_000)

// Every answer says what this device may do now. When an owner changes that, the open page
// follows: it keeps what was typed, shows only what's allowed, and says once what changed.
function followAccess(line) {
  signedIn = Boolean(line)
  if (!line || !following || line === accessLine(viewer)) return
  const before = { role: viewer.role, rights: viewer.rights }
  Object.assign(viewer, readAccessLine(line))
  const text = accessChange(before, viewer)
  const need = pageNeeds[location.pathname]
  if ((!need || can(viewer, need)) === blocked) return void load(text)
  clearDrafts(viewer)
  renderNav()
  if (photosView) followPhotoAccess(photosView)
  tvView?.accessChanged()
  notify(text)
}

// A refusal means the device was removed, unless the answer says it's still signed in. Then only
// a right was taken away, and the page has followed that already.
async function accessLost() {
  if (!signedIn) await load()
}

// Opening a page or its list: a request that drops is tried twice more before the page says so.
async function read(path, wanted) {
  for (const wait of [300, 1000]) {
    try { return await api(path) } catch (error) {
      if (!error.dropped) throw error
      await new Promise(resolve => setTimeout(resolve, wait))
      if (!wanted()) throw error
    }
  }
  return api(path)
}

const unanswered = new Map()

// This line says there's no connection. It changes by itself once that's no longer true.
function untilBack(line) {
  unanswered.set(line, line.textContent)
}

function connectionWorks() {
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

function submit(form, text, errorLine, action) {
  const control = node('button', text, 'primary')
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

function enterScreen(heading) {
  document.title = heading.textContent + ' · Hafa TV'
  main.setAttribute('aria-busy', 'false')
  focusHeading(heading)
}

function focusHeading(heading) {
  heading.tabIndex = -1
  heading.focus()
}

function showEntry(title, ...content) {
  const heading = node('h1', title)
  const entry = panel(heading, ...content)
  entry.classList.add('entry')
  main.replaceChildren(entry)
  enterScreen(heading)
}

// A phone's browser can open the page before its saved sign-in is ready. So look again by
// itself twice, and whenever somebody comes back to the page, before anyone asks for a new invite.
function signedOut(generation) {
  const line = status()
  line.hidden = false // Empty until there's something to say, so a screen reader hears the change.
  const again = button('Check again', () => void check(true))
  showEntry('Ask to join Hafa TV',
    node('p', 'Open an invite link from a Hafa TV owner to ask for access on this device. After you join, save this page as a browser bookmark.'),
    ...(viewer.place === 'away' ? [node('p', 'Signed in on the home Wi-Fi page? Open it at home and tap “Use this away from home”.')] : []),
    node('p', 'Already joined on this device?'), again, line)
  let checking = null
  let tapped = false
  function check(byHand = false) {
    if (byHand) { // Also during a check: the tap still gets its answer.
      tapped = true
      line.textContent = ''
      again.textContent = 'Checking…'
    }
    return checking ??= ask() // One at a time. Whoever asks meanwhile waits for the same answer.
  }
  async function ask() {
    try {
      const current = await api('/api/session')
      if (generation !== screenGeneration) return
      if (current.state !== 'signed-out') await load()
      else if (tapped) line.textContent = 'This device isn’t signed in here. Use a normal tab, not a private one, in the browser you joined with.'
    } catch (error) {
      if (tapped && generation === screenGeneration) setStatus(line, error)
    } finally {
      checking = null
      tapped = false
      again.textContent = 'Check again'
    }
  }
  recheckSignIn = () => void check()
  poll = setTimeout(async () => {
    await check()
    if (generation === screenGeneration) poll = setTimeout(() => void check(), 4000)
  }, 1000)
}

function clearInvite(error) {
  history.replaceState(error ? { inviteError: error } : null, '', '/join')
}

function joinForm(secret, generation) {
  const form = node('form')
  const draft = 'join:name'
  const saved = readDraft(draft)
  const { wrapper, input } = inputWithDraft('Name this device', draft)
  let touched = saved !== null && saved !== ''
  input.addEventListener('input', () => { touched = true })
  const error = status()
  form.append(wrapper)
  submit(form, 'Ask to join', error, async () => {
    const name = input.value
    if (!name.trim()) throw Error('invalid-name')
    async function ask() {
      if (generation !== screenGeneration) return
      await api('/api/join-cookie', {})
      if (generation !== screenGeneration) return
      return api('/api/join', { secret, name })
    }
    try {
      // Serialize cookie initialization and enrollment across tabs in this browser.
      const result = navigator.locks ? await navigator.locks.request('hafa-control-join', ask) : await ask()
      if (generation !== screenGeneration) return
      saveDraft(draft, null)
      clearInvite()
      if (result.state === 'waiting') waiting(result, generation)
      else if (result.state === 'active') await load()
      else terminal(result.state)
    } catch (failure) {
      if (generation !== screenGeneration) return
      if (failure.message === 'already-approved') return load()
      if (failure.message === 'already-waiting') return load()
      if (!['expired', 'used', 'cancelled', 'invalid-invite', 'invite-full'].includes(failure.message)) throw failure
      clearInvite(failure.message)
      terminal(failure.message)
    }
  })
  showEntry('Join Hafa TV',
    node('p', 'Ask for access on this phone or computer.'),
    node('p', "This works in this browser only. Bookmark the page after you're approved.", 'details'),
    form)
  // Someone with a finished link should hear that now, not after naming the device.
  function unusable(state) {
    if (generation !== screenGeneration || !form.isConnected) return
    clearInvite(state)
    terminal(state)
  }
  void api('/api/join-preview', { secret }).then(info => {
    if (['cancelled', 'expired', 'used'].includes(info?.state)) return unusable(info.state)
    if (generation !== screenGeneration || touched || input.value) return
    if (info?.name) input.value = info.name
  }).catch(error => {
    if (error.message === 'invalid-invite') unusable(error.message)
  })
}

function terminal(state) {
  const titles = {
    'invite-full': 'Invite is full',
    expired: 'Invite expired',
    used: 'Invite already used',
    cancelled: 'Invite cancelled',
    declined: 'Request declined',
    removed: 'Device removed',
    'invalid-invite': 'Invite link unavailable'
  }
  showEntry(titles[state] ?? 'Ask for an invite', node('p', problem[state] ?? problem['invalid-invite']))
  if (['cancelled', 'declined', 'expired'].includes(state)) notify(titles[state] + '.')
}

function waiting(session, generation) {
  clearTimeout(poll)
  const line = status()
  const retry = button('Check again', () => void check())
  retry.hidden = true
  showEntry('Waiting for approval',
    node('p', 'Show this code to the person who invited you. This page will update when they approve your device.'),
    node('output', session.code, 'code'), line, retry)
  notify('Waiting for approval.', true)

  async function check() {
    clearTimeout(poll)
    retry.disabled = true
    try {
      const current = await api('/api/session')
      if (generation !== screenGeneration) return
      if (current.state === 'active') {
        await load('Device approved.')
        return
      }
      if (current.state !== 'waiting') {
        terminal(current.state)
        return
      }
      setStatus(line)
      retry.hidden = true
    } catch (error) {
      setStatus(line, error)
      retry.hidden = false
    } finally {
      retry.disabled = false
    }
    if (generation === screenGeneration) poll = setTimeout(check, 2000)
  }
  poll = setTimeout(check, 2000)
}

function renderNav() {
  const hasGames = Boolean(viewer.games) && can(viewer, 'games')
  nav.hidden = false
  nav.classList.toggle('with-games', hasGames)
  for (const anchor of nav.querySelectorAll('a')) {
    const need = pageNeeds[anchor.pathname]
    anchor.hidden = (Boolean(need) && !can(viewer, need)) || (anchor.pathname === '/games' && !hasGames)
    if (anchor.pathname === location.pathname) anchor.setAttribute('aria-current', 'page')
    else anchor.removeAttribute('aria-current')
  }
  footer.replaceChildren(...away.footer(viewer.role === 'owner'))
}

// The page a member opens without the switch for it. It opens by itself once an owner turns that on.
function showBlocked(title, right) {
  blocked = true
  const back = node('a', 'Back to Photos', 'text-link')
  back.href = '/'
  const linkLine = node('p')
  linkLine.append(back)
  showEntry(title,
    node('p', 'This device can’t do this yet. An owner can turn on “' + switchLabel(right) + '” for it under Devices.'),
    linkLine)
  poll = setInterval(async () => {
    if (document.visibilityState !== 'visible') return
    try {
      const session = await api('/api/session')
      if (blocked && session.state !== 'active') await load()
    } catch { /* The next one may get through. */ }
  }, 3000)
}

function formatAlbumNameList(names) {
  if (!names.length) return ''
  if (names.length === 1) return names[0]
  if (names.length === 2) return names[0] + ' and ' + names[1]
  if (names.length === 3) return names[0] + ', ' + names[1] + ' and ' + names[2]
  return names[0] + ', ' + names[1] + ' and ' + (names.length - 2) + ' more albums'
}

function showingAlbumsText(data) {
  if (data?.choice?.mode !== 'albums') return null
  const names = (data.albums ?? []).filter(album => album.onTv).map(album => album.name)
  return names.length ? formatAlbumNameList(names) : null
}

const photoStates = ['shown', 'hidden', 'waiting', 'skipped', 'deleted']

function allPhotos(data) {
  if (!data) return []
  return photoStates.flatMap(state => data[state] ?? [])
}

const mayEditPhotos = () => can(viewer, 'photos')
const mayRemoveForGood = () => can(viewer, 'owner')

function confirmEmptyTvAction(opener, {
  stale = false,
  onConfirm,
  onCancel,
  formatError = error => problem[error.message] ?? 'Couldn’t save this change. Try again.',
  onAccessLost = reloadPhotoAccess,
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
    if (dialogBusy) return
    closeModal(content)
    onCancel?.()
  })
  const proceed = button('Do it anyway', async () => {
    if (proceed.disabled) return
    setDialogBusy(true, content)
    cancel.disabled = true
    proceed.disabled = true
    proceed.textContent = workingLabel
    err.hidden = true
    try {
      await onConfirm(content)
    } catch (error) {
      if (error.message === 'access-denied') {
        setDialogBusy(false, content)
        closeModal(content)
        await onAccessLost()
        return
      }
      err.textContent = formatError(error)
      err.hidden = false
    } finally {
      setDialogBusy(false, content)
      cancel.disabled = false
      proceed.disabled = false
      proceed.textContent = 'Do it anyway'
    }
  }, 'danger')
  actions.append(cancel, proceed)
  openModal(opener, content, { focus: () => cancel.focus(), discard: () => onCancel?.() })
}

async function togglePhotoAlbum(view, photo, album, opener) {
  if (view !== photosView || !can(viewer, 'photos')) return
  const key = photo.id + ':' + album.id
  if (view.albumPending.has(key)) return
  const currentAlbums = Array.isArray(photo.albums) ? photo.albums : []
  const removing = currentAlbums.includes(album.id)
  view.albumPending.add(key)
  renderPhotos(view)

  async function sendToggle(allowEmpty = false, choiceVersion) {
    const payload = removing ? { add: [], remove: [photo.id] } : { add: [photo.id], remove: [] }
    if (allowEmpty) {
      payload.allowEmpty = true
      payload.choiceVersion = choiceVersion
    }
    const result = await api('/api/albums/' + album.id + '/photos', payload)
    if (view !== photosView || !can(viewer, 'photos')) return
    if (view.data) {
      view.data.choice = result.choice
      view.data.albums = result.albums
    }
    const target = findPhoto(view, photo.id)
    if (target) {
      const list = Array.isArray(target.albums) ? target.albums : []
      target.albums = removing ? list.filter(id => id !== album.id) : [...new Set([...list, album.id])]
    }
    notify(removing ? 'Removed from ' + album.name + '.' : 'Added to ' + album.name + '.', true)
    await refreshPhotos(view, 'change')
  }

  async function reconcileLostToggle() {
    const fresh = await refreshPhotos(view, 'change')
    if (view !== photosView || !can(viewer, 'photos')) return true
    if (fresh) {
      const latest = findPhoto(view, photo.id)
      const nowIn = Array.isArray(latest?.albums) && latest.albums.includes(album.id)
      if (latest && nowIn !== removing) {
        notify(removing ? 'Removed from ' + album.name + '.' : 'Added to ' + album.name + '.', true)
        return true
      }
    }
    return false
  }

  function askEmpty(current, stale = false) {
    confirmEmptyTvAction(opener, {
      stale,
      formatError: error => error?.status === undefined
        ? 'Couldn’t confirm whether that change was saved. Check the list and try again.'
        : (problem[error.message] ?? 'Couldn’t save this change. Try again.'),
      async onConfirm(content) {
        try {
          await sendToggle(true, current.choice.version)
          closeModal(content)
        } catch (error) {
          if (view !== photosView) return
          if (error.status === undefined) {
            if (await reconcileLostToggle()) {
              closeModal(content)
              return
            }
          }
          if (error.status === 409 && error.current &&
              (error.message === 'choice-changed' || error.message === 'nothing-to-show')) {
            if (view.data) {
              view.data.choice = error.current.choice
              view.data.albums = error.current.albums
            }
            if (error.message === 'choice-changed') {
              try {
                await sendToggle(false)
                closeModal(content)
                return
              } catch (retryError) {
                if (view !== photosView) return
                if (retryError.status === 409 && retryError.current && retryError.message === 'nothing-to-show') {
                  if (view.data) {
                    view.data.choice = retryError.current.choice
                    view.data.albums = retryError.current.albums
                  }
                  askEmpty(retryError.current, true)
                  return
                }
                throw retryError
              }
            }
            askEmpty(error.current, true)
            return
          }
          throw error
        }
      },
      onCancel() {
        if (view === photosView) renderPhotos(view)
      }
    })
  }

  try {
    await sendToggle(false)
  } catch (error) {
    if (view !== photosView || !can(viewer, 'photos')) return
    if (error.message === 'access-denied') {
      await reloadPhotoAccess()
      return
    }
    if (error.status === undefined) {
      if (await reconcileLostToggle()) return
      photoMessage(view, 'Couldn’t confirm whether that album change was saved. Check the list and try again.')
      return
    }
    if (error.status === 409 && error.current) {
      if (view.data) {
        view.data.choice = error.current.choice
        view.data.albums = error.current.albums
      }
      if (error.message === 'nothing-to-show') {
        view.albumPending.delete(key)
        renderPhotos(view)
        askEmpty(error.current, false)
        return
      }
    }
    photoMessage(view, error.message === 'photo-checking'
      ? 'Still updating the TV from an earlier change. Try again in a moment.'
      : error.message === 'not-found'
        ? 'That album is no longer there.'
        : 'Couldn’t update albums. Try again.')
  } finally {
    view.albumPending.delete(key)
    if (view === photosView) renderPhotos(view)
  }
}

function openAddToAlbum(view, photo, opener) {
  if (view !== photosView || !can(viewer, 'photos') || !view.data) return
  const livePhoto = findPhoto(view, photo.id) ?? photo
  const albums = view.data.albums ?? []
  const title = node('h2', 'Add to album')
  title.id = 'dialog-title'
  const err = node('p', '', 'inline-error')
  err.role = 'status'
  err.hidden = true

  if (!albums.length) {
    const link = node('a', 'Open Albums', 'text-link')
    link.href = '/albums'
    const cancel = button('Close', () => closeModal(content))
    const actions = node('div', '', 'actions')
    actions.append(cancel)
    const note = node('p', 'No albums yet. Create an album first, then add photos to it. ')
    note.append(link)
    const content = box(title, note, actions)
    openModal(opener ?? view.refreshButton, content, { focus: () => cancel.focus() })
    return
  }

  const initial = new Set(Array.isArray(livePhoto.albums) ? livePhoto.albums : [])
  const selected = new Set(initial)
  const list = node('div', '', 'album-tick-list')
  list.setAttribute('role', 'group')
  list.setAttribute('aria-label', 'Albums')
  const buttons = []
  let busy = false

  function syncButtons() {
    for (const { album, control } of buttons) {
      const on = selected.has(album.id)
      control.disabled = busy
      control.setAttribute('aria-pressed', String(on))
      control.setAttribute('aria-label', album.name + (on ? ', selected' : ''))
    }
    const changed = albums.some(a => selected.has(a.id) !== initial.has(a.id))
    cancelBtn.disabled = busy
    saveBtn.disabled = busy || !changed
    saveBtn.textContent = busy ? 'Saving…' : 'Save'
  }

  for (const album of albums) {
    const control = button('', () => {
      if (busy) return
      if (selected.has(album.id)) selected.delete(album.id)
      else selected.add(album.id)
      err.hidden = true
      syncButtons()
    }, 'album-tick')
    control.dataset.control = 'add-to-album:' + album.id
    const mark = node('span', '', 'album-check')
    mark.setAttribute('aria-hidden', 'true')
    const name = node('span', album.name, 'album-tick-name')
    control.append(mark, name)
    buttons.push({ album, control })
    list.append(control)
  }

  const cancelBtn = button('Cancel', () => {
    if (busy) return
    closeModal(content)
  })
  const saveBtn = button('Save', () => void saveChanges(), 'primary')
  const actions = node('div', '', 'actions')
  actions.append(cancelBtn, saveBtn)
  const content = box(title, list, err, actions)
  syncButtons()

  async function saveChanges() {
    if (busy || saveBtn.disabled) return
    const toAdd = albums.filter(a => selected.has(a.id) && !initial.has(a.id))
    const toRemove = albums.filter(a => !selected.has(a.id) && initial.has(a.id))
    const steps = [
      ...toAdd.map(album => ({ album, removing: false })),
      ...toRemove.map(album => ({ album, removing: true }))
    ]
    if (!steps.length) return
    const savedSteps = []
    busy = true
    setDialogBusy(true, content)
    err.hidden = true
    syncButtons()

    function syncInitialFromServer(fresh) {
      const latest = fresh && findPhoto(view, livePhoto.id)
      if (!latest) return null
      initial.clear()
      for (const id of (latest.albums ?? [])) initial.add(id)
      return latest
    }

    async function runSteps(startIndex) {
      for (let i = startIndex; i < steps.length; i++) {
        const step = steps[i]
        const payload = step.removing ? { add: [], remove: [livePhoto.id] } : { add: [livePhoto.id], remove: [] }
        try {
          const result = await api('/api/albums/' + step.album.id + '/photos', payload)
          if (view !== photosView) return
          view.data.choice = result.choice
          view.data.albums = result.albums
          if (step.removing) initial.delete(step.album.id)
          else initial.add(step.album.id)
          savedSteps.push(step)
        } catch (error) {
          if (view !== photosView) return
          if (error.message === 'access-denied') {
            busy = false
            setDialogBusy(false, content)
            closeModal(content)
            await reloadPhotoAccess()
            return
          }
          if (error.status === undefined) {
            const fresh = await refreshPhotos(view, 'change')
            if (view !== photosView) return
            const latest = syncInitialFromServer(fresh)
            if (latest) {
              const nowIn = Array.isArray(latest.albums) && latest.albums.includes(step.album.id)
              if (nowIn !== step.removing) {
                savedSteps.push(step)
                continue
              }
            }
            busy = false
            setDialogBusy(false, content)
            const msg = 'Couldn’t confirm whether album changes were saved. Check the selection and try again.'
            if (dialog.open && dialog.firstChild === content) {
              err.textContent = msg
              err.hidden = false
              syncButtons()
            } else {
              photoMessage(view, msg)
            }
            return
          }
          if (error.status === 409 && error.current && error.message === 'nothing-to-show') {
            view.data.choice = error.current.choice
            view.data.albums = error.current.albums
            busy = false
            setDialogBusy(false, content)
            askEmptyStep(i, error.current, false)
            return
          }
          busy = false
          setDialogBusy(false, content)
          const msg = error.message === 'photo-checking'
            ? 'Still updating the TV from an earlier change. Try again in a moment.'
            : 'Couldn’t save album changes. Try again.'
          if (dialog.open && dialog.firstChild === content) {
            err.textContent = msg
            err.hidden = false
            syncButtons()
          } else {
            photoMessage(view, msg)
          }
          return
        }
      }
      busy = false
      setDialogBusy(false, content)
      closeModal(content)
      notify('Albums updated.')
      await refreshPhotos(view, 'change')
      void view.reviewPanel?.refresh('change')
    }

    function askEmptyStep(stepIndex, current, stale = false) {
      const step = steps[stepIndex]
      confirmEmptyTvAction(opener ?? view.refreshButton, {
        stale,
        formatError: error => error?.status === undefined
          ? 'Couldn’t confirm whether album changes were saved. Check the selection and try again.'
          : (problem[error.message] ?? 'Couldn’t save this change. Try again.'),
        async onConfirm(emptyContent) {
          try {
            const result = await api('/api/albums/' + step.album.id + '/photos', {
              add: [], remove: [livePhoto.id], allowEmpty: true, choiceVersion: current.choice.version
            })
            if (view !== photosView) return
            view.data.choice = result.choice
            view.data.albums = result.albums
            initial.delete(step.album.id)
            savedSteps.push(step)
            closeModal(emptyContent)
            await runSteps(stepIndex + 1)
          } catch (error) {
            if (view !== photosView) return
            if (error.status === undefined) {
              const fresh = await refreshPhotos(view, 'change')
              if (view !== photosView) return
              const latest = syncInitialFromServer(fresh)
              if (latest && !(Array.isArray(latest.albums) && latest.albums.includes(step.album.id))) {
                savedSteps.push(step)
                closeModal(emptyContent)
                await runSteps(stepIndex + 1)
                return
              }
            }
            if (error.status === 409 && error.current &&
                (error.message === 'choice-changed' || error.message === 'nothing-to-show')) {
              view.data.choice = error.current.choice
              view.data.albums = error.current.albums
              if (error.message === 'choice-changed') {
                try {
                  const retryResult = await api('/api/albums/' + step.album.id + '/photos', {
                    add: [], remove: [livePhoto.id]
                  })
                  if (view !== photosView) return
                  view.data.choice = retryResult.choice
                  view.data.albums = retryResult.albums
                  initial.delete(step.album.id)
                  savedSteps.push(step)
                  closeModal(emptyContent)
                  await runSteps(stepIndex + 1)
                  return
                } catch (retryError) {
                  if (view !== photosView) return
                  if (retryError.status === 409 && retryError.current && retryError.message === 'nothing-to-show') {
                    view.data.choice = retryError.current.choice
                    view.data.albums = retryError.current.albums
                    askEmptyStep(stepIndex, retryError.current, true)
                    return
                  }
                  throw retryError
                }
              }
              askEmptyStep(stepIndex, error.current, true)
              return
            }
            throw error
          }
        },
        onCancel() {
          if (view !== photosView) return
          if (savedSteps.length) {
            const added = savedSteps.filter(s => !s.removing).map(s => s.album.name)
            const removed = savedSteps.filter(s => s.removing).map(s => s.album.name)
            const parts = []
            if (added.length) parts.push('Added to ' + formatAlbumNameList(added) + '.')
            if (removed.length) parts.push('Removed from ' + formatAlbumNameList(removed) + '.')
            parts.push('Kept in ' + step.album.name + ' because no photos would play.')
            photoMessage(view, parts.join(' '))
          }
          void refreshPhotos(view, 'change')
        }
      })
    }

    await runSteps(0)
  }

  openModal(opener ?? view.refreshButton, content, { focus: () => cancelBtn.focus() })
}

function photos() {
  const heading = node('h1', 'Photos')
  const refreshButton = button('Refresh', () => {
    void refreshPhotos(view, 'manual')
    if (view.reviewPanel) void view.reviewPanel.refresh(view.filter === 'immich' || view.filter === 'skipped' ? 'manual' : 'background')
  })
  const loading = node('p', 'Loading photos…')
  loading.role = 'status'
  const recovery = node('div', '', 'photo-recovery stack')
  const feedback = node('p', '', 'photo-message')
  feedback.setAttribute('role', 'status')
  feedback.setAttribute('aria-atomic', 'true')
  const tabs = node('div', '', 'actions photo-tabs')
  const grid = node('div', '', 'photo-grid')
  const count = node('p', '', 'photo-count')
  const tools = node('div', '', 'photo-list-tools')
  const collection = box(count, tools, grid)
  const full = node('section', '', 'photo-full stack')
  const key = 'photos:' + viewer.id + ':'
  const filter = readDraft(key + 'filter')
  const view = {
    heading, refreshButton, loading, recovery, feedback, tabs, grid, count, tools, collection, full, key,
    filter: can(viewer, 'photos') && ['unassigned', 'hidden', 'immich', 'waiting', 'skipped', 'deleted'].includes(filter) ? filter : 'shown',
    position: Number(readDraft(key + 'scroll')) || 0, sequence: 0, epoch: 0,
    tiles: new Map(), changes: new Map(), pending: new Map(), albumPending: new Set(),
    trackedUploads: new Map(),
    review: { id: null, ready: false, timer: null, image: null },
    waitingShown: null, ownWaitingAction: null,
    reviewPanel: null, order: readDraft(key + 'order') === 'oldest' ? 'oldest' : 'newest', nextNumber: 1
  }
  mountPhotoTools(view, tools)
  view.uploads = uploadPanel({
    node, button, panel, api, readDraft, saveDraft, key: key + 'uploads',
    refresh: () => refreshPhotos(view), canEdit: () => can(viewer, 'photos'),
    onSendingChange: () => { if (view === photosView) renderPhotoMessage(view) },
    albumContext(uploadedPhoto) {
      const live = findPhoto(view, uploadedPhoto.id)
      const prev = view.trackedUploads.get(uploadedPhoto.id)
      const seenInData = Boolean(live) || Boolean(prev?.seenInData)
      if (live && live.state !== uploadedPhoto.state) {
        uploadedPhoto.state = live.state
      } else if (!live && seenInData && view.data) {
        uploadedPhoto.state = 'deleted'
      }
      const inAlbums = uploadedPhoto.state === 'shown' && can(viewer, 'photos') && view.data?.choice?.mode === 'albums'
      const notPlaying = inAlbums ? (live ? live.plays === false : true) : false
      const showing = inAlbums ? showingAlbumsText(view.data) : null
      const rendered = JSON.stringify([uploadedPhoto.state, notPlaying, notPlaying ? (showing ?? '') : ''])
      view.trackedUploads.set(uploadedPhoto.id, { seenInData, photoRef: uploadedPhoto, lastRendered: rendered })
      if (!inAlbums) return null
      return { notPlaying, showing }
    },
    addToAlbum: (uploadedPhoto, opener) => openAddToAlbum(view, uploadedPhoto, opener),
    openPhoto: async photo => {
      await refreshPhotos(view, 'manual')
      const current = findPhoto(view, photo.id)
      if (view === photosView && current) showPhoto(view, current)
      else photoMessage(view, 'This photo is no longer available.')
    }
  })
  if (can(viewer, 'photos')) mountReviewPanel(view)
  view.games = gamePhotosPanel({
    node, box, button, api, notify, openModal, closeModal, setDialogBusy,
    photos: () => allPhotos(view.data),
    find: id => findPhoto(view, id),
    refresh: () => refreshPhotos(view, 'change'),
    onAccessLost: () => reloadPhotoAccess()
  })
  photosView = view
  collection.hidden = full.hidden = true
  const header = node('div', '', 'heading photo-header')
  const actions = node('div', '', 'actions')
  actions.append(refreshButton, view.uploads.add, view.games.start)
  header.append(heading, actions)
  main.replaceChildren(...[header, ...away.cards(), view.games.warning, view.uploads.wrapper, tabs, loading, recovery, view.reviewPanel?.wrapper, collection, full, view.selection.bar, feedback].filter(Boolean))
  enterScreen(heading)
  void refreshPhotos(view)
  poll = setInterval(() => {
    if (document.visibilityState === 'visible') void refreshPhotos(view)
  }, 3000)
}

// The order of the list, "Select", and for Recently deleted also "Empty".
function mountPhotoTools(view, tools) {
  const order = node('select')
  order.setAttribute('aria-label', 'Order')
  for (const [value, label] of [['newest', 'Newest first'], ['oldest', 'Oldest first']]) {
    const option = node('option', label)
    option.value = value
    order.append(option)
  }
  order.value = view.order
  order.addEventListener('change', () => {
    view.order = order.value
    saveDraft(view.key + 'order', view.order)
    resetPhotoGrid(view)
    renderPhotos(view)
  })
  view.orderField = node('div', '', 'access-field')
  view.orderField.append(order)
  view.emptyButton = rowButton('empty-deleted', 'Empty', opener => {
    view.many.start('remove', view.data.deleted, opener)
  }, 'danger')
  view.emptyButton.setAttribute('aria-label', 'Empty Recently deleted')
  view.selectButton = rowButton('select-photos', 'Select', () => view.selection.begin())
  tools.append(view.orderField, view.emptyButton, view.selectButton)
  tools.hidden = true

  view.many = photoChanges({
    node, button, status, box, api, run, notify, problem, changeNumber, openModal, closeModal, mayRemoveForGood,
    now: () => ({ list: view.data, photos: allPhotos(view.data), albums: view.data?.albums, showing: showingAlbumsText(view.data) }),
    isCurrent: () => view === photosView && mayEditPhotos(),
    confirmEmptyTv: confirmEmptyTvAction,
    applied: (results, settle, albums) => applyPhotoChanges(view, results, settle, albums),
    say: (text, action) => photoMessage(view, text, undefined, action),
    reload: () => refreshPhotos(view, 'change'),
    onAccessLost: reloadPhotoAccess,
    onBusy: text => {
      if (text) photoMessage(view, '') // An earlier Undo can't be tapped until this is done.
      if (view.selection.isOn()) view.selection.setWorking(text)
      else if (text && !dialog.open) photoMessage(view, text)
    },
    changeOne: (photo, action) => void changePhoto(view, photo, action),
    askDeleteOne: (photo, opener) => confirmPhotoDelete(view, photo, opener),
    addOneToAlbum: (photo, opener) => openAddToAlbum(view, photo, opener)
  })
  view.selection = photoSelection({
    node, button, grid: view.grid, tiles: view.tiles,
    listed: () => listedPhotos(view), getAlbums: () => view.data?.albums ?? [],
    actions: () => selectedActions(view),
    start(action, photos, opener) {
      if (action === 'add-to-album' || action === 'remove-from-album') view.many.pickAlbum(photos, action === 'remove-from-album', opener)
      else view.many.start(action, photos, opener)
    },
    onChange() {
      if (view !== photosView) return
      view.selectButton.classList.toggle('photo-select-hidden', view.selection.isOn())
      view.selectButton.disabled = view.selection.isOn()
      renderPhotoMessage(view)
      if (!view.selection.isOn() && !dialog.open) view.selectButton.focus({ preventScroll: true })
    }
  })
}

function selectedActions(view) {
  if (view.filter === 'deleted') {
    return [{ key: 'undelete', label: 'Restore' }, ...(mayRemoveForGood() ? [{ key: 'remove', label: 'Delete now', className: 'danger' }] : [])]
  }
  return [
    view.filter === 'hidden' ? { key: 'restore', label: 'Restore' } : { key: 'hide', label: 'Hide' },
    ...(view.data?.albums ? [{ key: 'add-to-album', label: 'Add to album' }] : []),
    ...(view.data?.albums && view.filter !== 'unassigned' ? [{ key: 'remove-from-album', label: 'Remove from album' }] : []),
    { key: 'delete', label: 'Delete', className: 'danger' }
  ]
}

// The photos in the open list, in the order they show.
function listedPhotos(view) {
  if (!view.data) return []
  const photos = view.filter === 'unassigned'
    ? view.data.shown.filter(photo => Array.isArray(photo.albums) && photo.albums.length === 0)
    : view.data[view.filter] ?? view.data.shown
  return view.order === 'oldest' && ['shown', 'unassigned', 'hidden'].includes(view.filter) ? [...photos].reverse() : photos
}

function applyPhotoChanges(view, results, settle, albums) {
  updatePhotos(view, results)
  if (albums) {
    view.data.choice = albums.choice
    view.data.albums = albums.albums
    const changed = new Set(albums.changed)
    for (const photo of allPhotos(view.data)) {
      if (!changed.has(photo.id)) continue
      const others = (photo.albums ?? []).filter(id => id !== albums.album)
      photo.albums = albums.removing ? others : [...others, albums.album]
    }
  }
  if (settle) {
    view.settle = true
    view.selection.finish()
  }
  renderPhotos(view)
}

function mountReviewPanel(view) {
  view.reviewPanel = reviewScreen({
    node, box, panel, button, api, notify, viewer,
    showingAlbums: () => showingAlbumsText(view.data),
    addToAlbum: (itemPhoto, opener) => openAddToAlbum(view, itemPhoto, opener),
    openTab: tabName => filterPhotos(view, tabName),
    onWaitingCount: () => {
      if (view === photosView && view.data) renderPhotos(view)
    },
    onPhotoMutated: () => {
      if (view === photosView) void refreshPhotos(view, 'change')
    },
    onAccessLost: () => reloadPhotoAccess()
  })
  view.collection.append(view.reviewPanel.skippedWrapper)
}

// Edit photos and albums was turned on or off while Photos is open. Uploads carry on either way.
function followPhotoAccess(view) {
  const editing = can(viewer, 'photos')
  if (editing !== Boolean(view.reviewPanel)) {
    // The buttons under each photo come or go, which would move the page a long way.
    const place = [...view.tiles.values()].find(({ entry }) => entry.getBoundingClientRect?.().bottom > 0)?.entry
    const top = place?.getBoundingClientRect().top
    view.tabs.replaceChildren()
    view.lastScrolledFilter = 'shown'
    if (editing) {
      mountReviewPanel(view)
      view.recovery.after(view.reviewPanel.wrapper) // Taking the photos out for a moment would scroll the page up.
    } else {
      view.reviewPanel.stop()
      view.reviewPanel.wrapper.remove()
      view.reviewPanel.skippedWrapper.remove()
      view.reviewPanel = null
      view.selection.finish()
      if (dialog.open) {
        dialog.close()
        notifyDialogChange()
      }
      saveDraft(view.key + 'filter', null)
      if (view.filter !== 'shown') resetPhotoGrid(view)
      view.filter = 'shown'
      view.epoch++
      view.changes.clear()
      photoMessage(view, '')
      // Take what only an editor may see off the page now, before the next list arrives.
      if (view.data) view.data = {
        shown: view.data.shown.map(({ albums, plays, addedBy, fromLibrary, sentAgain, game, takenYear, ...photo }) => photo)
      }
    }
    renderPhotos(view)
    if (place?.isConnected) window.scrollBy(0, place.getBoundingClientRect().top - top)
    void refreshPhotos(view, 'change')
  } else if (view.data) renderPhotos(view) // Only owners may delete for good.
  view.uploads.render()
}

function renderPhotoMessage(view) {
  // While photos are being selected, an earlier line with Undo would only take their place.
  const message = view.message?.action && view.selection?.isOn() ? null : view.message
  const action = message?.action
  const text = message?.text ?? (!view.offline ? ''
    : navigator.onLine === false ? problem.offline
      : view.uploads?.sendingSlow() ? 'Your connection is slow. Still sending…' : 'Can’t reach Hafa TV. Trying again…')
  if (action) {
    const key = text + '\0' + action.label
    if (view.feedback.dataset.messageKey === key) return
    view.feedback.dataset.messageKey = key
    const label = node('span', text)
    const control = button(action.label, event => action.onClick(event.currentTarget), 'photo-message-action')
    view.feedback.replaceChildren(label, control)
    view.feedback.classList.toggle('photo-message-interactive', true)
  } else {
    delete view.feedback.dataset.messageKey
    view.feedback.classList.toggle('photo-message-interactive', false)
    if (view.feedback.textContent !== text) view.feedback.textContent = text
  }
}

function photoMessage(view, text, valid = () => true, action = null) {
  const message = text && { text, valid, action }
  view.message = message
  renderPhotoMessage(view)
  if (message) setTimeout(() => {
    if (view === photosView && view.message === message && !message.checking) photoMessage(view, '')
  }, action ? 10_000 : 6000)
}

function photoFragment() {
  return /^#photo=([0-9a-f]{32})$/.exec(location.hash)?.[1]
}

function showPhoto(view, photo) {
  savePhotoPosition(view)
  history.pushState({ photo: photo.id }, '', '#photo=' + photo.id)
  renderPhotos(view, true)
}

function backToPhotos(view) {
  if (!photoFragment()) return
  if (history.state?.photo === photoFragment()) history.back()
  else {
    history.replaceState(null, '', location.pathname)
    resetPhotoGrid(view)
    renderPhotos(view, true)
  }
}

function savePhotoPosition(view) {
  if (!view.collection.hidden) saveDraft(view.key + 'scroll', String(window.scrollY))
}

function clearReviewReady(view) {
  if (!view?.review) return
  clearTimeout(view.review.timer)
  view.review = { id: null, ready: false, timer: null, image: null }
}

function watchReviewImage(view, photo, image) {
  clearReviewReady(view)
  view.review.id = photo.id
  view.review.image = image
  image.addEventListener('load', () => {
    if (view !== photosView || view.review.image !== image || !image.isConnected) return
    clearTimeout(view.review.timer)
    view.review.timer = setTimeout(() => {
      if (view !== photosView || view.review.image !== image || !image.isConnected) return
      view.review.ready = true
      renderPhotos(view)
    }, 700)
  })
  image.addEventListener('error', () => {
    if (view !== photosView || view.review.image !== image) return
    clearTimeout(view.review.timer)
    view.review.ready = false
    renderPhotos(view)
  })
}

function canShowWaiting(view, photo) {
  return photo.state !== 'waiting' || (!photo.fileMissing && view.review.id === photo.id && view.review.ready)
}

function resetPhotoGrid(view) {
  view.epoch++
  clearReviewReady(view)
  view.changes.clear()
  view.tiles.clear()
  view.grid.replaceChildren()
  view.nextNumber = 1
  view.empty = null
  delete view.full.dataset.actions
  photoMessage(view, '')
}

function filterPhotos(view, filter) {
  if (filter === view.filter) return
  view.selection.stop()
  view.filter = filter
  view.waitingShown = null
  view.ownWaitingAction = null
  saveDraft(view.key + 'filter', filter)
  saveDraft(view.key + 'scroll', '0')
  window.scrollTo(0, 0)
  resetPhotoGrid(view)
  renderPhotos(view)
}

function imageFor(photo, thumbnail, description, open, onImage) {
  const frame = thumbnail ? node('div', '', 'photo-frame') : node('div', '', 'photo-image')
  if (photo.fileMissing) {
    if (thumbnail) {
      const missing = button('File missing', open, 'photo-open')
      missing.dataset.control = 'open-photo:' + photo.id
      missing.setAttribute('aria-label', 'File missing. Open ' + description)
      frame.append(missing)
    } else frame.append(node('p', 'File missing'))
    return frame
  }

  function request(focus = false) {
    const image = node('img')
    image.alt = thumbnail ? '' : 'Photo'
    image.decoding = 'async'
    if (thumbnail) image.loading = 'lazy'
    const control = thumbnail ? button('', open, 'photo-open') : image
    if (thumbnail) {
      control.dataset.control = 'open-photo:' + photo.id
      const notPlaying = photo.state === 'shown' && photo.plays === false
      const daysLeft = photo.state === 'deleted' && daysLeftText(photo.daysLeft)
      control.setAttribute('aria-label', 'Open ' + description +
        (photo.onTV ? ', on TV now' : notPlaying ? ', isn’t playing' : daysLeft ? ', ' + daysLeft.toLowerCase() : ''))
      control.append(image)
      if (daysLeft) control.append(node('span', daysLeft, 'photo-out'))
      else if (photo.onTV) control.append(node('span', 'On TV now', 'photo-live'))
      else if (notPlaying) control.append(node('span', 'Isn’t playing', 'photo-out'))
      else if (photo.state === 'shown' && !photo.inRotation) control.append(node('span', 'Outside rotation', 'photo-out'))
    }
    image.addEventListener('error', () => {
      if (frame.firstChild !== control) return
      const retry = button('Retry image', () => request(document.activeElement === retry), 'photo-retry')
      retry.dataset.control = 'retry-photo:' + photo.id
      retry.setAttribute('aria-label', 'Retry image for ' + description)
      const focused = document.activeElement === control
      frame.replaceChildren(retry)
      if (focused) retry.focus({ preventScroll: true })
    })
    frame.replaceChildren(control)
    if (focus) {
      if (!thumbnail) image.tabIndex = -1
      control.focus({ preventScroll: true })
    }
    onImage?.(image)
    image.src = photoImagePath(photo, thumbnail ? 'thumb' : 'full')
  }

  request()
  return frame
}

function findPhoto(view, id) {
  return allPhotos(view.data).find(photo => photo.id === id)
}

function updatePhoto(view, result) {
  updatePhotos(view, [result])
}

// Puts the server's answer about these photos on the page. A state without a list takes the photo off it.
function updatePhotos(view, results) {
  const known = new Map(allPhotos(view.data).map(photo => [photo.id, photo]))
  const leaving = new Set()
  const arriving = new Map()
  for (const result of results) {
    const current = known.get(result.id)
    if (!current || result.version < current.version) continue
    if (current.state === result.state) {
      Object.assign(current, result)
      if (!result.sentAgain) delete current.sentAgain
      continue
    }
    leaving.add(current)
    if (!view.data[result.state]) continue
    const updated = { ...current, ...result, inRotation: result.state === 'shown' && !current.fileMissing, onTV: false }
    if (!result.sentAgain) delete updated.sentAgain
    if (result.state === 'deleted') {
      updated.daysLeft ??= 30
      delete updated.game // Deleting ends its place in the games, also if it's restored.
    }
    else delete updated.daysLeft
    arriving.set(result.state, [...(arriving.get(result.state) ?? []), updated])
  }
  if (!leaving.size) return
  for (const state of photoStates) {
    if (!view.data[state]) continue
    const kept = view.data[state].filter(photo => !leaving.has(photo))
    const added = arriving.get(state) ?? []
    const direction = ['waiting', 'skipped'].includes(state) ? 1 : -1
    view.data[state] = [...added, ...kept]
    // Recently deleted has the latest deletion first.
    if (added.length && state !== 'deleted') view.data[state].sort((a, b) => direction * (a.added - b.added || a.id.localeCompare(b.id)))
  }
}

const photoDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', timeZone: 'Pacific/Guam'
})

function describePhoto(photo, number) {
  return 'photo ' + number + ', added ' + photoDate.format(photo.added ?? 0)
}

function photoMenuButton(view, photo, description) {
  const control = rowButton('photo-menu:' + photo.id, '', opener => {
    const current = findPhoto(view, photo.id)
    if (current) view.many.menu(current, description, opener)
  }, 'photo-more')
  control.append(photoIcon('more'))
  control.setAttribute('aria-label', 'More for ' + description)
  control.setAttribute('aria-haspopup', 'dialog')
  return control
}

const changingLabels = { hide: 'Hiding…', restore: 'Restoring…', undelete: 'Restoring…' }
const stateLabels = { hidden: 'Hidden', shown: 'Shown', deleted: 'Deleted', waiting: 'Waiting', skipped: 'Skipped' }

function photoActions(view, photo, description, full) {
  const actions = node('div', '', 'actions photo-actions')
  if (!can(viewer, 'photos')) return actions
  const pending = view.pending.get(photo.id)
  if (photo.state === 'waiting' || photo.state === 'skipped') {
    const decisions = photo.state === 'waiting' ? [['show', 'Show'], ['skip', 'Skip']] : [['reconsider', 'Move to Waiting']]
    for (const [action, label] of decisions) {
      const control = rowButton('review:' + action + ':' + photo.id, label, () => void changePhoto(view, photo, action),
        action === 'show' ? 'primary' : undefined)
      control.setAttribute('aria-label', label + ' ' + description)
      control.disabled = !!pending || (action === 'show' && !canShowWaiting(view, photo))
      actions.append(control)
    }
    if (photo.state === 'skipped') actions.append(photoMenuButton(view, photo, description))
    return actions
  }
  const expectedState = view.filter === 'unassigned' ? 'shown' : view.filter
  const inAlbum = view.filter === 'unassigned' && photo.state === 'shown' && Array.isArray(photo.albums) && photo.albums.length > 0
  const moved = photo.state !== expectedState || inAlbum
  const undo = view.changes.has(photo.id)
  const action = photo.state === 'deleted' ? 'undelete' : undo && view.filter === 'deleted' ? 'delete' : photo.state === 'hidden' ? 'restore' : 'hide'
  if (pending && pending !== 'delete') {
    const busy = rowButton('change:' + photo.id, changingLabels[pending] ?? 'Changing…',
      () => photoMessage(view, 'This change is still in progress.'))
    busy.setAttribute('aria-disabled', 'true')
    busy.setAttribute('aria-label', busy.textContent + ' ' + description)
    actions.append(busy)
  } else if (moved || undo) {
    if (moved) {
      const state = node('span', inAlbum ? 'In an album' : stateLabels[photo.state])
      state.setAttribute('role', 'status')
      actions.append(state)
    }
    if (undo) {
      const control = rowButton('change:' + photo.id, 'Undo', () => void changePhoto(view, photo, action, { undo: true }))
      control.setAttribute('aria-label', 'Undo ' + ({ restore: 'hide', undelete: 'delete' }[action] ?? 'restore') + ' for ' + description)
      actions.append(control)
    }
  } else if (!photo.fileMissing || photo.state === 'deleted') {
    const label = action === 'hide' ? 'Hide' : 'Restore'
    const control = rowButton('change:' + photo.id, label, () => void changePhoto(view, photo, action))
    control.setAttribute('aria-label', label + ' ' + description)
    actions.append(control)
  }
  if (!full) {
    if (!pending && !moved && !undo) actions.append(photoMenuButton(view, photo, description))
  } else if (photo.state !== 'deleted' || mayRemoveForGood()) {
    const forGood = photo.state === 'deleted'
    const remove = rowButton('delete:' + photo.id, forGood ? 'Delete now…' : 'Delete…',
      opener => forGood ? view.many.start('remove', [photo], opener) : confirmPhotoDelete(view, photo, opener), 'danger')
    remove.setAttribute('aria-label', (forGood ? 'Delete now: ' : 'Delete ') + description)
    actions.append(remove)
  }
  return actions
}

function confirmPhotoDelete(view, photo, opener, allowEmpty = view.many.leavesNothingPlaying([photo])) {
  if (view.pending.has(photo.id)) {
    photoMessage(view, 'This change is still in progress.')
    return
  }
  const heading = node('h2', 'Delete photo?')
  heading.id = 'dialog-title'
  const cancel = button('Cancel', dismissDialog)
  const actions = node('div', '', 'actions')
  const lines = ['It leaves the TV and albums now, and stays in Recently deleted for 30 days. Until then you can restore it.']
  if (photo.fromLibrary) lines.push('This only removes it from Hafa TV. It stays in your photo library.')
  if (photo.game) lines.push(leavesGamesText([photo]))
  if (allowEmpty) lines.push('No other photo is playing, so the TV will show the plain background.')
  const content = box(heading, ...lines.map(line => node('p', line)), actions)
  const confirm = button('Delete photo', () => void changePhoto(view, photo, 'delete', { content, confirm, allowEmpty, opener }), 'danger')
  actions.append(cancel, confirm)
  openModal(opener, content, { focus: () => cancel.focus() })
}

// One photo is deleted at the address for many. An older version of the server deletes for good at the
// one for a single photo, and doesn't know this one, so a page left open can't do that by accident.
async function sendPhotoChange({ id, version }, action, allowEmpty) {
  if (action !== 'delete') return api('/api/photos/' + id + '/' + action, { version })
  const { changed, already, failed } = await api('/api/photos/many/delete', { photos: [{ id, version }], ...(allowEmpty && { allowEmpty: true }) })
  if (changed.length) return changed[0]
  const [current] = [...already, ...failed]
  throw Object.assign(new Error(current.state ? 'photo-changed' : 'not-found'), current.state ? { status: 409, current } : { status: 404 })
}

async function changePhoto(view, photo, action, { undo = false, content, confirm, allowEmpty = undo, opener } = {}) {
  if (view !== photosView || !can(viewer, 'photos')) return
  if (action === 'show' && !canShowWaiting(view, photo)) return
  if (view.pending.has(photo.id)) {
    photoMessage(view, 'This change is still in progress.')
    return
  }
  const epoch = view.epoch
  const selected = photoFragment()
  view.pending.set(photo.id, action)
  if (confirm) {
    confirm.textContent = 'Deleting…'
    confirm.setAttribute('aria-disabled', 'true')
  }
  photoMessage(view, '')
  renderPhotos(view)
  const closeOrigin = () => {
    if (content && dialog.open && dialog.firstChild === content) closeDialog()
  }
  let result
  let wouldEmpty = false
  try {
    result = await sendPhotoChange(photo, action, allowEmpty)
    if (view !== photosView || !can(viewer, 'photos')) return
    closeOrigin()
    if (photo.state === 'waiting') view.ownWaitingAction = photo.id
    updatePhoto(view, result)
    if (action === 'delete' && photoFragment() === photo.id) history.replaceState(null, '', location.pathname)
    view.changes.delete(photo.id)
    if (!undo && ['hide', 'restore', 'delete', 'undelete'].includes(action) && view.epoch === epoch &&
        findPhoto(view, photo.id)?.version === result.version) {
      view.changes.set(photo.id, result.version)
    }
  } catch (error) {
    if (view !== photosView || !can(viewer, 'photos')) {
      if (error.reason) notify(error.reason + ' This may not have gone through.')
      return
    }
    closeOrigin()
    if (error.message === 'access-denied') {
      await reloadPhotoAccess()
      return
    }
    if (error.message === 'nothing-to-show') wouldEmpty = true
    else if (error.status === 409 && error.current) {
      if (photo.state === 'waiting') view.ownWaitingAction = photo.id
      updatePhoto(view, error.current)
      view.changes.delete(photo.id)
      const current = findPhoto(view, photo.id)
      if (current) {
        const version = current.version
        photoMessage(view, action === 'hide' && current.state === 'hidden' ? 'This photo is already hidden.'
          : current.state === 'deleted' ? 'Someone already deleted this photo.' : 'This photo has changed.',
          () => findPhoto(view, photo.id)?.version === version)
      }
    } else if (error.status === 429) photoMessage(view, 'Wait a moment and try again.')
    else if (error.message === 'page-outdated') photoMessage(view, problem['page-outdated'])
    else if (error.message === 'not-found') {
      if (photo.state === 'waiting') view.ownWaitingAction = photo.id
      updatePhoto(view, { id: photo.id, state: 'gone' })
      photoMessage(view, 'This photo is no longer available.')
    } else if (error.message === 'photo-change-failed') {
      photoMessage(view, { hide: 'Couldn’t hide it. Try again.', restore: 'Couldn’t restore it. Try again.',
        undelete: 'Couldn’t restore it. Try again.', delete: 'Couldn’t delete it. Try again.' }[action] ?? 'Couldn’t update this photo. Try again.')
    } else {
      photoMessage(view, 'The change couldn’t be confirmed. Checking the list…')
      view.message.checking = true
    }
  } finally {
    view.pending.delete(photo.id)
    if (view === photosView) {
      if (view.message?.text === 'This change is still in progress.' && !view.pending.size) photoMessage(view, '')
      renderPhotos(view, !dialog.open && action === 'delete' && selected === photo.id && !photoFragment())
    }
  }
  const data = await refreshPhotos(view, 'change')
  if (view !== photosView) return
  if (wouldEmpty && !dialog.open) return confirmPhotoDelete(view, findPhoto(view, photo.id) ?? photo, opener, true) // Now it says so.
  const updated = data && findPhoto(view, photo.id)
  if (result && action === 'delete' && !undo && findPhoto(view, photo.id)?.version === result.version) {
    photoMessage(view, 'Photo moved to Recently deleted.', () => findPhoto(view, photo.id)?.version === result.version, {
      label: 'Undo', onClick: () => void changePhoto(view, { ...photo, ...result }, 'undelete', { undo: true })
    })
  }
  if (result && data && action === 'hide' && !data.shown.some(item => item.plays !== false && !item.fileMissing)) {
    photoMessage(view, 'Photo hidden. No photo is playing now, so the TV shows the plain background.')
  }
  if (updated && action === 'undelete' && result?.state === 'hidden') photoMessage(view, 'Restored to Hidden, where it was before.')
  if (updated && result?.state === 'shown' && updated.version === result.version) {
    if (updated.plays === false) {
      const showing = showingAlbumsText(data)
      const text = (action === 'show' ? 'Added. Not playing' : 'Photo restored. It isn’t playing') +
        (showing ? ', because the TV is showing ' + showing + '.' : ', because no chosen album is playing.')
      photoMessage(view, text,
        () => findPhoto(view, photo.id)?.version === result.version && findPhoto(view, photo.id)?.plays === false,
        { label: 'Add to album', onClick: opener => openAddToAlbum(view, updated, opener) })
    } else if (!updated.inRotation) {
      photoMessage(view, 'Photo ' + (action === 'show' ? 'shown' : 'restored') + '. It isn’t in today’s rotation.',
        () => findPhoto(view, photo.id)?.version === result.version && !findPhoto(view, photo.id)?.inRotation)
    }
  }
}

function renderPhotoActions(view, parent, photo, description, full) {
  const inAlbum = view.filter === 'unassigned' && photo.state === 'shown' && Array.isArray(photo.albums) && photo.albums.length > 0
  const key = JSON.stringify([photo.id, photo.state, photo.version, photo.fileMissing, mayEditPhotos(), mayRemoveForGood(), view.pending.get(photo.id),
    view.changes.has(photo.id), view.filter, inAlbum, photo.daysLeft === undefined, description, canShowWaiting(view, photo)])
  if (parent.dataset.actions === key) return
  parent.dataset.actions = key
  const active = parent.contains(document.activeElement) && document.activeElement.dataset.control
  parent.replaceChildren(photoActions(view, photo, description, full))
  if (active && !dialog.open) {
    const target = Array.from(parent.querySelectorAll('[data-control]')).find(control => control.dataset.control === active)
    const fallback = full ? view.back : parent.parentElement
    const control = target ?? fallback
    control.focus({ preventScroll: true })
  }
}

function renderPhotoFullTools(view, photo) {
  const turns = mayEditPhotos() && !photo.fileMissing && photo.state !== 'deleted'
  const key = [photo.id, photo.fileMissing, turns, photo.turned].join()
  if (view.fullTools.dataset.tools === key) return
  view.fullTools.dataset.tools = key
  const active = view.fullTools.contains(document.activeElement) && document.activeElement.dataset.control
  view.fullTools.replaceChildren(...(turns ? view.many.turnButtons(photo) : []), ...(photo.fileMissing ? [] : [photoDownload(node, photo)]))
  if (active && !dialog.open) findControl(view.fullTools, active)?.focus({ preventScroll: true })
}

function renderPhotoFullAlbums(view, photo) {
  if (!view.fullAlbums) return
  if (!can(viewer, 'photos') || !Array.isArray(view.data?.albums) ||
      (photo.state !== 'shown' && photo.state !== 'hidden')) {
    view.fullAlbums.hidden = true
    view.fullAlbums.replaceChildren()
    view.fullAlbumsList = null
    view.fullAlbumsRows = null
    delete view.fullAlbums.dataset.albums
    return
  }
  view.fullAlbums.hidden = false
  const albums = view.data.albums
  const memberIds = Array.isArray(photo.albums) ? photo.albums : []
  const pendingIds = albums.filter(a => view.albumPending.has(photo.id + ':' + a.id)).map(a => a.id)
  const signature = JSON.stringify([photo.id, albums.map(a => [a.id, a.name]), memberIds, pendingIds])
  if (view.fullAlbums.dataset.albums === signature) return
  view.fullAlbums.dataset.albums = signature
  if (!albums.length) {
    const heading = node('h2', 'Albums')
    const link = node('a', 'Manage albums', 'text-link')
    link.href = '/albums'
    const line = node('p', 'Not in any album. ', 'details')
    line.append(link)
    view.fullAlbumsList = null
    view.fullAlbumsRows = null
    view.fullAlbums.replaceChildren(heading, line)
    return
  }
  if (!view.fullAlbumsList) {
    const heading = node('h2', 'Albums')
    const list = node('div', '', 'album-tick-list')
    list.setAttribute('role', 'group')
    list.setAttribute('aria-label', 'Albums for this photo')
    view.fullAlbumsList = list
    view.fullAlbumsRows = new Map()
    view.fullAlbums.replaceChildren(heading, list)
  }
  const list = view.fullAlbumsList
  const rowsMap = view.fullAlbumsRows
  const memberSet = new Set(memberIds)
  const albumIds = new Set(albums.map(a => a.id))
  const photoId = photo.id
  for (const [id, entry] of rowsMap) {
    if (!albumIds.has(id)) {
      entry.control.remove()
      rowsMap.delete(id)
    }
  }
  for (const album of albums) {
    let entry = rowsMap.get(album.id)
    if (!entry) {
      const albumId = album.id
      const control = button('', event => {
        const latestPhoto = findPhoto(view, photoId)
        const latestAlbum = view.data?.albums?.find(a => a.id === albumId)
        if (latestPhoto && latestAlbum) void togglePhotoAlbum(view, latestPhoto, latestAlbum, event.currentTarget)
      }, 'album-tick')
      control.dataset.control = 'photo-album:' + albumId
      const mark = node('span', '', 'album-check')
      mark.setAttribute('aria-hidden', 'true')
      const name = node('span', album.name, 'album-tick-name')
      control.append(mark, name)
      entry = { control, name }
      rowsMap.set(albumId, entry)
    }
    const on = memberSet.has(album.id)
    const busy = view.albumPending.has(photoId + ':' + album.id)
    entry.control.disabled = busy
    entry.control.setAttribute('aria-pressed', String(on))
    entry.control.setAttribute('aria-label', album.name + (on ? ', in album' : ', not in album'))
    if (entry.name.textContent !== album.name) entry.name.textContent = album.name
  }
  const inOrder = list.children.length === albums.length &&
    albums.every((a, i) => list.children[i] === rowsMap.get(a.id).control)
  if (!inOrder) {
    const activeControl = list.contains(document.activeElement) ? document.activeElement.dataset.control : null
    const savedScroll = list.scrollTop ?? 0
    list.replaceChildren(...albums.map(a => rowsMap.get(a.id).control))
    if ('scrollTop' in list) list.scrollTop = savedScroll
    if (activeControl && !dialog.open) {
      findControl(list, activeControl)?.focus({ preventScroll: true })
    }
  }
}

function renderPhotos(view, navigate = false) {
  if (!view.data) return
  const selected = photoFragment()
  const { shown, hidden, waiting, skipped, deleted } = view.data
  const photos = listedPhotos(view)
  const expectedState = view.filter === 'unassigned' ? 'shown' : view.filter
  const reviewing = view.filter === 'waiting' || view.filter === 'skipped'
  const visible = new Map(allPhotos(view.data).map(item => [item.id, item]))
  const photo = visible.get(selected)
  if (selected && !photo) history.replaceState(null, '', location.pathname)

  view.tabs.hidden = !!photo || !hidden
  if (hidden && !view.tabs.childElementCount) {
    const tabs = [['shown', 'Shown']]
    if (Array.isArray(view.data.albums)) tabs.push(['unassigned', 'Not in an album'])
    tabs.push(['hidden', 'Hidden'])
    if (view.reviewPanel) tabs.push(['immich', 'From Immich'])
    if (waiting && skipped) tabs.push(['waiting', 'Waiting'], ['skipped', 'Skipped'])
    if (deleted) tabs.push(['deleted', 'Recently deleted'])
    for (const [key, label] of tabs) {
      const tab = button(label, () => filterPhotos(view, key))
      tab.dataset.filter = key
      tab.dataset.control = 'photo-filter:' + key
      view.tabs.append(tab)
    }
  }
  const immichCount = view.reviewPanel?.waitingCount() ?? null
  let activeTab = null
  for (const tab of view.tabs.children) {
    if (tab.dataset.filter === 'waiting') tab.textContent = 'Waiting (' + waiting.length + ')'
    if (tab.dataset.filter === 'immich') {
      tab.textContent = immichCount !== null && immichCount > 0 ? 'From Immich (' + immichCount + ')' : 'From Immich'
    }
    const active = tab.dataset.filter === view.filter
    tab.setAttribute('aria-pressed', String(active))
    if (active) activeTab = tab
  }
  if (activeTab && !view.tabs.hidden && view.lastScrolledFilter !== view.filter) {
    view.lastScrolledFilter = view.filter
    activeTab.scrollIntoView?.({ inline: 'center', block: 'nearest' })
  }
  view.uploads.show(!photo)
  view.games.renderStart(view.data.gamesBehind)

  view.tools.hidden = !!photo || !photos.length || ['immich', 'waiting', 'skipped'].includes(view.filter)
  view.orderField.hidden = view.filter === 'deleted'
  view.emptyButton.hidden = view.filter !== 'deleted' || !mayRemoveForGood()
  view.selectButton.hidden = !mayEditPhotos()
  const inImmich = !photo && view.filter === 'immich' && Boolean(view.reviewPanel)
  const returning = !view.full.hidden && !photo
  view.collection.hidden = !!photo || inImmich
  view.full.hidden = !photo
  view.reviewPanel?.setMode(inImmich ? 'immich' : (!photo && view.filter === 'skipped' ? 'skipped' : 'hidden'))
  if (inImmich) {
    view.full.replaceChildren()
    view.fullAlbums = null
    delete view.full.dataset.photo
    return
  }
  if (photo) {
    const number = view.tiles.get(photo.id)?.number ?? view.data[photo.state].indexOf(photo) + 1
    const description = describePhoto(photo, number)
    if (view.full.dataset.photo !== photo.id) {
      view.full.dataset.photo = photo.id
      view.back = button('Back to photos', () => backToPhotos(view))
      view.fullActions = node('div')
      const bar = node('div', '', 'heading photo-full-bar')
      bar.append(view.back, view.fullActions)
      view.fullImage = node('div')
      view.fullStatus = node('p')
      view.fullTools = node('div', '', 'photo-full-tools')
      view.fullOrigin = node('p', '', 'details')
      view.fullAlbums = node('section', '', 'panel stack photo-full-albums')
      view.fullAlbumsList = null
      view.fullAlbumsRows = null
      view.fullGames = node('section', '', 'panel stack photo-full-albums')
      view.full.replaceChildren(bar, view.fullImage, view.fullTools, view.fullStatus, view.fullOrigin, view.fullAlbums, view.fullGames)
      if (navigate || view.position !== null) {
        window.scrollTo(0, 0)
        view.back.focus()
        view.position = null
      }
    }
    const fullImageKey = photo.id + ':' + String(!!photo.fileMissing) + ':' + (photo.state === 'waiting') + ':' + (photo.turned ?? '')
    if (view.fullImage.dataset.missing !== fullImageKey) {
      view.fullImage.dataset.missing = fullImageKey
      const watch = photo.state === 'waiting' ? img => watchReviewImage(view, photo, img) : undefined
      view.fullImage.replaceChildren(imageFor(photo, false, description, undefined, watch))
    }
    const stateText = photo.state === 'waiting' ? 'Waiting for review' : photo.state === 'skipped' ? 'Skipped' :
      photo.state === 'hidden' ? 'Hidden' : photo.state === 'deleted' ? 'Recently deleted. ' + daysLeftText(photo.daysLeft) + '.' : photo.fileMissing ? '' : photo.onTV ? 'On TV now' :
      photo.plays === false ? 'Isn’t playing' :
      photo.inRotation ? 'In today’s rotation' : 'Outside today’s rotation'
    view.fullStatus.textContent = photo.sentAgain ? (stateText ? stateText + ' · Sent again' : 'Sent again') : stateText
    if (view.fullOrigin.textContent !== photoOrigin(photo)) view.fullOrigin.textContent = photoOrigin(photo)
    renderPhotoActions(view, view.fullActions, photo, description, true)
    renderPhotoFullTools(view, photo)
    renderPhotoFullAlbums(view, photo)
    view.games.render(view.fullGames, photo)
  } else {
    view.full.replaceChildren()
    view.fullAlbums = null
    view.fullAlbumsList = null
    view.fullAlbumsRows = null
    delete view.full.dataset.photo
  }

  const rotation = shown.filter(item => item.inRotation).length
  const count = photos.length === 1 ? '1 photo' : photos.length + ' photos'
  if (view.filter === 'unassigned') {
    delete view.count.dataset.emptyLink
    view.count.textContent = !photos.length ? (view.tiles.size ? '0 photos not in an album' : '') : count + ' not in an album'
  } else if (view.filter === 'deleted') {
    delete view.count.dataset.emptyLink
    view.count.textContent = !photos.length ? '' : count + '. Each one is deleted for good when its days run out.'
  } else if (view.filter !== 'shown') {
    delete view.count.dataset.emptyLink
    view.count.textContent = !photos.length ? '' : count + ' ' + view.filter
  } else if (can(viewer, 'photos') && view.data.choice?.mode === 'albums') {
    const playing = shown.filter(item => item.plays).length
    if (playing === 0) {
      const prefix = shown.length ? count + '. ' : ''
      const emptyKey = prefix + 'No photos are playing.'
      if (view.count.dataset.emptyLink !== emptyKey) {
        view.count.dataset.emptyLink = emptyKey
        const link = node('a', 'Choose albums', 'text-link')
        link.href = '/albums'
        view.count.replaceChildren(node('span', prefix + 'No photos are playing. '), link)
      }
    } else {
      delete view.count.dataset.emptyLink
      const showing = showingAlbumsText(view.data)
      const playingCount = playing === 1 ? '1 photo' : playing + ' photos'
      const rotText = rotation === playing ? ', all in rotation' : ', ' + rotation + ' in today’s rotation'
      view.count.textContent = count + '. The TV is showing ' + showing + ': ' + playingCount + rotText
    }
  } else {
    delete view.count.dataset.emptyLink
    view.count.textContent = !photos.length ? ''
      : count + (rotation === shown.length ? ', all in rotation' : ', ' + rotation + ' in today’s rotation')
  }

  if (view.settle) {
    // After a change to many photos the list closes up. Otherwise every photo keeps its place.
    const listed = new Set(photos.map(item => item.id))
    for (const [id, tile] of view.tiles) {
      if (listed.has(id)) continue
      tile.entry.remove()
      view.tiles.delete(id)
      view.changes.delete(id)
    }
  }
  if (view.tiles.size && ![...view.tiles.keys()].some(id => visible.has(id))) {
    // Every photo that was here is gone, so there's nothing left to keep in place.
    if (view.grid.contains(document.activeElement) && !dialog.open) view.refreshButton.focus({ preventScroll: true })
    view.tiles.clear()
    view.grid.replaceChildren()
  }
  view.grid.classList.toggle('photo-review-grid', reviewing)
  const displayed = view.filter === 'waiting' ? photos.slice(0, 1) : photos
  if (!photo && view.filter === 'waiting') {
    const nextWaiting = displayed[0]?.id ?? null
    if (view.waitingShown && view.waitingShown !== nextWaiting) {
      if (view.ownWaitingAction === view.waitingShown) view.ownWaitingAction = null
      else {
        const stillWaiting = photos.some(item => item.id === view.waitingShown)
        photoMessage(view, stillWaiting
          ? 'Someone else updated the waiting list. Showing a different photo.'
          : nextWaiting
            ? 'Someone else already acted on the previous photo. Showing the next one.'
            : 'Someone else already acted on that photo.')
      }
    }
    view.waitingShown = nextWaiting
  } else {
    view.waitingShown = null
    view.ownWaitingAction = null
  }
  if (reviewing) {
    const ids = new Set(displayed.map(item => item.id))
    for (const [id, tile] of view.tiles) {
      if (ids.has(id)) continue
      if (view.review.id === id) clearReviewReady(view)
      if (tile.entry.contains(document.activeElement) && !dialog.open) {
        Array.from(view.tabs.children).find(tab => tab.dataset.filter === view.filter)?.focus({ preventScroll: true })
      }
      tile.entry.remove()
      view.tiles.delete(id)
    }
  }
  for (const item of displayed) {
    if (view.tiles.has(item.id)) continue
    const entry = node('article', '', 'photo-tile')
    entry.tabIndex = -1
    entry.dataset.photo = item.id
    entry.classList.toggle('photo-owned', can(viewer, 'photos'))
    const media = node('div')
    const controls = node('div')
    entry.append(media, controls)
    view.tiles.set(item.id, { entry, media, controls, number: view.nextNumber++ })
    view.grid.append(entry)
  }
  if (view.settle) {
    view.settle = false
    const entries = displayed.map(item => view.tiles.get(item.id).entry)
    if (entries.some((entry, index) => view.grid.children[index] !== entry)) view.grid.replaceChildren(...entries)
  }
  for (const [id, tile] of view.tiles) {
    const item = visible.get(id)
    const { entry, media, controls, number } = tile
    if (!item) {
      if (entry.contains(document.activeElement) && !dialog.open) view.refreshButton.focus({ preventScroll: true })
      media.replaceChildren()
      controls.replaceChildren()
      delete media.dataset.image
      delete controls.dataset.actions
      entry.replaceChildren()
      entry.setAttribute('aria-hidden', 'true')
      continue
    }
    if (!entry.childElementCount) entry.append(media, controls)
    entry.removeAttribute('aria-hidden')
    entry.classList.toggle('photo-owned', can(viewer, 'photos'))
    const inAlbum = view.filter === 'unassigned' && item.state === 'shown' && Array.isArray(item.albums) && item.albums.length > 0
    entry.classList.toggle('photo-moved', item.state !== expectedState || inAlbum)
    const description = tile.label = describePhoto(item, number)
    const signature = JSON.stringify([item.state, item.onTV, item.plays, item.inRotation, item.fileMissing, item.turned, item.daysLeft, reviewing])
    if (media.dataset.image !== signature) {
      media.dataset.image = signature
      const focused = media.contains(document.activeElement)
      const watch = reviewing && item.state === 'waiting' ? img => watchReviewImage(view, item, img) : undefined
      media.replaceChildren(imageFor(item, !reviewing, description, reviewing ? undefined : () => showPhoto(view, item), watch))
      tile.resend = null
      if (focused && !dialog.open) media.querySelector('button')?.focus({ preventScroll: true })
    }
    if (item.sentAgain && !tile.resend) {
      tile.resend = node('p', 'Sent again', 'photo-resend')
      media.append(tile.resend)
    } else if (!item.sentAgain && tile.resend) {
      tile.resend.remove()
      tile.resend = null
    }
    renderPhotoActions(view, controls, item, description, false)
  }
  const hideEmptyForImmichSkipped = view.filter === 'skipped' && Boolean(view.reviewPanel?.hasSkippedItems())
  if (!view.tiles.size && !view.empty && !hideEmptyForImmichSkipped) {
    const text = {
      hidden: 'No hidden photos.', shown: 'No photos are shown yet.',
      unassigned: 'Every shown photo is in an album.',
      waiting: 'No photos are waiting to be reviewed.', skipped: 'No skipped photos.',
      deleted: 'Nothing here. Photos you delete stay here for 30 days, in case you want them back.'
    }[view.filter]
    view.empty = panel(node('p', text))
    view.grid.append(view.empty)
  } else if ((view.tiles.size || hideEmptyForImmichSkipped) && view.empty) {
    view.empty.remove()
    view.empty = null
  }
  view.selection.render()

  if (!photo && (returning || navigate || view.position !== null)) {
    window.scrollTo(0, view.position ?? (Number(readDraft(view.key + 'scroll')) || 0))
    view.position = null
    if ((returning || navigate) && !dialog.open) view.heading.focus({ preventScroll: true })
  }
}

function reloadPhotoAccess() {
  if (signedIn) return // As in accessLost.
  main.replaceChildren(node('p', 'Checking access…'))
  if (dialog.open) {
    dialog.close()
    notifyDialogChange()
  }
  return load()
}

async function refreshPhotos(view, mode = 'background') {
  if (view !== photosView || (mode === 'background' && view.refreshing)) return
  const sequence = ++view.sequence
  const current = () => view === photosView && view.sequence === sequence
  view.refreshing = true
  try {
    const data = await read('/api/photos', current)
    if (!current()) return
    if (mode === 'manual') resetPhotoGrid(view)
    view.data = data
    for (const [id, version] of view.changes) {
      if (findPhoto(view, id)?.version !== version) view.changes.delete(id)
    }
    view.offline = false
    if (view.message?.checking) photoMessage(view, 'The change couldn’t be confirmed. The list is up to date.')
    else {
      if (view.message && !view.message.valid()) view.message = null
      renderPhotoMessage(view)
    }
    view.recovery.replaceChildren()
    view.loading.hidden = true
    renderPhotos(view)
    syncTrackedUploads(view)
    view.reviewPanel?.render()
    return data
  } catch (error) {
    if (!current()) return
    if (error.message === 'access-denied') {
      await reloadPhotoAccess()
    } else if (view.data) {
      view.offline = true
      renderPhotoMessage(view)
    } else {
      const line = node('p', 'Couldn’t load photos.' + (error.reason ? ' ' + error.reason : ''), 'inline-error')
      line.role = 'status'
      view.recovery.replaceChildren(line, button('Try again', () => void refreshPhotos(view, 'manual')))
    }
  } finally {
    if (current()) {
      view.loading.hidden = true
      view.refreshing = false
    }
  }
}

function syncTrackedUploads(view) {
  if (!view.trackedUploads.size) return
  let changed = false
  const mode = view.data?.choice?.mode ?? null
  const showing = mode === 'albums' ? (showingAlbumsText(view.data) ?? '') : ''
  for (const [id, entry] of view.trackedUploads) {
    const live = findPhoto(view, id)
    if (live) entry.seenInData = true
    const nextState = live ? live.state : (entry.seenInData && view.data ? 'deleted' : entry.photoRef.state)
    const inAlbums = nextState === 'shown' && can(viewer, 'photos') && mode === 'albums'
    const notPlaying = inAlbums ? (live ? live.plays === false : true) : false
    const nextRendered = JSON.stringify([nextState, notPlaying, notPlaying ? showing : ''])
    if (nextState !== entry.photoRef.state) {
      entry.photoRef.state = nextState
      changed = true
    }
    if (nextRendered !== entry.lastRendered) {
      entry.lastRendered = nextRendered
      changed = true
    }
  }
  if (changed) view.uploads.render()
}

const ownerDraft = item => 'owner:' + viewer.id + ':' + item

function inviteShareLinks(link, name) {
  const subject = name ? 'Join Hafa TV — ' + name : 'Join Hafa TV'
  const body = (viewer.place === 'away' ? 'Turn on Tailscale and open this' : 'Open this on the home Wi-Fi') + ', then press Ask to join:\n' + link +
    '\nIt works once and lasts 24 hours. Keep using the same browser.'
  return {
    mailto: 'mailto:?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body),
    sms: 'sms:?&body=' + encodeURIComponent(body)
  }
}

function inviteForm() {
  const form = node('form')
  const nameDraft = ownerDraft('invite-name')
  const nameWrapper = node('label', 'Who is it for? (optional)')
  const nameInput = node('input')
  nameInput.maxLength = 64
  nameInput.autocomplete = 'off'
  nameInput.value = readDraft(nameDraft) ?? ''
  nameInput.addEventListener('input', () => saveDraft(nameDraft, nameInput.value))
  nameWrapper.append(nameInput)
  const draft = ownerDraft('invite-access')
  const starting = { role: 'member', rights: switches }
  let access = starting
  try {
    const { role, rights } = JSON.parse(readDraft(draft))
    access = { role: role === 'owner' ? role : 'member', rights: switches.filter(right => rights.includes(right)) }
  } catch { /* Start with a member who may do everything. */ }
  const chooser = accessChooser({ node, button }, 'invite', {
    onRole: role => choose({ ...access, role }),
    onRight: (right, on) => choose({ ...access, rights: withRight(access.rights, right, on) })
  })
  function choose(next) {
    access = next
    saveDraft(draft, access === starting ? null : JSON.stringify(access))
    chooser.update(access)
  }
  choose(access)
  form.append(nameWrapper, chooser.element)
  const error = status()
  const control = node('button', 'Create invite link', 'primary')
  control.type = 'submit'
  control.dataset.singleTap = ''
  form.append(control, error)
  let cooldownUntil = -Infinity
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (control.disabled || performance.now() < cooldownUntil) return
    void run(control, error, async () => {
      const generation = screenGeneration
      const rawName = nameInput.value
      const payload = { role: access.role }
      if (access.role === 'member') payload.rights = access.rights
      if (rawName) payload.name = rawName
      const content = JSON.stringify(payload)
      // Tapping again after no answer came asks for the same invite, not for a second one.
      const view = devicesView
      if (view.lastInvite?.content !== content) view.lastInvite = { content, number: changeNumber() }
      const invitation = await api('/api/invites', payload, view.lastInvite.number)
      view.lastInvite = null
      cooldownUntil = performance.now() + 600
      if (generation !== screenGeneration) return
      choose(starting) // The next invite shouldn't make an owner by accident.
      nameInput.value = ''
      saveDraft(nameDraft, null)
      setInviteLink({
        id: invitation.id,
        url: location.origin + '/join#' + invitation.secret,
        name: invitation.name ?? null
      }, invitation.expires)
      devicesView.share.replaceChildren(sharePanel())
      if (!dialog.open && (document.activeElement === document.body || form.contains(document.activeElement))) {
        const linkInput = devicesView.share.querySelector('input')
        linkInput.focus()
        linkInput.setSelectionRange?.(0, 0)
        devicesView.share.querySelector('svg')?.scrollIntoView({ block: 'nearest' })
      }
      notify('Invite link created.')
      await refresh()
    })
  })
  return form
}

const inviteLife = 24 * 60 * 60 * 1000

function setInviteLink(link, expires) {
  clearTimeout(inviteExpiry)
  inviteLink = link
  if (!link) return
  // Take a finished link away even when the server can't be reached to say so.
  const left = expires - Date.now()
  inviteExpiry = setTimeout(removeInviteLink, left > 0 && left < inviteLife ? left : inviteLife)
}

function removeInviteLink() {
  setInviteLink(null)
  if (!devicesView) return
  const returnFocus = devicesView.share.contains(document.activeElement)
  devicesView.share.replaceChildren()
  if (returnFocus) devicesView.refreshButton.focus()
}

function sharePanel() {
  const link = inviteLink.url
  const name = inviteLink.name
  const qrWrap = node('div', '', 'invite-qr')
  try {
    qrWrap.append(qrSvg(link, { label: 'QR code for the invite link' }))
  } catch {
    // Keep the link and share actions available if a host address exceeds QR capacity.
  }
  const label = node('label', 'Invite link')
  const input = node('input')
  input.readOnly = true
  input.value = link
  label.append(input)
  const actions = node('div', '', 'actions')
  actions.append(button('Copy link', async () => {
    try {
      await navigator.clipboard.writeText(link)
      notify('Invite link copied.')
    } catch {
      input.focus()
      input.select()
      notify('Select and copy the invite link.')
    }
  }, 'primary'))
  const { mailto, sms } = inviteShareLinks(link, name)
  const email = node('a', 'Email', 'button-link')
  email.href = mailto
  const smsLink = node('a', 'Text message', 'button-link')
  smsLink.href = sms
  actions.append(email, smsLink)
  if (navigator.share) actions.append(button('Share link', async () => {
    try {
      await navigator.share({ title: 'Join Hafa TV', url: link })
    } catch (error) {
      if (error.name !== 'AbortError') notify('Sharing is unavailable. Copy the link instead.')
    }
  }))
  const details = box(label, ...(viewer.place ? [node('p', away.inviteKind(viewer.place) + '.', 'details')] : []), actions)
  details.classList.add('invite-share-details')
  const result = node('div', '', 'invite-link')
  if (qrWrap.childElementCount) result.append(qrWrap)
  result.append(details)
  return result
}

function rows(items, empty, render) {
  if (!items.length) return node('p', empty)
  const list = node('ul', '', 'rows')
  for (const item of items) {
    const entry = node('li')
    entry.append(render(item))
    list.append(entry)
  }
  return list
}

function row(title, details, ...buttons) {
  const element = node('div', '', 'row')
  const description = node('div')
  description.append(node('strong', title), node('p', details, 'details'))
  const actions = node('div', '', 'actions')
  actions.append(...buttons)
  element.append(description, actions)
  return element
}

function showDialog(opener, title, description, label, action, { field, explicit = false, discard } = {}) {
  const heading = node('h2', title)
  heading.id = 'dialog-title'
  const form = node('form')
  const error = status()
  const back = button('Back', dismissDialog)
  const generation = screenGeneration
  dialogOpener = opener
  dialogOpenerKey = opener?.dataset?.control ?? null
  dialogBusy = false
  async function finish() {
    const message = await action()
    if (generation !== screenGeneration) return
    if (dialog.open && dialog.firstChild === form) closeDialog()
    notify(message)
    await refresh()
  }
  form.append(heading, description)
  if (field) form.append(field.wrapper)
  if (explicit) {
    const confirm = button(label, () => void run(confirm, error, finish), 'primary')
    form.append(confirm, error)
    form.addEventListener('submit', event => event.preventDefault())
  } else submit(form, label, error, finish)
  form.append(back)
  discardDialogDraft = discard
  dialog.replaceChildren(form)
  dialog.showModal()
  notifyDialogChange()
  if (explicit) focusHeading(heading)
  else if (field) field.input.focus()
  else back.focus()
}

function isVisible(element) {
  for (let cur = element; cur; cur = cur.parentElement) {
    if (cur.hidden) return false
  }
  return true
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

function notifyDialogChange() {
  placeTrying()
  photosView?.reviewPanel?.onDialogChange?.()
}

function setDialogBusy(busy, content) {
  if (!content || dialog.firstChild === content) dialogBusy = busy
}

function openModal(opener, content, { focus, discard } = {}) {
  dialogOpener = opener
  dialogOpenerKey = opener?.dataset?.control ?? null
  dialogBusy = false
  discardDialogDraft = discard
  dialog.replaceChildren(content)
  if (!dialog.open) {
    dialog.showModal()
    notifyDialogChange()
  }
  focus?.()
}

function closeModal(content) {
  if (dialog.open && (!content || dialog.firstChild === content)) closeDialog()
}

function closeDialog() {
  dialogBusy = false
  dialog.close()
  notifyDialogChange()
  if (dialogOpener?.isConnected && !dialogOpener.disabled && isVisible(dialogOpener)) {
    dialogOpener.focus({ preventScroll: true })
    return
  }
  const key = dialogOpenerKey ?? dialogOpener?.dataset?.control ?? null
  if (albumsView) {
    const fallback = albumsView.fallbackFocus?.(key)
    if (!focusNearestControl(main, key, fallback)) {
      const any = Array.from(main.querySelectorAll('[data-control]'))
        .find(control => !control.disabled && isVisible(control))
      ;(any ?? main.querySelector('h1'))?.focus({ preventScroll: true })
    }
  } else if (tvView) {
    if (!focusNearestControl(main, key, tvView.fallbackFocus?.())) {
      main.querySelector('h1')?.focus({ preventScroll: true })
    }
  } else if (gamesView) {
    if (!focusNearestControl(main, key, gamesView.fallbackFocus?.())) {
      main.querySelector('h1')?.focus({ preventScroll: true })
    }
  } else if (photosView) {
    // A photo that changed has other buttons now. Stay on it, or on Select after changing many.
    const tile = photosView.tiles.get(/:([0-9a-f]{32})$/.exec(key ?? '')?.[1])?.entry
    const near = [tile, photosView.selectButton].find(control => control?.isConnected && !control.disabled && isVisible(control))
    if (!focusNearestControl(main, key, near ?? photosView.refreshButton)) {
      photosView.refreshButton.focus({ preventScroll: true })
    }
  } else {
    restoreControl(devicesView, key)
  }
}

function dismissDialog() {
  if (dialogBusy) return
  discardDialogDraft?.()
  closeDialog()
}

function blockBusyEscape(event) {
  if (dialog.open && dialogBusy && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation?.()
  }
}

dialog.addEventListener('keydown', blockBusyEscape)
document.addEventListener('keydown', blockBusyEscape, true)

dialog.addEventListener('cancel', event => {
  event.preventDefault()
  dismissDialog()
})
dialog.addEventListener('close', notifyDialogChange)

function editName(opener, device, approval) {
  const draft = ownerDraft((approval ? 'confirm:' : 'rename:') + device.id)
  const field = inputWithDraft('Device name', draft, device.name)
  const description = approval
    ? box(node('p', 'Check that they see this same code on their device.'), node('output', device.code, 'code'),
      node('p', roleName(device.role) + ' · ' + accessSummary(device), 'details'))
    : node('p', 'Use a name that helps you recognize this device.')
  showDialog(opener, approval ? 'Match the codes' : 'Rename device', description,
    approval ? 'Codes match' : 'Save name', async () => {
      if (!field.input.reportValidity()) throw Error('invalid-name')
      const payload = { id: device.id, name: field.input.value }
      if (approval) payload.code = device.code
      let message = approval ? 'Device approved.' : 'Name saved.'
      try {
        const reply = await api(approval ? '/api/joins/confirm' : '/api/devices/rename', payload)
        if (reply.alreadyApproved) message = 'This device was already approved.'
      } catch (error) {
        if (!approval || !['used', 'cancelled', 'expired', 'join-unavailable'].includes(error.message)) throw error
        message = {
          used: 'Someone already approved a device with this invite.',
          cancelled: 'This invite was cancelled.',
          expired: 'This invite expired.',
          'join-unavailable': 'This request is no longer waiting for approval.'
        }[error.message]
      }
      if (readDraft(draft) === payload.name) saveDraft(draft, null)
      return message
    }, { field, explicit: approval, discard: approval ? undefined : () => saveDraft(draft, null) })
}

function removeDevice(opener, device) {
  showDialog(opener, 'Remove device?', node('p', device.name + ' will need a new invite to use Hafa TV again.'),
    'Remove device', async () => {
      await api('/api/devices/remove', { id: device.id })
      if (device.id === viewer.id) await load('Device removed.')
      return 'Device removed.'
    })
}

function changeRole(opener, device, role) {
  const self = device.id === viewer.id
  const owner = role === 'owner'
  const text = owner
    ? 'Owners can do everything. They can also invite, change and remove people, including you.'
    : self
      ? 'You won’t see Devices any more, and only another owner can change that back. Invites you made are cancelled.'
      : device.name + ' won’t be able to invite, change or remove people any more. Invites they made are cancelled. You can choose what else they can do next.'
  showDialog(opener, 'Make ' + (self ? 'yourself' : device.name) + (owner ? ' an owner?' : ' a member?'),
    node('p', text), owner ? 'Make owner' : 'Make member', async () => {
      await api('/api/devices/role', { id: device.id, role })
      return owner ? device.name + ' is an owner now.' : device.name + ' is a member now.'
    }, { explicit: owner })
}

function personFragment() {
  return /^#device=([\w-]+)$/.exec(location.hash)?.[1]
}

function showPerson(view, device) {
  view.scroll = window.scrollY
  history.pushState({ device: device.id }, '', '#device=' + device.id)
  renderPerson(view)
}

function backToDevices(view) {
  if (history.state?.device && history.state.device === personFragment()) history.back()
  else {
    history.replaceState(null, '', location.pathname)
    renderPerson(view)
  }
}

// Devices is a list, or one person from it. The address says which, so Back and reload work.
function renderPerson(view) {
  if (!view.overview) return
  const { devices } = view.overview
  const id = personFragment()
  const person = devices.find(device => device.id === id)
  if (id && !person) {
    history.replaceState(null, '', location.pathname)
    if (!notice.textContent) notify('That device was removed.')
  }
  const previous = view.screen
  if (previous && previous.id !== person?.id) {
    previous.stop()
    view.screen = null
    view.person.replaceChildren()
  }
  view.header.hidden = view.columns.hidden = Boolean(person)
  view.person.hidden = !person
  if (person && !view.screen) {
    view.screen = personScreen({
      node, panel, button, api, notify, isViewer: device => device.id === viewer.id,
      onBack: () => backToDevices(view),
      onRename: (opener, device) => editName(opener, device, false),
      onRole: changeRole, onRemove: removeDevice, onSaved: () => void refresh(),
      errorText: error => problem[error.message] ?? problem['try-again']
    }, person)
    view.person.append(view.screen.element)
    window.scrollTo(0, 0)
    enterScreen(view.screen.heading)
  }
  view.screen?.update(person, devices.filter(device => device.role === 'owner').length === 1)
  if (previous && !person) {
    document.title = 'Devices · Hafa TV'
    window.scrollTo(0, view.scroll ?? 0)
    if (!dialog.open) restoreControl(view, 'person:' + previous.id)
  }
}

function rowButton(key, label, action, className) {
  const control = button(label, event => action(event.currentTarget), className)
  control.dataset.control = key
  return control
}

const deviceSections = [
  ['waiting', 'Waiting for approval', 'No devices waiting for approval.', item =>
    row(item.name, roleName(item.role) + ' · Code ' + item.code,
      rowButton('review:' + item.id, 'Review code', opener => editName(opener, item, true), 'primary'))],
  ['devices', 'People', 'No approved devices.', item => {
    const control = rowButton('person:' + item.id, '', () => showPerson(devicesView, item), 'person-row')
    const text = node('span', '', 'person-row-text')
    text.append(node('strong', item.name),
      node('span', roleName(item.role) + ' · ' + accessSummary(item) + (item.id === viewer.id ? ' · This device' : ''), 'details'))
    const arrow = node('span', '', 'person-row-arrow')
    arrow.setAttribute('aria-hidden', 'true')
    control.append(text, arrow)
    return control
  }],
  ['invites', 'Open invites', 'No open invites.', item => {
    const expires = new Date(item.expires).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    const recovery = inviteLink?.id === item.id ? '' : '. This link can’t be shown again. If you lost it, cancel this invite and make a new one.'
    const title = item.name ? item.name + ' · ' + roleName(item.role) : roleName(item.role) + ' invite'
    return row(title, (viewer.place ? away.inviteKind(item.place) + ' · ' : '') + accessSummary(item) + '. Expires ' + expires + recovery,
      rowButton('cancel:' + item.id, 'Cancel invite', opener => {
        showDialog(opener, 'Cancel invite?', node('p', 'Anyone waiting on this link will need a new invite.'), 'Cancel invite', async () => {
          if (devicesView) devicesView.lastInvite = null // It may be this one, and it won't work anymore.
          try { await api('/api/invites/cancel', { id: item.id }) } catch (error) {
            if (error.message !== 'cancelled') throw error // Somebody else did it, or an earlier try did.
          }
          if (inviteLink?.id === item.id) {
            setInviteLink(null)
            devicesView?.share.replaceChildren()
          }
          return 'Invite cancelled.'
        })
      }, 'danger'))
  }]
]

function mountDevices() {
  const share = node('div', '', 'share-slot')
  if (inviteLink) share.append(sharePanel())
  const invite = panel(node('h2', 'Invite a device'), node('p', 'Each link works once and lasts 24 hours.' +
    (viewer.place === 'away' ? ' Links made on this page need Tailscale. For someone without it, make the link on the home page.' : '')), inviteForm(), share)
  const sections = deviceSections.map(([, title]) => panel(node('h2', title), node('div')))
  const columns = node('div', '', 'controls')
  const [waiting, people, openInvites] = sections
  people.firstChild.after(node('p', 'Tap somebody to change what they can do.', 'details'))
  columns.append(box(waiting, people), box(invite, openInvites, ...away.panels()))
  const heading = node('h1', 'Devices')
  const refreshButton = button('Refresh', () => void refresh())
  const error = node('p', 'Couldn’t refresh Devices.', 'inline-error')
  error.role = 'status'
  const retry = button('Try again', event => void refresh({ opener: event.currentTarget }))
  const recovery = box(error, retry)
  recovery.hidden = true
  const loading = node('p', 'Loading devices…')
  loading.role = 'status'
  const header = box(heading, loading)
  header.classList.add('heading')
  header.append(refreshButton)
  const person = node('div')
  main.replaceChildren(header, recovery, columns, person)
  columns.hidden = person.hidden = true
  devicesView = {
    lists: sections.map(section => section.lastChild), header, columns, person, loading, recovery, error, retry, refreshButton, share,
    overview: null, screen: null
  }
  enterScreen(heading)
}

function updateDevices(view, overview) {
  if (inviteLink && !overview.invites.some(item => item.id === inviteLink.id)) removeInviteLink()
  // An invite that's gone may be the one that got no answer. Asking for it again would bring back a dead link.
  if (view.invites?.some(old => !overview.invites.some(item => item.id === old.id))) view.lastInvite = null
  view.invites = overview.invites
  const active = document.activeElement
  for (const [index, [kind, , empty, render]] of deviceSections.entries()) {
    const list = view.lists[index]
    const items = overview[kind]
    // Last seen changes all the time and the list doesn't show it.
    const signature = JSON.stringify([items.map(({ lastSeen, ...item }) => item), kind === 'invites' ? inviteLink?.id : null])
    if (list.dataset.signature === signature) continue
    list.dataset.signature = signature
    list.parentElement.classList.toggle('empty-list', !items.length)
    list.parentElement.firstChild.hidden = !items.length
    list.replaceChildren(rows(items, empty, render))
  }
  if (!dialog.open && active.dataset.control && !active.isConnected) restoreControl(view, active.dataset.control)
  view.loading.hidden = true
  view.overview = overview
  renderPerson(view)
}

function restoreControl(view, key) {
  if (!view) return
  const target = findControl(main, key) ?? view.screen?.back ?? view.refreshButton
  target.focus({ preventScroll: true })
}

async function refresh({ automatic = false, opener } = {}) {
  const view = devicesView
  if (!view || (automatic && view.refreshing)) return
  view.refreshing = true
  const sequence = ++refreshSequence
  const current = () => view === devicesView && sequence === refreshSequence
  const active = document.activeElement
  try {
    const overview = await read('/api/devices', current)
    if (!current()) return
    if (!dialog.open && (document.activeElement === view.retry ||
        (opener === view.retry && document.activeElement === active))) (view.screen?.back ?? view.refreshButton).focus()
    view.recovery.hidden = true
    updateDevices(view, overview)
  } catch (error) {
    if (!current()) return
    if (error.message === 'access-denied') await accessLost()
    else {
      view.loading.hidden = true
      view.error.textContent = 'Couldn’t refresh Devices.' + (error.reason ? ' ' + error.reason : '')
      view.recovery.hidden = false
    }
  } finally {
    if (current()) view.refreshing = false
  }
}

async function load(message) {
  const generation = ++screenGeneration
  following = blocked = false
  const inviteSecret = location.pathname === '/join' ? location.hash.slice(1) : ''
  clearTimeout(poll)
  recheckSignIn = null
  clearReviewReady(photosView)
  photosView?.uploads.stop()
  photosView?.reviewPanel?.stop()
  photosView?.selection.remove()
  tvView?.stop()
  gamesView?.stop()
  albumsView?.stop()
  devicesView = photosView = tvView = gamesView = albumsView = null
  setInviteLink(null)
  nav.hidden = true
  footer.replaceChildren()
  if (dialog.open) {
    dialog.close()
    notifyDialogChange()
  }
  main.setAttribute('aria-busy', 'true')
  try {
    if (location.pathname === '/across' && !await away.arrive(() => generation === screenGeneration)) return
    const session = await read('/api/session', () => generation === screenGeneration)
    if (generation !== screenGeneration) return
    viewer = session
    away.signedIn()
    if (viewer.state === 'active') {
      clearDrafts(viewer)
      if (location.pathname === '/join') {
        history.replaceState(null, '', '/')
        message ??= viewer.role === 'owner' ? 'This device is already an owner.'
          : 'This device is already a member. An owner can change that under Devices.'
      } else if (location.pathname === '/devices' && viewer.role !== 'owner') history.replaceState(null, '', '/')
      renderNav()
      if (location.pathname === '/devices') {
        mountDevices()
        void refresh()
        poll = setInterval(() => {
          if (document.visibilityState === 'visible') void refresh({ automatic: true })
        }, 3000)
      } else if (location.pathname === '/albums') {
        if (!can(viewer, 'photos')) showBlocked('Albums', 'photos')
        else {
          albumsView = albumsScreen({
            main, node, box, panel, button, api, notify, enterScreen, readDraft, saveDraft,
            viewer, openModal, closeModal, setDialogBusy,
            formatAlbumNames: formatAlbumNameList,
            confirmEmptyTv: confirmEmptyTvAction,
            onAccessLost: accessLost
          })
        }
      } else if (location.pathname === '/tv') {
        if (!can(viewer, 'tv-apps')) showBlocked('TV', 'tv')
        else {
          tvView = tvScreen({
            main, node, box, panel, button, api, sendOnce, notify, enterScreen, readDraft, saveDraft,
            viewer, openModal, closeModal, setDialogBusy, untilBack,
            onAccessLost: accessLost
          })
        }
      } else if (location.pathname === '/games') {
        if (!can(viewer, 'games')) showBlocked('Games', 'games')
        else {
          gamesView = gamesScreen({
            main, node, box, panel, button, api, notify, enterScreen,
            viewer, openModal, closeModal, setDialogBusy,
            onAccessLost: accessLost
          })
        }
      } else photos()
      following = true
      if (message) notify(message)
      return
    }
    clearDrafts()
    setInviteLink(null)
    notify('') // It was about what this device could do until now.
    if (viewer.state === 'waiting') {
      if (inviteSecret) clearInvite()
      waiting(viewer, generation)
    } else if (inviteSecret) joinForm(inviteSecret, generation)
    else if (history.state?.inviteError) terminal(history.state.inviteError)
    else if (viewer.state === 'signed-out') signedOut(generation)
    else terminal(viewer.state)
    if (message) notify(message)
  } catch (error) {
    if (generation !== screenGeneration) return
    const words = problem[error.message] ?? problem['try-again']
    showEntry('Couldn’t load Hafa TV', node('p', error.reason ? words + ' This page keeps trying.' : words),
      button('Try again', () => void load(), 'primary'))
    if (error.reason) loadWhenBack(generation)
  }
}

// The connection usually comes back by itself, and then so does the page.
function loadWhenBack(generation) {
  let checking = false
  async function check() {
    if (checking) return
    checking = true
    const back = await api('/api/session').then(() => true, () => false)
    checking = false
    if (generation === screenGeneration && back) void load()
  }
  recheckSignIn = () => void check()
  poll = setInterval(() => {
    if (document.visibilityState === 'visible') void check()
  }, 3000)
}

window.addEventListener('hashchange', () => {
  if (location.pathname === '/join') void load()
  else if (devicesView) renderPerson(devicesView)
  else if (albumsView) albumsView.onHashChange()
  else if (tvView) tvView.onHashChange?.()
  else if (gamesView) gamesView.onHashChange?.()
  else if (photosView) {
    if (!photoFragment()) resetPhotoGrid(photosView)
    renderPhotos(photosView, true)
  }
})
window.addEventListener('visibilitychange', () => {
  photosView?.reviewPanel?.onVisibilityChange()
  if (document.visibilityState === 'visible') recheckSignIn?.()
  if (photosView && document.visibilityState === 'visible') {
    void refreshPhotos(photosView)
    void photosView.uploads.resume()
  }
  if (tvView && document.visibilityState === 'visible') {
    void tvView.refresh()
  }
  if (gamesView && document.visibilityState === 'visible') {
    void gamesView.refresh()
  }
  if (albumsView && document.visibilityState === 'visible') {
    void albumsView.refresh()
  }
  if (devicesView && document.visibilityState === 'visible') void refresh({ automatic: true })
})
window.addEventListener('online', () => {
  recheckSignIn?.()
  if (devicesView) void refresh({ automatic: true })
  if (photosView) {
    void refreshPhotos(photosView)
    void photosView.uploads.resume()
    photosView.reviewPanel?.onOnline()
  }
  if (tvView) void tvView.refresh()
  if (gamesView) void gamesView.refresh()
  if (albumsView) void albumsView.refresh()
})
window.addEventListener('pagehide', () => {
  if (devicesView) {
    devicesView.share.replaceChildren()
    main.replaceChildren()
  }
  setInviteLink(null)
  if (photosView) {
    savePhotoPosition(photosView)
    clearReviewReady(photosView)
    photosView.uploads.stop()
    photosView.reviewPanel?.stop()
    photosView.selection.remove()
    main.replaceChildren()
  }
  if (tvView) {
    tvView.stop()
    main.replaceChildren()
  }
  if (gamesView) {
    gamesView.stop()
    main.replaceChildren()
  }
  if (albumsView) {
    albumsView.stop()
    main.replaceChildren()
  }
  ++screenGeneration
  following = false
  clearTimeout(poll)
  recheckSignIn = null
  devicesView = photosView = tvView = gamesView = albumsView = null
  main.hidden = true
  nav.hidden = true
  if (dialog.open) {
    dialog.close()
    notifyDialogChange()
  }
})
window.addEventListener('pageshow', event => {
  main.hidden = false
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
    lastTap = { time, recent: time, x: event.clientX, y: event.clientY, ...pressed }
  }
}, true)
document.addEventListener('pointerup', event => {
  if (event.isPrimary === false) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  const control = findControlAt(event)
  if (control && isDisabledControl(control)) {
    const time = eventTime(event)
    const current = controlSnapshot(control)
    lastTap = { time, recent: time, x: event.clientX, y: event.clientY, ...current }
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
    lastTap = { time, recent: time, x: event.clientX, y: event.clientY, ...current }
    return
  }
  if (down && !sameControl(down, current)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  const near = Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 40
  // Two keys of the remote are never swapped under a finger, so quick taps on both count.
  const steady = control.dataset?.steady !== undefined && lastTap.control?.dataset?.steady !== undefined
  const repeatBlocked = (!sameControl(current, lastTap) && !steady) || control.dataset?.singleTap !== undefined
  if (near && repeatBlocked && (time - lastTap.time < 700 || time - lastTap.recent < 400)) {
    lastTap.recent = time
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  lastTap = { time, recent: time, x: event.clientX, y: event.clientY, ...current }
}, true)
document.addEventListener('keydown', event => {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ') && event.target?.closest?.('button')) {
    event.preventDefault()
  }
}, true)
document.querySelector('#reload').addEventListener('click', () => location.reload())
focusHeading(main.querySelector('h1'))
void load()
