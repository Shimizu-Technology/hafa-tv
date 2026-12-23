const REVIEW_POLL_MS = 3000
const REVIEW_TAP_GUARD_MS = 400
const REVIEW_PRELOAD_COUNT = 3
const REVIEW_RECENT_LIMIT = 10
const REVIEW_GUAM_OFFSET_MS = 10 * 60 * 60 * 1000
const REVIEW_DAY_MS = 24 * 60 * 60 * 1000

const reviewTakenFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
})
const reviewAddedYearFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Pacific/Guam'
})
const reviewAddedShortFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', timeZone: 'Pacific/Guam'
})
const reviewGuamYearFormat = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', timeZone: 'Pacific/Guam'
})

const REVIEW_IMMICH_TROUBLE = {
  unreachable: 'Can’t reach Immich. Your choices are saved.',
  'key-refused': 'Immich refused the key. An owner needs to set it again. Your choices are saved.',
  'sharing-off': 'Immich isn’t sharing photos any more. Your choices are saved.',
  unexpected: 'Immich answered in a way Hafa TV doesn’t know. Your choices are saved.'
}

const REVIEW_PAUSED_TROUBLE = {
  'low-space': 'Hafa TV is low on space. Your choices are saved.',
  'no-converter': 'Photos can’t be prepared right now. Your choices are saved.'
}

const REVIEW_FAILURE_REASON = {
  'too-big': 'Couldn’t prepare it: too big',
  'original-missing': 'Couldn’t prepare it: original file missing in Immich',
  unsupported: 'Couldn’t prepare it: unsupported format',
  damaged: 'Couldn’t prepare it: damaged file',
  'edit-not-ready': 'Couldn’t prepare it: edit isn’t ready yet',
  'could-not-prepare': 'Couldn’t prepare it'
}

function reviewGuamDay(ms) {
  return Math.floor((ms + REVIEW_GUAM_OFFSET_MS) / REVIEW_DAY_MS)
}

function reviewFormatAdded(added, nowMs) {
  const addedDay = reviewGuamDay(added)
  const today = reviewGuamDay(nowMs)
  if (addedDay === today) return 'added today'
  if (addedDay === today - 1) return 'added yesterday'
  const sameYear = reviewGuamYearFormat.format(added) === reviewGuamYearFormat.format(nowMs)
  return 'added ' + (sameYear ? reviewAddedShortFormat.format(added) : reviewAddedYearFormat.format(added))
}

function reviewFormatCaption(item, nowMs) {
  const hasTaken = typeof item?.taken === 'number'
  const hasAdded = typeof item?.added === 'number'
  if (hasTaken && hasAdded) {
    return 'Taken ' + reviewTakenFormat.format(item.taken) + ' · ' + reviewFormatAdded(item.added, nowMs)
  }
  if (hasTaken) return 'Taken ' + reviewTakenFormat.format(item.taken)
  if (hasAdded) {
    const addedText = reviewFormatAdded(item.added, nowMs)
    return addedText[0].toUpperCase() + addedText.slice(1)
  }
  return ''
}

function reviewFailureText(reason) {
  return REVIEW_FAILURE_REASON[reason] ?? 'Couldn’t prepare it'
}

function reviewWriteErrorText(error, fallback) {
  if (error?.status === undefined) return 'Couldn’t reach Hafa TV, so this may not have been saved. Try again.'
  return {
    'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
    'slow-down': 'Wait a minute and try again.',
    'invalid-version': 'This photo is out of date. Refreshing…',
    'not-found': 'That photo is no longer available.',
    'try-again': 'Couldn’t reach Hafa TV. Try again.'
  }[error.message] ?? fallback
}

function reviewDetach(element) {
  if (element?.parentElement) element.remove()
}

