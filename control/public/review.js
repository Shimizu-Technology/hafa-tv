const REVIEW_POLL_MS = 3000
const REVIEW_TAP_GUARD_MS = 400
const REVIEW_UNSOLICITED_GUARD_MS = 700
const REVIEW_PICTURE_RETRY_MS = 30_000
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

function reviewFocusElement(element) {
  if (!element || !element.isConnected) return
  if (element.tag !== 'button' && element.tagName !== 'BUTTON') element.tabIndex = -1
  element.focus({ preventScroll: true })
}

function reviewSetAriaDisabled(element, disabled) {
  if (disabled) element.setAttribute('aria-disabled', 'true')
  else element.removeAttribute('aria-disabled')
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
    lastImmichStatus: null,
    offline: false,
    loadError: '',
    refreshing: false,
    needsRefresh: false,
    writeEpoch: 0,
    timer: null,
    retryTimer: null,
    checkingPending: false,

    // Display queue for single-photo review.
    queue: [],
    currentId: null,
    decidedElsewhereId: null,
    tapOrder: 0,
    inFlight: new Map(), // id -> { action, item, order }
    recoveringCount: 0,
    failedBatch: [], // [{ order, item, reason }]
    decidedVersions: new Map(), // id -> version
    decidedSinceSnapshot: new Set(),
    approvedSinceSnapshot: new Set(),
    ownSubmittedActions: new Map(), // id -> { action, version }
    lostDecisions: new Map(), // id -> { action, item, order }
    imagePool: new Map(), // id -> { id, img, status: 'loading' | 'loaded' | 'error', retriedAtFront }

    // Tap protection: bind photo ID at pointerdown/keydown, 400 ms double-tap guard, 700 ms post-load unsolicited guard.
    armedButton: null, // { action, id }
    tapGuard: false,
    tapGuardTimer: null,
    unsolicitedGuard: null, // { id, ready, timer }

    // Inline banner above the stage (refusal, two-owner conflict, lost-reply).
    banner: null,

    // Just now state.
    recent: [],
    recentRows: new Map(), // id -> { li, thumbWrap, thumbSrc, thumbFailed, textEl, metaEl, errEl, actionSlot, actionKey }
    recentErrors: new Map(), // id -> string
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
    skippedTiles: new Map(), // id -> { tile, frame, thumbFailed, actionSlot, actionKey }
    busySkipped: new Set()
  }

  // --- Main "From Immich" tab wrapper ---
  const wrapper = node('section', '', 'review-panel stack')
  wrapper.hidden = true

  const loadingLine = node('p', 'Loading photos from Immich…', 'review-loading')
  loadingLine.setAttribute('role', 'status')

  const recoveryWrap = node('div', '', 'stack review-recovery')
  recoveryWrap.hidden = true

  // Viewport wrapper holds ONLY notices, stage, caption/approving, and sticky thumb buttons (never covers Just now).
  const viewportWrap = node('div', '', 'review-viewport review-viewport-idle')

  const topNotices = node('div', '', 'review-top-notices stack')
  const troubleWrap = node('div', '', 'review-trouble stack')
  troubleWrap.setAttribute('role', 'status')
  troubleWrap.hidden = true

  const offlineLine = node('p', '', 'inline-error review-offline')
  offlineLine.setAttribute('role', 'status')
  offlineLine.hidden = true

  const bannerWrap = node('div', '', 'review-banner')
  bannerWrap.setAttribute('role', 'status')
  bannerWrap.hidden = true
  topNotices.append(troubleWrap, offlineLine, bannerWrap)

  const stage = node('div', '', 'review-stage')
  stage.hidden = true
  const stageSlot = node('div', '', 'review-stage-slot')
  const stageOverlay = node('div', '', 'review-stage-overlay')
  stageOverlay.hidden = true
  const stageReason = node('p', '', 'review-stage-reason')
  stageReason.hidden = true
  stage.append(stageSlot, stageOverlay, stageReason)

  const metaRow = node('div', '', 'review-meta-row')
  const captionLine = node('p', '', 'review-caption details')
  captionLine.hidden = true
  const approvingNote = node('p', '', 'review-approving-note')
  approvingNote.setAttribute('role', 'status')
  approvingNote.hidden = true
  metaRow.append(captionLine, approvingNote)

  function makeDecisionButton(label, action, className) {
    const control = node('button', label, className)
    control.type = 'button'
    control.dataset.control = 'review-' + action
    control.setAttribute('aria-disabled', 'true')
    control.addEventListener('pointerdown', () => {
      view.armedButton = { action, id: view.currentId }
    })
    control.addEventListener('pointercancel', () => {
      if (view.armedButton?.action === action) view.armedButton = null
    })
    control.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        view.armedButton = { action, id: view.currentId }
      }
    })
    control.addEventListener('click', () => {
      if (view.armedButton) {
        const armed = view.armedButton
        view.armedButton = null
        if (armed.action !== action || armed.id !== view.currentId) return
      }
      void decide(action)
    })
    return control
  }

  const skipBtn = makeDecisionButton('Skip', 'skip', 'review-btn-skip')
  const approveBtn = makeDecisionButton('Approve', 'approve', 'primary review-btn-approve')
  const cardActions = node('div', '', 'review-actions')
  cardActions.hidden = true
  cardActions.append(skipBtn, approveBtn)

  viewportWrap.append(topNotices, stage, metaRow, cardActions)

  // Empty / not-set-up / saving / refilling panel (outside active card viewport)
  const statePanel = panel()
  statePanel.classList.add('review-state-panel')
  statePanel.hidden = true
  const stateText = node('p', '')
  const emptyCheckBtn = button('Check now', () => void checkNow(), 'primary')
  emptyCheckBtn.dataset.control = 'review-check-empty'
  const stateActions = node('div', '', 'actions')
  stateActions.append(emptyCheckBtn)
  statePanel.append(stateText, stateActions)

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

  // Check now button sits after Just now (except on the empty screen).
  const footerCheckWrap = node('div', '', 'review-footer-actions')
  footerCheckWrap.hidden = true
  const footerCheckBtn = button('Check now', () => void checkNow())
  footerCheckBtn.dataset.control = 'review-check-footer'
  footerCheckWrap.append(footerCheckBtn)

  wrapper.append(
    loadingLine,
    recoveryWrap,
    viewportWrap,
    statePanel,
    preloadHost,
    recentSection,
    footerCheckWrap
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
  const skippedRetryBtn = button('Try again', () => void loadSkipped('reset'))
  skippedRetryBtn.dataset.control = 'review-skipped-retry'
  skippedRetryBtn.hidden = true
  const skippedLoadingLine = node('p', 'Loading skipped photos from Immich…', 'details')
  skippedLoadingLine.setAttribute('role', 'status')
  skippedLoadingLine.hidden = true
  const skippedGrid = node('div', '', 'photo-grid review-skipped-grid')
  const skippedMoreBtn = button('Show more', () => void loadSkipped('more'))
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

  function clearUnsolicitedGuard() {
    if (view.unsolicitedGuard?.timer) clearTimeout(view.unsolicitedGuard.timer)
    view.unsolicitedGuard = null
  }

  function startUnsolicitedCountdown(id) {
    const guard = view.unsolicitedGuard
    if (!guard || guard.id !== id || guard.ready || guard.timer) return
    guard.timer = setTimeout(() => {
      if (!view.unsolicitedGuard || view.unsolicitedGuard.id !== id) return
      view.unsolicitedGuard.timer = null
      view.unsolicitedGuard.ready = true
      if (view.active && view.mode === 'immich') renderCardControls()
    }, REVIEW_UNSOLICITED_GUARD_MS)
  }

  function armUnsolicitedGuard(id) {
    clearTapGuard()
    clearUnsolicitedGuard()
    if (!id) return
    view.unsolicitedGuard = { id, ready: false, timer: null }
    const entry = view.imagePool.get(id)
    if (entry && (entry.status === 'loaded' || entry.status === 'error')) {
      startUnsolicitedCountdown(id)
    }
  }

  function isUnsolicitedLocked(id) {
    return Boolean(view.unsolicitedGuard && view.unsolicitedGuard.id === id && !view.unsolicitedGuard.ready)
  }

  function canSkipCurrent() {
    const item = view.queue[0]
    if (!item || view.decidedElsewhereId === item.id) return false
    return !view.tapGuard && !isUnsolicitedLocked(item.id)
  }

  function canApproveCurrent() {
    const item = view.queue[0]
    if (!item || view.decidedElsewhereId === item.id) return false
    const entry = view.imagePool.get(item.id)
    return entry?.status === 'loaded' && !view.tapGuard && !isUnsolicitedLocked(item.id)
  }

  function effectiveWaiting() {
    if (!view.data) return 0
    const delta = view.inFlight.size + view.decidedSinceSnapshot.size
    const elsewhereExtra = view.decidedElsewhereId && view.queue[0]?.id === view.decidedElsewhereId ? 1 : 0
    return Math.max(view.queue.length - elsewhereExtra, (view.data.waiting ?? 0) - delta)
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

  function makePlainTile(label = '') {
    const tile = node('span', label, 'review-plain-tile')
    tile.setAttribute('aria-hidden', 'true')
    return tile
  }

  function recentThumbSrc(item) {
    if (!item) return null
    if (item.state === 'approved' && item.photo?.id) {
      return '/api/photos/' + item.photo.id + '/thumb'
    }
    if (item.state === 'approving' || item.state === 'skipped' || item.state === 'waiting') {
      return '/api/review/' + item.id + '/thumb'
    }
    return null
  }

  // --- Preview image pool & retries ---

  function clearImageEntry(entry) {
    if (!entry) return
    reviewDetach(entry.img)
    entry.img.src = ''
  }

  function clearImagePool() {
    clearTimeout(view.retryTimer)
    view.retryTimer = null
    for (const entry of view.imagePool.values()) {
      clearImageEntry(entry)
    }
    view.imagePool.clear()
    stageSlot.replaceChildren()
    preloadHost.replaceChildren()
  }

  function schedulePictureRetry() {
    clearTimeout(view.retryTimer)
    view.retryTimer = null
    if (!view.active || view.mode !== 'immich' || document.visibilityState !== 'visible') return
    const hasFailed = [...view.imagePool.values()].some(entry => entry.status === 'error')
    if (!hasFailed) return
    view.retryTimer = setTimeout(() => {
      view.retryTimer = null
      if (!view.active || view.mode !== 'immich' || document.visibilityState !== 'visible') return
      retryFailedPictures()
    }, REVIEW_PICTURE_RETRY_MS)
  }

  function createImageEntry(id, { retriedAtFront = false } = {}) {
    const img = node('img')
    img.alt = 'Photo from Immich'
    img.decoding = 'async'
    const entry = { id, img, status: 'loading', retriedAtFront }
    img.addEventListener('load', () => {
      if (!view.active || view.imagePool.get(id) !== entry) return
      entry.status = 'loaded'
      if (view.unsolicitedGuard?.id === id) startUnsolicitedCountdown(id)
      if (view.mode === 'immich' && view.currentId === id) {
        renderCard()
      }
      schedulePictureRetry()
    })
    img.addEventListener('error', () => {
      if (!view.active || view.imagePool.get(id) !== entry) return
      entry.status = 'error'
      if (view.unsolicitedGuard?.id === id) startUnsolicitedCountdown(id)
      if (view.mode === 'immich' && view.currentId === id) {
        renderCard()
        void refresh('background')
      }
      schedulePictureRetry()
    })
    img.src = '/api/review/' + id + '/preview'
    view.imagePool.set(id, entry)
    return entry
  }

  function retryPictureById(id, { retriedAtFront = true } = {}) {
    const existing = view.imagePool.get(id)
    if (existing) {
      clearImageEntry(existing)
      view.imagePool.delete(id)
    }
    createImageEntry(id, { retriedAtFront })
  }

  function retryFailedPictures({ frontOnly = false } = {}) {
    if (!view.active || view.mode !== 'immich') return
    let retriedAny = false
    for (const [id, entry] of [...view.imagePool.entries()]) {
      if (entry.status !== 'error') continue
      if (frontOnly && id !== view.currentId) continue
      retryPictureById(id, { retriedAtFront: id === view.currentId || entry.retriedAtFront })
      retriedAny = true
    }
    if (retriedAny) {
      syncPreload()
      renderCard()
    }
    schedulePictureRetry()
  }

  function retryCurrentPicture() {
    const item = view.queue[0]
    if (!item) return
    retryPictureById(item.id, { retriedAtFront: true })
    syncPreload()
    renderCard()
  }

  function retryFailedThumbs() {
    let touchedRecent = false
    for (const row of view.recentRows.values()) {
      if (row.thumbFailed) {
        row.thumbFailed = false
        row.thumbSrc = undefined
        touchedRecent = true
      }
    }
    if (touchedRecent && view.mode === 'immich') renderRecent()

    for (const [id, entry] of view.skippedTiles.entries()) {
      if (!entry.thumbFailed) continue
      entry.thumbFailed = false
      const img = node('img')
      img.alt = ''
      img.loading = 'lazy'
      img.decoding = 'async'
      img.addEventListener('error', () => {
        if (entry.frame.firstChild === img) {
          entry.thumbFailed = true
          entry.frame.replaceChildren(makePlainTile())
        }
      })
      img.src = '/api/review/' + id + '/thumb'
      entry.frame.replaceChildren(img)
    }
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

    const headId = targets[0]?.id ?? null
    for (const item of targets) {
      const existing = view.imagePool.get(item.id)
      if (!existing) {
        createImageEntry(item.id, { retriedAtFront: item.id === headId })
      } else if (item.id === headId && existing.status === 'error' && !existing.retriedAtFront) {
        // A preloaded picture that failed earlier gets retried once when it reaches the front.
        retryPictureById(item.id, { retriedAtFront: true })
      }
    }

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
        if (headEntry && headEntry.img.parentElement === stageSlot) {
          reviewDetach(headEntry.img)
        }
        stageSlot.replaceChildren()
      }
    }
    schedulePictureRetry()
  }

  // --- Queue merging & state updates ---

  function decidedByThisDevice(data, id, minVersion = 0) {
    const recent = Array.isArray(data?.recent) ? data.recent : []
    return recent.find(r => r.id === id && r.version > minVersion) ?? null
  }

  function reviewSortCompare(a, b) {
    const aFail = a?.reason ? 1 : 0
    const bFail = b?.reason ? 1 : 0
    if (aFail !== bFail) return aFail - bFail
    const aAdded = typeof a?.added === 'number' ? a.added : 0
    const bAdded = typeof b?.added === 'number' ? b.added : 0
    if (aAdded !== bAdded) return bAdded - aAdded
    const aId = a?.id ?? ''
    const bId = b?.id ?? ''
    return aId < bId ? 1 : aId > bId ? -1 : 0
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
      const decidedByUs = decidedByThisDevice(data, pinnedId, previousHead?.version ?? 0)
      if (updatedPinned) {
        nextQueue.push(updatedPinned)
        if (view.decidedElsewhereId === pinnedId) {
          view.decidedElsewhereId = null
          armUnsolicitedGuard(pinnedId)
        }
      } else if (decidedByUs) {
        // Our own delayed decision landed on the server; advance cleanly without claiming someone else did it.
        view.decidedElsewhereId = null
      } else if (previousHead && previousHead.id === pinnedId) {
        const tail = serverNext.at(-1)
        const pushedPastWindow = Boolean(
          tail &&
          (data.waiting ?? 0) > serverNext.length &&
          reviewSortCompare(previousHead, tail) > 0
        )
        if (pushedPastWindow) {
          // Many newer photos pushed the pinned photo past the top-10 window: keep it active on screen.
          nextQueue.push(previousHead)
        } else {
          // Someone else decided it (or it left Immich): NEVER swap out the photo the person is looking at!
          nextQueue.push(previousHead)
          view.decidedElsewhereId = pinnedId
        }
      }
    } else if (!pinnedId) {
      view.decidedElsewhereId = null
    }

    const placed = new Set(nextQueue.map(item => item.id))
    for (const item of eligible) {
      if (!placed.has(item.id)) {
        nextQueue.push(item)
        placed.add(item.id)
      }
    }

    view.queue = nextQueue
    view.currentId = nextQueue[0]?.id ?? null
  }

  function advanceFromElsewhere() {
    if (!view.active || !view.decidedElsewhereId) return
    const goneId = view.decidedElsewhereId
    view.decidedElsewhereId = null
    view.queue = view.queue.filter(item => item.id !== goneId)
    view.currentId = view.queue[0]?.id ?? null
    armTapGuard()
    syncPreload()
    renderAll()
    onWaitingCount?.()
    if (view.queue.length > 0) reviewFocusElement(skipBtn)
    else if (!emptyCheckBtn.hidden && !stateActions.hidden) reviewFocusElement(emptyCheckBtn)
    else reviewFocusElement(stateText)
  }

  function mergeRecentItem(item) {
    if (!item || !item.id) return
    view.recentErrors.delete(item.id)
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

  function queueFailedRestore(order, item, reason) {
    if (!view.failedBatch.some(entry => entry.item.id === item.id)) {
      view.failedBatch.push({ order, item, reason })
    }
    maybeFlushFailedBatch()
  }

  function maybeFlushFailedBatch() {
    if (view.inFlight.size > 0 || view.recoveringCount > 0) return
    if (!view.failedBatch.length) return
    const batch = [...view.failedBatch].sort((a, b) => a.order - b.order)
    view.failedBatch = []

    const batchIds = new Set(batch.map(entry => entry.item.id))
    for (const entry of batch) {
      view.decidedVersions.delete(entry.item.id)
      view.decidedSinceSnapshot.delete(entry.item.id)
      view.approvedSinceSnapshot.delete(entry.item.id)
    }
    view.decidedElsewhereId = null
    const restoredItems = batch.map(entry => entry.item)
    view.queue = [...restoredItems, ...view.queue.filter(item => !batchIds.has(item.id))]
    view.currentId = restoredItems[0].id
    armUnsolicitedGuard(restoredItems[0].id)

    const text = batch.length === 1
      ? batch[0].reason
      : batch.length + ' choices weren’t saved. Returned to the queue.'
    const versionMap = new Map(batch.map(entry => [entry.item.id, entry.item.version]))
    setBanner({
      text,
      tone: 'error',
      forNotSavedVersions: versionMap
    })
    syncPreload()
    renderAll()
    onWaitingCount?.()
  }

  function decisionSavedInSnapshot(data, item, action) {
    const match = decidedByThisDevice(data, item.id, item.version)
    if (!match) return false
    if (action === 'approve') return match.state === 'approving' || match.state === 'approved' || match.state === 'gone'
    if (action === 'skip') return match.state === 'skipped'
    return false
  }

  function reconcileBannerWithSnapshot(data) {
    const b = view.banner
    if (!b) return
    const nextList = Array.isArray(data.next) ? data.next : []
    const recentList = Array.isArray(data.recent) ? data.recent : []

    // Clear "Someone already approved/skipped" banner once that photo's state changes.
    if (b.forId) {
      if (nextList.some(n => n.id === b.forId)) {
        view.banner = null
        return
      }
      const recentMatch = recentList.find(r => r.id === b.forId)
      if (recentMatch) {
        const stateChanged = recentMatch.state !== b.forState || recentMatch.version !== b.forVersion
        const photoChanged = b.forPhotoId && (
          !recentMatch.photo ||
          recentMatch.photo.id !== b.forPhotoId ||
          recentMatch.photo.version !== b.forPhotoVersion
        )
        if (stateChanged || photoChanged) {
          view.banner = null
          return
        }
      } else if (b.forState === 'approving') {
        if ((data.approving ?? 0) > 0) {
          b.sawApproving = true
        } else if (b.sawApproving) {
          view.banner = null
          return
        }
      }
    }

    // Clear "wasn't saved" banner once recent shows those photos actually landed.
    if (b.forNotSavedVersions) {
      let remaining = 0
      for (const [id, ver] of [...b.forNotSavedVersions.entries()]) {
        if (decidedByThisDevice(data, id, ver)) {
          b.forNotSavedVersions.delete(id)
          view.failedBatch = view.failedBatch.filter(entry => entry.item.id !== id)
          if (view.queue.some(q => q.id === id)) {
            view.queue = view.queue.filter(q => q.id !== id)
            view.currentId = view.queue[0]?.id ?? null
          }
        } else {
          remaining++
        }
      }
      if (remaining === 0) {
        view.banner = null
      }
    }
  }

  function settleLostDecisions(data) {
    if (!view.lostDecisions.size) return
    const nextList = Array.isArray(data.next) ? data.next : []
    for (const [id, lost] of [...view.lostDecisions.entries()]) {
      view.lostDecisions.delete(id)
      if (decisionSavedInSnapshot(data, lost.item, lost.action)) {
        if (view.banner?.forLostId === id) view.banner = null
      } else if (nextList.some(n => n.id === id && n.version === lost.item.version)) {
        queueFailedRestore(lost.order, lost.item, 'Couldn’t reach Hafa TV, so that choice wasn’t saved. Try again.')
      } else if (view.banner?.forLostId === id) {
        view.banner = { text: 'Couldn’t confirm that choice. The list is up to date.', tone: 'info' }
      }
    }
  }

  function applyOverviewSnapshot(data) {
    const prevImmich = view.lastImmichStatus
    view.lastImmichStatus = data.immich
    view.loaded = true
    view.offline = false
    view.loadError = ''
    view.data = data
    view.decidedSinceSnapshot.clear()
    view.approvedSinceSnapshot.clear()

    // Clear row errors for any recent item whose state/version changed on the server.
    const nextRecent = Array.isArray(data.recent) ? data.recent.slice(0, REVIEW_RECENT_LIMIT) : []
    const prevById = new Map(view.recent.map(r => [r.id, r]))
    for (const item of nextRecent) {
      const prev = prevById.get(item.id)
      if (prev && (prev.state !== item.state || prev.version !== item.version || prev.photo?.version !== item.photo?.version)) {
        view.recentErrors.delete(item.id)
      }
    }
    view.recent = nextRecent

    mergeServerQueue(data)
    reconcileBannerWithSnapshot(data)
    settleLostDecisions(data)

    if (prevImmich && prevImmich !== 'ok' && data.immich === 'ok') {
      retryFailedPictures()
      retryFailedThumbs()
    }

    if (view.mode === 'immich') {
      syncPreload()
      renderAll()
    }
    onWaitingCount?.()
  }

  // --- Lost-reply recovery ---

  async function recoverLostDecision(item, action, order) {
    const startEpoch = view.writeEpoch
    view.recoveringCount += 1
    try {
      const fresh = await api('/api/review')
      if (!view.active || viewer.role !== 'owner') return
      // Drop stale re-check if a newer write or snapshot superseded it.
      if (view.writeEpoch !== startEpoch) return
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
        view.recoveringCount -= 1
        try {
          queueFailedRestore(order, item, 'Couldn’t reach Hafa TV, so that choice wasn’t saved. Try again.')
        } finally {
          view.recoveringCount += 1
        }
      } else {
        setBanner({ text: 'Couldn’t confirm that choice. The list is up to date.', tone: 'info' })
      }
    } catch (recheckError) {
      if (!view.active) return
      if (recheckError.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (view.writeEpoch !== startEpoch) return
      view.offline = true
      view.lostDecisions.set(item.id, { action, item, order })
      setBanner({
        text: 'Couldn’t reach Hafa TV, so that choice may not have been saved. Checking again…',
        tone: 'error',
        forLostId: item.id
      })
      renderAll()
      onWaitingCount?.()
    } finally {
      view.recoveringCount -= 1
      if (view.active) maybeFlushFailedBatch()
    }
  }

  function backConflictMessage(current, verb = 'Undo') {
    if (!current) return 'That photo changed before ' + verb + ' was saved.'
    if (current.state === 'approved') {
      if (current.reason === 'already-had') return 'You already have this photo.'
      if (current.photo?.state === 'shown') return 'Already added to Hafa TV.'
      if (current.photo?.state === 'hidden') return 'Already added and hidden.'
      return 'Already deleted from Hafa TV.'
    }
    if (current.state === 'gone') return 'No longer in Immich, so it wasn’t added.'
    if (current.state === 'waiting') {
      return current.reason ? reviewFailureText(current.reason) + '.' : 'Already moved back to From Immich.'
    }
    return 'That photo changed before ' + verb + ' was saved.'
  }

  async function recoverLostBack(item, source, expectedBanner) {
    const startEpoch = view.writeEpoch
    try {
      const fresh = await api('/api/review')
      if (!view.active || viewer.role !== 'owner') return
      if (view.writeEpoch !== startEpoch) return
      view.writeEpoch += 1
      applyOverviewSnapshot(fresh)

      // Claim success ONLY when fresh.next literally contains the photo with a higher version.
      const confirmedInNext = (Array.isArray(fresh.next) ? fresh.next : [])
        .some(n => n.id === item.id && n.version > item.version)
      if (confirmedInNext) {
        view.decidedVersions.delete(item.id)
        view.ownSubmittedActions.delete(item.id)
        if (source === 'skipped') {
          removeSkippedItem(item.id)
          view.skippedNotice = ''
          renderSkipped()
        } else if (source === 'recent') {
          view.recentErrors.delete(item.id)
          renderRecent()
        } else if (!expectedBanner || view.banner === expectedBanner) {
          setBanner(null)
        }
        notify('Moved back to From Immich.')
        return
      }

      const recentMatch = (Array.isArray(fresh.recent) ? fresh.recent : []).find(r => r.id === item.id)
      if (recentMatch && recentMatch.state === item.state && recentMatch.version === item.version) {
        const msg = 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.'
        reportBackMessage(item.id, source, msg, expectedBanner)
        return
      }
      if (recentMatch && (recentMatch.state === 'approved' || recentMatch.state === 'gone' || recentMatch.state === 'waiting')) {
        if (source === 'banner' && (!expectedBanner || view.banner === expectedBanner)) {
          handleBannerBackConflict(recentMatch, 'Undo')
        } else {
          reportBackMessage(item.id, source, backConflictMessage(recentMatch, 'Undo'), expectedBanner)
        }
        return
      }

      // For Skipped, check page 1 before falling back to uncertain message, and NEVER drop the tile.
      if (source === 'skipped') {
        try {
          const skippedFresh = await api('/api/review/skipped')
          if (!view.active || viewer.role !== 'owner') return
          const stillThere = (Array.isArray(skippedFresh.items) ? skippedFresh.items : [])
            .some(s => s.id === item.id && s.version === item.version)
          if (stillThere) {
            reportBackMessage(item.id, source, 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.', expectedBanner)
            return
          }
        } catch {
          // Fall through to uncertain message without dropping the tile.
        }
      }

      // Cannot confirm undo (e.g. item beyond top 10 waiting, beyond first 60 skipped, or other owner's photo).
      reportBackMessage(item.id, source, 'Couldn’t confirm that. Check Skipped.', expectedBanner)
    } catch (recheckError) {
      if (!view.active) return
      if (recheckError.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (view.writeEpoch !== startEpoch) return
      reportBackMessage(item.id, source, 'Couldn’t reach Hafa TV, so this may not have been saved. Try again.', expectedBanner)
    }
  }

  function reportBackMessage(id, source, msg, expectedBanner) {
    if (source === 'skipped') {
      view.skippedNotice = msg
      renderSkipped()
    } else if (source === 'recent') {
      view.recentErrors.set(id, msg)
      renderRecent()
    } else if (!expectedBanner || view.banner === expectedBanner) {
      setBanner({ text: msg, tone: 'error' })
    }
  }

  async function recoverLostPhotoMutation(item, action, source, expectedBanner) {
    const startEpoch = view.writeEpoch
    const photo = item.photo ?? item
    const expectedState = action === 'hide' ? 'hidden' : 'shown'
    try {
      const fresh = await api('/api/review')
      if (!view.active || viewer.role !== 'owner') return
      if (view.writeEpoch !== startEpoch) return
      view.writeEpoch += 1
      applyOverviewSnapshot(fresh)
      const match = (Array.isArray(fresh.recent) ? fresh.recent : []).find(r => r.photo?.id === photo.id)
      if (match?.photo?.state === expectedState && match.photo.version > photo.version) {
        if (source === 'recent') {
          view.recentErrors.delete(item.id)
          renderRecent()
        } else if (!expectedBanner || view.banner === expectedBanner) {
          setBanner(null)
        }
        notify(action === 'hide' ? 'Photo hidden.' : 'Photo restored.')
        onPhotoMutated?.()
      } else if (match?.photo?.state === photo.state && match.photo.version === photo.version) {
        const msg = 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.'
        if (source === 'recent') {
          view.recentErrors.set(item.id, msg)
          renderRecent()
        } else if (!expectedBanner || view.banner === expectedBanner) {
          setBanner({ text: msg, tone: 'error' })
        }
      } else {
        const msg = 'Couldn’t confirm that change. The list is up to date.'
        if (source === 'recent') {
          view.recentErrors.set(item.id, msg)
          renderRecent()
        } else if (!expectedBanner || view.banner === expectedBanner) {
          setBanner({ text: msg, tone: 'info' })
        }
        onPhotoMutated?.()
      }
    } catch (recheckError) {
      if (!view.active) return
      if (recheckError.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (view.writeEpoch !== startEpoch) return
      const msg = 'Couldn’t reach Hafa TV, so this may not have been saved. Try again.'
      if (source === 'recent') {
        view.recentErrors.set(item.id, msg)
        renderRecent()
      } else if (!expectedBanner || view.banner === expectedBanner) {
        setBanner({ text: msg, tone: 'error' })
      }
    }
  }

  // --- Actions ---

  async function decide(action) {
    const item = view.queue[0]
    if (!view.active || !item || view.inFlight.has(item.id)) return
    if (action === 'approve' ? !canApproveCurrent() : !canSkipCurrent()) return

    const order = ++view.tapOrder
    const wasFocusedInCard = stage.contains(document.activeElement) || cardActions.contains(document.activeElement)

    // Optimistic advance: move on immediately and protect the next photo from a double tap.
    clearUnsolicitedGuard()
    view.decidedElsewhereId = null
    view.queue = view.queue.slice(1)
    view.currentId = view.queue[0]?.id ?? null
    view.inFlight.set(item.id, { action, item, order })
    let sentSet = view.ownSubmittedActions.get(item.id)
    if (!sentSet) {
      sentSet = new Set()
      view.ownSubmittedActions.set(item.id, sentSet)
    }
    sentSet.add(action + ':' + item.version)
    view.banner = null
    armTapGuard()
    syncPreload()
    renderAll()
    onWaitingCount?.()

    // If the card just hid while focus was inside it, move focus sensibly rather than letting it drop to body.
    if (wasFocusedInCard && view.queue.length === 0) {
      if (!emptyCheckBtn.hidden && !stateActions.hidden) reviewFocusElement(emptyCheckBtn)
      else reviewFocusElement(stateText)
    }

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
      maybeFlushFailedBatch()
      requestPostWriteRefresh()
    } catch (error) {
      if (!view.active) return
      view.inFlight.delete(item.id)
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === undefined) {
        await recoverLostDecision(item, action, order)
        return
      }
      if (error.status === 409) {
        view.writeEpoch += 1
        handleDecisionConflict(item, action, error.current)
        maybeFlushFailedBatch()
        requestPostWriteRefresh()
        return
      }
      if (error.message === 'not-found') {
        view.writeEpoch += 1
        setBanner({ text: 'That photo is no longer in Immich.', tone: 'info' })
        renderAll()
        onWaitingCount?.()
        maybeFlushFailedBatch()
        requestPostWriteRefresh()
        return
      }
      // Explicit server refusal: coalesce with any other failing in-flight taps and return in one step.
      const reason = reviewWriteErrorText(error, 'Couldn’t save your choice. Try again.')
      queueFailedRestore(order, item, reason)
      if (error.message === 'invalid-version') requestPostWriteRefresh()
    }
  }

  function isOwnRecentChoice(item, current) {
    const match = view.recent.find(r => r.id === item.id)
    if (match && (match.state === current.state || match.version >= current.version)) return true
    const sentSet = view.ownSubmittedActions.get(item.id)
    if (!sentSet) return false
    if (sentSet.has('approve:' + item.version) && (current.state === 'approving' || current.state === 'approved')) return true
    if (sentSet.has('skip:' + item.version) && current.state === 'skipped') return true
    return false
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
      // Same choice: move on silently.
      renderAll()
      onWaitingCount?.()
      return
    }
    if (action === 'skip' && current.state === 'skipped') {
      // Same choice: move on silently.
      renderAll()
      onWaitingCount?.()
      return
    }

    const actor = isOwnRecentChoice(item, current) ? 'You' : 'Someone'
    const bannerMeta = {
      forId: current.id,
      forState: current.state,
      forVersion: current.version,
      forPhotoId: current.photo?.id ?? null,
      forPhotoVersion: current.photo?.version ?? null,
      sawApproving: current.state === 'approving' && (view.data?.approving ?? 0) > 0,
      thumbSrc: recentThumbSrc(current)
    }

    if (action === 'skip' && current.state === 'approving') {
      setBanner({
        ...bannerMeta,
        text: actor + ' already approved this photo.',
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
          ...bannerMeta,
          text: actor + ' already approved this photo.',
          tone: 'info',
          action: {
            label: 'Hide',
            busy: false,
            onClick: () => void runBannerHide(current.photo)
          }
        })
      } else if (current.photo?.state === 'hidden') {
        setBanner({ ...bannerMeta, text: actor + ' already approved this photo, and it’s hidden.', tone: 'info' })
      } else {
        setBanner({ ...bannerMeta, text: actor + ' already approved this photo, and it was deleted from Hafa TV.', tone: 'info' })
      }
      renderAll()
      onWaitingCount?.()
      return
    }
    if (action === 'approve' && current.state === 'skipped') {
      setBanner({
        ...bannerMeta,
        text: actor + ' already skipped this photo.',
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

  function handleBannerBackConflict(current, verb = 'Undo') {
    if (!current) {
      setBanner({ text: 'That photo changed before ' + verb + ' was saved.', tone: 'info' })
      renderAll()
      return
    }
    replaceRecentItem(current)
    if (current.state === 'approved' && current.reason !== 'already-had' && current.photo?.state === 'shown') {
      setBanner({
        forId: current.id,
        forState: current.state,
        forVersion: current.version,
        forPhotoId: current.photo.id,
        forPhotoVersion: current.photo.version,
        thumbSrc: recentThumbSrc(current),
        text: 'Already added to Hafa TV.',
        tone: 'info',
        action: {
          label: 'Hide',
          busy: false,
          onClick: () => void runBannerHide(current.photo)
        }
      })
    } else {
      setBanner({ text: backConflictMessage(current, verb), tone: 'info' })
    }
    renderAll()
  }

  async function runBannerBack(item, label) {
    const activeBanner = view.banner
    if (!view.active || !activeBanner?.action || activeBanner.action.busy) return
    const wasFocused = bannerWrap.contains(document.activeElement)
    activeBanner.action.busy = true
    renderBanner()
    try {
      const updated = await api('/api/review/' + item.id + '/back', { version: item.version })
      if (!view.active) return
      view.writeEpoch += 1
      view.decidedVersions.delete(item.id)
      view.ownSubmittedActions.delete(item.id)
      replaceRecentItem(updated)
      if (view.banner === activeBanner) setBanner(null)
      if (wasFocused) reviewFocusElement(view.queue.length ? skipBtn : emptyCheckBtn)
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
        if (view.banner === activeBanner) handleBannerBackConflict(error.current, label)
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
    const wasFocused = bannerWrap.contains(document.activeElement)
    activeBanner.action.busy = true
    renderBanner()
    try {
      await api('/api/photos/' + photo.id + '/hide', { version: photo.version })
      if (!view.active) return
      view.writeEpoch += 1
      if (view.banner === activeBanner) setBanner(null)
      if (wasFocused) reviewFocusElement(view.queue.length ? skipBtn : emptyCheckBtn)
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
        await recoverLostPhotoMutation({ photo }, 'hide', 'banner', activeBanner)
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

  function focusAfterRecentRemoval(removedIndex) {
    const controls = Array.from(recentList.querySelectorAll('[data-control]'))
    if (controls.length) {
      const next = controls[Math.min(removedIndex, controls.length - 1)]
      reviewFocusElement(next)
      return
    }
    if (view.queue.length) reviewFocusElement(skipBtn)
    else if (!emptyCheckBtn.hidden && !stateActions.hidden) reviewFocusElement(emptyCheckBtn)
    else reviewFocusElement(recentSection.hidden ? stateText : recentHeading)
  }

  async function undoRecent(item) {
    if (!view.active || view.busyRecent.has(item.id)) return
    const rowIndex = view.recent.findIndex(r => r.id === item.id)
    const wasFocused = view.recentRows.get(item.id)?.li.contains(document.activeElement) ?? false
    view.busyRecent.add(item.id)
    view.recentErrors.delete(item.id)
    renderRecent()
    try {
      const updated = await api('/api/review/' + item.id + '/back', { version: item.version })
      if (!view.active) return
      view.writeEpoch += 1
      view.decidedVersions.delete(item.id)
      view.ownSubmittedActions.delete(item.id)
      replaceRecentItem(updated)
      removeSkippedItem(item.id)
      notify('Moved back to From Immich.')
      renderAll()
      if (wasFocused) focusAfterRecentRemoval(Math.max(0, rowIndex))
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
        if (error.current) replaceRecentItem(error.current)
        view.recentErrors.set(item.id, backConflictMessage(error.current, 'Undo'))
        renderAll()
        requestPostWriteRefresh()
        return
      }
      view.recentErrors.set(item.id, reviewWriteErrorText(error, 'Couldn’t undo that choice. Try again.'))
      renderRecent()
    } finally {
      view.busyRecent.delete(item.id)
      if (view.active) renderRecent()
    }
  }

  async function mutateRecentPhoto(item, action) {
    const photo = item.photo
    if (!view.active || !photo || view.busyRecent.has(item.id)) return
    view.busyRecent.add(item.id)
    view.recentErrors.delete(item.id)
    renderRecent()
    try {
      const result = await api('/api/photos/' + photo.id + '/' + action, { version: photo.version })
      if (!view.active) return
      view.writeEpoch += 1
      replaceRecentItem({ ...item, photo: { ...photo, state: result.state, version: result.version } })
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
        await recoverLostPhotoMutation(item, action, 'recent')
        return
      }
      if (error.status === 409 && error.current) {
        replaceRecentItem({ ...item, photo: { ...photo, state: error.current.state, version: error.current.version } })
        view.recentErrors.set(item.id, action === 'hide' && error.current.state === 'hidden'
          ? 'This photo is already hidden.'
          : 'This photo has changed.')
        renderRecent()
        onPhotoMutated?.()
        requestPostWriteRefresh()
        return
      }
      if (error.message === 'not-found') {
        replaceRecentItem({ ...item, photo: null })
        view.recentErrors.set(item.id, 'This photo is no longer available.')
        renderRecent()
        onPhotoMutated?.()
        requestPostWriteRefresh()
        return
      }
      view.recentErrors.set(item.id, reviewWriteErrorText(
        error,
        action === 'hide' ? 'Couldn’t hide this photo. Try again.' : 'Couldn’t restore this photo. Try again.'
      ))
      renderRecent()
    } finally {
      view.busyRecent.delete(item.id)
      if (view.active) renderRecent()
    }
  }

  function focusAfterSkippedRemoval(removedIndex) {
    const controls = Array.from(skippedGrid.querySelectorAll('[data-control]'))
    if (controls.length) {
      reviewFocusElement(controls[Math.min(removedIndex, controls.length - 1)])
    } else if (!skippedMoreBtn.hidden) {
      reviewFocusElement(skippedMoreBtn)
    } else {
      reviewFocusElement(skippedHeading)
    }
  }

  async function bringBackSkipped(item) {
    if (!view.active || view.busySkipped.has(item.id)) return
    const tileIndex = view.skippedItems.findIndex(s => s.id === item.id)
    const wasFocused = view.skippedTiles.get(item.id)?.tile.contains(document.activeElement) ?? false
    view.busySkipped.add(item.id)
    view.skippedNotice = ''
    renderSkipped()
    try {
      await api('/api/review/' + item.id + '/back', { version: item.version })
      if (!view.active) return
      view.writeEpoch += 1
      view.decidedVersions.delete(item.id)
      view.ownSubmittedActions.delete(item.id)
      removeSkippedItem(item.id)
      notify('Moved back to From Immich.')
      renderSkipped()
      if (wasFocused) focusAfterSkippedRemoval(Math.max(0, tileIndex))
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
        if (wasFocused) focusAfterSkippedRemoval(Math.max(0, tileIndex))
        onWaitingCount?.()
        requestPostWriteRefresh()
        return
      }
      if (error.message === 'not-found') {
        removeSkippedItem(item.id)
        view.skippedNotice = 'This photo is no longer available.'
        renderSkipped()
        if (wasFocused) focusAfterSkippedRemoval(Math.max(0, tileIndex))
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
    const sig = JSON.stringify([
      view.banner.text,
      view.banner.tone,
      view.banner.thumbSrc ?? null,
      view.banner.action?.label ?? null,
      Boolean(view.banner.action?.busy)
    ])
    if (bannerWrap.dataset.sig === sig) return
    bannerWrap.dataset.sig = sig
    const parts = []
    if (view.banner.thumbSrc !== undefined) {
      const thumbWrap = node('div', '', 'review-banner-thumb')
      if (view.banner.thumbSrc) {
        const img = node('img')
        img.alt = ''
        img.decoding = 'async'
        img.addEventListener('error', () => {
          thumbWrap.replaceChildren(makePlainTile())
        })
        img.src = view.banner.thumbSrc
        thumbWrap.append(img)
      } else {
        thumbWrap.append(makePlainTile())
      }
      parts.push(thumbWrap)
    }
    const line = node('p', view.banner.text, view.banner.tone === 'error' ? 'inline-error' : '')
    parts.push(line)
    if (view.banner.action) {
      const control = button(view.banner.action.label, () => {
        if (!view.banner?.action?.busy) view.banner.action.onClick()
      }, 'review-banner-action')
      control.dataset.control = 'review-banner-action'
      reviewSetAriaDisabled(control, Boolean(view.banner.action.busy))
      parts.push(control)
    }
    bannerWrap.replaceChildren(...parts)
  }

  function renderStatusAndState() {
    const notSetUp = view.data?.immich === 'not-set-up'
    const approving = effectiveApproving()
    const checking = Boolean(view.checkingPending || view.data?.checking)
    const hasCard = view.loaded && !notSetUp && view.queue.length > 0
    const showSavingState = view.loaded && !notSetUp && !hasCard && view.inFlight.size > 0
    const showEmptyState = view.loaded && !notSetUp && !hasCard && !showSavingState && effectiveWaiting() === 0
    const showRefillingState = view.loaded && !notSetUp && !hasCard && !showSavingState && effectiveWaiting() > 0

    viewportWrap.classList.toggle('review-viewport-idle', !hasCard)

    approvingNote.textContent = approving > 0 ? approving + ' getting ready' : ''
    approvingNote.hidden = !view.loaded || approving <= 0

    // Put Check now after Just now, except on the empty screen (where it sits in statePanel).
    footerCheckWrap.hidden = !view.loaded || notSetUp || showEmptyState
    footerCheckBtn.disabled = checking
    footerCheckBtn.textContent = checking ? 'Checking…' : 'Check now'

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
      reviewSetAriaDisabled(approveBtn, true)
      reviewSetAriaDisabled(skipBtn, true)
      return
    }
    reviewSetAriaDisabled(approveBtn, !canApproveCurrent())
    reviewSetAriaDisabled(skipBtn, !canSkipCurrent())
  }

  function renderCard() {
    const notSetUp = view.data?.immich === 'not-set-up'
    const item = !notSetUp ? view.queue[0] : null
    const hasCard = Boolean(view.loaded && item)
    stage.hidden = !hasCard
    captionLine.hidden = !hasCard
    cardActions.hidden = !hasCard
    if (!hasCard) {
      renderCardControls()
      return
    }

    const entry = view.imagePool.get(item.id)
    const status = entry?.status ?? 'loading'
    const decidedElsewhere = view.decidedElsewhereId === item.id

    if (decidedElsewhere) {
      if (entry && entry.status !== 'error' && stageSlot.firstChild !== entry.img) {
        reviewDetach(entry.img)
        stageSlot.replaceChildren(entry.img)
      }
      stageOverlay.hidden = false
      stageOverlay.classList.toggle('review-stage-overlay-scrim', true)
      if (stageOverlay.dataset.state !== 'elsewhere:' + item.id) {
        stageOverlay.dataset.state = 'elsewhere:' + item.id
        const msg = node('p', 'Someone else already chose this one')
        const nextBtn = button('Next photo', () => advanceFromElsewhere(), 'primary')
        nextBtn.dataset.control = 'review-next-photo'
        stageOverlay.replaceChildren(msg, nextBtn)
      }
    } else if (status === 'error') {
      if (entry && entry.img.parentElement === stageSlot) reviewDetach(entry.img)
      stageSlot.replaceChildren()
      stageOverlay.hidden = false
      stageOverlay.classList.toggle('review-stage-overlay-scrim', false)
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
      stageOverlay.classList.toggle('review-stage-overlay-scrim', false)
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
      stageOverlay.classList.toggle('review-stage-overlay-scrim', false)
      stageOverlay.replaceChildren()
      delete stageOverlay.dataset.state
    }

    if (item.reason && !decidedElsewhere) {
      stageReason.hidden = false
      stageReason.textContent = reviewFailureText(item.reason)
    } else {
      stageReason.hidden = true
      stageReason.textContent = ''
    }

    const nextCaption = reviewFormatCaption(item, now())
    if (captionLine.textContent !== nextCaption) captionLine.textContent = nextCaption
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
        const errEl = node('p', '', 'inline-error review-recent-error')
        errEl.setAttribute('role', 'status')
        errEl.hidden = true
        info.append(textEl, metaEl, errEl)
        const actionSlot = node('div', '', 'review-recent-action')
        li.append(thumbWrap, info, actionSlot)
        row = { li, thumbWrap, thumbSrc: undefined, thumbFailed: false, textEl, metaEl, errEl, actionSlot, actionKey: '' }
        view.recentRows.set(item.id, row)
      }

      const src = recentThumbSrc(item)
      if (row.thumbSrc !== src) {
        row.thumbSrc = src
        row.thumbFailed = false
        if (src) {
          const img = node('img')
          img.alt = ''
          img.loading = 'lazy'
          img.decoding = 'async'
          img.addEventListener('error', () => {
            if (row.thumbSrc === src) {
              row.thumbFailed = true
              row.thumbWrap.replaceChildren(makePlainTile())
            }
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

      const rowError = view.recentErrors.get(item.id) ?? ''
      if (row.errEl.textContent !== rowError) row.errEl.textContent = rowError
      row.errEl.hidden = !rowError

      const busy = view.busyRecent.has(item.id)
      const actionKey = JSON.stringify([action?.kind ?? null, action?.label ?? null, item.version, item.photo?.version ?? null])
      if (row.actionKey !== actionKey) {
        row.actionKey = actionKey
        rebuiltAction = true
        if (!action) {
          row.actionSlot.replaceChildren()
        } else {
          const control = button(action.label, event => {
            if (view.busyRecent.has(item.id)) return
            const opener = event.currentTarget
            if (action.kind === 'undo') void undoRecent(item)
            else if (action.kind === 'hide') void mutateRecentPhoto(item, 'hide')
            else if (action.kind === 'restore') void mutateRecentPhoto(item, 'restore')
            else if (action.kind === 'add-to-album') addToAlbum?.(item.photo, opener)
            else if (action.kind === 'open-waiting') openTab?.('waiting')
            else if (action.kind === 'open-skipped') openTab?.('skipped')
          })
          control.dataset.control = 'recent:' + item.id
          control.setAttribute('aria-disabled', String(busy))
          row.actionSlot.replaceChildren(control)
        }
      } else if (action) {
        const control = row.actionSlot.firstChild
        if (control) control.setAttribute('aria-disabled', String(busy))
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
        const actionSlot = node('div', '', 'actions photo-actions')
        entry = { tile, frame, thumbFailed: false, actionSlot, actionKey: '' }
        img.addEventListener('error', () => {
          if (frame.firstChild === img) {
            entry.thumbFailed = true
            frame.replaceChildren(makePlainTile())
          }
        })
        img.src = '/api/review/' + item.id + '/thumb'
        frame.append(img)
        tile.append(frame, actionSlot)
        view.skippedTiles.set(item.id, entry)
      }
      const busy = view.busySkipped.has(item.id)
      const actionKey = String(item.version)
      if (entry.actionKey !== actionKey) {
        entry.actionKey = actionKey
        const control = button(busy ? 'Bringing back…' : 'Bring back', () => void bringBackSkipped(item))
        control.dataset.control = 'skipped-back:' + item.id
        control.setAttribute('aria-disabled', String(busy))
        const caption = reviewFormatCaption(item, now())
        if (caption) control.setAttribute('aria-label', 'Bring back photo, ' + caption)
        entry.actionSlot.replaceChildren(control)
      } else {
        const control = entry.actionSlot.firstChild
        if (control) {
          const label = busy ? 'Bringing back…' : 'Bring back'
          if (control.textContent !== label) control.textContent = label
          control.setAttribute('aria-disabled', String(busy))
        }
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
      void loadSkipped('reset')
    }
  }

  // mode: 'reset' (first load or manual Refresh), 'head' (re-enter tab preserving Show more pages), 'more' (Show more)
  async function loadSkipped(mode = 'reset') {
    if (!view.active || viewer.role !== 'owner') return
    if (mode === 'more' && (view.skippedMoreLoading || !view.skippedNext)) return
    if (mode !== 'more' && view.skippedLoading) return
    const seq = ++view.skippedSeq
    if (mode === 'more') view.skippedMoreLoading = true
    else {
      view.skippedLoading = true
      view.skippedError = ''
    }
    renderSkipped()
    onWaitingCount?.()
    try {
      const path = mode === 'more' ? '/api/review/skipped/' + view.skippedNext : '/api/review/skipped'
      const result = await api(path)
      if (!view.active || viewer.role !== 'owner' || view.skippedSeq !== seq) return
      const incoming = Array.isArray(result.items) ? result.items : []
      if (mode === 'more') {
        const seen = new Set(view.skippedItems.map(item => item.id))
        for (const item of incoming) {
          if (!seen.has(item.id)) {
            view.skippedItems.push(item)
            seen.add(item.id)
          }
        }
        view.skippedNext = result.next ?? null
      } else if (mode === 'head' && view.skippedLoaded) {
        // Keep all pages already opened with Show more, while prepending any newly skipped items.
        const incomingById = new Map(incoming.map(item => [item.id, item]))
        const existingIds = new Set(view.skippedItems.map(item => item.id))
        const newlySkipped = incoming.filter(item => !existingIds.has(item.id))
        const kept = view.skippedItems.map(item => incomingById.get(item.id) ?? item)
        view.skippedItems = [...newlySkipped, ...kept]
      } else {
        view.skippedItems = incoming
        view.skippedNext = result.next ?? null
      }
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
    document.body?.classList?.toggle('review-immich-active', nextMode === 'immich')
    if (nextMode === 'immich') {
      skippedWrapper.hidden = true
      syncPreload()
      if (prev !== 'immich') retryFailedThumbs()
      renderAll()
      if (!view.loaded && !view.refreshing) void refresh('initial')
    } else if (nextMode === 'skipped') {
      clearImagePool()
      clearTapGuard()
      clearUnsolicitedGuard()
      if (prev !== 'skipped') retryFailedThumbs()
      renderSkipped()
      if (prev !== 'skipped') {
        void loadSkipped(view.skippedLoaded ? 'head' : 'reset')
      }
    } else {
      clearImagePool()
      clearTapGuard()
      clearUnsolicitedGuard()
      skippedWrapper.hidden = true
    }
  }

  function onVisibilityChange() {
    if (!view.active || viewer.role !== 'owner') return
    if (document.visibilityState !== 'visible') {
      clearTimeout(view.timer)
      view.timer = null
      clearTimeout(view.retryTimer)
      view.retryTimer = null
    } else {
      void refresh('background')
      schedulePictureRetry()
    }
  }

  function onOnline() {
    if (!view.active || viewer.role !== 'owner') return
    if (document.visibilityState === 'visible') {
      void refresh('background')
      retryFailedPictures()
    }
  }

  function stop() {
    view.active = false
    document.body?.classList?.toggle('review-immich-active', false)
    clearTimeout(view.timer)
    view.timer = null
    clearTimeout(view.retryTimer)
    view.retryTimer = null
    clearTapGuard()
    clearUnsolicitedGuard()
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
