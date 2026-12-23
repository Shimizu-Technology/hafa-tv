const ALBUM_MAX_COUNT = 50
const ALBUM_MAX_NAME = 40
const ALBUM_BATCH_LIMIT = 200
const ALBUM_PAGE_SIZE = 60
const ALBUM_ID_RE = /^[0-9a-f]{32}$/
const ALBUM_VISIBLE_NAME = /[^\p{Default_Ignorable_Code_Point}\p{White_Space}\p{C}\p{M}\u2800]/u
const ALBUM_FORBIDDEN_NAME = /[\p{Cc}\p{Bidi_Control}]/u
const ALBUM_UNCONFIRMED = 'Couldn’t reach Hafa TV, so this may not have been saved. Check what’s shown here, then try again.'

function albumValidName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!ALBUM_VISIBLE_NAME.test(name) || name.length > ALBUM_MAX_NAME || ALBUM_FORBIDDEN_NAME.test(name)) {
    return { ok: false, name }
  }
  return { ok: true, name }
}

function albumErrorText(error, fallback) {
  if (error?.status === undefined) return ALBUM_UNCONFIRMED
  return {
    'invalid-album-name': 'Enter a name with 1 to 40 characters.',
    'album-name-taken': 'An album with that name already exists.',
    'too-many-albums': 'You can have up to 50 albums. Remove one before creating another.',
    'album-changed': 'Someone else updated this album. Check the list and try again.',
    'choice-changed': 'Someone else changed what the TV shows. Check the selection and try again.',
    'nothing-to-show': 'No photos would play on the TV.',
    'invalid-photo-list': 'That photo selection couldn’t be saved. Try again.',
    'invalid-choice': 'Choose All photos or select albums, then try again.',
    'invalid-version': 'This view is out of date. Refresh and try again.',
    'not-found': 'That album is no longer there.',
    'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
    'photos-unavailable': 'Albums aren’t available right now. Try again later.',
    'slow-down': 'Wait a minute and try again.',
    'try-again': 'Couldn’t reach Hafa TV. Try again.'
  }[error.message] ?? fallback
}

function albumCountText(count) {
  if (count === 0) return 'No photos'
  return count === 1 ? '1 photo' : count + ' photos'
}

function albumFormatNames(names) {
  if (!names.length) return ''
  if (names.length === 1) return names[0]
  if (names.length === 2) return names[0] + ' and ' + names[1]
  if (names.length === 3) return names[0] + ', ' + names[1] + ' and ' + names[2]
  return names[0] + ', ' + names[1] + ' and ' + (names.length - 2) + ' more albums'
}

function albumSetsEqual(a, b) {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every(id => set.has(id))
}

function albumParseHash() {
  const hash = location.hash || ''
  const match = /^#album=([0-9a-f]{32})(?:&(pick=1))?$/.exec(hash)
  if (!match) return { albumId: null, picking: false }
  return { albumId: match[1], picking: Boolean(match[2]) }
}

function albumCheckBadge(node, className = 'album-check') {
  const mark = node('span', '', className)
  mark.setAttribute('aria-hidden', 'true')
  return mark
}

function albumBuildBatches(toAdd, toRemove) {
  if (toAdd.length + toRemove.length === 0) return []
  if (toAdd.length + toRemove.length <= ALBUM_BATCH_LIMIT) {
    return [{ add: toAdd, remove: toRemove }]
  }
  const batches = []
  for (let i = 0; i < toAdd.length; i += ALBUM_BATCH_LIMIT) {
    batches.push({ add: toAdd.slice(i, i + ALBUM_BATCH_LIMIT), remove: [] })
  }
  for (let i = 0; i < toRemove.length; i += ALBUM_BATCH_LIMIT) {
    batches.push({ add: [], remove: toRemove.slice(i, i + ALBUM_BATCH_LIMIT) })
  }
  return batches
}

