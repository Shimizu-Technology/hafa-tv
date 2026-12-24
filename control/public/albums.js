const ALBUM_MAX_COUNT = 50
const ALBUM_MAX_NAME = 40
const ALBUM_BATCH_LIMIT = 200
const ALBUM_PAGE_SIZE = 60
const ALBUM_ID_RE = /^[0-9a-f]{32}$/
const ALBUM_VISIBLE_NAME = /[^\p{Default_Ignorable_Code_Point}\p{White_Space}\p{C}\p{M}\u2800]/u
const ALBUM_FORBIDDEN_NAME = /[\p{Cc}\p{Bidi_Control}]/u
const ALBUM_UNCONFIRMED = 'Couldn’t confirm whether this was saved. Check what’s shown here, then try again.'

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
    'try-again': 'Something went wrong on Hafa TV. Try again.'
  }[error.message] ?? fallback
}

function albumCountText(count) {
  if (count === 0) return 'No photos'
  return count === 1 ? '1 photo' : count + ' photos'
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
  main, node, box, panel, button, api, notify, enterScreen, readDraft, saveDraft, isShown, awake,
  viewer, onAccessLost, openModal, closeModal, setDialogBusy, photoSections, tell,
  formatAlbumNames, confirmEmptyTv
}) {
  const draftPrefix = 'albums:' + viewer.id + ':'
  const choiceDraftKey = draftPrefix + 'choice'
  const createDraftKey = draftPrefix + 'create'
  const scrollDraftKey = draftPrefix + 'scroll'
  const renameDraftKey = id => draftPrefix + 'rename:' + id
  const pickDraftKey = id => draftPrefix + 'pick:' + id

  function loadChoiceDraft() {
    try {
      const parsed = JSON.parse(readDraft(choiceDraftKey))
      if (!parsed || (parsed.mode !== 'all' && parsed.mode !== 'albums') || !Array.isArray(parsed.albums)) return null
      return {
        mode: parsed.mode,
        albums: [...new Set(parsed.albums.filter(id => typeof id === 'string' && ALBUM_ID_RE.test(id)))],
        baseVersion: Number.isInteger(parsed.baseVersion) ? parsed.baseVersion : null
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

  function getPickDraft(albumId) {
    if (!albumId) return { add: new Set(), remove: new Set() }
    if (!view.pickDrafts.has(albumId)) {
      view.pickDrafts.set(albumId, loadPickDraft(albumId))
    }
    return view.pickDrafts.get(albumId)
  }

  function clearPickDraft(albumId) {
    if (!albumId) return
    view.pickDrafts.delete(albumId)
    saveDraft(pickDraftKey(albumId), null)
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
    playsFresh: false,
    timer: null,
    choiceDraft: loadChoiceDraft(),
    lostChoice: null,
    busyChoice: false,
    choiceError: '',
    choiceJustSaved: false,
    listError: '',
    overviewScroll: Number(readDraft(scrollDraftKey)) || 0,
    restoreOverviewScroll: false,
    lastOpenedAlbumId: null,
    removedNeighborId: null,
    // Active subview driven by hash.
    albumId: initialRoute.albumId,
    picking: initialRoute.picking,
    detailLimit: ALBUM_PAGE_SIZE,
    detailErrors: new Map(),
    busyDetailPhoto: new Set(),
    // Per-album picker state.
    pickFilter: 'all',
    pickLimit: ALBUM_PAGE_SIZE,
    pickDrafts: new Map(),
    pickBusy: new Set(),
    pickErrors: new Map()
  }
  if (initialRoute.albumId && initialRoute.picking) {
    getPickDraft(initialRoute.albumId)
  }

  const heading = node('h1', 'Albums')
  const header = node('div', '', 'heading')
  header.append(heading)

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
  const keepDraftBtn = button('Keep my draft', () => {
    if (!view.choiceDraft || !view.choice) return
    persistChoiceDraft({ ...view.choiceDraft, baseVersion: view.choice.version })
    view.choiceError = ''
    renderChoice()
  })
  keepDraftBtn.dataset.control = 'choice-keep-draft'
  keepDraftBtn.hidden = true
  const resetChoiceBtn = button('Reset', () => {
    persistChoiceDraft(null)
    view.lostChoice = null
    view.choiceError = ''
    view.choiceJustSaved = false
    renderChoice()
  })
  resetChoiceBtn.dataset.control = 'choice-reset'
  resetChoiceBtn.hidden = true
  const choiceActions = node('div', '', 'actions album-choice-actions')
  choiceActions.append(applyChoiceBtn, keepDraftBtn, resetChoiceBtn)

  const choiceFeedback = node('p', '', 'album-choice-feedback details')
  choiceFeedback.setAttribute('role', 'status')

  const choiceTickWrap = node('div', '', 'album-choice-ticks')
  choiceTickWrap.setAttribute('role', 'group')
  choiceTickWrap.setAttribute('aria-label', 'Albums to show on the TV')
  choiceTickWrap.hidden = true
  const choiceTickList = node('div', '', 'album-tick-list')
  const choiceTickRows = new Map()
  const choiceTickEmpty = node('p', 'Create an album below to choose what plays on the TV.', 'details')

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

  // --- Photo picker container (persistent shell + sticky bottom bar) ---
  const pickerWrap = node('section', '', 'stack album-picker')
  pickerWrap.hidden = true
  const pickerTitle = node('h2', '', 'album-detail-title')
  const pickerTopBar = node('div', '', 'heading album-picker-bar')
  pickerTopBar.append(pickerTitle)
  const pickerErr = node('p', '', 'inline-error')
  pickerErr.role = 'status'
  pickerErr.hidden = true
  const pickerFilters = node('div', '', 'actions photo-tabs album-pick-filters')
  pickerFilters.setAttribute('role', 'group')
  pickerFilters.setAttribute('aria-label', 'Filter library photos')
  const pickerFilterButtons = new Map()
  for (const [key, label] of [['all', 'All'], ['shown', 'Shown'], ['hidden', 'Hidden'], ['selected', 'Selected']]) {
    const tab = button(label, () => {
      if (view.pickFilter === key) return
      view.pickFilter = key
      view.pickLimit = ALBUM_PAGE_SIZE
      renderPicker()
    })
    tab.dataset.control = 'pick-filter:' + key
    pickerFilterButtons.set(key, tab)
    pickerFilters.append(tab)
  }
  const pickerBody = node('div', '', 'stack album-pick-body')
  const pickerTileMap = new Map()
  const pickerSummary = node('p', '', 'details album-pick-summary')
  pickerSummary.setAttribute('role', 'status')
  const pickerCancelBtn = button('Cancel', () => closePicker({ discard: true }))
  pickerCancelBtn.dataset.control = 'pick-cancel'
  const pickerSaveBtn = button('Save changes', () => void savePickerChanges(pickerSaveBtn), 'primary')
  pickerSaveBtn.dataset.control = 'pick-save'
  const pickerFooterActions = node('div', '', 'actions')
  pickerFooterActions.append(pickerCancelBtn, pickerSaveBtn)
  const pickerFooter = node('div', '', 'album-picker-footer')
  pickerFooter.append(pickerSummary, pickerFooterActions)
  pickerWrap.append(pickerTopBar, pickerErr, pickerFilters, pickerBody, pickerFooter)

  function isElementVisible(element) {
    for (let cur = element; cur; cur = cur.parentElement) {
      if (cur.hidden) return false
    }
    return true
  }

  function findControlIn(root, key) {
    if (!root || !key) return null
    return Array.from(root.querySelectorAll('[data-control]'))
      .find(el => el.dataset.control === key && isElementVisible(el)) ?? null
  }

  function allLibraryPhotos() {
    return [...view.shown, ...view.hidden]
  }

  function playingPhotos() {
    return view.shown.filter(photo => photo.plays === true)
  }

  function albumHasPlayingPhoto(albumId) {
    if (!view.playsFresh) return false
    return view.shown.some(photo => photo.plays === true && Array.isArray(photo.albums) && photo.albums.includes(albumId))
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

  function serverChoiceSummary() {
    if (!view.choice) return ''
    if (view.choice.mode === 'all') return 'All photos'
    const names = view.albums.filter(a => a.onTv).map(a => a.name)
    return names.length ? formatAlbumNames(names) : 'no albums'
  }

  function liveChoiceText({ justSaved = false } = {}) {
    if (!view.choice) return ''
    const playing = playingPhotos().length
    if (view.choice.mode === 'all') {
      if (playing > 0) return justSaved ? 'Now showing all photos.' : 'Showing all shown photos.'
      return 'No photos are playing. The TV is showing the plain background.'
    }
    const chosenNames = view.albums.filter(a => a.onTv).map(a => a.name)
    if (playing > 0 && chosenNames.length) {
      return (justSaved ? 'Now showing ' : 'Showing ') + formatAlbumNames(chosenNames) + '.'
    }
    return 'No photos are playing. The TV is showing the plain background.'
  }

  function serverMatchesChoice(mode, albums) {
    if (!view.choice || view.choice.mode !== mode) return false
    if (mode === 'all') return true
    return albumSetsEqual(albums, serverSelectedIds())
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

  function isChoiceDraftStale() {
    return Boolean(
      view.choiceDraft &&
      view.choice &&
      !draftMatchesServer(view.choiceDraft) &&
      view.choiceDraft.baseVersion !== view.choice.version
    )
  }

  function selectMode(mode) {
    if (!view.choice) return
    view.choiceError = ''
    view.choiceJustSaved = false
    view.lostChoice = null
    const baseAlbums = view.choiceDraft ? view.choiceDraft.albums : serverSelectedIds()
    const baseVersion = view.choiceDraft ? view.choiceDraft.baseVersion : view.choice.version
    const next = { mode, albums: [...baseAlbums], baseVersion }
    if (!view.busyChoice && draftMatchesServer(next)) persistChoiceDraft(null)
    else persistChoiceDraft(next)
    renderChoice()
  }

  function toggleChoiceAlbum(albumId) {
    if (!view.choice) return
    view.choiceError = ''
    view.choiceJustSaved = false
    view.lostChoice = null
    const current = effectiveChoice()
    const set = new Set(current.albums)
    if (set.has(albumId)) set.delete(albumId)
    else set.add(albumId)
    const baseVersion = view.choiceDraft ? view.choiceDraft.baseVersion : view.choice.version
    const next = { mode: 'albums', albums: [...set], baseVersion }
    if (!view.busyChoice && draftMatchesServer(next)) persistChoiceDraft(null)
    else persistChoiceDraft(next)
    renderChoice()
  }

  function prunePickDraft(albumId) {
    const draft = view.pickDrafts.get(albumId)
    if (!draft) return false
    const byId = new Map(allLibraryPhotos().map(p => [p.id, p]))
    let changed = false
    for (const id of [...draft.add]) {
      const photo = byId.get(id)
      if (!photo || (Array.isArray(photo.albums) && photo.albums.includes(albumId))) {
        draft.add.delete(id)
        changed = true
      }
    }
    for (const id of [...draft.remove]) {
      const photo = byId.get(id)
      if (!photo || !(Array.isArray(photo.albums) && photo.albums.includes(albumId))) {
        draft.remove.delete(id)
        changed = true
      }
    }
    if (changed) persistPickDraft(albumId, draft)
    return changed
  }

  function applyServerAlbums(data, { fromSave = false, acceptDraftVersion = false } = {}) {
    if (fromSave) {
      view.sequence += 1
      view.refreshing = false
    }
    view.offline = false
    const previousVersion = view.choice?.version
    view.choice = data.choice
    view.albums = data.albums
    if (previousVersion !== undefined && previousVersion !== data.choice.version && !fromSave) {
      view.choiceJustSaved = false
    }
    if (view.lostChoice && serverMatchesChoice(view.lostChoice.mode, view.lostChoice.albums)) {
      const lost = view.lostChoice
      view.lostChoice = null
      view.choiceError = ''
      if (view.choiceDraft && draftMatchesServer(view.choiceDraft)) persistChoiceDraft(null)
      if (lost) view.choiceJustSaved = true
    }
    if (view.choiceDraft) {
      const validIds = new Set(view.albums.map(album => album.id))
      const pruned = view.choiceDraft.albums.filter(id => validIds.has(id))
      const nextBase = acceptDraftVersion ? data.choice.version : view.choiceDraft.baseVersion
      const nextDraft = { mode: view.choiceDraft.mode, albums: pruned, baseVersion: nextBase }
      if (!view.busyChoice && draftMatchesServer(nextDraft)) {
        persistChoiceDraft(null)
        view.choiceError = ''
      } else {
        persistChoiceDraft(nextDraft)
      }
    }
  }

  function applyLibraryData(data, { fromSave = false } = {}) {
    if (!data.hidden || !data.choice || !Array.isArray(data.albums)) {
      void onAccessLost()
      return false
    }
    view.loaded = true
    view.playsFresh = true
    view.shown = data.shown ?? []
    view.hidden = data.hidden ?? []
    const hadLostChoice = Boolean(view.lostChoice)
    applyServerAlbums({ choice: data.choice, albums: data.albums }, { fromSave })
    if (hadLostChoice && !view.lostChoice && view.choiceJustSaved) {
      notify(liveChoiceText({ justSaved: true }), true)
    }
    const validIds = new Set(view.albums.map(a => a.id))
    for (const id of [...view.pickDrafts.keys()]) {
      if (!validIds.has(id)) {
        clearPickDraft(id)
        view.pickErrors.delete(id)
      } else {
        prunePickDraft(id)
        const draft = view.pickDrafts.get(id)
        if (draft && !draft.add.size && !draft.remove.size && !view.pickBusy.has(id) && view.pickErrors.has(id)) {
          view.pickErrors.delete(id)
        }
      }
    }
    if (view.albumId && !findAlbum(view.albumId)) {
      clearPickDraft(view.albumId)
      view.pickErrors.delete(view.albumId)
      view.detailErrors.delete(view.albumId)
      view.albumId = null
      view.picking = false
      setAddress(null, '/albums')
      notify('That album is no longer there.')
    }
    return true
  }

  // A slow answer can come once another screen shows, and then the address is that one's.
  function setAddress(state, address) {
    if (isShown()) history.replaceState(state, '', address)
  }

  function saveOverviewScroll() {
    if (!view.albumId) {
      view.overviewScroll = Math.max(0, Math.round(window.scrollY || 0))
      saveDraft(scrollDraftKey, String(view.overviewScroll))
    }
  }

  function askEmptyConfirm(opener, options) {
    confirmEmptyTv(opener, {
      ...options,
      formatError: error => albumErrorText(error, 'Couldn’t save this change. Try again.'),
      onAccessLost
    })
  }

  async function readFreshLibrary() {
    const seq = ++view.sequence
    view.refreshing = true
    try {
      const fresh = await api('/api/photos')
      if (!view.active) return { ok: false, stopped: true }
      if (view.sequence !== seq) return { ok: false, stale: true }
      tell({ list: fresh, failed: null })
      if (!applyLibraryData(fresh)) return { ok: false, stopped: true }
      return { ok: true }
    } catch (error) {
      if (!view.active) return { ok: false, stopped: true }
      if (error.message === 'access-denied') {
        await onAccessLost()
        return { ok: false, stopped: true }
      }
      if (view.sequence !== seq) return { ok: false, stale: true }
      view.offline = true
      return { ok: false, offline: true }
    } finally {
      if (view.sequence === seq) view.refreshing = false
    }
  }

  async function readFreshLibraryWithRetry(maxAttempts = 3) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const res = await readFreshLibrary()
      if (res.ok || res.stopped || res.offline) return res
    }
    return { ok: false, stale: true }
  }

  async function applyChoice(opener) {
    if (view.busyChoice || !view.choice || isChoiceDraftStale()) return
    const draft = effectiveChoice()
    if (draftMatchesServer(draft)) return
    const sentMode = draft.mode
    const sentAlbums = sentMode === 'albums' ? [...draft.albums] : []
    const sentVersion = view.choiceDraft?.baseVersion ?? view.choice.version
    view.busyChoice = true
    view.choiceError = ''
    view.choiceJustSaved = false
    view.lostChoice = null
    renderChoice()

    const matchesSent = () => {
      if (!view.choiceDraft) return true
      if (view.choiceDraft.mode !== sentMode) return false
      if (sentMode === 'all') return true
      return albumSetsEqual(view.choiceDraft.albums, sentAlbums)
    }

    async function refreshPlaysAfterChoice() {
      const res = await readFreshLibrary()
      return res.ok
    }

    async function sendChoice(version, allowEmpty = false) {
      const payload = { version, mode: sentMode, albums: sentAlbums }
      if (allowEmpty) payload.allowEmpty = true
      const result = await api('/api/tv-choice', payload)
      if (!view.active) return true
      if (matchesSent()) persistChoiceDraft(null)
      view.playsFresh = false
      applyServerAlbums(result, { fromSave: true })
      const refreshed = await refreshPlaysAfterChoice()
      if (!view.active) return true
      if (refreshed) {
        view.choiceJustSaved = true
        notify(liveChoiceText({ justSaved: true }), true)
      }
      render()
      return true
    }

    async function reconcileLostChoice() {
      const refreshed = await refreshPlaysAfterChoice()
      if (!view.active) return true
      if (refreshed) {
        if (serverMatchesChoice(sentMode, sentAlbums)) {
          if (matchesSent()) persistChoiceDraft(null)
          view.lostChoice = null
          view.choiceError = ''
          view.choiceJustSaved = true
          notify(liveChoiceText({ justSaved: true }), true)
          render()
          return true
        }
        if (view.choice && view.choice.version === sentVersion) {
          view.choiceError = 'Couldn’t confirm whether this was saved. Tap Apply to try again.'
        }
        render()
        return true
      }
      view.lostChoice = { mode: sentMode, albums: sentAlbums, baseVersion: sentVersion }
      view.choiceError = 'Couldn’t confirm whether this was saved. Check what’s shown and try again.'
      render()
      return false
    }

    function askEmpty(current, stale = false) {
      askEmptyConfirm(opener, {
        stale,
        async onConfirm(content) {
          try {
            await sendChoice(current.choice.version, true)
            closeModal(content)
          } catch (error) {
            if (!view.active) return
            if (error.status === undefined) {
              const checked = await reconcileLostChoice()
              if (checked && !view.choiceError && !isChoiceDraftStale()) {
                closeModal(content)
                return
              }
            }
            if (error.status === 409 && error.current) {
              applyServerAlbums(error.current, { fromSave: true, acceptDraftVersion: true })
              render()
              if (error.message === 'choice-changed') {
                try {
                  await sendChoice(error.current.choice.version, false)
                  closeModal(content)
                  return
                } catch (retryError) {
                  if (!view.active) return
                  if (retryError.status === 409 && retryError.current && retryError.message === 'nothing-to-show') {
                    applyServerAlbums(retryError.current, { fromSave: true, acceptDraftVersion: true })
                    render()
                    askEmpty(retryError.current, true)
                    return
                  }
                  throw retryError
                }
              }
              if (error.message === 'nothing-to-show') {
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
      await sendChoice(sentVersion, false)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === undefined) {
        await reconcileLostChoice()
        return
      }
      if (error.status === 409 && error.current) {
        const hadIds = new Set(sentAlbums)
        applyServerAlbums(error.current, { fromSave: true, acceptDraftVersion: true })
        if (error.message === 'nothing-to-show') {
          view.busyChoice = false
          render()
          askEmpty(error.current, false)
          return
        }
        if (serverMatchesChoice(sentMode, sentAlbums)) {
          if (matchesSent()) persistChoiceDraft(null)
          view.lostChoice = null
          view.choiceError = ''
          const refreshed = await refreshPlaysAfterChoice()
          if (view.active && refreshed) {
            view.choiceJustSaved = true
            notify(liveChoiceText({ justSaved: true }), true)
          }
          return
        }
        const surviving = new Set(error.current.albums.map(a => a.id))
        const dropped = [...hadIds].some(id => !surviving.has(id))
        const nowShowing = serverChoiceSummary()
        view.choiceError = dropped
          ? 'Someone else changed or removed an album. The TV is showing ' + nowShowing + '. Check the selection, then tap Apply again.'
          : 'Someone else changed what the TV shows to ' + nowShowing + '. Check the selection, then tap Apply again.'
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
    let closed = false // Closing doesn't stop an album that's on its way. The page still says how it ended.
    const discard = () => {
      closed = true
      saveDraft(createDraftKey, null)
    }
    const cancelBtn = button('Cancel', () => {
      discard()
      closeModal(form)
    })
    function fail(text) {
      err.textContent = text
      err.hidden = false
      if (closed) notify(text)
    }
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
      const hadNameBefore = view.albums.some(a => a.name.toLowerCase() === check.name.toLowerCase())
      submitBtn.disabled = true
      submitBtn.textContent = 'Creating…'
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
        if (error.status === undefined) {
          try {
            const latest = await api('/api/albums')
            if (!view.active) return
            applyServerAlbums(latest, { fromSave: true })
            render()
            if (!hadNameBefore && latest.albums.some(a => a.name.toLowerCase() === check.name.toLowerCase())) {
              saveDraft(createDraftKey, null)
              closeModal(form)
              notify('Album created.')
              void refresh('background')
              return
            }
          } catch {
            // Still offline; fall through to unconfirmed message.
          }
          fail('Couldn’t confirm whether this album was created. Check the list and try again.')
          return
        }
        if (error.status === 409 && error.current) {
          applyServerAlbums(error.current, { fromSave: true })
          render()
        }
        fail(albumErrorText(error, 'Couldn’t create this album. Try again.'))
      } finally {
        submitBtn.disabled = false
        submitBtn.textContent = 'Create album'
      }
    })
    openModal(opener, form, {
      focus: () => input.focus(),
      discard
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
      if (cancelBtn.disabled) return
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
      setDialogBusy(true, form)
      cancelBtn.disabled = true
      submitBtn.disabled = true
      submitBtn.textContent = 'Saving…'
      err.hidden = true
      try {
        const result = await api('/api/albums/' + album.id + '/rename', { version, name: check.name })
        if (!view.active) return
        saveDraft(draftKey, null)
        applyServerAlbums(result, { fromSave: true })
        setDialogBusy(false, form)
        closeModal(form)
        notify('Album renamed.')
        render()
        void refresh('background')
      } catch (error) {
        if (!view.active) return
        if (error.message === 'access-denied') {
          setDialogBusy(false, form)
          closeModal(form)
          await onAccessLost()
          return
        }
        if (error.status === undefined) {
          try {
            const latest = await api('/api/albums')
            if (!view.active) return
            applyServerAlbums(latest, { fromSave: true })
            render()
            const updated = latest.albums.find(a => a.id === album.id)
            if (!updated) {
              saveDraft(draftKey, null)
              setDialogBusy(false, form)
              closeModal(form)
              notify('That album was already removed.')
              return
            }
            version = updated.version
            if (updated.name === check.name) {
              saveDraft(draftKey, null)
              setDialogBusy(false, form)
              closeModal(form)
              notify('Album renamed.')
              void refresh('background')
              return
            }
          } catch {
            // Still offline; fall through to unconfirmed message.
          }
          err.textContent = 'Couldn’t confirm whether this rename was saved. Check the name and try again.'
          err.hidden = false
          return
        }
        if (error.status === 409 && error.current) {
          applyServerAlbums(error.current, { fromSave: true })
          render()
          const updated = error.current.albums.find(a => a.id === album.id)
          if (!updated) {
            saveDraft(draftKey, null)
            setDialogBusy(false, form)
            closeModal(form)
            notify('That album was already removed.')
            return
          }
          version = updated.version
          if (error.message === 'album-changed') {
            if (updated.name === check.name) {
              saveDraft(draftKey, null)
              setDialogBusy(false, form)
              closeModal(form)
              notify('Album renamed.')
              void refresh('background')
              return
            }
            err.textContent = 'Someone else renamed this album to “' + updated.name + '”. Tap Save name again to use your name.'
            err.hidden = false
            return
          }
        }
        err.textContent = albumErrorText(error, 'Couldn’t rename this album. Try again.')
        err.hidden = false
      } finally {
        setDialogBusy(false, form)
        cancelBtn.disabled = false
        submitBtn.disabled = false
        submitBtn.textContent = 'Save name'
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

    function finishLocalRemoval(result) {
      const idx = view.albums.findIndex(a => a.id === album.id)
      const prevAlbum = idx >= 0 ? view.albums[idx] : album
      const neighbor = idx >= 0 ? (view.albums[idx + 1] ?? view.albums[idx - 1] ?? null) : null
      view.removedNeighborId = neighbor?.id ?? null
      const expectedChoiceVersion = prevAlbum.onTv ? (view.choice?.version ?? 0) + 1 : (view.choice?.version ?? 0)
      const acceptOwnChoiceBump = Boolean(
        view.choiceDraft &&
        view.choice &&
        view.choiceDraft.baseVersion === view.choice.version &&
        result.choice.version === expectedChoiceVersion
      )
      applyServerAlbums(result, { fromSave: true, acceptDraftVersion: acceptOwnChoiceBump })
      for (const photo of allLibraryPhotos()) {
        if (Array.isArray(photo.albums)) photo.albums = photo.albums.filter(id => id !== album.id)
      }
      clearPickDraft(album.id)
      view.pickErrors.delete(album.id)
      view.detailErrors.delete(album.id)
      if (view.albumId === album.id) {
        view.albumId = null
        view.picking = false
        setAddress(null, '/albums')
      }
      notify('Album removed.')
      render()
      void refresh('background')
    }

    async function performRemove(allowEmpty = false, choiceVersion) {
      const payload = { version }
      if (allowEmpty) {
        payload.allowEmpty = true
        payload.choiceVersion = choiceVersion
      }
      const result = await api('/api/albums/' + album.id + '/remove', payload)
      if (!view.active) return true
      finishLocalRemoval(result)
      return true
    }

    async function reconcileLostRemove() {
      try {
        const latest = await api('/api/albums')
        if (!view.active) return true
        const stillThere = latest.albums.find(a => a.id === album.id)
        if (!stillThere) {
          finishLocalRemoval(latest)
          return true
        }
        applyServerAlbums(latest, { fromSave: true })
        version = stillThere.version
        render()
      } catch {
        // Still offline.
      }
      return false
    }

    function askEmptyRemove(current, stale = false) {
      const latest = current.albums.find(a => a.id === album.id)
      if (!latest) {
        notify('That album was already removed.')
        render()
        return
      }
      version = latest.version
      askEmptyConfirm(opener, {
        stale,
        workingLabel: 'Removing…',
        async onConfirm(confirmContent) {
          try {
            await performRemove(true, current.choice.version)
            setDialogBusy(false, confirmContent)
            closeModal(confirmContent)
          } catch (error) {
            if (!view.active) return
            if (error.status === undefined) {
              if (await reconcileLostRemove()) {
                setDialogBusy(false, confirmContent)
                closeModal(confirmContent)
                return
              }
            }
            if (error.status === 409 && error.current) {
              applyServerAlbums(error.current, { fromSave: true })
              render()
              const refreshed = error.current.albums.find(a => a.id === album.id)
              if (!refreshed) {
                setDialogBusy(false, confirmContent)
                closeModal(confirmContent)
                notify('That album was already removed.')
                return
              }
              version = refreshed.version
              if (error.message === 'choice-changed' || error.message === 'album-changed') {
                try {
                  await performRemove(false)
                  setDialogBusy(false, confirmContent)
                  closeModal(confirmContent)
                  return
                } catch (retryError) {
                  if (!view.active) return
                  if (retryError.status === 409 && retryError.current && retryError.message === 'nothing-to-show') {
                    applyServerAlbums(retryError.current, { fromSave: true })
                    render()
                    askEmptyRemove(retryError.current, true)
                    return
                  }
                  throw retryError
                }
              }
              if (error.message === 'nothing-to-show') {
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

    const cancelBtn = button('Cancel', () => {
      if (cancelBtn.disabled) return
      closeModal(content)
    })
    const confirmBtn = button('Remove album', async () => {
      if (confirmBtn.disabled) return
      setDialogBusy(true, content)
      cancelBtn.disabled = true
      confirmBtn.disabled = true
      confirmBtn.textContent = 'Removing…'
      err.hidden = true
      try {
        await performRemove(false)
        setDialogBusy(false, content)
        closeModal(content)
      } catch (error) {
        if (!view.active) return
        if (error.message === 'access-denied') {
          setDialogBusy(false, content)
          closeModal(content)
          await onAccessLost()
          return
        }
        if (error.status === undefined) {
          if (await reconcileLostRemove()) {
            setDialogBusy(false, content)
            closeModal(content)
            return
          }
          err.textContent = 'Couldn’t confirm whether this album was removed. Check the list and try again.'
          err.hidden = false
          return
        }
        if (error.status === 409 && error.current) {
          applyServerAlbums(error.current, { fromSave: true })
          render()
          if (error.message === 'nothing-to-show') {
            setDialogBusy(false, content)
            closeModal(content)
            askEmptyRemove(error.current, false)
            return
          }
          const updated = error.current.albums.find(a => a.id === album.id)
          if (!updated) {
            setDialogBusy(false, content)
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
          setDialogBusy(false, content)
          closeModal(content)
          notify('That album was already removed.')
          void refresh('background')
          return
        }
        err.textContent = albumErrorText(error, 'Couldn’t remove this album. Try again.')
        err.hidden = false
      } finally {
        setDialogBusy(false, content)
        cancelBtn.disabled = false
        confirmBtn.disabled = false
        confirmBtn.textContent = 'Remove album'
      }
    }, 'danger')
    actions.append(cancelBtn, confirmBtn)
    openModal(opener, content, { focus: () => cancelBtn.focus() })
  }

  function openAlbum(albumId) {
    saveOverviewScroll()
    view.lastOpenedAlbumId = albumId
    view.albumId = albumId
    view.picking = false
    view.detailLimit = ALBUM_PAGE_SIZE
    view.detailErrors.delete(albumId)
    history.pushState({ album: albumId }, '', '/albums#album=' + albumId)
    render(true)
  }

  function backToOverview() {
    if (!view.albumId) return
    view.lastOpenedAlbumId = view.albumId
    view.restoreOverviewScroll = true
    if (isShown() && history.state?.album === view.albumId && !view.picking) {
      history.back()
      return
    }
    view.albumId = null
    view.picking = false
    setAddress(null, '/albums')
    render(true)
  }

  function openPicker(albumId) {
    view.albumId = albumId
    view.picking = true
    view.pickFilter = 'all'
    view.pickLimit = ALBUM_PAGE_SIZE
    getPickDraft(albumId)
    history.pushState({ album: albumId, pick: true }, '', '/albums#album=' + albumId + '&pick=1')
    render(true)
  }

  function closePicker({ discard = false, forAlbumId = view.albumId } = {}) {
    if (discard && forAlbumId) {
      clearPickDraft(forAlbumId)
      view.pickErrors.delete(forAlbumId)
    }
    if (!view.picking || view.albumId !== forAlbumId) return
    view.picking = false
    if (isShown() && history.state?.pick) {
      history.back()
      return
    }
    if (view.albumId) setAddress({ album: view.albumId }, '/albums#album=' + view.albumId)
    else setAddress(null, '/albums')
    render(true)
  }

  function isPicked(albumId, photo) {
    const inServer = Array.isArray(photo.albums) && photo.albums.includes(albumId)
    const draft = view.pickDrafts.get(albumId)
    if (!draft) return inServer
    if (draft.add.has(photo.id)) return true
    if (draft.remove.has(photo.id)) return false
    return inServer
  }

  function togglePickPhoto(albumId, photo) {
    if (view.pickBusy.has(albumId)) return
    const draft = getPickDraft(albumId)
    const inServer = Array.isArray(photo.albums) && photo.albums.includes(albumId)
    const currentlyPicked = isPicked(albumId, photo)
    const nextPicked = !currentlyPicked
    if (nextPicked === inServer) {
      draft.add.delete(photo.id)
      draft.remove.delete(photo.id)
    } else if (nextPicked) {
      draft.remove.delete(photo.id)
      draft.add.add(photo.id)
    } else {
      draft.add.delete(photo.id)
      draft.remove.add(photo.id)
    }
    view.pickErrors.delete(albumId)
    persistPickDraft(albumId, draft)
    renderPicker()
  }

  function pendingPickChanges(albumId) {
    const draft = view.pickDrafts.get(albumId)
    if (!draft) return { toAdd: [], toRemove: [] }
    const byId = new Map(allLibraryPhotos().map(p => [p.id, p]))
    const toAdd = []
    for (const id of draft.add) {
      const photo = byId.get(id)
      if (photo && !(Array.isArray(photo.albums) && photo.albums.includes(albumId))) toAdd.push(id)
    }
    const toRemove = []
    for (const id of draft.remove) {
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
    if (!albumId || view.pickBusy.has(albumId)) return
    const albumName = findAlbum(albumId)?.name ?? 'album'
    const draft = getPickDraft(albumId)
    const { toAdd, toRemove } = pendingPickChanges(albumId)
    const totalChanges = toAdd.length + toRemove.length
    if (!totalChanges) return

    const batches = albumBuildBatches(toAdd, toRemove)
    let savedChanges = 0
    let totalIgnored = 0
    view.pickBusy.add(albumId)
    view.pickErrors.delete(albumId)
    renderPicker()

    const isSamePickerOpen = () => view.albumId === albumId && view.picking
    const currentAlbumName = () => findAlbum(albumId)?.name ?? albumName

    function reportPickFailure(message) {
      view.pickErrors.set(albumId, message)
      view.pickBusy.delete(albumId)
      if (isSamePickerOpen()) {
        renderPicker()
      } else {
        notify(currentAlbumName() + ': ' + message)
        render()
      }
    }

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
      for (const id of batch.add) draft.add.delete(id)
      for (const id of batch.remove) draft.remove.delete(id)
      persistPickDraft(albumId, draft)
      savedChanges += batch.add.length + batch.remove.length
      totalIgnored += result.ignored ?? 0
      return true
    }

    function finishPickerSave() {
      if (!view.active) return
      view.pickBusy.delete(albumId)
      clearPickDraft(albumId)
      view.pickErrors.delete(albumId)
      const name = currentAlbumName()
      if (isSamePickerOpen()) {
        const note = totalIgnored > 0
          ? 'Album updated. ' + totalIgnored + (totalIgnored === 1 ? ' photo was skipped.' : ' photos were skipped.')
          : 'Album updated.'
        notify(note)
        closePicker({ discard: true, forAlbumId: albumId })
      } else {
        const note = totalIgnored > 0
          ? 'Updated ' + name + '. ' + totalIgnored + (totalIgnored === 1 ? ' photo was skipped.' : ' photos were skipped.')
          : 'Updated ' + name + '.'
        notify(note)
        render()
      }
      void refresh('background')
    }

    async function reconcileLostBatch(batch) {
      const res = await readFreshLibraryWithRetry()
      if (res.stopped) return 'stopped'
      if (!res.ok) return res.offline ? 'offline' : 'unconfirmed'
      const byId = new Map(allLibraryPhotos().map(p => [p.id, p]))
      const addsDone = batch.add.every(id => {
        const p = byId.get(id)
        return !p || (Array.isArray(p.albums) && p.albums.includes(albumId))
      })
      const removesDone = batch.remove.every(id => {
        const p = byId.get(id)
        return !p || !(Array.isArray(p.albums) && p.albums.includes(albumId))
      })
      if (addsDone && removesDone) {
        savedChanges += batch.add.length + batch.remove.length
        return 'saved'
      }
      return 'unconfirmed'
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
            view.pickBusy.delete(albumId)
            await onAccessLost()
            return
          }
          if (error.status === undefined) {
            const outcome = await reconcileLostBatch(batch)
            if (outcome === 'stopped') {
              view.pickBusy.delete(albumId)
              return
            }
            if (outcome === 'saved') continue
            const pending = pendingPickChanges(albumId)
            const left = pending.toAdd.length + pending.toRemove.length
            if (left === 0) {
              finishPickerSave()
              return
            }
            reportPickFailure(savedChanges > 0
              ? 'Saved ' + savedChanges + ' of ' + totalChanges + ' changes. Couldn’t confirm the rest — tap Save changes to try again.'
              : 'Couldn’t confirm whether these changes were saved. Check the album and tap Save changes to try again.')
            return
          }
          if (error.status === 409 && error.current) {
            applyServerAlbums(error.current, { fromSave: true })
            if (error.message === 'nothing-to-show') {
              view.pickBusy.delete(albumId)
              if (isSamePickerOpen()) {
                renderPicker()
                askEmptyBatch(i, error.current, false)
              } else {
                reportPickFailure('No photos would play on the TV. Open this album to confirm.')
              }
              return
            }
          }
          const base = albumErrorText(error, 'Couldn’t save all changes. Try again.')
          const remaining = totalChanges - savedChanges
          reportPickFailure(savedChanges > 0
            ? 'Saved ' + savedChanges + ' of ' + totalChanges + ' changes. ' + remaining + ' not saved: ' + base
            : base)
          return
        }
      }
      finishPickerSave()
    }

    function askEmptyBatch(batchIndex, current, stale = false) {
      const batch = batches[batchIndex]
      askEmptyConfirm(opener, {
        stale,
        async onConfirm(content) {
          try {
            const ok = await sendBatch(batch, true, current.choice.version)
            setDialogBusy(false, content)
            closeModal(content)
            if (!ok) return
            view.pickBusy.add(albumId)
            if (isSamePickerOpen()) renderPicker()
            await runFrom(batchIndex + 1)
          } catch (error) {
            if (!view.active) return
            if (error.status === undefined) {
              const outcome = await reconcileLostBatch(batch)
              if (outcome === 'stopped') return
              if (outcome === 'saved') {
                setDialogBusy(false, content)
                closeModal(content)
                view.pickBusy.add(albumId)
                if (isSamePickerOpen()) renderPicker()
                await runFrom(batchIndex + 1)
                return
              }
            }
            if (error.status === 409 && error.current) {
              applyServerAlbums(error.current, { fromSave: true })
              if (isSamePickerOpen()) renderPicker()
              if (error.message === 'choice-changed') {
                try {
                  const ok = await sendBatch(batch, false)
                  setDialogBusy(false, content)
                  closeModal(content)
                  if (!ok) return
                  view.pickBusy.add(albumId)
                  if (isSamePickerOpen()) renderPicker()
                  await runFrom(batchIndex + 1)
                  return
                } catch (retryError) {
                  if (!view.active) return
                  if (retryError.status === 409 && retryError.current && retryError.message === 'nothing-to-show') {
                    applyServerAlbums(retryError.current, { fromSave: true })
                    if (isSamePickerOpen()) renderPicker()
                    askEmptyBatch(batchIndex, retryError.current, true)
                    return
                  }
                  throw retryError
                }
              }
              if (error.message === 'nothing-to-show') {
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
            view.pickErrors.set(albumId, 'Saved ' + savedChanges + ' of ' + totalChanges + ' changes. ' + remaining + ' not saved because no photos would play.')
          }
          if (isSamePickerOpen()) renderPicker()
          else render()
        }
      })
    }

    await runFrom(0)
  }

  async function removeSinglePhoto(opener, albumId, photo) {
    const busyKey = albumId + ':' + photo.id
    if (view.busyDetailPhoto.has(busyKey)) return
    const albumName = findAlbum(albumId)?.name ?? 'album'
    view.busyDetailPhoto.add(busyKey)
    view.detailErrors.delete(albumId)
    renderDetail()

    const isSameDetailOpen = () => view.albumId === albumId && !view.picking
    const currentAlbumName = () => findAlbum(albumId)?.name ?? albumName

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
      notify(isSameDetailOpen() ? 'Removed from album.' : 'Removed photo from ' + currentAlbumName() + '.')
      render()
      void refresh('background')
      return true
    }

    async function reconcileLostSingle() {
      const res = await readFreshLibraryWithRetry()
      if (res.stopped) return 'stopped'
      if (!res.ok) return res.offline ? 'offline' : 'unconfirmed'
      const latest = allLibraryPhotos().find(p => p.id === photo.id)
      if (!latest || !(Array.isArray(latest.albums) && latest.albums.includes(albumId))) {
        notify(isSameDetailOpen() ? 'Removed from album.' : 'Removed photo from ' + currentAlbumName() + '.')
        render()
        return 'removed'
      }
      return 'unconfirmed'
    }

    function askEmptySingle(current, stale = false) {
      askEmptyConfirm(opener, {
        stale,
        workingLabel: 'Removing…',
        async onConfirm(content) {
          try {
            await sendRemove(true, current.choice.version)
            setDialogBusy(false, content)
            closeModal(content)
          } catch (error) {
            if (!view.active) return
            if (error.status === undefined) {
              const outcome = await reconcileLostSingle()
              if (outcome === 'stopped') return
              if (outcome === 'removed') {
                setDialogBusy(false, content)
                closeModal(content)
                return
              }
            }
            if (error.status === 409 && error.current) {
              applyServerAlbums(error.current, { fromSave: true })
              render()
              if (error.message === 'choice-changed') {
                try {
                  await sendRemove(false)
                  setDialogBusy(false, content)
                  closeModal(content)
                  return
                } catch (retryError) {
                  if (!view.active) return
                  if (retryError.status === 409 && retryError.current && retryError.message === 'nothing-to-show') {
                    applyServerAlbums(retryError.current, { fromSave: true })
                    render()
                    askEmptySingle(retryError.current, true)
                    return
                  }
                  throw retryError
                }
              }
              if (error.message === 'nothing-to-show') {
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
      if (error.status === undefined) {
        const outcome = await reconcileLostSingle()
        if (outcome === 'stopped' || outcome === 'removed') return
        const msg = 'Couldn’t confirm whether that photo was removed. Check the album and try again.'
        view.detailErrors.set(albumId, msg)
        if (!isSameDetailOpen()) notify(currentAlbumName() + ': ' + msg)
        return
      }
      if (error.status === 409 && error.current) {
        applyServerAlbums(error.current, { fromSave: true })
        if (error.message === 'nothing-to-show') {
          view.busyDetailPhoto.delete(busyKey)
          render()
          if (isSameDetailOpen()) askEmptySingle(error.current, false)
          else notify(currentAlbumName() + ': No photos would play on the TV.')
          return
        }
      }
      const msg = albumErrorText(error, 'Couldn’t remove that photo from the album. Try again.')
      view.detailErrors.set(albumId, msg)
      if (!isSameDetailOpen()) notify(currentAlbumName() + ': ' + msg)
    } finally {
      view.busyDetailPhoto.delete(busyKey)
      if (view.active) render()
    }
  }

  function renderChoice() {
    if (!view.choice) return
    const current = effectiveChoice()
    const hasDraft = view.choiceDraft !== null && !draftMatchesServer(view.choiceDraft)
    const staleDraft = isChoiceDraftStale()
    allModeBtn.setAttribute('aria-pressed', String(current.mode === 'all'))
    albumsModeBtn.setAttribute('aria-pressed', String(current.mode === 'albums'))
    allModeBtn.disabled = view.busyChoice
    albumsModeBtn.disabled = view.busyChoice

    applyChoiceBtn.disabled = view.busyChoice || !hasDraft || staleDraft
    applyChoiceBtn.classList.toggle('tv-save-unchanged', !view.busyChoice && (!hasDraft || staleDraft))
    applyChoiceBtn.textContent = view.busyChoice ? 'Applying…' : 'Apply'
    keepDraftBtn.hidden = !staleDraft || view.busyChoice
    resetChoiceBtn.hidden = !hasDraft || view.busyChoice

    const hasError = Boolean(view.choiceError) || staleDraft
    const canShowPlaying = !view.offline && view.playsFresh
    choiceFeedback.classList.toggle('inline-error', hasError)
    choiceFeedback.classList.toggle('album-draft-note', !hasError && hasDraft)
    choiceFeedback.classList.toggle('tv-status', !hasError && !hasDraft && canShowPlaying && view.choiceJustSaved && playingPhotos().length > 0)
    if (staleDraft) {
      choiceFeedback.textContent = 'Someone else changed what the TV shows to ' + serverChoiceSummary() + '. Review your selection, then tap Keep my draft or Reset.'
    } else if (view.choiceError) {
      choiceFeedback.textContent = view.choiceError
    } else if (hasDraft) {
      choiceFeedback.textContent = 'Not on the TV yet — tap Apply to update the TV.'
    } else if (!canShowPlaying) {
      choiceFeedback.textContent = ''
    } else {
      choiceFeedback.textContent = liveChoiceText({ justSaved: view.choiceJustSaved })
    }

    choiceTickWrap.hidden = current.mode !== 'albums'
    if (current.mode === 'albums') {
      if (!view.albums.length) {
        choiceTickRows.clear()
        choiceTickList.replaceChildren()
        if (choiceTickWrap.firstChild !== choiceTickEmpty) choiceTickWrap.replaceChildren(choiceTickEmpty)
      } else {
        if (choiceTickWrap.firstChild !== choiceTickList) choiceTickWrap.replaceChildren(choiceTickList)
        const selected = new Set(current.albums)
        const albumIds = new Set(view.albums.map(a => a.id))
        for (const [id, entry] of choiceTickRows) {
          if (!albumIds.has(id)) {
            entry.item.remove()
            choiceTickRows.delete(id)
          }
        }
        for (const album of view.albums) {
          let entry = choiceTickRows.get(album.id)
          if (!entry) {
            const id = album.id
            const item = button('', () => toggleChoiceAlbum(id), 'album-tick')
            item.dataset.control = 'tick:' + id
            const label = node('span', album.name, 'album-tick-name')
            const meta = node('span', albumCountText(album.photos), 'details album-tick-meta')
            item.append(albumCheckBadge(node), label, meta)
            entry = { item, label, meta }
            choiceTickRows.set(id, entry)
          }
          const on = selected.has(album.id)
          const countText = albumCountText(album.photos)
          entry.item.disabled = view.busyChoice
          entry.item.setAttribute('aria-pressed', String(on))
          entry.item.setAttribute('aria-label', album.name + ', ' + countText + (on ? ', selected' : ''))
          if (entry.label.textContent !== album.name) entry.label.textContent = album.name
          if (entry.meta.textContent !== countText) entry.meta.textContent = countText
        }
        const inOrder = choiceTickList.children.length === view.albums.length &&
          view.albums.every((album, index) => choiceTickList.children[index] === choiceTickRows.get(album.id).item)
        if (!inOrder) {
          const activeControl = choiceTickList.contains(document.activeElement) ? document.activeElement.dataset.control : null
          const savedScroll = choiceTickList.scrollTop ?? 0
          choiceTickList.replaceChildren(...view.albums.map(album => choiceTickRows.get(album.id).item))
          if ('scrollTop' in choiceTickList) choiceTickList.scrollTop = savedScroll
          if (activeControl) findControlIn(choiceTickList, activeControl)?.focus({ preventScroll: true })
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

    const signature = JSON.stringify([
      view.choice?.mode ?? null,
      view.albums.map(album => [
        album.id,
        album.name,
        album.version,
        album.photos,
        album.leaves,
        view.choice?.mode === 'albums' && album.onTv && albumHasPlayingPhoto(album.id),
        albumPhotosFor(album.id).filter(p => !p.fileMissing).slice(0, 4).map(p => p.id)
      ])
    ])
    if (albumListEl.dataset.signature === signature) return
    albumListEl.dataset.signature = signature

    const activeControl = albumListEl.contains(document.activeElement) ? document.activeElement.dataset.control : null
    if (!view.albums.length) {
      const emptyBox = node('div', '', 'stack album-empty')
      emptyBox.append(node('p', 'No albums yet. Create one to group photos and choose what plays on the TV.'))
      albumListEl.replaceChildren(emptyBox)
      if (activeControl) createBtn.focus({ preventScroll: true })
      return
    }
    const list = node('ul', '', 'album-list')
    for (const album of view.albums) {
      const li = node('li', '', 'album-card')
      const body = node('div', '', 'album-card-main')
      const info = node('div', '', 'album-card-info')
      const title = node('strong', album.name, 'album-card-name')
      const onTv = view.choice?.mode === 'albums' && album.onTv && albumHasPlayingPhoto(album.id)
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
    if (activeControl) {
      const restored = findControlIn(albumListEl, activeControl) ??
        findControlIn(albumListEl, 'open:' + view.albums[0].id) ??
        createBtn
      restored?.focus({ preventScroll: true })
    }
  }

  function renderDetail(focusTop = false) {
    const album = findAlbum(view.albumId)
    if (!album) return
    const photos = albumPhotosFor(album.id)
    const visible = photos.slice(0, view.detailLimit)
    const playingOnTv = view.choice?.mode === 'albums' && album.onTv && albumHasPlayingPhoto(album.id)
    const detailError = view.detailErrors.get(album.id) ?? ''
    const signature = JSON.stringify([
      album.id, album.name, album.version, album.photos, album.leaves, playingOnTv, detailError,
      view.detailLimit, photos.length,
      visible.map(p => [p.id, p.state, Boolean(p.fileMissing), view.busyDetailPhoto.has(album.id + ':' + p.id)])
    ])
    if (!focusTop && detailWrap.dataset.signature === signature) return
    detailWrap.dataset.signature = signature

    const activeControl = !focusTop && detailWrap.contains(document.activeElement) ? document.activeElement.dataset.control : null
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
    const subtitle = node('p', albumCountText(album.photos) + (playingOnTv ? ' · Playing on the TV' : ''), 'details')

    const err = node('p', detailError, 'inline-error')
    err.role = 'status'
    err.hidden = !detailError

    let body
    if (!photos.length) {
      const emptyBtn = button('Add photos', () => openPicker(album.id), 'primary')
      emptyBtn.dataset.control = 'album-empty-add'
      body = panel(node('p', 'No photos in this album yet.'), emptyBtn)
    } else {
      const grid = node('div', '', 'photo-grid album-photo-grid')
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
        const busy = view.busyDetailPhoto.has(album.id + ':' + photo.id)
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
    } else if (activeControl) {
      const restored = findControlIn(detailWrap, activeControl) ??
        Array.from(detailWrap.querySelectorAll('[data-control]')).find(el => el.dataset.control.startsWith('album-remove-photo:')) ??
        backBtn
      restored?.focus({ preventScroll: true })
    }
  }

  function renderPicker(focusTop = false) {
    const album = findAlbum(view.albumId)
    if (!album) return
    const busy = view.pickBusy.has(album.id)
    const pickError = view.pickErrors.get(album.id) ?? ''
    const { toAdd, toRemove } = pendingPickChanges(album.id)
    const totalChanges = toAdd.length + toRemove.length

    pickerTitle.textContent = 'Choose photos for ' + album.name
    pickerErr.textContent = pickError
    pickerErr.hidden = !pickError

    for (const [key, tab] of pickerFilterButtons) {
      tab.setAttribute('aria-pressed', String(view.pickFilter === key))
    }

    const summaryParts = []
    if (toAdd.length) summaryParts.push(toAdd.length + ' to add')
    if (toRemove.length) summaryParts.push(toRemove.length + ' to remove')
    pickerSummary.textContent = summaryParts.length ? summaryParts.join(', ') : 'Tap photos to include in this album.'
    pickerCancelBtn.disabled = busy
    pickerSaveBtn.disabled = busy || !totalChanges
    pickerSaveBtn.textContent = busy ? 'Saving…' : 'Save changes'

    const library = allLibraryPhotos()
    const filtered = library.filter(photo => {
      if (view.pickFilter === 'shown') return photo.state === 'shown'
      if (view.pickFilter === 'hidden') return photo.state === 'hidden'
      if (view.pickFilter === 'selected') return isPicked(album.id, photo)
      return true
    })
    const visible = filtered.slice(0, view.pickLimit)
    const gridSignature = JSON.stringify([
      album.id,
      view.pickFilter,
      view.pickLimit,
      filtered.length,
      visible.map(p => [p.id, p.state, Boolean(p.fileMissing)])
    ])

    if (pickerBody.dataset.gridSignature !== gridSignature) {
      const activeControl = !focusTop && pickerBody.contains(document.activeElement) ? document.activeElement.dataset.control : null
      pickerBody.dataset.gridSignature = gridSignature
      pickerTileMap.clear()
      if (!filtered.length) {
        const emptyMsg = view.pickFilter === 'selected'
          ? 'No photos selected yet.'
          : view.pickFilter === 'hidden'
            ? 'No hidden photos.'
            : 'No photos in your library yet.'
        pickerBody.replaceChildren(panel(node('p', emptyMsg)))
      } else {
        const grid = node('div', '', 'photo-grid album-pick-grid')
        const currentAlbumId = album.id
        for (const [index, photo] of visible.entries()) {
          const photoId = photo.id
          const card = button('', () => {
            const latest = allLibraryPhotos().find(p => p.id === photoId)
            if (latest) togglePickPhoto(currentAlbumId, latest)
          }, 'photo-open album-pick-tile')
          card.dataset.control = 'pick:' + photoId
          if (photo.fileMissing) {
            card.append(node('span', 'File missing', 'album-thumb-missing'))
          } else {
            const img = node('img')
            img.alt = ''
            img.loading = 'lazy'
            img.decoding = 'async'
            img.src = '/api/photos/' + photoId + '/thumb'
            card.append(img)
          }
          card.append(albumCheckBadge(node, 'album-pick-check'))
          if (photo.state === 'hidden') card.append(node('span', 'Hidden', 'photo-out'))
          pickerTileMap.set(photoId, { card, index })
          grid.append(card)
        }
        const children = [grid]
        if (filtered.length > view.pickLimit) {
          const remaining = filtered.length - view.pickLimit
          const more = button('Show more (' + remaining + ' remaining)', () => {
            view.pickLimit += ALBUM_PAGE_SIZE
            renderPicker()
          })
          more.dataset.control = 'pick-show-more'
          children.push(more)
        }
        pickerBody.replaceChildren(...children)
      }
      if (activeControl) {
        const restored = findControlIn(pickerBody, activeControl) ??
          Array.from(pickerBody.querySelectorAll('[data-control]')).find(el => el.dataset.control.startsWith('pick:') && isElementVisible(el)) ??
          pickerFilterButtons.get(view.pickFilter)
        restored?.focus({ preventScroll: true })
      }
    }

    for (const photo of visible) {
      const entry = pickerTileMap.get(photo.id)
      if (!entry) continue
      const picked = isPicked(album.id, photo)
      entry.card.disabled = busy
      entry.card.setAttribute('aria-pressed', String(picked))
      entry.card.setAttribute('aria-label', 'Photo ' + (entry.index + 1) + (photo.state === 'hidden' ? ', hidden' : '') + (picked ? ', selected' : ''))
    }

    if (focusTop) {
      window.scrollTo(0, 0)
      pickerTitle.tabIndex = -1
      pickerTitle.focus({ preventScroll: true })
    }
  }

  function render(navigate = false) {
    if (!isShown()) navigate = false // The focus and the place belong to another screen.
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
      if (navigate) {
        if (view.restoreOverviewScroll) {
          view.restoreOverviewScroll = false
          window.scrollTo(0, view.overviewScroll)
          const opener = view.lastOpenedAlbumId ? findControlIn(albumListEl, 'open:' + view.lastOpenedAlbumId) : null
          ;(opener ?? heading).focus({ preventScroll: true })
        } else {
          heading.focus({ preventScroll: true })
        }
      }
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
      tell({ list: data, failed: null })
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
          : 'Couldn’t load albums.' + (error.reason ? ' ' + error.reason : ''), 'inline-error')
        line.role = 'status'
        const retry = button('Try again', () => void refresh('manual'))
        retry.dataset.control = 'albums-try-again'
        recovery.replaceChildren(line, retry)
      }
    } finally {
      if (view.sequence === sequence) view.refreshing = false
    }
  }

  function schedulePoll() {
    clearTimeout(view.timer)
    if (!view.active) return
    view.timer = setTimeout(() => {
      if (!view.active) return
      if (awake()) void refresh('background')
      schedulePoll()
    }, 3000)
  }

  function onHashChange() {
    const wasInDetail = Boolean(view.albumId)
    const prevAlbumId = view.albumId
    const parsed = albumParseHash()
    if (!wasInDetail && parsed.albumId) saveOverviewScroll()
    if (wasInDetail && !parsed.albumId) {
      view.lastOpenedAlbumId = prevAlbumId
      view.restoreOverviewScroll = true
    }
    view.albumId = parsed.albumId
    view.picking = parsed.picking
    if (view.albumId && view.picking) {
      getPickDraft(view.albumId)
      view.pickFilter = 'all'
      view.pickLimit = ALBUM_PAGE_SIZE
    }
    render(true)
  }

  function fallbackFocus(key) {
    if (!view.albumId) {
      if (view.removedNeighborId) {
        const neighborControl = findControlIn(albumListEl, 'open:' + view.removedNeighborId)
        view.removedNeighborId = null
        if (neighborControl) return neighborControl
      }
      if (view.albums.length) {
        const firstOpen = findControlIn(albumListEl, 'open:' + view.albums[0].id)
        if (firstOpen) return firstOpen
      }
      if (!createBtn.disabled) return createBtn
      return heading
    }
    if (view.picking) return pickerCancelBtn
    return findControlIn(detailWrap, 'album-back') ?? heading
  }

  main.replaceChildren(header, photoSections(), loading, recovery, offlineNotice, overviewWrap, detailWrap, pickerWrap)
  enterScreen(heading)
  void refresh('initial')
  schedulePoll()

  return {
    refresh: () => refresh('return'), // Somebody came back, so a look from before that doesn't count.
    onHashChange,
    // Another tab led here, with or without an album in the address.
    onShow() {
      const { albumId, picking } = albumParseHash()
      if (albumId !== view.albumId || picking !== view.picking) onHashChange()
    },
    onHide: saveOverviewScroll,
    fallbackFocus,
    stop() {
      if (isShown()) saveOverviewScroll()
      view.active = false
      clearTimeout(view.timer)
    }
  }
}
