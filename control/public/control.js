import { albumsScreen } from './albums.js'
import { reviewScreen } from './review.js'
import { tvScreen } from './tv-page.js'
import { uploadPanel } from './upload-page.js'

const main = document.querySelector('main')
const nav = document.querySelector('nav')
const dialog = document.querySelector('dialog')
const notice = document.querySelector('#notice')
const draftPrefix = 'hafa-control:'
if (location.pathname === '/') history.scrollRestoration = 'manual'
let viewer
let poll
let toast
let inviteLink
let screenGeneration = 0
let refreshSequence = 0
let devicesView
let photosView
let tvView
let albumsView
let discardDialogDraft
let dialogOpener

const problem = {
  'invalid-name': 'Enter a device name with up to 64 characters.',
  'invalid-invite': 'This invite link doesn’t work. Ask for a new link.',
  expired: 'This invite expired. Ask for a new link.',
  used: 'Someone already used this invite. Ask for a new link for this device.',
  cancelled: 'This invite was cancelled. Ask for a new link.',
  declined: 'This request was declined. Ask for a new invite if you still need access.',
  removed: 'This device’s access ended. Ask an owner for a new invite.',
  'last-owner': 'Add another owner before removing this device.',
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
  'try-again': 'Couldn’t connect to Hafa TV. Try again.'
}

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
  line.textContent = error ? (problem[error.message] ?? problem['try-again']) : ''
}

function notify(message, announceOnly = false) {
  clearTimeout(toast)
  notice.classList.toggle('sr-only', announceOnly)
  notice.textContent = message
  toast = setTimeout(() => { notice.textContent = '' }, 4000)
}

async function api(path, data) {
  const options = { signal: AbortSignal.timeout(10_000) }
  if (data !== undefined) {
    options.method = 'POST'
    options.headers = { 'Content-Type': 'application/json' }
    options.body = JSON.stringify(data)
  }
  const reply = await fetch(path, options)
  if (reply.status === 204) return {}
  const value = await reply.json()
  if (!reply.ok) throw Object.assign(Error(value.error), { status: reply.status, current: value.current })
  return value
}

async function run(control, errorLine, action) {
  if (control.disabled) return
  control.disabled = true
  setStatus(errorLine)
  try { await action() } catch (error) {
    if (error.message === 'access-denied' && errorLine.isConnected) await load()
    else setStatus(errorLine, error)
  } finally {
    control.disabled = false
  }
}

function submit(form, text, errorLine, action) {
  const control = node('button', text, 'primary')
  control.type = 'submit'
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

function clearOwnerDrafts(owner = null) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(draftPrefix + 'owner:') && (!owner || !key.startsWith(draftPrefix + 'owner:' + owner + ':'))) {
        sessionStorage.removeItem(key)
      }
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

function signedOut() {
  showEntry('Ask to join Hafa TV', node('p', 'Open an invite link from a Hafa TV owner to ask for access on this device. After you join, save this page as a browser bookmark.'))
}

function clearInvite(error) {
  history.replaceState(error ? { inviteError: error } : null, '', '/join')
}

function joinForm(secret, generation) {
  const form = node('form')
  const draft = 'join:name'
  const { wrapper, input } = inputWithDraft('Name this device', draft)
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
  showEntry('Join Hafa TV', node('p', 'Ask for access on this phone or computer.'), form)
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
  const owner = viewer.role === 'owner'
  nav.hidden = false
  for (const anchor of nav.querySelectorAll('a')) {
    anchor.hidden = (anchor.pathname === '/devices' || anchor.pathname === '/albums') && !owner
    if (anchor.pathname === location.pathname) anchor.setAttribute('aria-current', 'page')
    else anchor.removeAttribute('aria-current')
  }
}

function showAlbumsMemberOnly() {
  const back = node('a', 'Back to Photos', 'text-link')
  back.href = '/'
  showEntry('Albums',
    node('p', 'Only owners can manage albums and choose what plays on the TV.'),
    node('p', '').append ? (() => { const p = node('p'); p.append(back); return p })() : back)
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

function allPhotos(data) {
  if (!data) return []
  return [...(data.shown ?? []), ...(data.hidden ?? []), ...(data.waiting ?? []), ...(data.skipped ?? [])]
}

function confirmEmptyTvAction(opener, { stale = false, onConfirm, onCancel }) {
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
    closeModal(content)
    onCancel?.()
  })
  const proceed = button('Do it anyway', async () => {
    if (proceed.disabled) return
    proceed.disabled = true
    err.hidden = true
    try {
      await onConfirm(content)
    } catch (error) {
      if (error.message === 'access-denied') {
        closeModal(content)
        await reloadPhotoAccess()
        return
      }
      err.textContent = problem[error.message] ?? 'Couldn’t save this change. Try again.'
      err.hidden = false
    } finally {
      proceed.disabled = false
    }
  }, 'danger')
  actions.append(cancel, proceed)
  openModal(opener, content, { focus: () => cancel.focus(), discard: () => onCancel?.() })
}