export function albumsScreen({
  main, node, box, panel, button, api, notify, enterScreen, readDraft, saveDraft,
  viewer, onRoleChange, onAccessLost, openModal, closeModal
}) {
  const draftPrefix = 'owner:' + viewer.id + ':albums:'
  const choiceDraftKey = draftPrefix + 'choice'
  const createDraftKey = draftPrefix + 'create'
  const renameDraftKey = id => draftPrefix + 'rename:' + id
  const pickDraftKey = id => draftPrefix + 'pick:' + id

  function loadChoiceDraft() {
    try {
      const parsed = JSON.parse(readDraft(choiceDraftKey))
      if (!parsed || (parsed.mode !== 'all' && parsed.mode !== 'albums') || !Array.isArray(parsed.albums)) return null
      return {
        mode: parsed.mode,
        albums: [...new Set(parsed.albums.filter(id => typeof id === 'string' && ALBUM_ID_RE.test(id)))]
      }
    } catch { return null }
  }

  function persistChoiceDraft(draft) {
    view.choiceDraft = draft
    saveDraft(choiceDraftKey, draft ? JSON.stringify(draft) : null)
  }

  function loadPickDraft(albumId) {
    try {
      const parsed = JSON.parse(readDraft(pickDraftKey(albumId)))
      if (!parsed || !Array.isArray(parsed.add) || !Array.isArray(parsed.remove)) return { add: new Set(), remove: new Set() }
      return {
        add: new Set(parsed.add.filter(id => typeof id === 'string' && ALBUM_ID_RE.test(id))),
        remove: new Set(parsed.remove.filter(id => typeof id === 'string' && ALBUM_ID_RE.test(id)))
      }
    } catch { return { add: new Set(), remove: new Set() } }
  }

  function persistPickDraft(albumId, draft) {
    if (!draft || (!draft.add.size && !draft.remove.size)) {
      saveDraft(pickDraftKey(albumId), null)
    } else {
      saveDraft(pickDraftKey(albumId), JSON.stringify({ add: [...draft.add], remove: [...draft.remove] }))
    }
  }

  const initialRoute = albumParseHash()
  const view = {
    active: true,
    loaded: false,
    choice: null,
    albums: [],
    shown: [],
    hidden: [],
    refreshing: false,
    sequence: 0,
    offline: false,
    timer: null,
    choiceDraft: loadChoiceDraft(),
    busyChoice: false,
    choiceError: '',
    choiceStatus: '',
    listError: '',
    // Active subview driven by hash.
    albumId: initialRoute.albumId,
    picking: initialRoute.picking,
    detailLimit: ALBUM_PAGE_SIZE,
    detailError: '',
    busyDetailPhoto: new Set(),
    // Picker state.
    pickFilter: 'all',
    pickLimit: ALBUM_PAGE_SIZE,
    pickDraft: initialRoute.albumId && initialRoute.picking ? loadPickDraft(initialRoute.albumId) : null,
    busyPick: false,
    pickError: ''
  }

  const heading = node('h1', 'Albums')
  const refreshButton = button('Refresh', () => void refresh('manual'))
  const header = node('div', '', 'heading')
  header.append(heading, refreshButton)

  const loading = node('p', 'Loading albums…')
  loading.role = 'status'

  const recovery = node('div', '', 'stack album-recovery')
  const offlineNotice = node('p', '', 'inline-error album-offline')
  offlineNotice.role = 'status'
  offlineNotice.hidden = true

  // --- Overview container ---
  const overviewWrap = node('div', '', 'stack album-overview')
  overviewWrap.hidden = true

  // 1. What the TV shows panel
  const modeGroup = node('div', '', 'actions album-mode-switch')
  modeGroup.setAttribute('role', 'group')
  modeGroup.setAttribute('aria-label', 'What the TV shows')
  const allModeBtn = button('All photos', () => selectMode('all'))
  allModeBtn.dataset.control = 'choice-all'
  const albumsModeBtn = button('Chosen albums', () => selectMode('albums'))
  albumsModeBtn.dataset.control = 'choice-albums'
  modeGroup.append(allModeBtn, albumsModeBtn)

  const applyChoiceBtn = button('Apply', () => void applyChoice(applyChoiceBtn), 'primary')
  applyChoiceBtn.dataset.control = 'choice-apply'
  const resetChoiceBtn = button('Reset', () => {
    persistChoiceDraft(null)
    view.choiceError = ''
    view.choiceStatus = ''
    renderChoice()
  })
  resetChoiceBtn.dataset.control = 'choice-reset'
  resetChoiceBtn.hidden = true
  const choiceActions = node('div', '', 'actions album-choice-actions')
  choiceActions.append(applyChoiceBtn, resetChoiceBtn)

  const choiceFeedback = node('p', '', 'album-choice-feedback details')
  choiceFeedback.setAttribute('role', 'status')

  const choiceTickWrap = node('div', '', 'album-choice-ticks')
  choiceTickWrap.setAttribute('role', 'group')
  choiceTickWrap.setAttribute('aria-label', 'Albums to show on the TV')
  choiceTickWrap.hidden = true

  const choicePanel = panel(
    node('h2', 'What the TV shows'),
    modeGroup,
    choiceActions,
    choiceFeedback,
    choiceTickWrap
  )
  choicePanel.classList.add('album-choice-panel')

  // 2. Albums list panel
  const createBtn = button('New album', () => openCreateDialog(createBtn), 'primary')
  createBtn.dataset.control = 'album-create'
  const listHeading = node('div', '', 'heading album-list-heading')
  listHeading.append(node('h2', 'Albums'), createBtn)
  const listLimitNote = node('p', '', 'details')
  listLimitNote.hidden = true
  const listErrorLine = node('p', '', 'inline-error')
  listErrorLine.role = 'status'
  listErrorLine.hidden = true
  const albumListEl = node('div', '', 'album-list-wrap')
  const albumsPanel = panel(listHeading, listLimitNote, listErrorLine, albumListEl)

  overviewWrap.append(choicePanel, albumsPanel)

  // --- Album detail container ---
  const detailWrap = node('section', '', 'stack album-detail')
  detailWrap.hidden = true

  // --- Photo picker container ---
  const pickerWrap = node('section', '', 'stack album-picker')
  pickerWrap.hidden = true

  function allLibraryPhotos() {
    return [...view.shown, ...view.hidden]
  }

  function albumPhotosFor(albumId) {
    return allLibraryPhotos().filter(photo => Array.isArray(photo.albums) && photo.albums.includes(albumId))
  }

  function findAlbum(albumId) {
    return view.albums.find(album => album.id === albumId) ?? null
  }

  function serverSelectedIds() {
    return view.albums.filter(album => album.onTv).map(album => album.id)
  }

  function effectiveChoice() {
    if (view.choiceDraft) return view.choiceDraft
    return { mode: view.choice?.mode ?? 'all', albums: serverSelectedIds() }
  }

  function draftMatchesServer(draft) {
    if (!view.choice || !draft) return true
    if (draft.mode !== view.choice.mode) return false
    if (draft.mode === 'all') return true
    return albumSetsEqual(draft.albums, serverSelectedIds())
  }

  function selectMode(mode) {
    if (!view.choice) return
    view.choiceError = ''
    view.choiceStatus = ''
    const baseAlbums = view.choiceDraft ? view.choiceDraft.albums : serverSelectedIds()
    const next = { mode, albums: [...baseAlbums] }
    if (!view.busyChoice && draftMatchesServer(next)) persistChoiceDraft(null)
    else persistChoiceDraft(next)
    renderChoice()
  }

  function toggleChoiceAlbum(albumId) {
    if (!view.choice) return
    view.choiceError = ''
    view.choiceStatus = ''
    const current = effectiveChoice()
    const set = new Set(current.albums)
    if (set.has(albumId)) set.delete(albumId)
    else set.add(albumId)
    const next = { mode: 'albums', albums: [...set] }
    if (!view.busyChoice && draftMatchesServer(next)) persistChoiceDraft(null)
    else persistChoiceDraft(next)
    renderChoice()
  }

  function applyServerAlbums(data, { fromSave = false } = {}) {
    if (fromSave) {
      view.sequence += 1
      view.refreshing = false
    }
    view.offline = false
    const previousVersion = view.choice?.version
    view.choice = data.choice
    view.albums = data.albums
    if (previousVersion !== undefined && previousVersion !== data.choice.version && !fromSave) {
      view.choiceStatus = ''
    }
    if (view.choiceDraft) {
      const validIds = new Set(view.albums.map(album => album.id))
      const pruned = view.choiceDraft.albums.filter(id => validIds.has(id))
      const nextDraft = { mode: view.choiceDraft.mode, albums: pruned }
      if (!view.busyChoice && draftMatchesServer(nextDraft)) persistChoiceDraft(null)
      else persistChoiceDraft(nextDraft)
    }
  }

  function applyLibraryData(data) {
    if (!data.hidden || !data.choice || !Array.isArray(data.albums)) {
      onRoleChange('member')
      return false
    }
    view.loaded = true
    view.shown = data.shown ?? []
    view.hidden = data.hidden ?? []
    applyServerAlbums({ choice: data.choice, albums: data.albums })
    if (view.albumId && !findAlbum(view.albumId)) {
      view.albumId = null
      view.picking = false
      view.pickDraft = null
      history.replaceState(null, '', '/albums')
      notify('That album is no longer there.')
    }
    return true
  }

  function openEmptyConfirm(opener, { stale = false, onConfirm, onCancel }) {
    const title = node('h2', 'Show plain background?')
    title.id = 'dialog-title'
    const text = stale
      ? 'Someone else changed what the TV shows. No photos would play. The TV will show the plain background. Do it anyway?'
      : 'No photos would play. The TV will show the plain background. Do it anyway?'
    const body = node('p', text)
    const err = node('p', '', 'inline-error')
    err.role = 'status'
    err.hidden = true
    const actions = node('div', '', 'actions')
    const content = box(title, body, err, actions)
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
        if (!view.active) return
        if (error.message === 'access-denied') {
          closeModal(content)
          await onAccessLost()
          return
        }
        err.textContent = albumErrorText(error, 'Couldn’t save this change. Try again.')
        err.hidden = false
      } finally {
        proceed.disabled = false
      }
    }, 'danger')
    actions.append(cancel, proceed)
    openModal(opener, content, { focus: () => cancel.focus(), discard: () => onCancel?.() })
  }

  async function applyChoice(opener) {
    if (view.busyChoice || !view.choice) return
    const draft = effectiveChoice()
    if (draftMatchesServer(draft)) return
    const sentMode = draft.mode
    const sentAlbums = sentMode === 'albums' ? [...draft.albums] : []
    view.busyChoice = true
    view.choiceError = ''
    view.choiceStatus = ''
    renderChoice()

    const matchesSent = () => {
      if (!view.choiceDraft) return true
      if (view.choiceDraft.mode !== sentMode) return false
      if (sentMode === 'all') return true
      return albumSetsEqual(view.choiceDraft.albums, sentAlbums)
    }

    async function sendChoice(version, allowEmpty = false) {
      const payload = { version, mode: sentMode, albums: sentAlbums }
      if (allowEmpty) payload.allowEmpty = true
      const result = await api('/api/tv-choice', payload)
      if (!view.active) return true
      if (matchesSent()) persistChoiceDraft(null)
      applyServerAlbums(result, { fromSave: true })
      const names = result.albums.filter(a => a.onTv).map(a => a.name)
      view.choiceStatus = result.choice.mode === 'all'
        ? 'Now showing all photos.'
        : names.length
          ? 'Now showing ' + albumFormatNames(names) + '.'
          : 'Now showing no albums.'
      notify(view.choiceStatus, true)
      render()
      void refresh('background')
      return true
    }

    function askEmpty(current, stale = false) {
      openEmptyConfirm(opener, {
        stale,
        async onConfirm(content) {
          try {
            await sendChoice(current.choice.version, true)
            closeModal(content)
          } catch (error) {
            if (!view.active) return
            if (error.status === 409 && error.current) {
              applyServerAlbums(error.current, { fromSave: true })
              render()
              if (error.message === 'choice-changed' || error.message === 'nothing-to-show') {
                askEmpty(error.current, true)
                return
              }
            }
            throw error
          }
        },
        onCancel() {
          if (view.active) render()
        }
      })
    }

    try {
      await sendChoice(view.choice.version, false)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === 409 && error.current) {
        const hadIds = new Set(sentAlbums)
        applyServerAlbums(error.current, { fromSave: true })
        if (error.message === 'nothing-to-show') {
          view.busyChoice = false
          render()
          askEmpty(error.current, false)
          return
        }
        const surviving = new Set(error.current.albums.map(a => a.id))
        const dropped = [...hadIds].some(id => !surviving.has(id))
        view.choiceError = dropped
          ? 'Someone else changed or removed an album. Check the selection, then tap Apply again.'
          : 'Someone else changed what the TV shows. Check the selection, then tap Apply again.'
      } else {
        view.choiceError = albumErrorText(error, 'Couldn’t update what the TV shows. Try again.')
      }
    } finally {
      view.busyChoice = false
      if (view.active) render()
    }
  }

  function openCreateDialog(opener) {
    if (view.albums.length >= ALBUM_MAX_COUNT) {
      view.listError = 'You can have up to 50 albums. Remove one before creating another.'
      renderAlbumsList()
      return
    }
    const title = node('h2', 'New album')
    title.id = 'dialog-title'
    const form = node('form')
    const label = node('label', 'Album name')
    const input = node('input')
    input.required = true
    input.maxLength = ALBUM_MAX_NAME
    input.autocomplete = 'off'
    input.placeholder = 'Holiday photos'
    input.value = readDraft(createDraftKey) ?? ''
    input.addEventListener('input', () => saveDraft(createDraftKey, input.value))
    label.append(input)
    const err = node('p', '', 'inline-error')
    err.role = 'status'
    err.hidden = true
    const actions = node('div', '', 'actions')
    const submitBtn = node('button', 'Create album', 'primary')
    submitBtn.type = 'submit'
    const cancelBtn = button('Cancel', () => {
      saveDraft(createDraftKey, null)
      closeModal(form)
    })
    actions.append(cancelBtn, submitBtn)
    form.append(title, label, actions, err)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (submitBtn.disabled) return
      const check = albumValidName(input.value)
      if (!check.ok) {
        err.textContent = 'Enter a name with 1 to 40 characters.'
        err.hidden = false
        input.focus()
        return
      }
      submitBtn.disabled = true
      err.hidden = true
      try {
        const result = await api('/api/albums/create', { name: check.name })
        if (!view.active) return
        saveDraft(createDraftKey, null)
        applyServerAlbums(result, { fromSave: true })
        closeModal(form)
        notify('Album created.')
        render()
        void refresh('background')
      } catch (error) {
        if (!view.active) return
        if (error.message === 'access-denied') {
          closeModal(form)
          await onAccessLost()
          return
        }
        if (error.status === 409 && error.current) {
          applyServerAlbums(error.current, { fromSave: true })
          render()
        }
        err.textContent = albumErrorText(error, 'Couldn’t create this album. Try again.')
        err.hidden = false
      } finally {
        submitBtn.disabled = false
      }
    })
    openModal(opener, form, {
      focus: () => input.focus(),
      discard: () => saveDraft(createDraftKey, null)
    })
  }

  function openRenameDialog(opener, album) {
    const draftKey = renameDraftKey(album.id)
    const title = node('h2', 'Rename album')
    title.id = 'dialog-title'
    const form = node('form')
    const label = node('label', 'Album name')
    const input = node('input')
    input.required = true
    input.maxLength = ALBUM_MAX_NAME
    input.autocomplete = 'off'
    input.value = readDraft(draftKey) ?? album.name
    input.addEventListener('input', () => saveDraft(draftKey, input.value))
    label.append(input)
    const err = node('p', '', 'inline-error')
    err.role = 'status'
    err.hidden = true
    const actions = node('div', '', 'actions')
    const submitBtn = node('button', 'Save name', 'primary')
    submitBtn.type = 'submit'
    const cancelBtn = button('Cancel', () => {
      saveDraft(draftKey, null)
      closeModal(form)
    })
    actions.append(cancelBtn, submitBtn)
    form.append(title, label, actions, err)
    let version = album.version
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (submitBtn.disabled) return
      const check = albumValidName(input.value)
      if (!check.ok) {
        err.textContent = 'Enter a name with 1 to 40 characters.'
        err.hidden = false
        input.focus()
        return
      }
      submitBtn.disabled = true
      err.hidden = true
      try {
        const result = await api('/api/albums/' + album.id + '/rename', { version, name: check.name })
        if (!view.active) return
        saveDraft(draftKey, null)
        applyServerAlbums(result, { fromSave: true })
        closeModal(form)
        notify('Album renamed.')
        render()
        void refresh('background')
      } catch (error) {
        if (!view.active) return
        if (error.message === 'access-denied') {
          closeModal(form)
          await onAccessLost()
          return
        }
        if (error.status === 409 && error.current) {
          applyServerAlbums(error.current, { fromSave: true })
          render()
          const updated = error.current.albums.find(a => a.id === album.id)
          if (!updated) {
            saveDraft(draftKey, null)
            closeModal(form)
            notify('That album was already removed.')
            return
          }
          version = updated.version
          if (error.message === 'album-changed') {
            err.textContent = 'Someone else renamed this album to “' + updated.name + '”. Tap Save name again to use your name.'
            err.hidden = false
            return
          }
        }
        err.textContent = albumErrorText(error, 'Couldn’t rename this album. Try again.')
        err.hidden = false
      } finally {
        submitBtn.disabled = false
      }
    })
    openModal(opener, form, {
      focus: () => input.focus(),
      discard: () => saveDraft(draftKey, null)
    })
  }

  function removeDialogText(album) {
    if (album.leaves > 0) {
      const leaveLine = album.leaves === 1
        ? '1 photo leaves the TV.'
        : album.leaves + ' photos leave the TV.'
      return leaveLine + ' They stay in Hafa TV.'
    }
    return 'They stay in Hafa TV.'
  }

  function openRemoveDialog(opener, album) {
    const title = node('h2', 'Remove ' + album.name + '?')
    title.id = 'dialog-title'
    const description = node('p', removeDialogText(album))
    const err = node('p', '', 'inline-error')
    err.role = 'status'
    err.hidden = true
    const actions = node('div', '', 'actions')
    const content = box(title, description, err, actions)
    let version = album.version

    async function performRemove(allowEmpty = false, choiceVersion) {
      const payload = { version }
      if (allowEmpty) {
        payload.allowEmpty = true
        payload.choiceVersion = choiceVersion
      }
      const result = await api('/api/albums/' + album.id + '/remove', payload)
      if (!view.active) return true
      applyServerAlbums(result, { fromSave: true })
      for (const photo of allLibraryPhotos()) {
        if (Array.isArray(photo.albums)) photo.albums = photo.albums.filter(id => id !== album.id)
      }
      saveDraft(pickDraftKey(album.id), null)
      if (view.albumId === album.id) {
        view.albumId = null
        view.picking = false
        view.pickDraft = null
        history.replaceState(null, '', '/albums')
      }
      notify('Album removed.')
      render()
      void refresh('background')
      return true
    }

    function askEmptyRemove(current, stale = false) {
      const latest = current.albums.find(a => a.id === album.id)
      if (!latest) {
        notify('That album was already removed.')
        render()
        return
      }
      version = latest.version
      openEmptyConfirm(opener, {
        stale,
        async onConfirm(confirmContent) {
          try {
            await performRemove(true, current.choice.version)
            closeModal(confirmContent)
          } catch (error) {
            if (!view.active) return
            if (error.status === 409 && error.current) {
              applyServerAlbums(error.current, { fromSave: true })
              render()
              const refreshed = error.current.albums.find(a => a.id === album.id)
              if (!refreshed) {
                closeModal(confirmContent)
                notify('That album was already removed.')
                return
              }
              version = refreshed.version
              if (error.message === 'choice-changed' || error.message === 'nothing-to-show' || error.message === 'album-changed') {
                askEmptyRemove(error.current, true)
                return
              }
            }
            throw error
          }
        },
        onCancel() {
          if (view.active) render()
        }
      })
    }

    const cancelBtn = button('Cancel', () => closeModal(content))
    const confirmBtn = button('Remove album', async () => {
      if (confirmBtn.disabled) return
      confirmBtn.disabled = true
      err.hidden = true
      try {
        await performRemove(false)
        closeModal(content)
      } catch (error) {
        if (!view.active) return
        if (error.message === 'access-denied') {
          closeModal(content)
          await onAccessLost()
          return
        }
        if (error.status === 409 && error.current) {
          applyServerAlbums(error.current, { fromSave: true })
          render()
          if (error.message === 'nothing-to-show') {
            closeModal(content)
            askEmptyRemove(error.current, false)
            return
          }
          const updated = error.current.albums.find(a => a.id === album.id)
          if (!updated) {
            closeModal(content)
            notify('That album was already removed.')
            return
          }
          version = updated.version
          title.textContent = 'Remove ' + updated.name + '?'
          description.textContent = removeDialogText(updated)
          err.textContent = 'Someone else updated this album. Review it, then tap Remove album again.'
          err.hidden = false
          return
        }
        if (error.message === 'not-found') {
          closeModal(content)
          notify('That album was already removed.')
          void refresh('background')
          return
        }
        err.textContent = albumErrorText(error, 'Couldn’t remove this album. Try again.')
        err.hidden = false
      } finally {
        confirmBtn.disabled = false
      }
    }, 'danger')
    actions.append(cancelBtn, confirmBtn)
    openModal(opener, content, { focus: () => cancelBtn.focus() })
  }

  function openAlbum(albumId) {
    view.albumId = albumId
    view.picking = false
    view.pickDraft = null
    view.detailLimit = ALBUM_PAGE_SIZE
    view.detailError = ''
    history.pushState({ album: albumId }, '', '/albums#album=' + albumId)
    render(true)
  }

  function backToOverview() {
    if (!view.albumId) return
    if (history.state?.album === view.albumId && !view.picking) {
      history.back()
      return
    }
    view.albumId = null
    view.picking = false
    view.pickDraft = null
    view.detailError = ''
    history.replaceState(null, '', '/albums')
    render(true)
  }

  function openPicker(albumId) {
    view.albumId = albumId
    view.picking = true
    view.pickFilter = 'all'
    view.pickLimit = ALBUM_PAGE_SIZE
    view.pickError = ''
    view.pickDraft = loadPickDraft(albumId)
    history.pushState({ album: albumId, pick: true }, '', '/albums#album=' + albumId + '&pick=1')
    render(true)
  }

  function closePicker({ discard = false } = {}) {
    if (discard && view.albumId) {
      saveDraft(pickDraftKey(view.albumId), null)
    }
    view.picking = false
    view.pickDraft = null
    view.pickError = ''
    if (history.state?.pick) {
      history.back()
      return
    }
    if (view.albumId) history.replaceState({ album: view.albumId }, '', '/albums#album=' + view.albumId)
    else history.replaceState(null, '', '/albums')
    render(true)
  }

  function isPicked(albumId, photo) {
    const inServer = Array.isArray(photo.albums) && photo.albums.includes(albumId)
    if (!view.pickDraft) return inServer
    if (view.pickDraft.add.has(photo.id)) return true
    if (view.pickDraft.remove.has(photo.id)) return false
    return inServer
  }

  function togglePickPhoto(albumId, photo) {
    if (view.busyPick) return
    if (!view.pickDraft) view.pickDraft = { add: new Set(), remove: new Set() }
    const inServer = Array.isArray(photo.albums) && photo.albums.includes(albumId)
    const currentlyPicked = isPicked(albumId, photo)
    const nextPicked = !currentlyPicked
    if (nextPicked === inServer) {
      view.pickDraft.add.delete(photo.id)
      view.pickDraft.remove.delete(photo.id)
    } else if (nextPicked) {
      view.pickDraft.remove.delete(photo.id)
      view.pickDraft.add.add(photo.id)
    } else {
      view.pickDraft.add.delete(photo.id)
      view.pickDraft.remove.add(photo.id)
    }
    view.pickError = ''
    persistPickDraft(albumId, view.pickDraft)
    renderPicker()
  }

  function pendingPickChanges(albumId) {
    if (!view.pickDraft) return { toAdd: [], toRemove: [] }
    const byId = new Map(allLibraryPhotos().map(p => [p.id, p]))
    const toAdd = []
    for (const id of view.pickDraft.add) {
      const photo = byId.get(id)
      if (photo && !(Array.isArray(photo.albums) && photo.albums.includes(albumId))) toAdd.push(id)
    }
    const toRemove = []
    for (const id of view.pickDraft.remove) {
      const photo = byId.get(id)
      if (photo && Array.isArray(photo.albums) && photo.albums.includes(albumId)) toRemove.push(id)
    }
    return { toAdd, toRemove }
  }

  function applyLocalMembership(albumId, addIds, removeIds) {
    const addSet = new Set(addIds)
    const removeSet = new Set(removeIds)
    for (const photo of allLibraryPhotos()) {
      if (!Array.isArray(photo.albums)) photo.albums = []
      if (addSet.has(photo.id) && !photo.albums.includes(albumId)) photo.albums.push(albumId)
      if (removeSet.has(photo.id)) photo.albums = photo.albums.filter(id => id !== albumId)
    }
  }

  async function savePickerChanges(opener) {
    const albumId = view.albumId
    if (!albumId || view.busyPick) return
    const { toAdd, toRemove } = pendingPickChanges(albumId)
    const totalChanges = toAdd.length + toRemove.length
    if (!totalChanges) return

    const batches = albumBuildBatches(toAdd, toRemove)
    let savedChanges = 0
    let totalIgnored = 0
    view.busyPick = true
    view.pickError = ''
    renderPicker()

    async function sendBatch(batch, allowEmpty = false, choiceVersion) {
      const payload = { add: batch.add, remove: batch.remove }
      if (allowEmpty) {
        payload.allowEmpty = true
        payload.choiceVersion = choiceVersion
      }
      const result = await api('/api/albums/' + albumId + '/photos', payload)
      if (!view.active) return false
      applyServerAlbums(result, { fromSave: true })
      applyLocalMembership(albumId, batch.add, batch.remove)
      if (view.pickDraft) {
        for (const id of batch.add) view.pickDraft.add.delete(id)
        for (const id of batch.remove) view.pickDraft.remove.delete(id)
        persistPickDraft(albumId, view.pickDraft)
      }
      savedChanges += batch.add.length + batch.remove.length
      totalIgnored += result.ignored ?? 0
      return true
    }

    function finishPickerSave() {
      if (!view.active) return
      view.busyPick = false
      persistPickDraft(albumId, null)
      const note = totalIgnored > 0
        ? 'Album updated. ' + totalIgnored + (totalIgnored === 1 ? ' photo was skipped.' : ' photos were skipped.')
        : 'Album updated.'
      notify(note)
      closePicker({ discard: true })
      void refresh('background')
    }

    async function runFrom(index) {
      for (let i = index; i < batches.length; i++) {
        const batch = batches[i]
        try {
          const ok = await sendBatch(batch, false)
          if (!ok) return
        } catch (error) {
          if (!view.active) return
          if (error.message === 'access-denied') {
            await onAccessLost()
            return
          }
          if (error.status === 409 && error.current) {
            applyServerAlbums(error.current, { fromSave: true })
            if (error.message === 'nothing-to-show') {
              view.busyPick = false
              renderPicker()
              askEmptyBatch(i, error.current, false)
              return
            }
          }
          const base = albumErrorText(error, 'Couldn’t save all changes. Try again.')
          const remaining = totalChanges - savedChanges
          view.pickError = savedChanges > 0
            ? 'Saved ' + savedChanges + ' of ' + totalChanges + ' changes. ' + remaining + ' not saved: ' + base
            : base
          view.busyPick = false
          renderPicker()
          return
        }
      }
      finishPickerSave()
    }

    function askEmptyBatch(batchIndex, current, stale = false) {
      const batch = batches[batchIndex]
      openEmptyConfirm(opener, {
        stale,
        async onConfirm(content) {
          try {
            const ok = await sendBatch(batch, true, current.choice.version)
            closeModal(content)
            if (!ok) return
            view.busyPick = true
            renderPicker()
            await runFrom(batchIndex + 1)
          } catch (error) {
            if (!view.active) return
            if (error.status === 409 && error.current) {
              applyServerAlbums(error.current, { fromSave: true })
              renderPicker()
              if (error.message === 'choice-changed' || error.message === 'nothing-to-show') {
                askEmptyBatch(batchIndex, error.current, true)
                return
              }
            }
            throw error
          }
        },
        onCancel() {
          if (!view.active) return
          if (savedChanges > 0) {
            const remaining = totalChanges - savedChanges
            view.pickError = 'Saved ' + savedChanges + ' of ' + totalChanges + ' changes. ' + remaining + ' not saved because no photos would play.'
          }
          renderPicker()
        }
      })
    }

    await runFrom(0)
  }

  async function removeSinglePhoto(opener, albumId, photo) {
    if (view.busyDetailPhoto.has(photo.id)) return
    view.busyDetailPhoto.add(photo.id)
    view.detailError = ''
    renderDetail()

    async function sendRemove(allowEmpty = false, choiceVersion) {
      const payload = { add: [], remove: [photo.id] }
      if (allowEmpty) {
        payload.allowEmpty = true
        payload.choiceVersion = choiceVersion
      }
      const result = await api('/api/albums/' + albumId + '/photos', payload)
      if (!view.active) return true
      applyServerAlbums(result, { fromSave: true })
      applyLocalMembership(albumId, [], [photo.id])
      notify('Removed from album.')
      render()
      void refresh('background')
      return true
    }

    function askEmptySingle(current, stale = false) {
      openEmptyConfirm(opener, {
        stale,
        async onConfirm(content) {
          try {
            await sendRemove(true, current.choice.version)
            closeModal(content)
          } catch (error) {
            if (!view.active) return
            if (error.status === 409 && error.current) {
              applyServerAlbums(error.current, { fromSave: true })
              render()
              if (error.message === 'choice-changed' || error.message === 'nothing-to-show') {
                askEmptySingle(error.current, true)
                return
              }
            }
            throw error
          }
        },
        onCancel() {
          if (view.active) render()
        }
      })
    }

    try {
      await sendRemove(false)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === 409 && error.current) {
        applyServerAlbums(error.current, { fromSave: true })
        if (error.message === 'nothing-to-show') {
          view.busyDetailPhoto.delete(photo.id)
          render()
          askEmptySingle(error.current, false)
          return
        }
      }
      view.detailError = albumErrorText(error, 'Couldn’t remove that photo from the album. Try again.')
    } finally {
      view.busyDetailPhoto.delete(photo.id)
      if (view.active) render()
    }
  }

  function renderChoice() {
    if (!view.choice) return
    const current = effectiveChoice()
    const hasDraft = view.choiceDraft !== null && !draftMatchesServer(view.choiceDraft)
    allModeBtn.setAttribute('aria-pressed', String(current.mode === 'all'))
    albumsModeBtn.setAttribute('aria-pressed', String(current.mode === 'albums'))
    allModeBtn.disabled = view.busyChoice
    albumsModeBtn.disabled = view.busyChoice

    applyChoiceBtn.disabled = view.busyChoice || !hasDraft
    applyChoiceBtn.classList.toggle('tv-save-unchanged', !view.busyChoice && !hasDraft)
    applyChoiceBtn.textContent = view.busyChoice ? 'Applying…' : 'Apply'
    resetChoiceBtn.hidden = !hasDraft || view.busyChoice

    choiceFeedback.classList.toggle('inline-error', Boolean(view.choiceError))
    choiceFeedback.classList.toggle('album-draft-note', !view.choiceError && hasDraft)
    choiceFeedback.classList.toggle('tv-status', !view.choiceError && !hasDraft && Boolean(view.choiceStatus))
    if (view.choiceError) {
      choiceFeedback.textContent = view.choiceError
    } else if (hasDraft) {
      choiceFeedback.textContent = 'Not on the TV yet — tap Apply to update the TV.'
    } else if (view.choiceStatus) {
      choiceFeedback.textContent = view.choiceStatus
    } else if (view.choice.mode === 'all') {
      const playingCount = view.shown.filter(p => p.plays !== false && !p.fileMissing).length
      choiceFeedback.textContent = playingCount > 0
        ? 'Showing all shown photos.'
        : 'All photos is selected, but no photos are playing right now.'
    } else {
      const chosenNames = view.albums.filter(a => a.onTv).map(a => a.name)
      const playingCount = view.shown.filter(p => p.plays).length
      choiceFeedback.textContent = playingCount > 0 && chosenNames.length
        ? 'Showing ' + albumFormatNames(chosenNames) + '.'
        : 'No photos are playing. The TV is showing the plain background.'
    }

    choiceTickWrap.hidden = current.mode !== 'albums'
    if (current.mode === 'albums') {
      const activeControl = choiceTickWrap.contains(document.activeElement) ? document.activeElement.dataset.control : null
      if (!view.albums.length) {
        choiceTickWrap.replaceChildren(node('p', 'Create an album below to choose what plays on the TV.', 'details'))
      } else {
        const selected = new Set(current.albums)
        const list = node('div', '', 'album-tick-list')
        for (const album of view.albums) {
          const on = selected.has(album.id)
          const item = button('', () => toggleChoiceAlbum(album.id), 'album-tick')
          item.dataset.control = 'tick:' + album.id
          item.disabled = view.busyChoice
          item.setAttribute('aria-pressed', String(on))
          item.setAttribute('aria-label', album.name + ', ' + albumCountText(album.photos) + (on ? ', selected' : ''))
          const label = node('span', album.name, 'album-tick-name')
          const meta = node('span', albumCountText(album.photos), 'details album-tick-meta')
          item.append(albumCheckBadge(node), label, meta)
          list.append(item)
        }
        choiceTickWrap.replaceChildren(list)
        if (activeControl) {
          const target = Array.from(choiceTickWrap.querySelectorAll('[data-control]')).find(el => el.dataset.control === activeControl)
          target?.focus({ preventScroll: true })
        }
      }
    }
  }

  function previewThumbs(albumId) {
    const preview = node('div', '', 'album-preview')
    const photos = albumPhotosFor(albumId).filter(p => !p.fileMissing).slice(0, 4)
    if (!photos.length) {
      preview.classList.add('album-preview-empty')
      const placeholder = node('span', '', 'album-empty-mark')
      placeholder.setAttribute('aria-hidden', 'true')
      preview.append(placeholder)
      return preview
    }
    preview.classList.add('album-preview-' + photos.length)
    for (const photo of photos) {
      const img = node('img')
      img.alt = ''
      img.loading = 'lazy'
      img.decoding = 'async'
      img.src = '/api/photos/' + photo.id + '/thumb'
      preview.append(img)
    }
    return preview
  }

  function renderAlbumsList() {
    const atLimit = view.albums.length >= ALBUM_MAX_COUNT
    createBtn.disabled = atLimit
    createBtn.classList.toggle('primary', !view.albums.length)
    listLimitNote.hidden = !atLimit
    listLimitNote.textContent = atLimit ? 'You’ve reached the 50-album limit.' : ''
    listErrorLine.hidden = !view.listError
    listErrorLine.textContent = view.listError

    if (!view.albums.length) {
      const emptyBox = node('div', '', 'stack album-empty')
      emptyBox.append(node('p', 'No albums yet. Create one to group photos and choose what plays on the TV.'))
      albumListEl.replaceChildren(emptyBox)
      return
    }
    const list = node('ul', '', 'album-list')
    for (const album of view.albums) {
      const li = node('li', '', 'album-card')
      const body = node('div', '', 'album-card-main')
      const info = node('div', '', 'album-card-info')
      const title = node('strong', album.name, 'album-card-name')
      const onTv = view.choice?.mode === 'albums' && album.onTv
      const meta = node('p', albumCountText(album.photos) + (onTv ? ' · On TV' : ''), 'details')
      info.append(title, meta)
      body.append(previewThumbs(album.id), info)

      const actions = node('div', '', 'actions album-card-actions')
      const openBtn = button('Open', () => openAlbum(album.id))
      openBtn.dataset.control = 'open:' + album.id
      openBtn.setAttribute('aria-label', 'Open ' + album.name)
      const renameBtn = button('Rename', () => openRenameDialog(renameBtn, album))
      renameBtn.dataset.control = 'rename:' + album.id
      renameBtn.setAttribute('aria-label', 'Rename ' + album.name)
      const removeBtn = button('Remove', () => openRemoveDialog(removeBtn, album), 'danger')
      removeBtn.dataset.control = 'remove:' + album.id
      removeBtn.setAttribute('aria-label', 'Remove ' + album.name)
      actions.append(openBtn, renameBtn, removeBtn)

      li.append(body, actions)
      list.append(li)
    }
    albumListEl.replaceChildren(list)
  }

  function renderDetail(focusTop = false) {
    const album = findAlbum(view.albumId)
    if (!album) return
    const backBtn = button('Back to albums', () => backToOverview())
    backBtn.dataset.control = 'album-back'
    const addBtn = button('Add photos', () => openPicker(album.id), 'primary')
    addBtn.dataset.control = 'album-add-photos'
    const renameBtn = button('Rename', () => openRenameDialog(renameBtn, album))
    renameBtn.dataset.control = 'detail-rename'
    const removeBtn = button('Remove', () => openRemoveDialog(removeBtn, album), 'danger')
    removeBtn.dataset.control = 'detail-remove'

    const topBar = node('div', '', 'heading album-detail-bar')
    const topActions = node('div', '', 'actions')
    topActions.append(addBtn, renameBtn, removeBtn)
    topBar.append(backBtn, topActions)

    const title = node('h2', album.name, 'album-detail-title')
    const onTv = view.choice?.mode === 'albums' && album.onTv
    const subtitle = node('p', albumCountText(album.photos) + (onTv ? ' · Playing on the TV' : ''), 'details')

    const err = node('p', view.detailError, 'inline-error')
    err.role = 'status'
    err.hidden = !view.detailError

    const photos = albumPhotosFor(album.id)
    let body
    if (!photos.length) {
      const emptyBtn = button('Add photos', () => openPicker(album.id), 'primary')
      body = panel(node('p', 'No photos in this album yet.'), emptyBtn)
    } else {
      const grid = node('div', '', 'photo-grid album-photo-grid')
      const visible = photos.slice(0, view.detailLimit)
      for (const [index, photo] of visible.entries()) {
        const tile = node('article', '', 'photo-tile album-photo-tile')
        const frame = node('div', '', 'photo-frame album-thumb-frame')
        if (photo.fileMissing) {
          const miss = node('span', 'File missing', 'album-thumb-missing')
          frame.append(miss)
        } else {
          const img = node('img')
          img.alt = 'Photo ' + (index + 1) + ' in ' + album.name
          img.loading = 'lazy'
          img.decoding = 'async'
          img.src = '/api/photos/' + photo.id + '/thumb'
          frame.append(img)
        }
        if (photo.state === 'hidden') frame.append(node('span', 'Hidden', 'photo-out'))
        const actions = node('div', '', 'actions photo-actions')
        const busy = view.busyDetailPhoto.has(photo.id)
        const dropBtn = button(busy ? 'Removing…' : 'Remove', () => void removeSinglePhoto(dropBtn, album.id, photo))
        dropBtn.dataset.control = 'album-remove-photo:' + photo.id
        dropBtn.disabled = busy
        dropBtn.setAttribute('aria-label', 'Remove photo ' + (index + 1) + ' from ' + album.name)
        actions.append(dropBtn)
        tile.append(frame, actions)
        grid.append(tile)
      }
      body = box(grid)
      if (photos.length > view.detailLimit) {
        const remaining = photos.length - view.detailLimit
        const more = button('Show more (' + remaining + ' remaining)', () => {
          view.detailLimit += ALBUM_PAGE_SIZE
          renderDetail()
        })
        more.dataset.control = 'detail-show-more'
        body.append(more)
      }
    }

    detailWrap.replaceChildren(topBar, title, subtitle, err, body)
    if (focusTop) {
      window.scrollTo(0, 0)
      backBtn.focus()
    }
  }

  function renderPicker(focusTop = false) {
    const album = findAlbum(view.albumId)
    if (!album) return
    const activeControl = pickerWrap.contains(document.activeElement) ? document.activeElement.dataset.control : null
    const { toAdd, toRemove } = pendingPickChanges(album.id)
    const totalChanges = toAdd.length + toRemove.length

    const cancelBtn = button('Cancel', () => closePicker({ discard: true }))
    cancelBtn.dataset.control = 'pick-cancel'
    cancelBtn.disabled = view.busyPick

    const saveBtn = button(view.busyPick ? 'Saving…' : 'Save changes', () => void savePickerChanges(saveBtn), 'primary')
    saveBtn.dataset.control = 'pick-save'
    saveBtn.disabled = view.busyPick || !totalChanges

    const topBar = node('div', '', 'heading album-picker-bar')
    const topActions = node('div', '', 'actions')
    topActions.append(cancelBtn, saveBtn)
    topBar.append(node('h2', 'Choose photos for ' + album.name, 'album-detail-title'), topActions)

    const summaryParts = []
    if (toAdd.length) summaryParts.push(toAdd.length + ' to add')
    if (toRemove.length) summaryParts.push(toRemove.length + ' to remove')
    const summary = node('p', summaryParts.length ? summaryParts.join(', ') : 'Tap photos to include in this album.', 'details album-pick-summary')
    summary.setAttribute('role', 'status')

    const err = node('p', view.pickError, 'inline-error')
    err.role = 'status'
    err.hidden = !view.pickError

    const filters = node('div', '', 'actions photo-tabs album-pick-filters')
    filters.setAttribute('role', 'group')
    filters.setAttribute('aria-label', 'Filter library photos')
    for (const [key, label] of [['all', 'All'], ['shown', 'Shown'], ['hidden', 'Hidden'], ['selected', 'Selected']]) {
      const tab = button(label, () => {
        if (view.pickFilter === key) return
        view.pickFilter = key
        view.pickLimit = ALBUM_PAGE_SIZE
        renderPicker()
      })
      tab.dataset.control = 'pick-filter:' + key
      tab.setAttribute('aria-pressed', String(view.pickFilter === key))
      filters.append(tab)
    }

    const library = allLibraryPhotos()
    const filtered = library.filter(photo => {
      if (view.pickFilter === 'shown') return photo.state === 'shown'
      if (view.pickFilter === 'hidden') return photo.state === 'hidden'
      if (view.pickFilter === 'selected') return isPicked(album.id, photo)
      return true
    })

    let body
    if (!filtered.length) {
      const emptyMsg = view.pickFilter === 'selected'
        ? 'No photos selected yet.'
        : view.pickFilter === 'hidden'
          ? 'No hidden photos.'
          : 'No photos in your library yet.'
      body = panel(node('p', emptyMsg))
    } else {
      const grid = node('div', '', 'photo-grid album-pick-grid')
      const visible = filtered.slice(0, view.pickLimit)
      for (const [index, photo] of visible.entries()) {
        const picked = isPicked(album.id, photo)
        const card = button('', () => togglePickPhoto(album.id, photo), 'photo-open album-pick-tile')
        card.dataset.control = 'pick:' + photo.id
        card.disabled = view.busyPick
        card.setAttribute('aria-pressed', String(picked))
        card.setAttribute('aria-label', 'Photo ' + (index + 1) + (photo.state === 'hidden' ? ', hidden' : '') + (picked ? ', selected' : ''))
        if (photo.fileMissing) {
          card.append(node('span', 'File missing', 'album-thumb-missing'))
        } else {
          const img = node('img')
          img.alt = ''
          img.loading = 'lazy'
          img.decoding = 'async'
          img.src = '/api/photos/' + photo.id + '/thumb'
          card.append(img)
        }
        card.append(albumCheckBadge(node, 'album-pick-check'))
        if (photo.state === 'hidden') card.append(node('span', 'Hidden', 'photo-out'))
        grid.append(card)
      }
      body = box(grid)
      if (filtered.length > view.pickLimit) {
        const remaining = filtered.length - view.pickLimit
        const more = button('Show more (' + remaining + ' remaining)', () => {
          view.pickLimit += ALBUM_PAGE_SIZE
          renderPicker()
        })
        more.dataset.control = 'pick-show-more'
        body.append(more)
      }
    }

    pickerWrap.replaceChildren(topBar, summary, err, filters, body)
    if (focusTop) {
      window.scrollTo(0, 0)
      cancelBtn.focus()
    } else if (activeControl) {
      const target = Array.from(pickerWrap.querySelectorAll('[data-control]')).find(el => el.dataset.control === activeControl)
      target?.focus({ preventScroll: true })
    }
  }

  function render(navigate = false) {
    offlineNotice.hidden = !view.offline
    offlineNotice.textContent = view.offline ? 'Can’t reach Hafa TV. Trying again…' : ''
    if (!view.loaded) return
    const inDetail = Boolean(view.albumId && findAlbum(view.albumId))
    overviewWrap.hidden = inDetail
    detailWrap.hidden = !inDetail || view.picking
    pickerWrap.hidden = !inDetail || !view.picking
    if (!inDetail) {
      renderChoice()
      renderAlbumsList()
      if (navigate) heading.focus({ preventScroll: true })
    } else if (view.picking) {
      renderPicker(navigate)
    } else {
      renderDetail(navigate)
    }
  }

  async function refresh(mode = 'background') {
    if (!view.active || (mode === 'background' && view.refreshing)) return
    const sequence = ++view.sequence
    const current = () => view.active && view.sequence === sequence
    view.refreshing = true
    try {
      const data = await api('/api/photos')
      if (!current()) return
      if (!applyLibraryData(data)) return
      loading.hidden = true
      recovery.replaceChildren()
      render()
      schedulePoll()
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') {
        await onAccessLost()
      } else if (view.loaded) {
        view.offline = true
        render()
      } else {
        loading.hidden = true
        const line = node('p', error.message === 'photo-checking'
          ? 'Still updating the TV from an earlier change. Try again in a moment.'
          : 'Couldn’t load albums.', 'inline-error')
        line.role = 'status'
        recovery.replaceChildren(line, button('Try again', () => void refresh('manual')))
      }
    } finally {
      if (current()) view.refreshing = false
    }
  }

  function schedulePoll() {
    clearTimeout(view.timer)
    if (!view.active) return
    view.timer = setTimeout(() => {
      if (!view.active) return
      if (document.visibilityState === 'visible') void refresh('background')
      schedulePoll()
    }, 3000)
  }

  function onHashChange() {
    const parsed = albumParseHash()
    view.albumId = parsed.albumId
    view.picking = parsed.picking
    view.detailError = ''
    view.pickError = ''
    if (view.albumId && view.picking) {
      view.pickDraft = loadPickDraft(view.albumId)
      view.pickFilter = 'all'
      view.pickLimit = ALBUM_PAGE_SIZE
    } else {
      view.pickDraft = null
    }
    render(true)
  }

  main.replaceChildren(header, loading, recovery, offlineNotice, overviewWrap, detailWrap, pickerWrap)
  enterScreen(heading)
  void refresh('initial')
  schedulePoll()

  return {
    refresh: () => refresh('background'),
    onHashChange,
    stop() {
      view.active = false
      clearTimeout(view.timer)
    }
  }
}
