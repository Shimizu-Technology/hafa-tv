import { gamePhotosPanel } from './game-photos.js'
import { daysLeftText, leavesGamesText, photoChanges, photoDownload, photoIcon, photoImagePath, photoOrigin } from './photo-changes.js'
import { photoSelection } from './photo-select.js'
import { reviewScreen } from './review.js'
import { can } from './rights.js'
import { uploadPanel } from './upload-page.js'

export function formatAlbumNameList(names) {
  if (!names.length) return ''
  if (names.length === 1) return names[0]
  if (names.length === 2) return names[0] + ' and ' + names[1]
  if (names.length === 3) return names[0] + ', ' + names[1] + ' and ' + names[2]
  return names[0] + ', ' + names[1] + ' and ' + (names.length - 2) + ' more albums'
}

export function showingAlbumsText(data) {
  if (data?.choice?.mode !== 'albums') return null
  const names = (data.albums ?? []).filter(album => album.onTv).map(album => album.name)
  return names.length ? formatAlbumNameList(names) : null
}

const photoStates = ['shown', 'hidden', 'waiting', 'skipped', 'deleted']

function allPhotos(data) {
  if (!data) return []
  return photoStates.flatMap(state => data[state] ?? [])
}

// Photos: the library, what waits for a check, hidden and deleted ones, one photo opened, and sending photos.
// Uploads go on while another tab is open, because leaving a tab only hides its screen.
export function photosScreen({
  main, path, viewer, isShown, awake, node, box, panel, button, status, api, read, run, changeNumber, problem, rowButton,
  readDraft, saveDraft, notify, toast, strip, enterScreen, openModal, closeModal, dropDialog, setDialogBusy, dismissDialog, dialog,
  confirmEmptyTv: confirmEmptyTvAction, findControl, focusNearestControl, isVisible, onAccessLost, photoSections,
  renderNav, tell
}) {
  let photosView
  const mayEditPhotos = () => can(viewer, 'photos')
  const mayRemoveForGood = () => can(viewer, 'owner')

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
      openModal(opener ?? view.heading, content, { focus: () => cancel.focus() })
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
        confirmEmptyTvAction(opener ?? view.heading, {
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

    openModal(opener ?? view.heading, content, { focus: () => cancelBtn.focus() })
  }

  function startingFilter(saved) {
    if (!can(viewer, 'photos')) return 'shown'
    if (path === '/check') return forCheck(saved) ? saved : 'immich'
    return ['unassigned', 'hidden', 'skipped', 'deleted'].includes(saved) ? saved : 'shown'
  }

  function photos() {
    const heading = node('h1', 'Photos')
    const loading = node('p', 'Loading photos…')
    loading.role = 'status'
    const recovery = node('div', '', 'photo-recovery stack')
    const tabs = node('div', '', 'actions photo-tabs')
    const grid = node('div', '', 'photo-grid')
    const count = node('p', '', 'photo-count')
    const tools = node('div', '', 'photo-list-tools')
    const collection = box(count, tools, grid)
    const full = node('section', '', 'photo-full stack')
    const key = 'photos:' + viewer.id + ':'
    const filter = readDraft(key + 'filter')
    const view = {
      heading, loading, recovery, tabs, grid, count, tools, collection, full, key,
      filter: startingFilter(filter), wantsCheck: path === '/check' && !forCheck(filter),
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
      onAccessLost: reloadPhotoAccess
    })
    photosView = view
    collection.hidden = full.hidden = true
    const header = node('div', '', 'heading photo-header')
    const actions = node('div', '', 'actions')
    actions.append(view.uploads.add)
    header.append(heading, actions)
    tools.append(view.games.start)
    main.replaceChildren(...[header, photoSections(), view.games.warning, view.uploads.wrapper, tabs, loading, recovery, view.reviewPanel?.wrapper, collection, full, view.selection.bar].filter(Boolean))
    enterScreen(heading)
    void refreshPhotos(view)
    view.poll = setInterval(() => {
      if (awake()) void refreshPhotos(view)
    }, 3000)
    return view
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
      node, box, panel, button, api, notify, viewer, awake,
      showingAlbums: () => showingAlbumsText(view.data),
      addToAlbum: (itemPhoto, opener) => openAddToAlbum(view, itemPhoto, opener),
      openTab: tabName => filterPhotos(view, tabName),
      onWaitingCount: () => {
        if (view !== photosView) return
        tell({ review: view.reviewPanel?.waitingCount() ?? 0 })
        if (view.data) renderPhotos(view)
      },
      onPhotoMutated: () => {
        if (view === photosView) void refreshPhotos(view, 'change')
      },
      onAccessLost: reloadPhotoAccess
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
        if (isShown()) dropDialog()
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

  // What happened goes in the toast, and what stays wrong in the strip. Both are the page's own, so they show on every tab.
  function renderPhotoMessage(view) {
    // While photos are being selected, an earlier line with Undo would only take the place of what they do now.
    const message = view.message?.action && view.selection?.isOn() ? null : view.message
    if (view.said !== message) {
      view.said = message
      view.toast?.close()
      view.toast = message ? toast({
        text: message.text, action: message.action, stays: true, // It goes when the message does.
        onClose() { if (view.message === message && view.said === message) view.message = view.said = null }
      }) : null
    }
    strip(!view.offline ? ''
      : navigator.onLine === false ? problem.offline
        : view.uploads?.sendingSlow() ? 'Your connection is slow. Still sending…' : 'Can’t reach Hafa TV. Trying again…')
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

  // From Immich and Waiting are what's to check. They have an address of their own, and the rest is the library.
  const forCheck = filter => filter === 'immich' || filter === 'waiting'

  function filterPhotos(view, filter) {
    if (filter === view.filter) return
    view.wantsCheck = false
    if (forCheck(filter) !== (location.pathname === '/check')) {
      history.replaceState(null, '', forCheck(filter) ? '/check' : '/photos')
      renderNav()
    }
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

  // The address says Library or To check. Which of the two lists to check is where something waits.
  function followAddress(view, path) {
    if ((path === '/check') === forCheck(view.filter)) return
    if (path === '/check') {
      filterPhotos(view, 'immich')
      view.wantsCheck = true
      if (view.data) renderPhotos(view)
    } else filterPhotos(view, 'shown')
  }

  function chooseCheck(view) {
    if (!view.wantsCheck || view.reviewPanel?.isLoading()) return
    view.wantsCheck = false
    if (view.data.waiting?.length && !view.reviewPanel?.waitingCount()) filterPhotos(view, 'waiting')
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
      if (content && dialog.open && dialog.firstChild === content) closeModal(content)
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
    if (!view.data || !isShown()) return // The address and the scroll position belong to the tab that's open.
    chooseCheck(view)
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
      tab.hidden = forCheck(tab.dataset.filter) !== forCheck(view.filter)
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
      if (view.grid.contains(document.activeElement) && !dialog.open) view.heading.focus({ preventScroll: true })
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
        if (entry.contains(document.activeElement) && !dialog.open) view.heading.focus({ preventScroll: true })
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

  const reloadPhotoAccess = () => onAccessLost()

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
      tell({ list: data, failed: null })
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

  const view = photos()

  return {
    refresh() {
      void refreshPhotos(view)
      view.reviewPanel?.onVisibilityChange()
    },
    onShow(address) {
      followAddress(view, address)
      renderPhotos(view)
    },
    // Another tab opens. Photos that moved out of this list are gone from it when somebody comes back.
    onHide() {
      savePhotoPosition(view)
      view.selection.stop()
      view.changes.clear()
      view.settle = true
      view.reviewPanel?.onVisibilityChange()
      document.body.classList?.toggle('review-immich-active', false)
    },
    onHashChange() {
      if (!photoFragment()) resetPhotoGrid(view)
      renderPhotos(view, true)
    },
    onVisibilityChange: () => { if (!awake()) view.reviewPanel?.onVisibilityChange() }, // Coming back is refresh().
    onDialogChange: () => view.reviewPanel?.onDialogChange?.(),
    onOnline: () => view.reviewPanel?.onOnline(),
    onBack: () => void view.uploads.resume(),
    accessChanged: () => followPhotoAccess(view),
    addPhotos: () => view.uploads.choose(),
    // A photo that changed has other buttons now. Stay on it, or on Select after changing many.
    returnFocus(key) {
      const tile = view.tiles.get(/:([0-9a-f]{32})$/.exec(key ?? '')?.[1])?.entry
      const near = [tile, view.selectButton].find(control => control?.isConnected && !control.disabled && isVisible(control))
      if (!focusNearestControl(main, key, near ?? view.heading)) view.heading.focus({ preventScroll: true })
    },
    stop() {
      if (isShown()) savePhotoPosition(view)
      photosView = null
      clearInterval(view.poll)
      clearReviewReady(view)
      view.toast?.close()
      view.uploads.stop()
      view.reviewPanel?.stop()
      view.selection.remove()
    }
  }
}