async function togglePhotoAlbum(view, photo, album, opener) {
  if (view !== photosView || viewer.role !== 'owner') return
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
    if (view !== photosView || viewer.role !== 'owner') return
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

  function askEmpty(current, stale = false) {
    confirmEmptyTvAction(opener, {
      stale,
      async onConfirm(content) {
        try {
          await sendToggle(true, current.choice.version)
          closeModal(content)
        } catch (error) {
          if (view !== photosView) return
          if (error.status === 409 && error.current &&
              (error.message === 'choice-changed' || error.message === 'nothing-to-show')) {
            if (view.data) {
              view.data.choice = error.current.choice
              view.data.albums = error.current.albums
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
    if (view !== photosView || viewer.role !== 'owner') return
    if (error.message === 'access-denied') {
      await reloadPhotoAccess()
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
  if (view !== photosView || viewer.role !== 'owner' || !view.data) return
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

  function syncButtons() {
    for (const { album, control } of buttons) {
      const on = selected.has(album.id)
      control.setAttribute('aria-pressed', String(on))
      control.setAttribute('aria-label', album.name + (on ? ', selected' : ''))
    }
    const changed = albums.some(a => selected.has(a.id) !== initial.has(a.id))
    saveBtn.disabled = !changed
  }

  for (const album of albums) {
    const control = button('', () => {
      if (selected.has(album.id)) selected.delete(album.id)
      else selected.add(album.id)
      err.hidden = true
      syncButtons()
    }, 'album-tick')
    const mark = node('span', '', 'album-check')
    mark.setAttribute('aria-hidden', 'true')
    const name = node('span', album.name, 'album-tick-name')
    control.append(mark, name)
    buttons.push({ album, control })
    list.append(control)
  }

  const cancelBtn = button('Cancel', () => closeModal(content))
  const saveBtn = button('Save', () => void saveChanges(), 'primary')
  const actions = node('div', '', 'actions')
  actions.append(cancelBtn, saveBtn)
  const content = box(title, list, err, actions)
  syncButtons()

  async function saveChanges() {
    if (saveBtn.disabled) return
    const toAdd = albums.filter(a => selected.has(a.id) && !initial.has(a.id))
    const toRemove = albums.filter(a => !selected.has(a.id) && initial.has(a.id))
    const steps = [
      ...toAdd.map(album => ({ album, removing: false })),
      ...toRemove.map(album => ({ album, removing: true }))
    ]
    if (!steps.length) return
    saveBtn.disabled = true
    err.hidden = true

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
        } catch (error) {
          if (view !== photosView) return
          if (error.message === 'access-denied') {
            closeModal(content)
            await reloadPhotoAccess()
            return
          }
          if (error.status === 409 && error.current && error.message === 'nothing-to-show') {
            view.data.choice = error.current.choice
            view.data.albums = error.current.albums
            askEmptyStep(i, error.current, false)
            return
          }
          err.textContent = error.message === 'photo-checking'
            ? 'Still updating the TV from an earlier change. Try again in a moment.'
            : 'Couldn’t save album changes. Try again.'
          err.hidden = false
          saveBtn.disabled = false
          return
        }
      }
      closeModal(content)
      notify('Albums updated.')
      await refreshPhotos(view, 'change')
      void view.reviewPanel?.refresh('change')
    }

    function askEmptyStep(stepIndex, current, stale = false) {
      const step = steps[stepIndex]
      confirmEmptyTvAction(opener ?? view.refreshButton, {
        stale,
        async onConfirm(emptyContent) {
          try {
            const result = await api('/api/albums/' + step.album.id + '/photos', {
              add: [], remove: [livePhoto.id], allowEmpty: true, choiceVersion: current.choice.version
            })
            if (view !== photosView) return
            view.data.choice = result.choice
            view.data.albums = result.albums
            initial.delete(step.album.id)
            closeModal(emptyContent)
            await runSteps(stepIndex + 1)
          } catch (error) {
            if (view !== photosView) return
            if (error.status === 409 && error.current &&
                (error.message === 'choice-changed' || error.message === 'nothing-to-show')) {
              view.data.choice = error.current.choice
              view.data.albums = error.current.albums
              askEmptyStep(stepIndex, error.current, true)
              return
            }
            throw error
          }
        },
        onCancel() {
          if (view === photosView) void refreshPhotos(view, 'change')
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
  const collection = box(count, grid)
  const full = node('section', '', 'photo-full stack')
  const key = 'photos:' + viewer.id + ':'
  const filter = readDraft(key + 'filter')
  const view = {
    heading, refreshButton, loading, recovery, feedback, tabs, grid, count, collection, full, key,
    filter: viewer.role === 'owner' && ['unassigned', 'hidden', 'immich', 'waiting', 'skipped'].includes(filter) ? filter : 'shown',
    position: Number(readDraft(key + 'scroll')) || 0, sequence: 0, epoch: 0,
    tiles: new Map(), changes: new Map(), pending: new Map(), albumPending: new Set(),
    review: { id: null, ready: false, timer: null, image: null },
    waitingShown: null, ownWaitingAction: null,
    reviewPanel: null
  }
  view.uploads = uploadPanel({
    node, button, panel, api, readDraft, saveDraft, key: key + 'uploads',
    refresh: () => refreshPhotos(view), role: () => viewer.role,
    albumContext(uploadedPhoto) {
      if (viewer.role !== 'owner' || view.data?.choice?.mode !== 'albums') return null
      const live = findPhoto(view, uploadedPhoto.id)
      const notPlaying = live ? live.plays === false : true
      return { notPlaying, showing: showingAlbumsText(view.data) }
    },
    addToAlbum: (uploadedPhoto, opener) => openAddToAlbum(view, uploadedPhoto, opener),
    openPhoto: async photo => {
      await refreshPhotos(view, 'manual')
      const current = findPhoto(view, photo.id)
      if (view === photosView && current) showPhoto(view, current)
      else photoMessage(view, 'This photo is no longer available.')
    }
  })
  if (viewer.role === 'owner') {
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
    collection.append(view.reviewPanel.skippedWrapper)
  }
  photosView = view
  collection.hidden = full.hidden = true
  const header = node('div', '', 'heading')
  const actions = node('div', '', 'actions')
  actions.append(refreshButton, view.uploads.add)
  header.append(heading, actions)
  if (view.reviewPanel) {
    main.replaceChildren(header, view.uploads.wrapper, tabs, loading, recovery, view.reviewPanel.wrapper, collection, full, feedback)
  } else {
    main.replaceChildren(header, view.uploads.wrapper, tabs, loading, recovery, collection, full, feedback)
  }
  enterScreen(heading)
  void refreshPhotos(view)
  poll = setInterval(() => {
    if (document.visibilityState === 'visible') void refreshPhotos(view)
  }, 3000)
}

function renderPhotoMessage(view) {
  const action = view.message?.action
  const text = view.message?.text ?? (view.offline ? 'Can’t reach Hafa TV. Trying again…' : '')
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
    if (view === photosView && view.message === message) photoMessage(view, '')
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
  view.empty = null
  delete view.full.dataset.actions
  photoMessage(view, '')
}

function filterPhotos(view, filter) {
  if (filter === view.filter) return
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
      const notPlaying = photo.state === 'shown' && photo.plays === false
      control.setAttribute('aria-label', 'Open ' + description +
        (photo.onTV ? ', on TV now' : notPlaying ? ', isn’t playing' : ''))
      control.append(image)
      if (photo.onTV) control.append(node('span', 'On TV now', 'photo-live'))
      else if (notPlaying) control.append(node('span', 'Isn’t playing', 'photo-out'))
      else if (photo.state === 'shown' && !photo.inRotation) control.append(node('span', 'Outside rotation', 'photo-out'))
    }
    image.addEventListener('error', () => {
      if (frame.firstChild !== control) return
      const retry = button('Retry image', () => request(document.activeElement === retry), 'photo-retry')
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
    image.src = '/api/photos/' + photo.id + (thumbnail ? '/thumb' : '/full')
  }

  request()
  return frame
}

function findPhoto(view, id) {
  return allPhotos(view.data).find(photo => photo.id === id)
}

function updatePhoto(view, result) {
  const current = findPhoto(view, result.id)
  if (!current || result.version < current.version) return
  if (current.state === result.state) {
    Object.assign(current, result)
    if (!result.sentAgain) delete current.sentAgain
    return
  }
  const from = view.data[current.state]
  from.splice(from.indexOf(current), 1)
  if (view.data[result.state]) {
    const to = view.data[result.state]
    const updated = { ...current, ...result, inRotation: result.state === 'shown' && !current.fileMissing, onTV: false }
    if (!result.sentAgain) delete updated.sentAgain
    to.unshift(updated)
    const direction = ['waiting', 'skipped'].includes(result.state) ? 1 : -1
    to.sort((a, b) => direction * (a.added - b.added || a.id.localeCompare(b.id)))
  }
}

const photoDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', timeZone: 'Pacific/Guam'
})

function describePhoto(photo, number) {
  return 'photo ' + number + ', added ' + photoDate.format(photo.added ?? 0)
}

function photoActions(view, photo, description, full) {
  const actions = node('div', '', 'actions photo-actions')
  if (viewer.role !== 'owner') return actions
  const pending = view.pending.get(photo.id)
  if (photo.state === 'waiting' || photo.state === 'skipped') {
    const decisions = photo.state === 'waiting' ? [['show', 'Show'], ['skip', 'Skip']] : [['reconsider', 'Move to Waiting']]
    for (const [action, label] of decisions) {
      const control = rowButton('review:' + action, label, () => void changePhoto(view, photo, action),
        action === 'show' ? 'primary' : undefined)
      control.setAttribute('aria-label', label + ' ' + description)
      control.disabled = !!pending || (action === 'show' && !canShowWaiting(view, photo))
      actions.append(control)
    }
    return actions
  }
  const expectedState = view.filter === 'unassigned' ? 'shown' : view.filter
  const moved = photo.state !== expectedState
  const undo = view.changes.has(photo.id)
  const action = photo.state === 'hidden' ? 'restore' : 'hide'
  if (pending && pending !== 'delete') {
    const busy = rowButton('change:' + photo.id, pending === 'hide' ? 'Hiding…' : 'Restoring…',
      () => photoMessage(view, 'This change is still in progress.'))
    busy.setAttribute('aria-disabled', 'true')
    busy.setAttribute('aria-label', busy.textContent + ' ' + description)
    actions.append(busy)
  } else if (moved || undo) {
    if (moved) {
      const state = node('span', photo.state === 'hidden' ? 'Hidden' : 'Shown')
      state.setAttribute('role', 'status')
      actions.append(state)
    }
    if (undo) {
      const control = rowButton('change:' + photo.id, 'Undo', () => void changePhoto(view, photo, action, { undo: true }))
      control.setAttribute('aria-label', 'Undo ' + (action === 'restore' ? 'hide' : 'restore') + ' for ' + description)
      actions.append(control)
    }
  } else if (!photo.fileMissing) {
    const label = action === 'hide' ? 'Hide' : 'Restore'
    const control = rowButton('change:' + photo.id, label, () => void changePhoto(view, photo, action))
    control.setAttribute('aria-label', label + ' ' + description)
    actions.append(control)
  }
  if (full) {
    const remove = rowButton('delete:' + photo.id, 'Delete…', opener => confirmPhotoDelete(view, photo, opener), 'danger')
    remove.setAttribute('aria-label', 'Delete ' + description)
    actions.append(remove)
  }
  return actions
}

function confirmPhotoDelete(view, photo, opener) {
  if (view.pending.has(photo.id)) {
    photoMessage(view, 'This change is still in progress.')
    return
  }
  const heading = node('h2', 'Delete photo?')
  heading.id = 'dialog-title'
  const cancel = button('Cancel', dismissDialog)
  const actions = node('div', '', 'actions')
  const content = box(heading, node('p', 'This permanently removes the photo from Hafa TV.'), actions)
  const confirm = button('Delete photo', () => void changePhoto(view, photo, 'delete', { content, confirm }), 'danger')
  actions.append(cancel, confirm)
  dialogOpener = opener
  discardDialogDraft = undefined
  dialog.replaceChildren(content)
  dialog.showModal()
  cancel.focus()
}

async function changePhoto(view, photo, action, { undo = false, content, confirm } = {}) {
  if (view !== photosView || viewer.role !== 'owner') return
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
  try {
    result = await api('/api/photos/' + photo.id + '/' + action, { version: photo.version })
    if (view !== photosView || viewer.role !== 'owner') return
    closeOrigin()
    if (photo.state === 'waiting') view.ownWaitingAction = photo.id
    updatePhoto(view, result)
    view.changes.delete(photo.id)
    if (!undo && ['hide', 'restore'].includes(action) && view.epoch === epoch &&
        findPhoto(view, photo.id)?.version === result.version) {
      view.changes.set(photo.id, result.version)
    }
  } catch (error) {
    if (view !== photosView || viewer.role !== 'owner') return
    closeOrigin()
    if (error.message === 'access-denied') {
      await reloadPhotoAccess()
      return
    }
    if (error.status === 409 && error.current) {
      if (photo.state === 'waiting') view.ownWaitingAction = photo.id
      updatePhoto(view, error.current)
      view.changes.delete(photo.id)
      const current = findPhoto(view, photo.id)
      if (current) {
        const version = current.version
        photoMessage(view, action === 'hide' && current.state === 'hidden' ? 'This photo is already hidden.' : 'This photo has changed.',
          () => findPhoto(view, photo.id)?.version === version)
      }
    } else if (error.status === 429) photoMessage(view, 'Wait a moment and try again.')
    else if (error.message === 'not-found') {
      if (photo.state === 'waiting') view.ownWaitingAction = photo.id
      updatePhoto(view, { id: photo.id, state: 'deleted' })
      photoMessage(view, 'This photo is no longer available.')
    } else if (error.message === 'photo-change-failed') {
      photoMessage(view, { hide: 'Couldn’t hide it. Try again.', restore: 'Couldn’t restore it. Try again.',
        delete: 'Couldn’t delete it. Try again.' }[action] ?? 'Couldn’t update this photo. Try again.')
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
  const updated = data && findPhoto(view, photo.id)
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
  const key = JSON.stringify([photo.id, photo.state, photo.version, photo.fileMissing, viewer.role, view.pending.get(photo.id),
    view.changes.has(photo.id), view.filter, description, canShowWaiting(view, photo)])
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

function renderPhotoFullAlbums(view, photo) {
  if (!view.fullAlbums) return
  if (viewer.role !== 'owner' || !Array.isArray(view.data?.albums) ||
      (photo.state !== 'shown' && photo.state !== 'hidden')) {
    view.fullAlbums.hidden = true
    view.fullAlbums.replaceChildren()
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
  const activeControl = view.fullAlbums.contains(document.activeElement) ? document.activeElement.dataset.control : null
  const heading = node('h2', 'Albums')
  if (!albums.length) {
    const link = node('a', 'Manage albums', 'text-link')
    link.href = '/albums'
    const line = node('p', 'Not in any album. ', 'details')
    line.append(link)
    view.fullAlbums.replaceChildren(heading, line)
    return
  }
  const memberSet = new Set(memberIds)
  const list = node('div', '', 'album-tick-list')
  list.setAttribute('role', 'group')
  list.setAttribute('aria-label', 'Albums for this photo')
  for (const album of albums) {
    const on = memberSet.has(album.id)
    const busy = view.albumPending.has(photo.id + ':' + album.id)
    const control = button('', event => void togglePhotoAlbum(view, photo, album, event.currentTarget), 'album-tick')
    control.dataset.control = 'photo-album:' + album.id
    control.disabled = busy
    control.setAttribute('aria-pressed', String(on))
    control.setAttribute('aria-label', album.name + (on ? ', in album' : ', not in album'))
    const mark = node('span', '', 'album-check')
    mark.setAttribute('aria-hidden', 'true')
    const name = node('span', album.name, 'album-tick-name')
    control.append(mark, name)
    list.append(control)
  }
  view.fullAlbums.replaceChildren(heading, list)
  if (activeControl && !dialog.open) {
    const target = Array.from(view.fullAlbums.querySelectorAll('[data-control]')).find(el => el.dataset.control === activeControl)
    target?.focus({ preventScroll: true })
  }
}

function renderPhotos(view, navigate = false) {
  if (!view.data) return
  const selected = photoFragment()
  const { shown, hidden, waiting, skipped } = view.data
  const unassigned = shown.filter(item => Array.isArray(item.albums) && item.albums.length === 0)
  const photos = view.filter === 'unassigned' ? unassigned : (view.data[view.filter] ?? shown)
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
    for (const [key, label] of tabs) {
      const tab = button(label, () => filterPhotos(view, key))
      tab.dataset.filter = key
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
      view.fullAlbums = node('section', '', 'panel stack photo-full-albums')
      view.full.replaceChildren(bar, view.fullImage, view.fullStatus, view.fullAlbums)
      if (navigate || view.position !== null) {
        window.scrollTo(0, 0)
        view.back.focus()
        view.position = null
      }
    }
    const fullImageKey = photo.id + ':' + String(!!photo.fileMissing) + ':' + (photo.state === 'waiting')
    if (view.fullImage.dataset.missing !== fullImageKey) {
      view.fullImage.dataset.missing = fullImageKey
      const watch = photo.state === 'waiting' ? img => watchReviewImage(view, photo, img) : undefined
      view.fullImage.replaceChildren(imageFor(photo, false, description, undefined, watch))
    }
    const stateText = photo.state === 'waiting' ? 'Waiting for review' : photo.state === 'skipped' ? 'Skipped' :
      photo.state === 'hidden' ? 'Hidden' : photo.fileMissing ? '' : photo.onTV ? 'On TV now' :
      photo.plays === false ? 'Isn’t playing' :
      photo.inRotation ? 'In today’s rotation' : 'Outside today’s rotation'
    view.fullStatus.textContent = photo.sentAgain ? (stateText ? stateText + ' · Sent again' : 'Sent again') : stateText
    renderPhotoActions(view, view.fullActions, photo, description, true)
    renderPhotoFullAlbums(view, photo)
  } else {
    view.full.replaceChildren()
    view.fullAlbums = null
    delete view.full.dataset.photo
  }

  const rotation = shown.filter(item => item.inRotation).length
  const count = photos.length === 1 ? '1 photo' : photos.length + ' photos'
  if (view.filter === 'unassigned') {
    view.count.textContent = !photos.length ? '' : count + ' not in an album'
  } else if (view.filter !== 'shown') {
    view.count.textContent = !photos.length ? '' : count + ' ' + view.filter
  } else if (viewer.role === 'owner' && view.data.choice?.mode === 'albums') {
    const playing = shown.filter(item => item.plays).length
    if (playing === 0) {
      const link = node('a', 'Choose albums', 'text-link')
      link.href = '/albums'
      const prefix = shown.length ? count + '. ' : ''
      view.count.replaceChildren(node('span', prefix + 'No photos are playing. '), link)
    } else {
      const showing = showingAlbumsText(view.data)
      const playingCount = playing === 1 ? '1 photo' : playing + ' photos'
      const rotText = rotation === playing ? ', all in rotation' : ', ' + rotation + ' in today’s rotation'
      view.count.textContent = count + '. The TV is showing ' + showing + ': ' + playingCount + rotText
    }
  } else {
    view.count.textContent = !photos.length ? ''
      : count + (rotation === shown.length ? ', all in rotation' : ', ' + rotation + ' in today’s rotation')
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
    entry.classList.toggle('photo-owned', viewer.role === 'owner')
    const media = node('div')
    const controls = node('div')
    entry.append(media, controls)
    view.tiles.set(item.id, { entry, media, controls, number: view.tiles.size + 1 })
    view.grid.append(entry)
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
    entry.classList.toggle('photo-owned', viewer.role === 'owner')
    entry.classList.toggle('photo-moved', item.state !== expectedState)
    const description = describePhoto(item, number)
    const signature = JSON.stringify([item.state, item.onTV, item.plays, item.inRotation, item.fileMissing, reviewing])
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
      waiting: 'No photos are waiting to be reviewed.', skipped: 'No skipped photos.'
    }[view.filter]
    view.empty = panel(node('p', text))
    view.grid.append(view.empty)
  } else if ((view.tiles.size || hideEmptyForImmichSkipped) && view.empty) {
    view.empty.remove()
    view.empty = null
  }

  if (!photo && (returning || navigate || view.position !== null)) {
    window.scrollTo(0, view.position ?? (Number(readDraft(view.key + 'scroll')) || 0))
    view.position = null
    if ((returning || navigate) && !dialog.open) view.heading.focus({ preventScroll: true })
  }
}

function reloadPhotoAccess() {
  main.replaceChildren(node('p', 'Checking access…'))
  if (dialog.open) dialog.close()
  return load()
}

async function refreshPhotos(view, mode = 'background') {
  if (view !== photosView || (mode === 'background' && view.refreshing)) return
  const sequence = ++view.sequence
  const current = () => view === photosView && view.sequence === sequence
  view.refreshing = true
  try {
    const data = await api('/api/photos')
    if (!current()) return
    if (!data.hidden && viewer.role === 'owner') {
      viewer.role = 'member'
      if (view.reviewPanel) {
        view.reviewPanel.stop()
        view.reviewPanel.wrapper.remove()
        view.reviewPanel.skippedWrapper.remove()
        view.reviewPanel = null
      }
      view.uploads.render()
      renderNav()
      clearOwnerDrafts()
      view.filter = 'shown'
      saveDraft(view.key + 'filter', null)
      view.tabs.replaceChildren()
      if (dialog.open) dialog.close()
      view.epoch++
      view.changes.clear()
      photoMessage(view, '')
    } else if (mode === 'manual') resetPhotoGrid(view)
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
    view.uploads.render()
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
      const line = node('p', 'Couldn’t load photos.', 'inline-error')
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

const roleName = role => role === 'owner' ? 'Owner' : 'Member'
const ownerDraft = item => 'owner:' + viewer.id + ':' + item

function inviteForm() {
  const form = node('form')
  const label = node('label', '', 'access-field')
  const labelText = node('span', 'Access')
  labelText.id = 'invite-access-label'
  const select = node('select')
  select.setAttribute('aria-labelledby', labelText.id)
  for (const role of ['member', 'owner']) {
    const option = node('option', roleName(role))
    option.value = role
    select.append(option)
  }
  const draft = ownerDraft('invite-role')
  select.value = readDraft(draft) === 'owner' ? 'owner' : 'member'
  select.addEventListener('change', () => saveDraft(draft, select.value))
  label.append(labelText, select)
  const explanation = node('p', '', 'details')
  function explain() {
    explanation.textContent = select.value === 'owner'
      ? 'Owners can invite, approve, and remove devices.'
      : 'Members can use Hafa TV without managing devices.'
  }
  select.addEventListener('change', explain)
  explain()
  form.append(label, explanation)
  const error = status()
  submit(form, 'Create invite link', error, async () => {
    const generation = screenGeneration
    const invitation = await api('/api/invites', { role: select.value })
    if (generation !== screenGeneration) return
    inviteLink = { id: invitation.id, url: location.origin + '/join#' + invitation.secret }
    devicesView.share.replaceChildren(sharePanel())
    if (!dialog.open && (document.activeElement === document.body || form.contains(document.activeElement))) {
      devicesView.share.querySelector('input').focus()
    }
    notify('Invite link created.')
    await refresh()
  })
  return form
}

function sharePanel() {
  const label = node('label', 'Invite link')
  const input = node('input')
  input.readOnly = true
  input.value = inviteLink.url
  label.append(input)
  const actions = node('div', '', 'actions')
  const link = inviteLink.url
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
  if (navigator.share) actions.append(button('Share link', async () => {
    try {
      await navigator.share({ title: 'Join Hafa TV', url: link })
    } catch (error) {
      if (error.name !== 'AbortError') notify('Sharing is unavailable. Copy the link instead.')
    }
  }))
  const result = box(label, actions)
  result.classList.add('invite-link')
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
  if (explicit) focusHeading(heading)
  else if (field) field.input.focus()
  else back.focus()
}

function openModal(opener, content, { focus, discard } = {}) {
  dialogOpener = opener
  discardDialogDraft = discard
  dialog.replaceChildren(content)
  if (!dialog.open) dialog.showModal()
  focus?.()
}

function closeModal(content) {
  if (dialog.open && (!content || dialog.firstChild === content)) closeDialog()
}

function closeDialog() {
  dialog.close()
  if (dialogOpener?.isConnected) dialogOpener.focus()
  else if (photosView) photosView.refreshButton.focus()
  else if (albumsView) main.querySelector('h1')?.focus()
  else restoreControl(devicesView, dialogOpener?.dataset?.control)
}

function dismissDialog() {
  discardDialogDraft?.()
  closeDialog()
}

dialog.addEventListener('cancel', event => {
  event.preventDefault()
  dismissDialog()
})

function editName(opener, device, approval) {
  const draft = ownerDraft((approval ? 'confirm:' : 'rename:') + device.id)
  const field = inputWithDraft('Device name', draft, device.name)
  const description = approval
    ? box(node('p', 'Check that they see this same code on their device.'), node('output', device.code, 'code'))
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

function rowButton(key, label, action, className) {
  const control = button(label, event => action(event.currentTarget), className)
  control.dataset.control = key
  return control
}

const deviceSections = [
  ['waiting', 'Waiting for approval', 'No devices waiting for approval.', item =>
    row(item.name, roleName(item.role) + ' · Code ' + item.code,
      rowButton('review:' + item.id, 'Review code', opener => editName(opener, item, true), 'primary'))],
  ['devices', 'Approved devices', 'No approved devices.', (item, soleOwner) => {
    const onlyOwner = item.role === 'owner' && soleOwner
    const details = roleName(item.role) + (item.id === viewer.id ? ' · This device' : '')
    return row(item.name, details + (onlyOwner ? ' · Add another owner before removing this device.' : ''),
      rowButton('rename:' + item.id, 'Rename', opener => editName(opener, item, false)),
      ...(onlyOwner ? [] : [rowButton('remove:' + item.id, 'Remove', opener => removeDevice(opener, item), 'danger')]))
  }],
  ['invites', 'Open invites', 'No open invites.', item => {
    const expires = new Date(item.expires).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    const recovery = inviteLink?.id === item.id ? '' : '. This link can’t be shown again. If you lost it, cancel this invite and make a new one.'
    return row(roleName(item.role) + ' invite', 'Expires ' + expires + recovery,
      rowButton('cancel:' + item.id, 'Cancel invite', opener => {
        showDialog(opener, 'Cancel invite?', node('p', 'Anyone waiting on this link will need a new invite.'), 'Cancel invite', async () => {
          await api('/api/invites/cancel', { id: item.id })
          if (inviteLink?.id === item.id) {
            inviteLink = null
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
  const invite = panel(node('h2', 'Invite a device'), node('p', 'Each link works once and lasts 24 hours.'), inviteForm(), share)
  const sections = deviceSections.map(([, title]) => panel(node('h2', title), node('div')))
  const columns = node('div', '', 'controls')
  const [waiting, approved, openInvites] = sections
  columns.append(box(waiting, invite), box(approved, openInvites))
  const heading = node('h1', 'Devices')
  const refreshButton = button('Refresh', () => void refresh())
  const error = node('p', 'Couldn’t refresh Devices.', 'inline-error')
  error.role = 'status'
  const retry = button('Try again', event => void refresh({ opener: event.currentTarget }))
  const recovery = box(error, retry)
  recovery.hidden = true
  const loading = node('p', 'Loading devices…')
  loading.role = 'status'
  main.replaceChildren(box(heading, loading), recovery, columns)
  main.firstChild.classList.add('heading')
  main.firstChild.append(refreshButton)
  columns.hidden = true
  devicesView = { lists: sections.map(section => section.lastChild), columns, loading, recovery, retry, refreshButton, share }
  enterScreen(heading)
}

function updateDevices(view, overview) {
  if (inviteLink && !overview.invites.some(item => item.id === inviteLink.id)) {
    const returnFocus = view.share.contains(document.activeElement)
    inviteLink = null
    view.share.replaceChildren()
    if (returnFocus) view.refreshButton.focus()
  }
  const active = document.activeElement
  const soleOwner = overview.devices.filter(device => device.role === 'owner').length === 1
  for (const [index, [kind, , empty, render]] of deviceSections.entries()) {
    const list = view.lists[index]
    const items = overview[kind]
    const signature = JSON.stringify([items, kind === 'invites' ? inviteLink?.id : null])
    if (list.dataset.signature === signature) continue
    list.dataset.signature = signature
    list.parentElement.classList.toggle('empty-list', !items.length)
    list.parentElement.firstChild.hidden = !items.length
    list.replaceChildren(rows(items, empty, item => render(item, soleOwner)))
  }
  if (!dialog.open && active.dataset.control && !active.isConnected) restoreControl(view, active.dataset.control)
  view.loading.hidden = true
  view.columns.hidden = false
}

function restoreControl(view, key) {
  if (!view) return
  const replacement = Array.from(view.columns.querySelectorAll('[data-control]'))
    .find(control => control.dataset.control === key)
  const target = replacement ?? view.refreshButton
  target.focus()
}

async function refresh({ automatic = false, opener } = {}) {
  const view = devicesView
  if (!view || (automatic && view.refreshing)) return
  view.refreshing = true
  const sequence = ++refreshSequence
  const current = () => view === devicesView && sequence === refreshSequence
  const active = document.activeElement
  try {
    const overview = await api('/api/devices')
    if (!current()) return
    if (!dialog.open && (document.activeElement === view.retry ||
        (opener === view.retry && document.activeElement === active))) view.refreshButton.focus()
    view.recovery.hidden = true
    updateDevices(view, overview)
  } catch (error) {
    if (!current()) return
    if (error.message === 'access-denied') await load()
    else {
      view.loading.hidden = true
      view.recovery.hidden = false
    }
  } finally {
    if (current()) view.refreshing = false
  }
}

async function load(message) {
  const generation = ++screenGeneration
  const inviteSecret = location.pathname === '/join' ? location.hash.slice(1) : ''
  clearTimeout(poll)
  clearReviewReady(photosView)
  photosView?.uploads.stop()
  photosView?.reviewPanel?.stop()
  tvView?.stop()
  albumsView?.stop()
  devicesView = photosView = tvView = albumsView = null
  nav.hidden = true
  if (dialog.open) dialog.close()
  main.setAttribute('aria-busy', 'true')
  try {
    const session = await api('/api/session')
    if (generation !== screenGeneration) return
    viewer = session
    if (viewer.state === 'active') {
      clearOwnerDrafts(viewer.role === 'owner' ? viewer.id : null)
      if (location.pathname === '/join') {
        history.replaceState(null, '', '/')
        message ??= 'This device already has access.'
      } else if (location.pathname === '/devices' && viewer.role !== 'owner') history.replaceState(null, '', '/')
      renderNav()
      if (location.pathname === '/devices') {
        mountDevices()
        void refresh()
        poll = setInterval(() => {
          if (document.visibilityState === 'visible') void refresh({ automatic: true })
        }, 3000)
      } else if (location.pathname === '/albums') {
        if (viewer.role !== 'owner') {
          showAlbumsMemberOnly()
        } else {
          albumsView = albumsScreen({
            main, node, box, panel, button, api, notify, enterScreen, readDraft, saveDraft,
            viewer, openModal, closeModal,
            onRoleChange(role) {
              viewer.role = role
              albumsView?.stop()
              albumsView = null
              renderNav()
              clearOwnerDrafts(role === 'owner' ? viewer.id : null)
              if (dialog.open) dialog.close()
              if (role !== 'owner') showAlbumsMemberOnly()
            },
            onAccessLost: () => load()
          })
        }
      } else if (location.pathname === '/tv') {
        tvView = tvScreen({
          main, node, box, panel, button, api, notify, enterScreen, readDraft, saveDraft,
          viewer,
          onRoleChange(role) {
            viewer.role = role
            renderNav()
            clearOwnerDrafts(role === 'owner' ? viewer.id : null)
          },
          onAccessLost: () => load()
        })
      } else photos()
      if (message) notify(message)
      return
    }
    clearOwnerDrafts()
    inviteLink = null
    if (viewer.state === 'waiting') {
      if (inviteSecret) clearInvite()
      waiting(viewer, generation)
    } else if (inviteSecret) joinForm(inviteSecret, generation)
    else if (history.state?.inviteError) terminal(history.state.inviteError)
    else if (viewer.state === 'signed-out') signedOut()
    else terminal(viewer.state)
    if (message) notify(message)
  } catch (error) {
    if (generation !== screenGeneration) return
    showEntry('Couldn’t load Hafa TV', node('p', problem[error.message] ?? problem['try-again']),
      button('Try again', () => void load(), 'primary'))
  }
}

window.addEventListener('hashchange', () => {
  if (location.pathname === '/join') void load()
  else if (albumsView) albumsView.onHashChange()
  else if (photosView) {
    if (!photoFragment()) resetPhotoGrid(photosView)
    renderPhotos(photosView, true)
  }
})
window.addEventListener('visibilitychange', () => {
  photosView?.reviewPanel?.onVisibilityChange()
  if (photosView && document.visibilityState === 'visible') {
    void refreshPhotos(photosView)
    void photosView.uploads.resume()
  }
  if (tvView && document.visibilityState === 'visible') {
    void tvView.refresh()
  }
  if (albumsView && document.visibilityState === 'visible') {
    void albumsView.refresh()
  }
})
window.addEventListener('online', () => {
  if (photosView) {
    void photosView.uploads.resume()
    photosView.reviewPanel?.onOnline()
  }
  if (tvView) void tvView.refresh()
  if (albumsView) void albumsView.refresh()
})
window.addEventListener('pagehide', () => {
  if (photosView) {
    savePhotoPosition(photosView)
    clearReviewReady(photosView)
    photosView.uploads.stop()
    photosView.reviewPanel?.stop()
    main.replaceChildren()
  }
  if (tvView) {
    tvView.stop()
    main.replaceChildren()
  }
  if (albumsView) {
    albumsView.stop()
    main.replaceChildren()
  }
  ++screenGeneration
  clearTimeout(poll)
  devicesView = photosView = tvView = albumsView = null
  main.hidden = true
  nav.hidden = true
  if (dialog.open) dialog.close()
})
window.addEventListener('pageshow', event => {
  main.hidden = false
  if (event.persisted) void load()
})
document.querySelector('#reload').addEventListener('click', () => location.reload())
focusHeading(main.querySelector('h1'))
void load()