export function reviewScreen({
  node, box, panel, button, api, notify, viewer,
  now = () => Date.now(), showingAlbums, addToAlbum, openTab,
  onWaitingCount, onPhotoMutated, onAccessLost
}) {
  const view = {
    active: true,
    mode: 'hidden', // 'immich' | 'skipped' | 'hidden'
    loaded: false,
    data: null,
    offline: false,
    loadError: '',
    refreshing: false,
    needsRefresh: false,
    writeEpoch: 0,
    timer: null,
    checkingPending: false,

    // Display queue for single-photo review.
    queue: [],
    currentId: null,
    inFlight: new Map(), // id -> { action, item }
    decidedVersions: new Map(), // id -> version
    decidedSinceSnapshot: new Set(),
    approvedSinceSnapshot: new Set(),
    lostDecisions: new Map(), // id -> { action, item } whose reply was lost while offline
    imagePool: new Map(), // id -> { id, img, status: 'loading' | 'loaded' | 'error' }

    // Double-tap / unexpected-swap protection.
    tapGuard: false,
    tapGuardTimer: null,

    // Inline banner above the queue (refusal, two-owner conflict, undo race).
    banner: null, // { text, tone: 'error' | 'info', action?: { label, busy, onClick } }

    // Just now state.
    recent: [],
    recentRows: new Map(), // id -> { li, thumbWrap, thumbSrc, textEl, actionSlot, actionKey }
    busyRecent: new Set(),

    // Skipped ("From Immich" group) state.
    skippedLoaded: false,
    skippedLoading: false,
    skippedMoreLoading: false,
    skippedError: '',
    skippedNotice: '',
    skippedItems: [],
    skippedNext: null,
    skippedSeq: 0,
    skippedTiles: new Map(), // id -> { tile, frame, imgSrc, actionSlot, actionKey }
    busySkipped: new Set()
  }

  // --- Main "From Immich" tab wrapper ---
  const wrapper = node('section', '', 'review-panel stack')
  wrapper.hidden = true

  const statusBar = node('div', '', 'row review-status-bar')
  const approvingNote = node('p', '', 'review-approving-note')
  approvingNote.setAttribute('role', 'status')
  const topCheckBtn = button('Check now', () => void checkNow(), 'review-check-top')
  topCheckBtn.dataset.control = 'review-check-top'
  statusBar.append(approvingNote, topCheckBtn)
  statusBar.hidden = true

  const troubleWrap = node('div', '', 'review-trouble stack')
  troubleWrap.setAttribute('role', 'status')
  troubleWrap.hidden = true

  const offlineLine = node('p', '', 'inline-error review-offline')
  offlineLine.setAttribute('role', 'status')
  offlineLine.hidden = true

  const bannerWrap = node('div', '', 'review-banner')
  bannerWrap.setAttribute('role', 'status')
  bannerWrap.hidden = true

  const loadingLine = node('p', 'Loading photos from Immich…', 'review-loading')
  loadingLine.setAttribute('role', 'status')

  const recoveryWrap = node('div', '', 'stack review-recovery')
  recoveryWrap.hidden = true

  // Empty / not-set-up / waiting-for-next-batch panel
  const statePanel = panel()
  statePanel.classList.add('review-state-panel')
  statePanel.hidden = true
  const stateText = node('p', '')
  const emptyCheckBtn = button('Check now', () => void checkNow(), 'primary')
  emptyCheckBtn.dataset.control = 'review-check-empty'
  const stateActions = node('div', '', 'actions')
  stateActions.append(emptyCheckBtn)
  statePanel.append(stateText, stateActions)

  // Single-photo review card with fixed-position thumb buttons
  const card = node('article', '', 'review-card stack')
  card.hidden = true

  const stage = node('div', '', 'review-stage')
  const stageSlot = node('div', '', 'review-stage-slot')
  const stageOverlay = node('div', '', 'review-stage-overlay')
  stageOverlay.hidden = true
  const stageReason = node('p', '', 'review-stage-reason')
  stageReason.hidden = true
  stage.append(stageSlot, stageOverlay, stageReason)

  const captionLine = node('p', '', 'review-caption details')

  const skipBtn = button('Skip', () => void decide('skip'), 'review-btn-skip')
  skipBtn.dataset.control = 'review-skip'
  const approveBtn = button('Approve', () => void decide('approve'), 'primary review-btn-approve')
  approveBtn.dataset.control = 'review-approve'
  const cardActions = node('div', '', 'review-actions')
  cardActions.append(skipBtn, approveBtn)

  card.append(stage, captionLine, cardActions)

  // Hidden off-screen preload host for keeping the next 2 <img> elements alive.
  const preloadHost = node('div', '', 'review-preload')
  preloadHost.setAttribute('aria-hidden', 'true')

  // "Just now" panel
  const recentSection = panel()
  recentSection.classList.add('review-recent')
  recentSection.hidden = true
  const recentHeading = node('h2', 'Just now')
  const recentList = node('ul', '', 'rows review-recent-list')
  recentSection.append(recentHeading, recentList)

  wrapper.append(
    statusBar,
    troubleWrap,
    offlineLine,
    bannerWrap,
    loadingLine,
    recoveryWrap,
    statePanel,
    card,
    preloadHost,
    recentSection
  )

  // --- Skipped ("From Immich") group wrapper ---
  const skippedWrapper = node('section', '', 'review-skipped-section stack')
  skippedWrapper.hidden = true
  const skippedHeading = node('h2', 'From Immich')
  const skippedNoticeLine = node('p', '', 'details review-skipped-notice')
  skippedNoticeLine.setAttribute('role', 'status')
  skippedNoticeLine.hidden = true
  const skippedErrorLine = node('p', '', 'inline-error')
  skippedErrorLine.setAttribute('role', 'status')
  skippedErrorLine.hidden = true
  const skippedRetryBtn = button('Try again', () => void loadSkipped(false))
  skippedRetryBtn.dataset.control = 'review-skipped-retry'
  skippedRetryBtn.hidden = true
  const skippedLoadingLine = node('p', 'Loading skipped photos from Immich…', 'details')
  skippedLoadingLine.setAttribute('role', 'status')
  skippedLoadingLine.hidden = true
  const skippedGrid = node('div', '', 'photo-grid review-skipped-grid')
  const skippedMoreBtn = button('Show more', () => void loadSkipped(true))
  skippedMoreBtn.dataset.control = 'review-skipped-more'
  skippedMoreBtn.hidden = true
  skippedWrapper.append(
    skippedHeading,
    skippedNoticeLine,
    skippedErrorLine,
    skippedRetryBtn,
    skippedLoadingLine,
    skippedGrid,
    skippedMoreBtn
  )

  // --- Guard and helper functions ---

  function armTapGuard() {
    clearTimeout(view.tapGuardTimer)
    view.tapGuard = true
    view.tapGuardTimer = setTimeout(() => {
      view.tapGuardTimer = null
      view.tapGuard = false
      if (view.active && view.mode === 'immich') renderCardControls()
    }, REVIEW_TAP_GUARD_MS)
  }

  function clearTapGuard() {
    clearTimeout(view.tapGuardTimer)
    view.tapGuardTimer = null
    view.tapGuard = false
  }

  function effectiveWaiting() {
    if (!view.data) return 0
    const delta = view.inFlight.size + view.decidedSinceSnapshot.size
    return Math.max(view.queue.length, (view.data.waiting ?? 0) - delta)
  }

  // Only count approvals the server has confirmed, never unconfirmed taps in flight.
  function effectiveApproving() {
    if (!view.data) return 0
    return (view.data.approving ?? 0) + view.approvedSinceSnapshot.size
  }

  function waitingCount() {
    if (!view.loaded || !view.data || view.data.immich === 'not-set-up') return null
    return effectiveWaiting()
  }

  function setBanner(next) {
    view.banner = next
    renderBanner()
  }

  function clearImageEntry(entry) {
    if (!entry) return
    reviewDetach(entry.img)
    entry.img.src = ''
  }

  function clearImagePool() {
    for (const entry of view.imagePool.values()) {
      clearImageEntry(entry)
    }
    view.imagePool.clear()
    stageSlot.replaceChildren()
    preloadHost.replaceChildren()
  }

  function createImageEntry(id) {
    const img = node('img')
    img.alt = 'Photo from Immich'
    img.decoding = 'async'
    const entry = { id, img, status: 'loading' }
    img.addEventListener('load', () => {
      if (!view.active || view.imagePool.get(id) !== entry) return
      entry.status = 'loaded'
      if (view.mode === 'immich' && view.currentId === id) {
        renderCard()
      }
    })
    img.addEventListener('error', () => {
      if (!view.active || view.imagePool.get(id) !== entry) return
      entry.status = 'error'
      if (view.mode === 'immich' && view.currentId === id) {
        renderCard()
        void refresh('background')
      }
    })
    img.src = '/api/review/' + id + '/preview'
    view.imagePool.set(id, entry)
    return entry
  }

  function retryCurrentPicture() {
    const item = view.queue[0]
    if (!item) return
    const existing = view.imagePool.get(item.id)
    if (existing) {
      clearImageEntry(existing)
      view.imagePool.delete(item.id)
    }
    syncPreload()
    renderCard()
  }

  function syncPreload() {
    if (view.mode !== 'immich' || !view.active) {
      clearImagePool()
      return
    }
    const targets = view.queue.slice(0, REVIEW_PRELOAD_COUNT)
    const wantedIds = new Set(targets.map(item => item.id))

    // Evict any picture no longer in the active window (current + 2 ahead).
    for (const [id, entry] of [...view.imagePool.entries()]) {
      if (!wantedIds.has(id)) {
        clearImageEntry(entry)
        view.imagePool.delete(id)
      }
    }

    for (const item of targets) {
      if (!view.imagePool.has(item.id)) {
        createImageEntry(item.id)
      }
    }

    const headId = targets[0]?.id ?? null
    // Place preloaded (non-head) images into preloadHost, keeping their elements intact.
    for (const item of targets.slice(1)) {
      const entry = view.imagePool.get(item.id)
      if (!entry) continue
      if (entry.img.parentElement !== preloadHost) {
        reviewDetach(entry.img)
        preloadHost.append(entry.img)
      }
    }

    if (!headId) {
      stageSlot.replaceChildren()
    } else {
      const headEntry = view.imagePool.get(headId)
      if (headEntry && headEntry.status !== 'error') {
        if (stageSlot.firstChild !== headEntry.img) {
          reviewDetach(headEntry.img)
          stageSlot.replaceChildren(headEntry.img)
        }
      } else {
        // Keep the errored img out of stageSlot while showing the error overlay.
        if (headEntry && headEntry.img.parentElement === stageSlot) {
          reviewDetach(headEntry.img)
        }
        stageSlot.replaceChildren()
      }
    }
  }

  function mergeServerQueue(data) {
    const serverNext = Array.isArray(data.next) ? data.next : []
    const serverById = new Map(serverNext.map(item => [item.id, item]))

    // Prune decidedVersions for IDs the server no longer returns in next.
    for (const id of [...view.decidedVersions.keys()]) {
      if (!serverById.has(id) && !view.inFlight.has(id)) {
        view.decidedVersions.delete(id)
      }
    }

    const eligible = serverNext.filter(item => {
      if (view.inFlight.has(item.id)) return false
      const decidedVer = view.decidedVersions.get(item.id)
      if (decidedVer !== undefined && item.version <= decidedVer) return false
      return true
    })

    const previousHead = view.queue[0] ?? null
    const pinnedId = view.currentId
    const nextQueue = []

    if (pinnedId && !view.inFlight.has(pinnedId)) {
      const updatedPinned = eligible.find(item => item.id === pinnedId)
      if (updatedPinned) {
        // Keep the current on-screen photo pinned in front; new arrivals queue behind it.
        nextQueue.push(updatedPinned)
      } else if (previousHead && previousHead.id === pinnedId &&
          (data.waiting ?? 0) > serverNext.length &&
          !(view.decidedVersions.has(pinnedId) && previousHead.version <= view.decidedVersions.get(pinnedId))) {
        // Many new photos pushed the pinned photo out of the top-10 window: keep it on screen.
        nextQueue.push(previousHead)
      }
    }

    const placed = new Set(nextQueue.map(item => item.id))
    for (const item of eligible) {
      if (!placed.has(item.id)) {
        nextQueue.push(item)
        placed.add(item.id)
      }
    }

    const newHeadId = nextQueue[0]?.id ?? null
    const headChangedUnexpectedly = Boolean(pinnedId && newHeadId && pinnedId !== newHeadId && !view.inFlight.has(pinnedId))
    view.queue = nextQueue
    view.currentId = newHeadId
    if (headChangedUnexpectedly && view.mode === 'immich') {
      armTapGuard()
    }
  }

  function mergeRecentItem(item) {
    if (!item || !item.id) return
    if (item.state === 'waiting' && !item.reason) {
      view.recent = view.recent.filter(row => row.id !== item.id)
      return
    }
    const existing = view.recent.filter(row => row.id !== item.id)
    view.recent = [item, ...existing].slice(0, REVIEW_RECENT_LIMIT)
  }

  function replaceRecentItem(item) {
    if (!item || !item.id) return
    if (item.state === 'waiting' && !item.reason) {
      view.recent = view.recent.filter(row => row.id !== item.id)
      return
    }
    const idx = view.recent.findIndex(row => row.id === item.id)
    if (idx !== -1) {
      view.recent[idx] = item
    }
  }

  function removeSkippedItem(id) {
    view.skippedItems = view.skippedItems.filter(item => item.id !== id)
    const tile = view.skippedTiles.get(id)
    if (tile) {
      reviewDetach(tile.tile)
      view.skippedTiles.delete(id)
    }
  }

  function restorePhotoToFront(item, reasonText) {
    view.decidedVersions.delete(item.id)
    view.decidedSinceSnapshot.delete(item.id)
    view.approvedSinceSnapshot.delete(item.id)
    view.queue = [item, ...view.queue.filter(entry => entry.id !== item.id)]
    view.currentId = item.id
    armTapGuard()
    setBanner({ text: reasonText, tone: 'error' })
    syncPreload()
    renderAll()
    onWaitingCount?.()
  }

  function decisionSavedInSnapshot(data, item, action) {
    const recent = Array.isArray(data?.recent) ? data.recent : []
    const match = recent.find(r => r.id === item.id && r.version > item.version)
    if (!match) return false
    if (action === 'approve') return match.state === 'approving' || match.state === 'approved' || match.state === 'gone'
    if (action === 'skip') return match.state === 'skipped'
    return false
  }

  function settleLostDecisions(data) {
    if (!view.lostDecisions.size) return
    const nextList = Array.isArray(data.next) ? data.next : []
    for (const [id, lost] of [...view.lostDecisions.entries()]) {
      view.lostDecisions.delete(id)
      if (decisionSavedInSnapshot(data, lost.item, lost.action)) {
        if (view.banner?.forLostId === id) view.banner = null
      } else if (nextList.some(n => n.id === id && n.version === lost.item.version)) {
        restorePhotoToFront(lost.item, 'Couldn’t reach Hafa TV, so that choice wasn’t saved. Try again.')
      } else if (view.banner?.forLostId === id) {
        view.banner = { text: 'Couldn’t confirm that choice. The list is up to date.', tone: 'info' }
      }
    }
  }

  function applyOverviewSnapshot(data) {
    view.loaded = true
    view.offline = false
    view.loadError = ''
    view.data = data
    view.decidedSinceSnapshot.clear()
    view.approvedSinceSnapshot.clear()
    view.recent = Array.isArray(data.recent) ? data.recent.slice(0, REVIEW_RECENT_LIMIT) : []
    mergeServerQueue(data)
    settleLostDecisions(data)
    if (view.mode === 'immich') {
      syncPreload()
      renderAll()
    }
    onWaitingCount?.()
  }

  async function recoverLostDecision(item, action) {
    try {
      const fresh = await api('/api/review')
      if (!view.active || viewer.role !== 'owner') return
      view.writeEpoch += 1
      const savedByUs = decisionSavedInSnapshot(fresh, item, action)
      const stillWaiting = Array.isArray(fresh.next) &&
        fresh.next.some(n => n.id === item.id && n.version === item.version)
      if (savedByUs) {
        view.decidedVersions.set(item.id, item.version)
        applyOverviewSnapshot(fresh)
        return
      }
      applyOverviewSnapshot(fresh)
      if (stillWaiting) {
        restorePhotoToFront(item, 'Couldn’t reach Hafa TV, so that choice wasn’t saved. Try again.')
      } else {
        setBanner({ text: 'Couldn’t confirm that choice. The list is up to date.', tone: 'info' })
      }
    } catch (recheckError) {
      if (!view.active) return
      if (recheckError.message === 'access-denied') {
        await onAccessLost()
        return
      }
      view.offline = true
      view.lostDecisions.set(item.id, { action, item })
      setBanner({
        text: 'Couldn’t reach Hafa TV, so that choice may not have been saved. Checking again…',
        tone: 'error',
        forLostId: item.id
      })
      renderAll()
      onWaitingCount?.()
    }
  }

  async function recoverLostBack(item, source, expectedBanner) {
    try {
      const fresh = await api('/api/review')
      if (!view.active || viewer.role !== 'owner') return
      view.writeEpoch += 1
      const stillInOldState = Array.isArray(fresh.recent) &&
        fresh.recent.some(r => r.id === item.id && r.state === item.state && r.version === item.version)
      let skippedStillThere = false
      if (source === 'skipped') {
        const skippedFresh = await api('/api/review/skipped')
        if (!view.active || viewer.role !== 'owner') return
        const list = Array.isArray(skippedFresh.items) ? skippedFresh.items : []
        skippedStillThere = list.some(s => s.id === item.id && s.version === item.version)
        if (!skippedStillThere) removeSkippedItem(item.id)
      }
      const notSaved = source === 'skipped' ? skippedStillThere : stillInOldState
      applyOverviewSnapshot(fresh)
      if (notSaved) {
        if (source === 'skipped') {
          view.skippedNotice = 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.'
          renderSkipped()
        } else if (!expectedBanner || view.banner === expectedBanner) {
          setBanner({ text: 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.', tone: 'error' })
        }
        return
      }
      const inNext = Array.isArray(fresh.next) && fresh.next.some(n => n.id === item.id && n.version > item.version)
      const movedBack = inNext || !stillInOldState
      if (movedBack) {
        view.decidedVersions.delete(item.id)
        if (source === 'skipped') {
          view.skippedNotice = ''
          renderSkipped()
          notify('Moved back to From Immich.')
        } else {
          if (!expectedBanner || view.banner === expectedBanner) setBanner(null)
          notify('Moved back to From Immich.')
        }
      }
    } catch (recheckError) {
      if (!view.active) return
      if (recheckError.message === 'access-denied') {
        await onAccessLost()
        return
      }
      const msg = 'Couldn’t reach Hafa TV, so this may not have been saved. Try again.'
      if (source === 'skipped') {
        view.skippedNotice = msg
        renderSkipped()
      } else if (!expectedBanner || view.banner === expectedBanner) {
        setBanner({ text: msg, tone: 'error' })
      }
    }
  }

  async function recoverLostPhotoMutation(item, action, expectedBanner) {
    const photo = item.photo ?? item
    const expectedState = action === 'hide' ? 'hidden' : 'shown'
    try {
      const fresh = await api('/api/review')
      if (!view.active || viewer.role !== 'owner') return
      view.writeEpoch += 1
      applyOverviewSnapshot(fresh)
      const match = (Array.isArray(fresh.recent) ? fresh.recent : []).find(r => r.photo?.id === photo.id)
      if (match?.photo?.state === expectedState && match.photo.version > photo.version) {
        if (!expectedBanner || view.banner === expectedBanner) setBanner(null)
        notify(action === 'hide' ? 'Photo hidden.' : 'Photo restored.')
        onPhotoMutated?.()
      } else if (match?.photo?.state === photo.state && match.photo.version === photo.version) {
        if (!expectedBanner || view.banner === expectedBanner) {
          setBanner({ text: 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.', tone: 'error' })
        }
      } else {
        if (!expectedBanner || view.banner === expectedBanner) {
          setBanner({ text: 'Couldn’t confirm that change. The list is up to date.', tone: 'info' })
        }
        onPhotoMutated?.()
      }
    } catch (recheckError) {
      if (!view.active) return
      if (recheckError.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (!expectedBanner || view.banner === expectedBanner) {
        setBanner({ text: 'Couldn’t reach Hafa TV, so this may not have been saved. Try again.', tone: 'error' })
      }
    }
  }

  // --- Actions ---

  async function decide(action) {
    const item = view.queue[0]
    if (!view.active || !item || view.tapGuard || view.inFlight.has(item.id)) return
    const entry = view.imagePool.get(item.id)
    if (action === 'approve' && entry?.status !== 'loaded') return

    // Optimistic advance: move on immediately and protect the next photo from a double tap.
    view.queue = view.queue.slice(1)
    view.currentId = view.queue[0]?.id ?? null
    view.inFlight.set(item.id, { action, item })
    view.banner = null
    armTapGuard()
    syncPreload()
    renderAll()
    onWaitingCount?.()

    try {
      const result = await api('/api/review/' + item.id + '/' + action, { version: item.version })
      if (!view.active) return
      view.inFlight.delete(item.id)
      view.decidedVersions.set(item.id, item.version)
      view.decidedSinceSnapshot.add(item.id)
      if (action === 'approve') view.approvedSinceSnapshot.add(item.id)
      view.writeEpoch += 1
      mergeRecentItem(result)
      renderAll()
      onWaitingCount?.()
      requestPostWriteRefresh()
    } catch (error) {
      if (!view.active) return
      view.inFlight.delete(item.id)
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === undefined) {
        await recoverLostDecision(item, action)
        return
      }
      if (error.status === 409) {
        view.writeEpoch += 1
        handleDecisionConflict(item, action, error.current)
        requestPostWriteRefresh()
        return
      }
      if (error.message === 'not-found') {
        view.writeEpoch += 1
        setBanner({ text: 'That photo is no longer in Immich.', tone: 'info' })
        renderAll()
        onWaitingCount?.()
        requestPostWriteRefresh()
        return
      }
      // Explicit server refusal: bring the photo back with a plain reason.
      const reason = reviewWriteErrorText(error, 'Couldn’t save your choice. Try again.')
      restorePhotoToFront(item, reason)
      if (error.message === 'invalid-version') requestPostWriteRefresh()
    }
  }

  function handleDecisionConflict(item, action, current) {
    if (!current) {
      setBanner({ text: 'That photo changed before your choice was saved.', tone: 'info' })
      renderAll()
      onWaitingCount?.()
      return
    }
    view.decidedVersions.set(item.id, item.version)
    if (current.state === 'waiting') {
      // Another copy with the same SHA-1 was decided, or version bumped; silently refresh queue.
      view.decidedVersions.delete(item.id)
      renderAll()
      onWaitingCount?.()
      return
    }
    if (action === 'approve' && (current.state === 'approving' || current.state === 'approved')) {
      // Both owners approved: move on silently.
      renderAll()
      onWaitingCount?.()
      return
    }
    if (action === 'skip' && current.state === 'skipped') {
      // Both owners skipped: move on silently.
      renderAll()
      onWaitingCount?.()
      return
    }
    if (action === 'skip' && current.state === 'approving') {
      setBanner({
        text: 'Someone already approved this photo.',
        tone: 'info',
        action: {
          label: 'Undo',
          busy: false,
          onClick: () => void runBannerBack(current, 'Undo')
        }
      })
      renderAll()
      onWaitingCount?.()
      return
    }
    if (action === 'skip' && current.state === 'approved') {
      if (current.photo?.state === 'shown') {
        setBanner({
          text: 'Someone already approved this photo.',
          tone: 'info',
          action: {
            label: 'Hide',
            busy: false,
            onClick: () => void runBannerHide(current.photo)
          }
        })
      } else if (current.photo?.state === 'hidden') {
        setBanner({ text: 'Someone already approved this photo, and it’s hidden.', tone: 'info' })
      } else {
        setBanner({ text: 'Someone already approved this photo, and it was deleted from Hafa TV.', tone: 'info' })
      }
      renderAll()
      onWaitingCount?.()
      return
    }
    if (action === 'approve' && current.state === 'skipped') {
      setBanner({
        text: 'Someone already skipped this photo.',
        tone: 'info',
        action: {
          label: 'Bring back',
          busy: false,
          onClick: () => void runBannerBack(current, 'Bring back')
        }
      })
      renderAll()
      onWaitingCount?.()
      return
    }
    if (current.state === 'gone') {
      setBanner({ text: 'That photo is no longer in Immich.', tone: 'info' })
      renderAll()
      onWaitingCount?.()
      return
    }
    setBanner({ text: 'That photo changed before your choice was saved.', tone: 'info' })
    renderAll()
    onWaitingCount?.()
  }

  async function runBannerBack(item, label) {
    const activeBanner = view.banner
    if (!view.active || !activeBanner?.action || activeBanner.action.busy) return
    activeBanner.action.busy = true
    renderBanner()
    try {
      const updated = await api('/api/review/' + item.id + '/back', { version: item.version })
      if (!view.active) return
      view.writeEpoch += 1
      view.decidedVersions.delete(item.id)
      replaceRecentItem(updated)
      if (view.banner === activeBanner) setBanner(null)
      notify(label === 'Bring back' ? 'Brought back to From Immich.' : 'Undone.')
      requestPostWriteRefresh()
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === undefined) {
        await recoverLostBack(item, 'banner', activeBanner)
        return
      }
      if (error.status === 409) {
        view.writeEpoch += 1
        if (view.banner === activeBanner) handleBackConflict(error.current, label)
        else if (error.current) replaceRecentItem(error.current)
        requestPostWriteRefresh()
        return
      }
      if (view.banner === activeBanner) {
        setBanner({
          text: reviewWriteErrorText(error, 'Couldn’t undo that choice. Try again.'),
          tone: 'error'
        })
      }
    }
  }

  async function runBannerHide(photo) {
    const activeBanner = view.banner
    if (!view.active || !activeBanner?.action || activeBanner.action.busy) return
    activeBanner.action.busy = true
    renderBanner()
    try {
      await api('/api/photos/' + photo.id + '/hide', { version: photo.version })
      if (!view.active) return
      view.writeEpoch += 1
      if (view.banner === activeBanner) setBanner(null)
      notify('Photo hidden.')
      onPhotoMutated?.()
      requestPostWriteRefresh()
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === undefined) {
        await recoverLostPhotoMutation({ photo }, 'hide', activeBanner)
        return
      }
      if (error.status === 409) {
        if (view.banner === activeBanner) {
          setBanner({
            text: error.current?.state === 'hidden' ? 'This photo is already hidden.' : 'This photo has changed.',
            tone: 'info'
          })
        }
        onPhotoMutated?.()
        requestPostWriteRefresh()
        return
      }
      if (view.banner === activeBanner) {
        setBanner({
          text: reviewWriteErrorText(error, 'Couldn’t hide this photo. Try again.'),
          tone: 'error'
        })
      }
    }
  }

  function handleBackConflict(current, verb = 'Undo') {
    if (!current) {
      setBanner({ text: 'That photo changed before ' + verb + ' was saved.', tone: 'info' })
      renderAll()
      return
    }
    replaceRecentItem(current)
    if (current.state === 'approved') {
      if (current.reason === 'already-had') {
        setBanner({ text: 'You already have this photo.', tone: 'info' })
      } else if (current.photo?.state === 'shown') {
        setBanner({
          text: 'Already added to Hafa TV.',
          tone: 'info',
          action: {
            label: 'Hide',
            busy: false,
            onClick: () => void runBannerHide(current.photo)
          }
        })
      } else if (current.photo?.state === 'hidden') {
        setBanner({ text: 'Already added and hidden.', tone: 'info' })
      } else {
        setBanner({ text: 'Already deleted from Hafa TV.', tone: 'info' })
      }
    } else if (current.state === 'gone') {
      setBanner({ text: 'No longer in Immich, so it wasn’t added.', tone: 'info' })
    } else if (current.state === 'waiting') {
      setBanner({
        text: current.reason ? reviewFailureText(current.reason) + '.' : 'Already moved back to From Immich.',
        tone: 'info'
      })
    } else {
      setBanner({ text: 'That photo changed before ' + verb + ' was saved.', tone: 'info' })
    }
    renderAll()
  }

  async function undoRecent(item) {
    if (!view.active || view.busyRecent.has(item.id)) return
    view.busyRecent.add(item.id)
    renderRecent()
    try {
      const updated = await api('/api/review/' + item.id + '/back', { version: item.version })
      if (!view.active) return
      view.writeEpoch += 1
      view.decidedVersions.delete(item.id)
      replaceRecentItem(updated)
      removeSkippedItem(item.id)
      setBanner(null)
      notify('Moved back to From Immich.')
      renderAll()
      requestPostWriteRefresh()
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === undefined) {
        await recoverLostBack(item, 'recent')
        return
      }
      if (error.status === 409) {
        view.writeEpoch += 1
        handleBackConflict(error.current, 'Undo')
        requestPostWriteRefresh()
        return
      }
      setBanner({
        text: reviewWriteErrorText(error, 'Couldn’t undo that choice. Try again.'),
        tone: 'error'
      })
    } finally {
      view.busyRecent.delete(item.id)
      if (view.active) renderRecent()
    }
  }

  async function mutateRecentPhoto(item, action) {
    const photo = item.photo
    if (!view.active || !photo || view.busyRecent.has(item.id)) return
    view.busyRecent.add(item.id)
    renderRecent()
    try {
      const result = await api('/api/photos/' + photo.id + '/' + action, { version: photo.version })
      if (!view.active) return
      view.writeEpoch += 1
      replaceRecentItem({ ...item, photo: { ...photo, state: result.state, version: result.version } })
      setBanner(null)
      notify(action === 'hide' ? 'Photo hidden.' : 'Photo restored.')
      onPhotoMutated?.()
      renderRecent()
      requestPostWriteRefresh()
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === undefined) {
        await recoverLostPhotoMutation(item, action)
        return
      }
      if (error.status === 409 && error.current) {
        replaceRecentItem({ ...item, photo: { ...photo, state: error.current.state, version: error.current.version } })
        setBanner({
          text: action === 'hide' && error.current.state === 'hidden'
            ? 'This photo is already hidden.'
            : 'This photo has changed.',
          tone: 'info'
        })
        onPhotoMutated?.()
        requestPostWriteRefresh()
        return
      }
      if (error.message === 'not-found') {
        replaceRecentItem({ ...item, photo: null })
        setBanner({ text: 'This photo is no longer available.', tone: 'info' })
        onPhotoMutated?.()
        requestPostWriteRefresh()
        return
      }
      setBanner({
        text: reviewWriteErrorText(error, action === 'hide' ? 'Couldn’t hide this photo. Try again.' : 'Couldn’t restore this photo. Try again.'),
        tone: 'error'
      })
    } finally {
      view.busyRecent.delete(item.id)
      if (view.active) renderRecent()
    }
  }

  async function bringBackSkipped(item) {
    if (!view.active || view.busySkipped.has(item.id)) return
    view.busySkipped.add(item.id)
    view.skippedNotice = ''
    renderSkipped()
    try {
      await api('/api/review/' + item.id + '/back', { version: item.version })
      if (!view.active) return
      view.writeEpoch += 1
      view.decidedVersions.delete(item.id)
      removeSkippedItem(item.id)
      notify('Moved back to From Immich.')
      renderSkipped()
      onWaitingCount?.()
      requestPostWriteRefresh()
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === undefined) {
        await recoverLostBack(item, 'skipped')
        return
      }
      if (error.status === 409) {
        view.writeEpoch += 1
        if (error.current?.state === 'waiting') {
          removeSkippedItem(item.id)
          view.skippedNotice = 'Already moved back to From Immich.'
        } else if (error.current?.state === 'skipped') {
          removeSkippedItem(item.id)
          view.skippedNotice = 'This photo is already in Hafa TV, so it can’t be brought back.'
        } else {
          removeSkippedItem(item.id)
          view.skippedNotice = 'This photo already changed.'
        }
        renderSkipped()
        onWaitingCount?.()
        requestPostWriteRefresh()
        return
      }
      if (error.message === 'not-found') {
        removeSkippedItem(item.id)
        view.skippedNotice = 'This photo is no longer available.'
        renderSkipped()
        onWaitingCount?.()
        return
      }
      view.skippedNotice = reviewWriteErrorText(error, 'Couldn’t bring this photo back. Try again.')
      renderSkipped()
    } finally {
      view.busySkipped.delete(item.id)
      if (view.active) renderSkipped()
    }
  }

  async function checkNow() {
    if (!view.active || view.checkingPending || view.data?.checking) return
    view.checkingPending = true
    renderStatusAndState()
    try {
      const result = await api('/api/review/check', {})
      if (!view.active) return
      if (view.data) view.data.checking = Boolean(result.checking)
      requestPostWriteRefresh()
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      setBanner({
        text: reviewWriteErrorText(error, 'Couldn’t check Immich right now. Try again.'),
        tone: 'error'
      })
    } finally {
      view.checkingPending = false
      if (view.active) renderStatusAndState()
    }
  }

  // --- Rendering ---

  function renderTrouble() {
    const messages = []
    const immichMsg = REVIEW_IMMICH_TROUBLE[view.data?.immich]
    if (immichMsg) messages.push(immichMsg)
    const pausedMsg = REVIEW_PAUSED_TROUBLE[view.data?.paused]
    if (pausedMsg) messages.push(pausedMsg)
    troubleWrap.hidden = !messages.length
    const sig = messages.join('\n')
    if (troubleWrap.dataset.sig === sig) return
    troubleWrap.dataset.sig = sig
    troubleWrap.replaceChildren(...messages.map(text => node('p', text, 'review-trouble-line')))
  }

  function renderBanner() {
    if (!view.banner) {
      bannerWrap.hidden = true
      bannerWrap.replaceChildren()
      delete bannerWrap.dataset.sig
      return
    }
    bannerWrap.hidden = false
    bannerWrap.classList.toggle('review-banner-error', view.banner.tone === 'error')
    const sig = JSON.stringify([view.banner.text, view.banner.tone, view.banner.action?.label ?? null, Boolean(view.banner.action?.busy)])
    if (bannerWrap.dataset.sig === sig) return
    bannerWrap.dataset.sig = sig
    const line = node('p', view.banner.text, view.banner.tone === 'error' ? 'inline-error' : '')
    const parts = [line]
    if (view.banner.action) {
      const control = button(view.banner.action.label, () => view.banner.action.onClick(), 'review-banner-action')
      control.dataset.control = 'review-banner-action'
      control.disabled = Boolean(view.banner.action.busy)
      parts.push(control)
    }
    bannerWrap.replaceChildren(...parts)
  }

  function renderStatusAndState() {
    const notSetUp = view.data?.immich === 'not-set-up'
    const approving = effectiveApproving()
    const checking = Boolean(view.checkingPending || view.data?.checking)
    const hasQueue = view.queue.length > 0
    const showSavingState = view.loaded && !notSetUp && !hasQueue && view.inFlight.size > 0
    const showEmptyState = view.loaded && !notSetUp && !hasQueue && !showSavingState && effectiveWaiting() === 0
    const showRefillingState = view.loaded && !notSetUp && !hasQueue && !showSavingState && effectiveWaiting() > 0

    // Top status bar: approving count and Check now (when not already shown inside empty statePanel).
    approvingNote.textContent = approving > 0 ? approving + ' getting ready' : ''
    approvingNote.hidden = approving <= 0
    topCheckBtn.hidden = !view.loaded || notSetUp || showEmptyState
    topCheckBtn.disabled = checking
    topCheckBtn.textContent = checking ? 'Checking…' : 'Check now'
    statusBar.hidden = !view.loaded || (approving <= 0 && topCheckBtn.hidden)

    if (!view.loaded) {
      statePanel.hidden = true
      return
    }
    if (notSetUp) {
      statePanel.hidden = false
      stateText.textContent = 'Immich isn’t set up yet.'
      stateActions.hidden = true
      return
    }
    if (showSavingState) {
      statePanel.hidden = false
      stateText.textContent = 'Saving…'
      stateActions.hidden = true
      return
    }
    if (showEmptyState) {
      statePanel.hidden = false
      stateText.textContent = 'Nothing to review. New photos appear here a few minutes after your phone backs them up.'
      stateActions.hidden = false
      emptyCheckBtn.disabled = checking
      emptyCheckBtn.textContent = checking ? 'Checking…' : 'Check now'
      return
    }
    if (showRefillingState) {
      statePanel.hidden = false
      stateText.textContent = 'Loading next photos…'
      stateActions.hidden = true
      return
    }
    statePanel.hidden = true
  }

  function renderCardControls() {
    const item = view.queue[0]
    if (!item) {
      approveBtn.disabled = true
      skipBtn.disabled = true
      return
    }
    const entry = view.imagePool.get(item.id)
    const loaded = entry?.status === 'loaded'
    approveBtn.disabled = !loaded || view.tapGuard
    skipBtn.disabled = view.tapGuard
  }

  function renderCard() {
    const notSetUp = view.data?.immich === 'not-set-up'
    const item = !notSetUp ? view.queue[0] : null
    if (!view.loaded || !item) {
      card.hidden = true
      renderCardControls()
      return
    }
    card.hidden = false
    const entry = view.imagePool.get(item.id)
    const status = entry?.status ?? 'loading'

    if (status === 'error') {
      if (entry && entry.img.parentElement === stageSlot) reviewDetach(entry.img)
      stageSlot.replaceChildren()
      stageOverlay.hidden = false
      if (stageOverlay.dataset.state !== 'error:' + item.id) {
        stageOverlay.dataset.state = 'error:' + item.id
        const msg = node('p', 'This picture couldn’t load right now. It’ll be tried again later.')
        const retry = button('Retry picture', () => retryCurrentPicture())
        retry.dataset.control = 'review-retry-picture'
        stageOverlay.replaceChildren(msg, retry)
      }
    } else if (status === 'loading') {
      if (entry && stageSlot.firstChild !== entry.img) {
        reviewDetach(entry.img)
        stageSlot.replaceChildren(entry.img)
      }
      stageOverlay.hidden = false
      if (stageOverlay.dataset.state !== 'loading') {
        stageOverlay.dataset.state = 'loading'
        stageOverlay.replaceChildren(node('p', 'Loading picture…', 'details'))
      }
    } else {
      if (entry && stageSlot.firstChild !== entry.img) {
        reviewDetach(entry.img)
        stageSlot.replaceChildren(entry.img)
      }
      stageOverlay.hidden = true
      stageOverlay.replaceChildren()
      delete stageOverlay.dataset.state
    }

    if (item.reason) {
      stageReason.hidden = false
      stageReason.textContent = reviewFailureText(item.reason)
    } else {
      stageReason.hidden = true
      stageReason.textContent = ''
    }

    captionLine.textContent = reviewFormatCaption(item, now())
    renderCardControls()
  }

  function describeRecent(item) {
    if (item.state === 'approving') {
      return {
        text: 'Getting ready',
        action: { label: 'Undo', kind: 'undo' }
      }
    }
    if (item.state === 'skipped') {
      return {
        text: 'Skipped',
        action: { label: 'Undo', kind: 'undo' }
      }
    }
    if (item.state === 'waiting') {
      return { text: reviewFailureText(item.reason), action: null }
    }
    if (item.state === 'gone') {
      return { text: 'No longer in Immich, so it wasn’t added', action: null }
    }
    if (item.state === 'approved') {
      const photo = item.photo
      if (!photo) {
        return { text: 'Deleted from Hafa TV', action: null }
      }
      if (item.reason === 'already-had') {
        if (photo.state === 'hidden') {
          return { text: 'You already have this photo. It’s hidden', action: { label: 'Restore', kind: 'restore' } }
        }
        if (photo.state === 'waiting') {
          return { text: 'You already have this photo. It’s waiting for an owner', action: { label: 'Open Waiting', kind: 'open-waiting' } }
        }
        if (photo.state === 'skipped') {
          return { text: 'You already have this photo. It was skipped earlier', action: { label: 'Open Skipped', kind: 'open-skipped' } }
        }
        return { text: 'You already have this photo', action: null }
      }
      if (photo.state === 'hidden') {
        return { text: 'Hidden', action: { label: 'Restore', kind: 'restore' } }
      }
      if (photo.state === 'shown') {
        if (photo.plays === false) {
          const showing = showingAlbums?.()
          const text = showing
            ? 'Added. Not playing, because the TV is showing ' + showing
            : 'Added. Not playing, because no chosen album is playing'
          return { text, action: { label: 'Add to album', kind: 'add-to-album' } }
        }
        if (photo.inRotation === false) {
          return { text: 'Added, not in today’s rotation', action: { label: 'Hide', kind: 'hide' } }
        }
        return { text: 'Added', action: { label: 'Hide', kind: 'hide' } }
      }
    }
    return { text: '', action: null }
  }

  function recentThumbSrc(item) {
    if (item.state === 'approved' && item.photo?.id) {
      return '/api/photos/' + item.photo.id + '/thumb'
    }
    if (item.state === 'approving' || item.state === 'skipped' || item.state === 'waiting') {
      return '/api/review/' + item.id + '/thumb'
    }
    return null
  }

  function makePlainTile(label = '') {
    const tile = node('span', label, 'review-plain-tile')
    tile.setAttribute('aria-hidden', 'true')
    return tile
  }

  function renderRecent() {
    const items = view.recent.slice(0, REVIEW_RECENT_LIMIT)
    if (!view.loaded || !items.length) {
      recentSection.hidden = true
      for (const row of view.recentRows.values()) reviewDetach(row.li)
      view.recentRows.clear()
      recentList.replaceChildren()
      return
    }
    recentSection.hidden = false
    const activeControl = recentList.contains(document.activeElement) ? document.activeElement.dataset.control : null
    const keepIds = new Set(items.map(item => item.id))
    for (const [id, row] of [...view.recentRows.entries()]) {
      if (!keepIds.has(id)) {
        reviewDetach(row.li)
        view.recentRows.delete(id)
      }
    }

    let rebuiltAction = false
    const ordered = []
    for (const item of items) {
      let row = view.recentRows.get(item.id)
      if (!row) {
        const li = node('li', '', 'review-recent-item')
        const thumbWrap = node('div', '', 'review-recent-thumb')
        const info = node('div', '', 'review-recent-info')
        const textEl = node('p', '', 'review-recent-text')
        const metaEl = node('p', '', 'details review-recent-meta')
        info.append(textEl, metaEl)
        const actionSlot = node('div', '', 'review-recent-action')
        li.append(thumbWrap, info, actionSlot)
        row = { li, thumbWrap, thumbSrc: undefined, textEl, metaEl, actionSlot, actionKey: '' }
        view.recentRows.set(item.id, row)
      }

      const src = recentThumbSrc(item)
      if (row.thumbSrc !== src) {
        row.thumbSrc = src
        if (src) {
          const img = node('img')
          img.alt = ''
          img.loading = 'lazy'
          img.decoding = 'async'
          img.addEventListener('error', () => {
            if (row.thumbSrc === src) row.thumbWrap.replaceChildren(makePlainTile())
          })
          img.src = src
          row.thumbWrap.replaceChildren(img)
        } else {
          row.thumbWrap.replaceChildren(makePlainTile())
        }
      }

      const { text, action } = describeRecent(item)
      if (row.textEl.textContent !== text) row.textEl.textContent = text
      const caption = reviewFormatCaption(item, now())
      if (row.metaEl.textContent !== caption) row.metaEl.textContent = caption
      row.metaEl.hidden = !caption

      const busy = view.busyRecent.has(item.id)
      const actionKey = JSON.stringify([action?.kind ?? null, action?.label ?? null, item.version, item.photo?.version ?? null, busy])
      if (row.actionKey !== actionKey) {
        row.actionKey = actionKey
        rebuiltAction = true
        if (!action) {
          row.actionSlot.replaceChildren()
        } else {
          const control = button(action.label, event => {
            const opener = event.currentTarget
            if (action.kind === 'undo') void undoRecent(item)
            else if (action.kind === 'hide') void mutateRecentPhoto(item, 'hide')
            else if (action.kind === 'restore') void mutateRecentPhoto(item, 'restore')
            else if (action.kind === 'add-to-album') addToAlbum?.(item.photo, opener)
            else if (action.kind === 'open-waiting') openTab?.('waiting')
            else if (action.kind === 'open-skipped') openTab?.('skipped')
          })
          control.dataset.control = 'recent:' + item.id
          control.disabled = busy
          row.actionSlot.replaceChildren(control)
        }
      }
      ordered.push(row.li)
    }

    const sameOrder = recentList.children.length === ordered.length &&
      ordered.every((li, i) => recentList.children[i] === li)
    if (!sameOrder) {
      for (const li of ordered) reviewDetach(li)
      recentList.replaceChildren(...ordered)
    }
    if (activeControl && (rebuiltAction || !sameOrder)) {
      const target = Array.from(recentList.querySelectorAll('[data-control]')).find(el => el.dataset.control === activeControl)
      target?.focus({ preventScroll: true })
    }
  }

  function renderAll() {
    if (view.mode !== 'immich') return
    loadingLine.hidden = view.loaded || Boolean(view.loadError)
    if (!view.loaded && view.loadError) {
      recoveryWrap.hidden = false
      if (recoveryWrap.dataset.error !== view.loadError) {
        recoveryWrap.dataset.error = view.loadError
        const line = node('p', view.loadError, 'inline-error')
        line.role = 'status'
        const retry = button('Try again', () => void refresh('manual'))
        retry.dataset.control = 'review-try-again'
        recoveryWrap.replaceChildren(line, retry)
      }
    } else {
      recoveryWrap.hidden = true
      recoveryWrap.replaceChildren()
      delete recoveryWrap.dataset.error
    }

    offlineLine.hidden = !view.loaded || !view.offline
    offlineLine.textContent = view.offline ? 'Can’t reach Hafa TV. Trying again…' : ''

    renderTrouble()
    renderBanner()
    renderStatusAndState()
    renderCard()
    renderRecent()
  }

  function renderSkipped() {
    const visible = view.mode === 'skipped'
    const hasContent = view.skippedItems.length > 0 || view.skippedLoading || Boolean(view.skippedError) || Boolean(view.skippedNotice)
    skippedWrapper.hidden = !visible || !hasContent
    if (!visible) return

    skippedNoticeLine.hidden = !view.skippedNotice
    skippedNoticeLine.textContent = view.skippedNotice

    skippedErrorLine.hidden = !view.skippedError
    skippedErrorLine.textContent = view.skippedError
    skippedRetryBtn.hidden = !view.skippedError

    skippedLoadingLine.hidden = !view.skippedLoading || view.skippedItems.length > 0

    const keepIds = new Set(view.skippedItems.map(item => item.id))
    for (const [id, entry] of [...view.skippedTiles.entries()]) {
      if (!keepIds.has(id)) {
        reviewDetach(entry.tile)
        view.skippedTiles.delete(id)
      }
    }

    const ordered = []
    for (const item of view.skippedItems) {
      let entry = view.skippedTiles.get(item.id)
      if (!entry) {
        const tile = node('article', '', 'photo-tile review-skipped-tile')
        const frame = node('div', '', 'photo-frame review-skipped-frame')
        const img = node('img')
        img.alt = ''
        img.loading = 'lazy'
        img.decoding = 'async'
        img.addEventListener('error', () => {
          if (frame.firstChild === img) frame.replaceChildren(makePlainTile())
        })
        img.src = '/api/review/' + item.id + '/thumb'
        frame.append(img)
        const actionSlot = node('div', '', 'actions photo-actions')
        tile.append(frame, actionSlot)
        entry = { tile, frame, actionSlot, actionKey: '' }
        view.skippedTiles.set(item.id, entry)
      }
      const busy = view.busySkipped.has(item.id)
      const actionKey = item.version + ':' + String(busy)
      if (entry.actionKey !== actionKey) {
        entry.actionKey = actionKey
        const control = button(busy ? 'Bringing back…' : 'Bring back', () => void bringBackSkipped(item))
        control.dataset.control = 'skipped-back:' + item.id
        control.disabled = busy
        const caption = reviewFormatCaption(item, now())
        if (caption) control.setAttribute('aria-label', 'Bring back photo, ' + caption)
        entry.actionSlot.replaceChildren(control)
      }
      ordered.push(entry.tile)
    }

    const sameOrder = skippedGrid.children.length === ordered.length &&
      ordered.every((el, i) => skippedGrid.children[i] === el)
    if (!sameOrder) {
      for (const el of ordered) reviewDetach(el)
      skippedGrid.replaceChildren(...ordered)
    }

    skippedMoreBtn.hidden = !view.skippedNext
    skippedMoreBtn.disabled = view.skippedMoreLoading
    skippedMoreBtn.textContent = view.skippedMoreLoading ? 'Loading…' : 'Show more'
  }

  // --- Network & Polling ---

  function schedulePoll() {
    clearTimeout(view.timer)
    view.timer = null
    if (!view.active || viewer.role !== 'owner' || document.visibilityState !== 'visible') return
    if (view.refreshing) return
    view.timer = setTimeout(() => {
      view.timer = null
      if (!view.active || viewer.role !== 'owner' || document.visibilityState !== 'visible') return
      void refresh('background')
    }, REVIEW_POLL_MS)
  }

  function requestPostWriteRefresh() {
    if (!view.active || viewer.role !== 'owner') return
    if (view.refreshing) {
      view.needsRefresh = true
      return
    }
    void refresh('change')
  }

  async function refresh(mode = 'background') {
    if (!view.active || viewer.role !== 'owner') return
    if (view.refreshing) {
      if (mode !== 'background') view.needsRefresh = true
      return
    }
    clearTimeout(view.timer)
    view.timer = null
    const startEpoch = view.writeEpoch
    view.refreshing = true
    if (mode === 'manual' && !view.loaded) {
      view.loadError = ''
      renderAll()
    }
    try {
      const data = await api('/api/review')
      if (!view.active || viewer.role !== 'owner') return
      if (startEpoch !== view.writeEpoch) {
        // A write completed while this read was in flight; discard stale snapshot and re-read once.
        view.needsRefresh = true
        return
      }
      applyOverviewSnapshot(data)
    } catch (error) {
      if (!view.active || viewer.role !== 'owner') return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (view.loaded) {
        view.offline = true
      } else {
        view.loadError = error.message === 'photo-checking'
          ? 'Still updating the TV from an earlier change. Try again in a moment.'
          : 'Couldn’t load photos from Immich.'
      }
      if (view.mode === 'immich') renderAll()
    } finally {
      view.refreshing = false
      if (view.active && viewer.role === 'owner') {
        if (view.needsRefresh) {
          view.needsRefresh = false
          void refresh('change')
        } else {
          schedulePoll()
        }
      }
    }
    if (mode === 'manual' && view.mode === 'skipped') {
      void loadSkipped(false)
    }
  }

  async function loadSkipped(more = false) {
    if (!view.active || viewer.role !== 'owner') return
    if (more && (view.skippedMoreLoading || !view.skippedNext)) return
    if (!more && view.skippedLoading) return
    const seq = ++view.skippedSeq
    if (more) view.skippedMoreLoading = true
    else {
      view.skippedLoading = true
      view.skippedError = ''
    }
    renderSkipped()
    onWaitingCount?.()
    try {
      const path = more ? '/api/review/skipped/' + view.skippedNext : '/api/review/skipped'
      const result = await api(path)
      if (!view.active || viewer.role !== 'owner' || view.skippedSeq !== seq) return
      const incoming = Array.isArray(result.items) ? result.items : []
      if (more) {
        const seen = new Set(view.skippedItems.map(item => item.id))
        for (const item of incoming) {
          if (!seen.has(item.id)) {
            view.skippedItems.push(item)
            seen.add(item.id)
          }
        }
      } else {
        view.skippedItems = incoming
      }
      view.skippedNext = result.next ?? null
      view.skippedLoaded = true
      view.skippedError = ''
    } catch (error) {
      if (!view.active || viewer.role !== 'owner' || view.skippedSeq !== seq) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      view.skippedError = error.message === 'photo-checking'
        ? 'Still updating the TV from an earlier change. Try again in a moment.'
        : 'Couldn’t load skipped photos from Immich.'
    } finally {
      if (view.skippedSeq === seq) {
        view.skippedLoading = false
        view.skippedMoreLoading = false
        if (view.active && viewer.role === 'owner') {
          renderSkipped()
          onWaitingCount?.()
        }
      }
    }
  }

  function setMode(nextMode) {
    if (!view.active) return
    const prev = view.mode
    view.mode = nextMode
    wrapper.hidden = nextMode !== 'immich'
    if (nextMode === 'immich') {
      skippedWrapper.hidden = true
      syncPreload()
      renderAll()
      if (!view.loaded && !view.refreshing) void refresh('initial')
    } else if (nextMode === 'skipped') {
      clearImagePool()
      clearTapGuard()
      renderSkipped()
      if (prev !== 'skipped') void loadSkipped(false)
    } else {
      clearImagePool()
      clearTapGuard()
      skippedWrapper.hidden = true
    }
  }

  function onVisibilityChange() {
    if (!view.active || viewer.role !== 'owner') return
    if (document.visibilityState !== 'visible') {
      clearTimeout(view.timer)
      view.timer = null
    } else {
      void refresh('background')
    }
  }

  function onOnline() {
    if (!view.active || viewer.role !== 'owner') return
    if (document.visibilityState === 'visible') void refresh('background')
  }

  function stop() {
    view.active = false
    clearTimeout(view.timer)
    view.timer = null
    clearTapGuard()
    clearImagePool()
    for (const row of view.recentRows.values()) reviewDetach(row.li)
    view.recentRows.clear()
    for (const tile of view.skippedTiles.values()) reviewDetach(tile.tile)
    view.skippedTiles.clear()
  }

  // Kick off initial overview fetch for owners (only when visible; otherwise wait for visibilitychange).
  if (viewer.role === 'owner' && document.visibilityState === 'visible') {
    void refresh('initial')
  }

  return {
    wrapper,
    skippedWrapper,
    setMode,
    refresh,
    render() {
      if (view.mode === 'immich') renderAll()
      else if (view.mode === 'skipped') renderSkipped()
    },
    waitingCount,
    hasSkippedItems: () => view.skippedItems.length > 0 || view.skippedLoading || Boolean(view.skippedError) || Boolean(view.skippedNotice),
    onVisibilityChange,
    onOnline,
    stop
  }
}
