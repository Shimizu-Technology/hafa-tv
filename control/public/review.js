const REVIEW_POLL_MS = 3000
const REVIEW_SKIP_DWELL_MS = 700
const REVIEW_APPROVE_DWELL_MS = 700
const REVIEW_PICTURE_LOAD_TIMEOUT_MS = 8000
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
    'try-again': 'Something went wrong on Hafa TV. Try again.'
  }[error.message] ?? fallback
}

const reviewCanRetry = error => error?.status >= 500 || error?.message === 'slow-down'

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

function reviewCanApprove({ item, entry, stageGate, lastApprovedAt, nowMs }) {
  if (!item) return false
  if (entry?.status !== 'loaded' || entry.version !== item.version) return false
  if (stageGate.id !== item.id || stageGate.version !== item.version || stageGate.loadedAt === null) return false
  if (nowMs - stageGate.loadedAt < REVIEW_APPROVE_DWELL_MS) return false
  if (lastApprovedAt !== null && nowMs - lastApprovedAt < REVIEW_APPROVE_DWELL_MS) return false
  return true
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
    currentNotice: null, // { id, text } when server reports current photo is no longer waiting
    tapOrder: 0,
    inFlight: new Map(), // id -> { action, item, order }
    recoveringDecisions: new Set(), // ids with a lost-decision re-check in flight
    recoveringCount: 0,
    failedBatch: [], // [{ order, item, reason }]
    decidedVersions: new Map(), // id -> version
    decidedSinceSnapshot: new Set(),
    approvedSinceSnapshot: new Set(),
    lostDecisions: new Map(), // id -> { action, item, order }
    imagePool: new Map(), // id -> { id, img, status: 'loading' | 'loaded' | 'error', retriedAtFront, loadTimer, disposed }

    // Single dwell & press gate for every photo that enters the stage, whoever caused it.
    stageGate: {
      id: null,
      version: null,
      shownAt: null,
      loadedAt: null,
      skipReady: false,
      approveReady: false,
      skipTimer: null,
      approveTimer: null
    },
    stageInView: true,
    stageObserver: null,
    stageObservedRatio: null,
    stageObservedTarget: null,
    viewportBound: false,
    dialogObserver: null,
    lastApprovedAt: null,
    armedButton: null, // { action, id, allowed, source, key }
    keyHeld: false,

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
    skippedFirstPage: [],
    skippedLaterItems: [],
    skippedItems: [],
    skippedNext: null,
    skippedSeq: 0,
    skippedTiles: new Map(), // id -> { tile, frame, thumbFailed, actionSlot, actionKey, errEl }
    skippedErrors: new Map(), // id -> string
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
    control.addEventListener('pointerdown', event => {
      if (event?.isPrimary === false) return
      if (event?.pointerType === 'mouse' && event.button !== 0) return
      view.keyHeld = false
      const at = eventTimeMs(event)
      const allowed = canAct(action, at)
      if (!allowed) syncStageGate()
      view.armedButton = {
        action,
        id: view.currentId,
        version: view.queue[0]?.version ?? null,
        allowed,
        source: 'pointer',
        at
      }
    })
    control.addEventListener('pointercancel', () => {
      if (view.armedButton?.action === action) {
        view.armedButton = { action, id: null, version: null, allowed: false, source: 'cancel', at: null }
      }
    })
    control.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      if (event.repeat) {
        event.preventDefault()
        view.keyHeld = true
        if (view.armedButton?.action === action && event.key === 'Enter') {
          view.armedButton = { action, id: null, version: null, allowed: false, source: 'repeat', at: null }
        }
        return
      }
      view.keyHeld = false
      const at = eventTimeMs(event)
      const allowed = canAct(action, at)
      if (!allowed) syncStageGate()
      view.armedButton = {
        action,
        id: view.currentId,
        version: view.queue[0]?.version ?? null,
        allowed,
        source: 'key',
        key: event.key,
        at
      }
      if (!allowed) event.preventDefault()
    })
    control.addEventListener('keyup', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      view.keyHeld = false
      if (event.key === 'Enter' && view.armedButton?.source === 'key' && view.armedButton?.key === 'Enter') {
        view.armedButton = null
      } else if (event.key === ' ' && view.armedButton?.source === 'key' && view.armedButton?.key === ' ') {
        const snapshot = view.armedButton
        // The browser clicks after this listener returns, so a microtask would clear the record too soon.
        setTimeout(() => {
          if (view.armedButton === snapshot) view.armedButton = null
        }, 0)
      }
    })
    control.addEventListener('blur', () => {
      view.keyHeld = false
      if (view.armedButton?.action === action) {
        view.armedButton = { action, id: null, version: null, allowed: false, source: 'blur', at: null }
      }
    })
    control.addEventListener('click', event => {
      const armed = view.armedButton
      view.armedButton = null
      if (armed) {
        if (!armed.allowed || armed.action !== action || armed.id !== view.currentId || armed.version !== (view.queue[0]?.version ?? null)) return
      } else if (view.keyHeld || event?.detail > 0 || event?.pointerType) {
        return
      }
      void decide(action, armed?.at)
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

  function monotonicNow() {
    return typeof performance?.now === 'function' ? performance.now() : now()
  }

  function resolveCheckTime(at) {
    const nowMs = monotonicNow()
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0 || at > nowMs) return nowMs
    return at
  }

  function eventTimeMs(event) {
    return resolveCheckTime(event?.timeStamp)
  }

  function isDialogOpen() {
    const dlg = typeof document !== 'undefined' ? document.querySelector?.('dialog') : null
    return Boolean(dlg?.open)
  }

  function pictureBox(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null
    const r = el.getBoundingClientRect()
    if (!r || r.width <= 0 || r.height <= 0) return null
    let box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
    const nw = el.naturalWidth
    const nh = el.naturalHeight
    if (nw > 0 && nh > 0) {
      const scale = Math.min(r.width / nw, r.height / nh)
      const w = nw * scale
      const h = nh * scale
      const left = r.left + (r.width - w) / 2
      const top = r.top + (r.height - h) / 2
      box = { left, top, right: left + w, bottom: top + h, width: w, height: h }
    }
    if (el !== stage && typeof stage.getBoundingClientRect === 'function') {
      const sr = stage.getBoundingClientRect()
      if (sr && sr.width > 0 && sr.height > 0) {
        const left = Math.max(box.left, sr.left)
        const top = Math.max(box.top, sr.top)
        const right = Math.min(box.right, sr.right)
        const bottom = Math.min(box.bottom, sr.bottom)
        if (right <= left || bottom <= top) return null
        box = { left, top, right, bottom, width: right - left, height: bottom - top }
      }
    }
    return box
  }

  function isStageInView() {
    if (!view.active || view.mode !== 'immich' || !view.loaded || stage.hidden || isDialogOpen()) return false
    const head = view.queue[0]
    const entry = head ? view.imagePool.get(head.id) : null
    const targetEl = entry?.status === 'loaded' && entry.img?.isConnected ? entry.img : stage
    const hasRect = typeof targetEl?.getBoundingClientRect === 'function'
    const win = typeof window !== 'undefined' ? window : null
    const doc = typeof document !== 'undefined' ? document : null
    const vv = win?.visualViewport ?? null
    const vw = vv?.width ?? win?.innerWidth ?? doc?.documentElement?.clientWidth ?? 0
    const vh = vv?.height ?? win?.innerHeight ?? doc?.documentElement?.clientHeight ?? 0

    if (hasRect && vw > 0 && vh > 0) {
      const pic = pictureBox(targetEl)
      if (!pic) return false
      const vvLeft = Number.isFinite(vv?.offsetLeft) ? vv.offsetLeft : 0
      const vvTop = Number.isFinite(vv?.offsetTop) ? vv.offsetTop : 0
      let visLeft = vvLeft
      let visTop = vvTop
      const visRight = visLeft + vw
      let visBottom = visTop + vh
      let headerCover = 0
      let actionsCover = 0

      const headerEl = doc?.querySelector?.('header')
      if (headerEl && typeof headerEl.getBoundingClientRect === 'function') {
        const hr = headerEl.getBoundingClientRect()
        if (hr && hr.width > 0 && hr.height > 0 && hr.bottom > visTop && hr.top < visBottom &&
            hr.top <= visTop + 4 && Math.min(pic.right, hr.right) > Math.max(pic.left, hr.left)) {
          visTop = Math.max(visTop, hr.bottom)
          headerCover = Math.max(0, visTop - vvTop)
        }
      }

      if (!cardActions.hidden && typeof cardActions.getBoundingClientRect === 'function') {
        const ar = cardActions.getBoundingClientRect()
        if (ar && ar.width > 0 && ar.height > 0 && ar.top < visBottom && ar.bottom > visTop &&
            ar.top < pic.bottom && ar.bottom > pic.top &&
            Math.min(pic.right, ar.right) > Math.max(pic.left, ar.left)) {
          visBottom = Math.min(visBottom, ar.top)
          actionsCover = Math.max(0, Math.min(ar.bottom, vvTop + vh) - Math.max(ar.top, vvTop))
        }
      }

      const availW = Math.max(0, vw)
      const availH = Math.max(0, vh - headerCover - actionsCover)
      if (availW <= 0 || availH <= 0 || visRight <= visLeft || visBottom <= visTop) return false

      const ixW = Math.max(0, Math.min(pic.right, visRight) - Math.max(pic.left, visLeft))
      const ixH = Math.max(0, Math.min(pic.bottom, visBottom) - Math.max(pic.top, visTop))
      const visibleArea = ixW * ixH
      const picArea = pic.width * pic.height
      const maxFitArea = Math.min(pic.width, availW) * Math.min(pic.height, availH)
      const requiredArea = Math.min(picArea * 0.5, maxFitArea * 0.9)
      return visibleArea + 1e-3 >= requiredArea
    }

    if (view.stageObserver !== null && view.stageObservedRatio !== null) {
      return view.stageObservedRatio >= 0.5
    }
    return true
  }

  function onViewportChange() {
    if (!view.active || view.mode !== 'immich') return
    syncStageGate()
  }

  function bindViewportWatchers() {
    if (view.viewportBound) return
    view.viewportBound = true
    const win = typeof window !== 'undefined' ? window : null
    const doc = typeof document !== 'undefined' ? document : null
    win?.addEventListener?.('scroll', onViewportChange, { passive: true })
    win?.addEventListener?.('resize', onViewportChange, { passive: true })
    doc?.addEventListener?.('scroll', onViewportChange, true)
    win?.visualViewport?.addEventListener?.('resize', onViewportChange, { passive: true })
    win?.visualViewport?.addEventListener?.('scroll', onViewportChange, { passive: true })
    const dlg = doc?.querySelector?.('dialog')
    dlg?.addEventListener?.('close', onViewportChange)
    if (dlg && typeof MutationObserver === 'function') {
      try {
        view.dialogObserver = new MutationObserver(onViewportChange)
        view.dialogObserver.observe(dlg, { attributes: true, attributeFilter: ['open'] })
      } catch {
        view.dialogObserver = null
      }
    }
  }

  function unbindViewportWatchers() {
    if (!view.viewportBound) return
    view.viewportBound = false
    const win = typeof window !== 'undefined' ? window : null
    const doc = typeof document !== 'undefined' ? document : null
    win?.removeEventListener?.('scroll', onViewportChange, { passive: true })
    win?.removeEventListener?.('resize', onViewportChange, { passive: true })
    doc?.removeEventListener?.('scroll', onViewportChange, true)
    win?.visualViewport?.removeEventListener?.('resize', onViewportChange, { passive: true })
    win?.visualViewport?.removeEventListener?.('scroll', onViewportChange, { passive: true })
    const dlg = doc?.querySelector?.('dialog')
    dlg?.removeEventListener?.('close', onViewportChange)
    if (view.dialogObserver) {
      view.dialogObserver.disconnect()
      view.dialogObserver = null
    }
  }

  function ensureStageObserver() {
    bindViewportWatchers()
    if (typeof IntersectionObserver !== 'function') return
    if (!view.stageObserver) {
      const thresholds = []
      for (let i = 0; i <= 20; i++) thresholds.push(i / 20)
      view.stageObserver = new IntersectionObserver(entries => {
        if (!view.active || view.mode !== 'immich') return
        const last = entries[entries.length - 1]
        if (last) {
          view.stageObservedRatio = last.isIntersecting ? last.intersectionRatio : 0
        }
        syncStageGate()
      }, { threshold: thresholds })
    }
    if (view.stageObservedTarget !== stage) {
      if (view.stageObservedTarget) view.stageObserver.unobserve(view.stageObservedTarget)
      view.stageObserver.observe(stage)
      view.stageObservedTarget = stage
    }
  }

  function disconnectStageObserver() {
    unbindViewportWatchers()
    if (view.stageObserver) {
      view.stageObserver.disconnect()
      view.stageObserver = null
    }
    view.stageObservedTarget = null
    view.stageObservedRatio = null
  }

  function clearStageGate() {
    clearTimeout(view.stageGate.skipTimer)
    clearTimeout(view.stageGate.approveTimer)
    view.stageGate = {
      id: null,
      version: null,
      shownAt: null,
      loadedAt: null,
      skipReady: false,
      approveReady: false,
      skipTimer: null,
      approveTimer: null
    }
    if (view.armedButton) {
      view.armedButton.allowed = false
    }
  }

  function scheduleSkipGate(id, version) {
    clearTimeout(view.stageGate.skipTimer)
    view.stageGate.skipTimer = null
    if (!view.active || view.stageGate.id !== id || view.stageGate.version !== version || view.stageGate.shownAt === null) return
    const remaining = REVIEW_SKIP_DWELL_MS - (monotonicNow() - view.stageGate.shownAt)
    if (remaining <= 0) {
      view.stageGate.skipReady = true
      return
    }
    view.stageGate.skipTimer = setTimeout(() => {
      if (!view.active || view.stageGate.id !== id || view.stageGate.version !== version) return
      view.stageGate.skipTimer = null
      if (!isStageInView()) {
        syncStageGate()
        return
      }
      const left = REVIEW_SKIP_DWELL_MS - (monotonicNow() - view.stageGate.shownAt)
      if (left > 0) {
        scheduleSkipGate(id, version)
        return
      }
      view.stageGate.skipReady = true
    }, Math.ceil(remaining))
  }

  function scheduleApproveGate(id, version) {
    clearTimeout(view.stageGate.approveTimer)
    view.stageGate.approveTimer = null
    if (!view.active || view.stageGate.id !== id || view.stageGate.version !== version || view.stageGate.loadedAt === null) return
    const nowMs = monotonicNow()
    const sinceLoad = REVIEW_APPROVE_DWELL_MS - (nowMs - view.stageGate.loadedAt)
    const sincePrev = view.lastApprovedAt === null
      ? 0
      : REVIEW_APPROVE_DWELL_MS - (nowMs - view.lastApprovedAt)
    const remaining = Math.max(sinceLoad, sincePrev)
    if (remaining <= 0) {
      view.stageGate.approveReady = true
      return
    }
    view.stageGate.approveTimer = setTimeout(() => {
      if (!view.active || view.stageGate.id !== id || view.stageGate.version !== version || view.stageGate.loadedAt === null) return
      view.stageGate.approveTimer = null
      if (!isStageInView()) {
        syncStageGate()
        return
      }
      const t = monotonicNow()
      const left = Math.max(
        REVIEW_APPROVE_DWELL_MS - (t - view.stageGate.loadedAt),
        view.lastApprovedAt === null ? 0 : REVIEW_APPROVE_DWELL_MS - (t - view.lastApprovedAt)
      )
      if (left > 0) {
        scheduleApproveGate(id, version)
        return
      }
      view.stageGate.approveReady = true
    }, Math.ceil(remaining))
  }

  function syncStageGate() {
    const notSetUp = view.data?.immich === 'not-set-up'
    const visible = view.active && view.mode === 'immich' && view.loaded && !notSetUp && document.visibilityState === 'visible'
    const head = visible ? view.queue[0] : null
    const blocked = Boolean(head && view.currentNotice?.id === head.id)
    const activeId = head && !blocked ? head.id : null
    const activeVersion = head && !blocked ? head.version : null
    if (visible && head) ensureStageObserver()
    const inView = activeId ? isStageInView() : false
    const prevInView = view.stageInView
    view.stageInView = inView

    if (!activeId || !inView) {
      if (view.stageGate.id !== null || view.stageGate.shownAt !== null || view.stageGate.loadedAt !== null) {
        clearStageGate()
      }
      if (prevInView !== inView) renderCardControls()
      return
    }

    if (view.stageGate.id !== activeId || view.stageGate.version !== activeVersion) {
      clearTimeout(view.stageGate.skipTimer)
      clearTimeout(view.stageGate.approveTimer)
      if (view.armedButton) view.armedButton.allowed = false
      const t = monotonicNow()
      view.stageGate = {
        id: activeId,
        version: activeVersion,
        shownAt: t,
        loadedAt: null,
        skipReady: false,
        approveReady: false,
        skipTimer: null,
        approveTimer: null
      }
      scheduleSkipGate(activeId, activeVersion)
    }

    const entry = view.imagePool.get(activeId)
    if (entry?.status === 'loaded' && entry.version === activeVersion) {
      if (view.stageGate.loadedAt === null) {
        view.stageGate.loadedAt = monotonicNow()
        view.stageGate.approveReady = false
        scheduleApproveGate(activeId, activeVersion)
      }
    } else if (view.stageGate.loadedAt !== null || view.stageGate.approveTimer !== null || view.stageGate.approveReady) {
      clearTimeout(view.stageGate.approveTimer)
      view.stageGate.approveTimer = null
      view.stageGate.loadedAt = null
      view.stageGate.approveReady = false
      if (view.armedButton?.action === 'approve') view.armedButton.allowed = false
    }
    if (prevInView !== inView) renderCardControls()
  }

  function canSkipCurrent(at) {
    const item = view.queue[0]
    if (!view.active || view.mode !== 'immich' || !view.loaded || view.data?.immich === 'not-set-up') return false
    if (document.visibilityState !== 'visible') return false
    if (!item || view.currentNotice?.id === item.id || view.inFlight.has(item.id)) return false
    if (!isStageInView()) return false
    if (view.stageGate.id !== item.id || view.stageGate.version !== item.version || view.stageGate.shownAt === null) return false
    return resolveCheckTime(at) - view.stageGate.shownAt >= REVIEW_SKIP_DWELL_MS
  }

  function canApproveCurrent(at) {
    const item = view.queue[0]
    if (!view.active || view.mode !== 'immich' || !view.loaded || view.data?.immich === 'not-set-up') return false
    if (document.visibilityState !== 'visible') return false
    if (!item || view.currentNotice?.id === item.id || view.inFlight.has(item.id)) return false
    if (!isStageInView()) return false
    return reviewCanApprove({
      item,
      entry: view.imagePool.get(item.id),
      stageGate: view.stageGate,
      lastApprovedAt: view.lastApprovedAt,
      nowMs: resolveCheckTime(at)
    })
  }

  function canAct(action, at) {
    return action === 'approve' ? canApproveCurrent(at) : canSkipCurrent(at)
  }

  function effectiveWaiting() {
    if (!view.data) return 0
    const delta = view.inFlight.size + view.recoveringDecisions.size + view.decidedSinceSnapshot.size
    const noticeExtra = view.currentNotice && view.queue[0]?.id === view.currentNotice.id ? 1 : 0
    return Math.max(view.queue.length - noticeExtra, (view.data.waiting ?? 0) - delta)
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

  // Keeps the banner's button when the same press can be tried again.
  function setBannerRetry(text, banner, wasFocused = false) {
    setBanner({ ...banner, text, tone: 'error', action: banner?.action && { ...banner.action, busy: false } })
    if (wasFocused && banner?.action) reviewFocusElement(bannerWrap.querySelectorAll('[data-control]')[0])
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

  function detachImageSrc(img) {
    if (!img) return
    reviewDetach(img)
    if (typeof img.removeAttribute === 'function') img.removeAttribute('src')
    if (img.src && typeof img.getAttribute !== 'function') img.src = ''
  }

  function clearImageEntry(entry) {
    if (!entry) return
    entry.disposed = true
    clearTimeout(entry.loadTimer)
    entry.loadTimer = null
    detachImageSrc(entry.img)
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
    const canRetry = view.active && view.mode === 'immich' && document.visibilityState === 'visible'
    const hasFailed = canRetry && [...view.imagePool.values()].some(entry => entry.status === 'error')
    if (!hasFailed) {
      clearTimeout(view.retryTimer)
      view.retryTimer = null
      return
    }
    if (view.retryTimer !== null) return
    view.retryTimer = setTimeout(() => {
      view.retryTimer = null
      if (!view.active || view.mode !== 'immich' || document.visibilityState !== 'visible') return
      retryFailedPictures()
    }, REVIEW_PICTURE_RETRY_MS)
  }

  function markImageError(entry) {
    clearTimeout(entry.loadTimer)
    entry.loadTimer = null
    if (entry.disposed || !view.active || view.imagePool.get(entry.id) !== entry || entry.status === 'error') return
    entry.status = 'error'
    detachImageSrc(entry.img)
    syncStageGate()
    if (view.mode === 'immich' && view.currentId === entry.id) {
      renderCard()
      void refresh('background')
    }
    schedulePictureRetry()
  }

  function createImageEntry(id, { version = null, retriedAtFront = false } = {}) {
    const img = node('img')
    img.alt = 'Photo from Immich'
    img.decoding = 'async'
    const entry = { id, version, img, status: 'loading', retriedAtFront, loadTimer: null, disposed: false }
    img.addEventListener('load', () => {
      clearTimeout(entry.loadTimer)
      entry.loadTimer = null
      if (entry.disposed || !view.active || view.imagePool.get(id) !== entry) return
      entry.status = 'loaded'
      if (view.mode === 'immich' && view.currentId === id) {
        renderCard()
      } else {
        syncStageGate()
      }
      if (view.data?.immich && view.data.immich !== 'ok') {
        void refresh('background')
      }
      schedulePictureRetry()
    })
    img.addEventListener('error', () => {
      markImageError(entry)
    })
    entry.loadTimer = setTimeout(() => {
      entry.loadTimer = null
      if (entry.status === 'loading') markImageError(entry)
    }, REVIEW_PICTURE_LOAD_TIMEOUT_MS)
    // A browser may reuse a loaded picture for the same address, so a changed photo needs a new one.
    img.src = '/api/review/' + id + '/preview' + (version === null ? '' : '?v=' + version)
    view.imagePool.set(id, entry)
    return entry
  }

  function retryPictureById(id, { version, retriedAtFront = true } = {}) {
    const existing = view.imagePool.get(id)
    const nextVersion = version !== undefined
      ? version
      : (view.queue.find(item => item.id === id)?.version ?? existing?.version ?? null)
    if (existing) {
      clearImageEntry(existing)
      view.imagePool.delete(id)
    }
    createImageEntry(id, { version: nextVersion, retriedAtFront })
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
        createImageEntry(item.id, { version: item.version, retriedAtFront: item.id === headId })
      } else if (existing.version !== item.version) {
        retryPictureById(item.id, { version: item.version, retriedAtFront: item.id === headId })
      } else if (item.id === headId) {
        if (existing.status === 'error' && !existing.retriedAtFront) {
          // A preloaded picture that failed earlier gets retried once when it reaches the front.
          retryPictureById(item.id, { version: item.version, retriedAtFront: true })
        } else {
          existing.retriedAtFront = true
        }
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

  function mergeServerQueue(data, requestedCurrentId = null) {
    const serverNext = Array.isArray(data.next) ? data.next : []
    const serverById = new Map(serverNext.map(item => [item.id, item]))

    // Prune decidedVersions for IDs the server no longer returns in next.
    for (const id of [...view.decidedVersions.keys()]) {
      if (!serverById.has(id) && !view.inFlight.has(id) && !view.recoveringDecisions.has(id)) {
        view.decidedVersions.delete(id)
      }
    }

    const eligible = serverNext.filter(item => {
      if (view.inFlight.has(item.id) || view.recoveringDecisions.has(item.id)) return false
      const decidedVer = view.decidedVersions.get(item.id)
      if (decidedVer !== undefined && item.version <= decidedVer) return false
      return true
    })

    const previousHead = view.queue[0] ?? null
    const pinnedId = view.currentId
    const nextQueue = []

    if (pinnedId && !view.inFlight.has(pinnedId) && !view.recoveringDecisions.has(pinnedId)) {
      const updatedPinned = eligible.find(item => item.id === pinnedId)
      const askedForPinned = requestedCurrentId === pinnedId && Object.hasOwn(data, 'current')
      if (askedForPinned) {
        const cur = data.current
        if (cur && cur.id === pinnedId && cur.state === 'waiting' && cur.waiting !== false) {
          nextQueue.push(updatedPinned ?? { ...previousHead, version: cur.version })
          if (view.currentNotice?.id === pinnedId) {
            view.currentNotice = null
          }
        } else if (previousHead && previousHead.id === pinnedId) {
          let text = 'This photo isn’t waiting any more'
          if (cur && (cur.state === 'approving' || cur.state === 'approved')) {
            text = cur.mine ? 'You already approved this photo' : 'Someone else already chose this one'
          } else if (cur && cur.state === 'skipped') {
            text = cur.mine ? 'You already skipped this photo' : 'Someone else already chose this one'
          }
          nextQueue.push(previousHead)
          view.currentNotice = { id: pinnedId, text }
        }
      } else if (updatedPinned) {
        nextQueue.push(updatedPinned)
        if (view.currentNotice?.id === pinnedId) {
          view.currentNotice = null
        }
      } else if (previousHead && previousHead.id === pinnedId) {
        // Snapshot did not ask about the currently pinned photo; keep it and ask on the next poll.
        nextQueue.push(previousHead)
        if (!view.currentNotice) view.needsRefresh = true
      }
    } else if (!pinnedId) {
      view.currentNotice = null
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

  function advanceFromNotice() {
    if (!view.active || !view.currentNotice) return
    const goneId = view.currentNotice.id
    view.currentNotice = null
    view.queue = view.queue.filter(item => item.id !== goneId)
    view.currentId = view.queue[0]?.id ?? null
    syncPreload()
    syncStageGate()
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
    view.skippedFirstPage = view.skippedFirstPage.filter(item => item.id !== id)
    view.skippedLaterItems = view.skippedLaterItems.filter(item => item.id !== id)
    view.skippedItems = view.skippedItems.filter(item => item.id !== id)
    view.skippedErrors.delete(id)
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
    view.currentNotice = null
    const restoredItems = batch.map(entry => entry.item)
    view.queue = [...restoredItems, ...view.queue.filter(item => !batchIds.has(item.id))]
    view.currentId = restoredItems[0].id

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
    syncStageGate()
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
    // Never swap out the photo currently on screen here; mergeServerQueue handles it via data.current.
    if (b.forNotSavedVersions) {
      let remaining = 0
      for (const [id, ver] of [...b.forNotSavedVersions.entries()]) {
        if (decidedByThisDevice(data, id, ver)) {
          b.forNotSavedVersions.delete(id)
          view.failedBatch = view.failedBatch.filter(entry => entry.item.id !== id)
          if (id !== view.currentId && view.queue.some(q => q.id === id)) {
            view.queue = view.queue.filter(q => q.id !== id)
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

  function applyOverviewSnapshot(data, requestedCurrentId = null) {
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

    mergeServerQueue(data, requestedCurrentId)
    reconcileBannerWithSnapshot(data)
    settleLostDecisions(data)

    if (prevImmich && prevImmich !== 'ok' && data.immich === 'ok') {
      retryFailedPictures()
      retryFailedThumbs()
    }

    if (view.mode === 'immich') {
      syncPreload()
      syncStageGate()
      renderAll()
    }
    onWaitingCount?.()
  }

  // --- Lost-reply recovery ---

  async function recoverLostDecision(item, action, order) {
    view.recoveringCount += 1
    view.recoveringDecisions.add(item.id)
    try {
      for (;;) {
        const startEpoch = view.writeEpoch
        let fresh
        try {
          fresh = await api('/api/review?current=' + item.id)
        } catch (recheckError) {
          if (!view.active) return
          if (recheckError.message === 'access-denied') {
            await onAccessLost()
            return
          }
          if (view.writeEpoch !== startEpoch) continue
          view.offline = true
          view.lostDecisions.set(item.id, { action, item, order })
          setBanner({
            text: 'Couldn’t reach Hafa TV, so that choice may not have been saved. Checking again…',
            tone: 'error',
            forLostId: item.id
          })
          renderAll()
          onWaitingCount?.()
          return
        }
        if (!view.active || viewer.role !== 'owner') return
        // If another write completed while this re-check was in flight, check again instead of dropping it.
        if (view.writeEpoch !== startEpoch) continue
        view.writeEpoch += 1
        const cur = Object.hasOwn(fresh, 'current') ? fresh.current : undefined
        const savedByUs = cur !== undefined
          ? Boolean(
              cur &&
              cur.id === item.id &&
              cur.mine === true &&
              cur.version > item.version &&
              (action === 'approve'
                ? (cur.state === 'approving' || cur.state === 'approved')
                : cur.state === 'skipped')
            )
          : decisionSavedInSnapshot(fresh, item, action)
        const stillWaiting = cur !== undefined
          ? Boolean(
              cur &&
              cur.id === item.id &&
              cur.state === 'waiting' &&
              cur.waiting !== false &&
              cur.version === item.version
            )
          : Array.isArray(fresh.next) && fresh.next.some(n => n.id === item.id && n.version === item.version)
        if (savedByUs) {
          view.decidedVersions.set(item.id, item.version)
          applyOverviewSnapshot(fresh, item.id)
          return
        }
        applyOverviewSnapshot(fresh, item.id)
        if (stillWaiting) {
          view.recoveringDecisions.delete(item.id)
          view.recoveringCount -= 1
          try {
            queueFailedRestore(order, item, 'Couldn’t reach Hafa TV, so that choice wasn’t saved. Try again.')
          } finally {
            view.recoveringCount += 1
          }
        } else {
          setBanner({ text: 'Couldn’t confirm that choice. The list is up to date.', tone: 'info' })
        }
        return
      }
    } finally {
      view.recoveringDecisions.delete(item.id)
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

  function restoreLostFocus(source, wasFocused, removedIndex = 0) {
    if (!wasFocused) return
    if (document.activeElement && document.activeElement !== document.body && document.activeElement.isConnected) return
    if (source === 'recent') {
      focusAfterRecentRemoval(Math.max(0, removedIndex))
    } else if (source === 'skipped') {
      focusAfterSkippedRemoval(Math.max(0, removedIndex))
    } else if (source === 'banner') {
      const again = view.banner?.action && bannerWrap.querySelectorAll('[data-control]')[0]
      reviewFocusElement(again || (view.queue.length ? skipBtn : (!emptyCheckBtn.hidden && !stateActions.hidden ? emptyCheckBtn : stateText)))
    }
  }

  async function recoverLostBack(item, source, expectedBanner, focusInfo = {}) {
    const verb = source === 'skipped' ? 'Bring back' : 'Undo'
    for (;;) {
      const startEpoch = view.writeEpoch
      let fresh
      try {
        fresh = await api('/api/review?current=' + item.id)
      } catch (recheckError) {
        if (!view.active) return
        if (recheckError.message === 'access-denied') {
          await onAccessLost()
          return
        }
        if (view.writeEpoch !== startEpoch) continue
        reportBackMessage(item.id, source, 'Couldn’t reach Hafa TV, so this may not have been saved. Try again.', expectedBanner, true)
        return
      }
      if (!view.active || viewer.role !== 'owner') return
      if (view.writeEpoch !== startEpoch) continue
      view.writeEpoch += 1

      const focusedNow = source === 'recent'
        ? (view.recentRows.get(item.id)?.li.contains(document.activeElement) ?? false)
        : source === 'skipped'
          ? (view.skippedTiles.get(item.id)?.tile.contains(document.activeElement) ?? false)
          : bannerWrap.contains(document.activeElement)
      const shouldRestoreFocus = Boolean(focusedNow || (focusInfo.wasFocused && document.activeElement === document.body))

      applyOverviewSnapshot(fresh, item.id)

      const finishConfirmedBack = (message = 'Moved back to From Immich.') => {
        view.decidedVersions.delete(item.id)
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
        restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
        notify(message)
      }

      const recentMatch = (Array.isArray(fresh.recent) ? fresh.recent : []).find(r => r.id === item.id) ?? null
      const hasCurrent = Object.hasOwn(fresh, 'current')

      if (hasCurrent) {
        const cur = fresh.current
        if (!cur) {
          if (source === 'skipped') {
            removeSkippedItem(item.id)
            renderSkipped()
            notify('This photo is no longer available.')
          } else {
            reportBackMessage(item.id, source, 'This photo is no longer available.', expectedBanner)
          }
          restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
          return
        }
        if (cur.state === 'waiting') {
          if (recentMatch && recentMatch.state === 'waiting' && recentMatch.reason) {
            if (source === 'banner' && (!expectedBanner || view.banner === expectedBanner)) {
              handleBannerBackConflict(recentMatch, verb)
            } else {
              reportBackMessage(item.id, source, backConflictMessage(recentMatch, verb), expectedBanner)
            }
            restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
            return
          }
          const msg = cur.version > item.version
            ? 'Moved back to From Immich.'
            : 'Already moved back to From Immich.'
          finishConfirmedBack(msg)
          return
        }
        if (cur.state === item.state && cur.version === item.version) {
          reportBackMessage(item.id, source, 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.', expectedBanner, true)
          restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
          return
        }
        let msg
        if (recentMatch) {
          msg = backConflictMessage(recentMatch, verb)
        } else if (cur.state === 'approved') {
          msg = source === 'skipped'
            ? 'This photo is already in Hafa TV, so it can’t be brought back.'
            : 'Already added to Hafa TV.'
        } else if (cur.state === 'gone') {
          msg = 'No longer in Immich, so it wasn’t added.'
        } else if (cur.state === 'approving') {
          msg = cur.mine ? 'Already getting ready for Hafa TV.' : 'Someone else already approved this photo.'
        } else if (cur.state === 'skipped') {
          msg = source === 'skipped'
            ? 'That photo changed before Bring back was saved.'
            : (cur.mine ? 'Already skipped.' : 'Someone else already skipped this photo.')
        } else {
          msg = 'That photo changed before ' + verb + ' was saved.'
        }
        if (source === 'banner' && (!expectedBanner || view.banner === expectedBanner)) {
          if (recentMatch) handleBannerBackConflict(recentMatch, verb)
          else setBanner({ text: msg, tone: 'info' })
        } else if (source === 'skipped' && cur.state !== 'skipped') {
          removeSkippedItem(item.id)
          renderSkipped()
          notify(msg)
        } else {
          reportBackMessage(item.id, source, msg, expectedBanner)
        }
        restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
        return
      }

      // Fallback when server snapshot omits `current`.
      const confirmedInNext = (Array.isArray(fresh.next) ? fresh.next : [])
        .some(n => n.id === item.id && n.version > item.version)
      if (confirmedInNext) {
        finishConfirmedBack('Moved back to From Immich.')
        return
      }

      if (recentMatch && recentMatch.state === item.state && recentMatch.version === item.version) {
        const msg = 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.'
        reportBackMessage(item.id, source, msg, expectedBanner, true)
        restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
        return
      }
      if (recentMatch && (recentMatch.state === 'approved' || recentMatch.state === 'gone' || recentMatch.state === 'waiting')) {
        if (source === 'banner' && (!expectedBanner || view.banner === expectedBanner)) {
          handleBannerBackConflict(recentMatch, verb)
        } else {
          reportBackMessage(item.id, source, backConflictMessage(recentMatch, verb), expectedBanner)
        }
        restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
        return
      }

      if (source === 'skipped') {
        try {
          const skippedFresh = await api('/api/review/skipped')
          if (!view.active || viewer.role !== 'owner') return
          const stillThere = (Array.isArray(skippedFresh.items) ? skippedFresh.items : [])
            .some(s => s.id === item.id && s.version === item.version)
          if (stillThere) {
            reportBackMessage(item.id, source, 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.', expectedBanner, true)
            return
          }
        } catch {
          // Fall through to uncertain message without dropping the tile.
        }
      }

      reportBackMessage(item.id, source, 'Couldn’t confirm that. Check Skipped.', expectedBanner)
      restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
      return
    }
  }

  function reportBackMessage(id, source, msg, expectedBanner, canRetry = false) {
    if (source === 'skipped') {
      if (view.skippedItems.some(s => s.id === id)) {
        view.skippedErrors.set(id, msg)
        renderSkipped()
      } else {
        notify(msg)
      }
    } else if (source === 'recent') {
      if (view.recent.some(r => r.id === id)) {
        view.recentErrors.set(id, msg)
        renderRecent()
      } else {
        notify(msg)
      }
    } else if (!expectedBanner || view.banner === expectedBanner) {
      if (canRetry) setBannerRetry(msg, view.banner)
      else setBanner({ text: msg, tone: 'error' })
    } else {
      notify(msg)
    }
  }

  async function recoverLostPhotoMutation(item, action, source, expectedBanner, focusInfo = {}) {
    const photo = item.photo ?? item
    const expectedState = action === 'hide' ? 'hidden' : 'shown'
    for (;;) {
      const startEpoch = view.writeEpoch
      let fresh
      try {
        fresh = await api('/api/review')
      } catch (recheckError) {
        if (!view.active) return
        if (recheckError.message === 'access-denied') {
          await onAccessLost()
          return
        }
        if (view.writeEpoch !== startEpoch) continue
        const msg = 'Couldn’t reach Hafa TV, so this may not have been saved. Try again.'
        if (source === 'recent') {
          view.recentErrors.set(item.id, msg)
          renderRecent()
        } else if (!expectedBanner || view.banner === expectedBanner) {
          setBannerRetry(msg, view.banner)
        } else {
          notify(msg)
        }
        return
      }
      if (!view.active || viewer.role !== 'owner') return
      if (view.writeEpoch !== startEpoch) continue
      view.writeEpoch += 1
      const focusedNow = source === 'recent'
        ? (view.recentRows.get(item.id)?.li.contains(document.activeElement) ?? false)
        : bannerWrap.contains(document.activeElement)
      const shouldRestoreFocus = Boolean(focusedNow || (focusInfo.wasFocused && document.activeElement === document.body))
      applyOverviewSnapshot(fresh)
      const match = (Array.isArray(fresh.recent) ? fresh.recent : []).find(r => r.photo?.id === photo.id)
      if (match?.photo?.state === expectedState && match.photo.version > photo.version) {
        if (source === 'recent') {
          view.recentErrors.delete(item.id)
          renderRecent()
        } else if (!expectedBanner || view.banner === expectedBanner) {
          setBanner(null)
        }
        restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
        notify(action === 'hide' ? 'Photo hidden.' : 'Photo restored.')
        onPhotoMutated?.()
      } else if (match?.photo?.state === photo.state && match.photo.version === photo.version) {
        const msg = 'Couldn’t reach Hafa TV, so that wasn’t saved. Try again.'
        if (source === 'recent') {
          view.recentErrors.set(item.id, msg)
          renderRecent()
        } else if (!expectedBanner || view.banner === expectedBanner) {
          setBannerRetry(msg, view.banner)
        } else {
          notify(msg)
        }
      } else if (!match && source === 'banner' && view.banner && view.banner === expectedBanner) {
        // Another owner's approval isn't in this device's list, so the list can't say. The version check makes a retry safe.
        setBannerRetry('Couldn’t confirm that change. Try again.', view.banner, shouldRestoreFocus)
        onPhotoMutated?.()
      } else {
        const msg = 'Couldn’t confirm that change. The list is up to date.'
        if (source === 'recent') {
          view.recentErrors.set(item.id, msg)
          renderRecent()
        } else if (!expectedBanner || view.banner === expectedBanner) {
          setBanner({ text: msg, tone: 'info' })
        } else {
          notify(msg)
        }
        restoreLostFocus(source, shouldRestoreFocus, focusInfo.removedIndex)
        onPhotoMutated?.()
      }
      return
    }
  }

  // --- Actions ---

  async function decide(action, at) {
    const item = view.queue[0]
    if (!view.active || !item || view.inFlight.has(item.id)) return
    if (action === 'approve' ? !canApproveCurrent(at) : !canSkipCurrent(at)) {
      syncStageGate()
      return
    }

    if (action === 'approve') view.lastApprovedAt = monotonicNow()
    const order = ++view.tapOrder
    const wasFocusedInCard = stage.contains(document.activeElement) || cardActions.contains(document.activeElement)

    // Optimistic advance: move on immediately; syncStageGate enforces dwell time for the next photo.
    view.currentNotice = null
    view.queue = view.queue.slice(1)
    view.currentId = view.queue[0]?.id ?? null
    view.inFlight.set(item.id, { action, item, order })
    view.banner = null
    syncPreload()
    syncStageGate()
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

    const actor = current.mine === true ? 'You' : 'Someone'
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
        await recoverLostBack(item, 'banner', activeBanner, { wasFocused })
        return
      }
      if (error.status === 409) {
        view.writeEpoch += 1
        if (view.banner === activeBanner) handleBannerBackConflict(error.current, label)
        else {
          if (error.current) replaceRecentItem(error.current)
          notify(backConflictMessage(error.current, label))
        }
        requestPostWriteRefresh()
        return
      }
      const errText = reviewWriteErrorText(error, 'Couldn’t undo that choice. Try again.')
      if (view.banner === activeBanner) {
        if (reviewCanRetry(error)) setBannerRetry(errText, activeBanner, wasFocused)
        else setBanner({ text: errText, tone: 'error' })
      } else {
        notify(errText)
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
        await recoverLostPhotoMutation({ photo }, 'hide', 'banner', activeBanner, { wasFocused })
        return
      }
      if (error.status === 409) {
        const msg = error.current?.state === 'hidden' ? 'This photo is already hidden.' : 'This photo has changed.'
        if (view.banner === activeBanner) {
          setBanner({ text: msg, tone: 'info' })
        } else {
          notify(msg)
        }
        onPhotoMutated?.()
        requestPostWriteRefresh()
        return
      }
      const errText = reviewWriteErrorText(error, 'Couldn’t hide this photo. Try again.')
      if (view.banner === activeBanner) {
        if (reviewCanRetry(error)) setBannerRetry(errText, activeBanner, wasFocused)
        else setBanner({ text: errText, tone: 'error' })
      } else {
        notify(errText)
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
        await recoverLostBack(item, 'recent', null, { wasFocused, removedIndex: Math.max(0, rowIndex) })
        return
      }
      if (error.status === 409) {
        view.writeEpoch += 1
        if (error.current) replaceRecentItem(error.current)
        view.recentErrors.set(item.id, backConflictMessage(error.current, 'Undo'))
        renderAll()
        restoreLostFocus('recent', wasFocused, Math.max(0, rowIndex))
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
    const rowIndex = view.recent.findIndex(r => r.id === item.id)
    const wasFocused = view.recentRows.get(item.id)?.li.contains(document.activeElement) ?? false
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
        await recoverLostPhotoMutation(item, action, 'recent', null, { wasFocused, removedIndex: Math.max(0, rowIndex) })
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
    view.skippedErrors.delete(item.id)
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
        await recoverLostBack(item, 'skipped', null, { wasFocused, removedIndex: Math.max(0, tileIndex) })
        return
      }
      if (error.status === 409) {
        view.writeEpoch += 1
        let msg
        if (error.current?.state === 'waiting') {
          removeSkippedItem(item.id)
          msg = 'Already moved back to From Immich.'
        } else if (error.current?.state === 'skipped') {
          removeSkippedItem(item.id)
          msg = 'This photo is already in Hafa TV, so it can’t be brought back.'
        } else {
          removeSkippedItem(item.id)
          msg = 'This photo already changed.'
        }
        notify(msg)
        renderSkipped()
        if (wasFocused) focusAfterSkippedRemoval(Math.max(0, tileIndex))
        onWaitingCount?.()
        requestPostWriteRefresh()
        return
      }
      if (error.message === 'not-found') {
        removeSkippedItem(item.id)
        notify('This photo is no longer available.')
        renderSkipped()
        if (wasFocused) focusAfterSkippedRemoval(Math.max(0, tileIndex))
        onWaitingCount?.()
        return
      }
      view.skippedErrors.set(item.id, reviewWriteErrorText(error, 'Couldn’t bring this photo back. Try again.'))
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
    // Redrawing the same banner replaces its button, so carry the focus over. Never to another photo's.
    const oldAction = bannerWrap.querySelectorAll('[data-control]')[0]
    const keepFocus = oldAction && oldAction === document.activeElement &&
      view.bannerPress === view.banner.action?.onClick
    view.bannerPress = view.banner.action?.onClick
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
    if (keepFocus) reviewFocusElement(bannerWrap.querySelectorAll('[data-control]')[0])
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
    const blocked = !item || view.currentNotice?.id === item.id || !view.stageInView
    if (blocked) {
      reviewSetAriaDisabled(approveBtn, true)
      reviewSetAriaDisabled(skipBtn, true)
      return
    }
    const entry = view.imagePool.get(item.id)
    // Keep button look steady during the 700 ms dwell when in view; dim Approve while picture isn't loaded.
    reviewSetAriaDisabled(skipBtn, false)
    reviewSetAriaDisabled(approveBtn, entry?.status !== 'loaded' || entry.version !== item.version)
  }

  function renderCard() {
    const notSetUp = view.data?.immich === 'not-set-up'
    const item = !notSetUp ? view.queue[0] : null
    const hasCard = Boolean(view.loaded && item)
    stage.hidden = !hasCard
    captionLine.hidden = !hasCard
    cardActions.hidden = !hasCard
    if (!hasCard) {
      syncStageGate()
      renderCardControls()
      return
    }

    const entry = view.imagePool.get(item.id)
    const status = entry?.status ?? 'loading'
    const activeNotice = view.currentNotice?.id === item.id ? view.currentNotice : null

    if (activeNotice) {
      if (entry && entry.status !== 'error' && stageSlot.firstChild !== entry.img) {
        reviewDetach(entry.img)
        stageSlot.replaceChildren(entry.img)
      }
      stageOverlay.hidden = false
      stageOverlay.classList.toggle('review-stage-overlay-scrim', true)
      const noticeSig = 'notice:' + item.id + ':' + activeNotice.text
      if (stageOverlay.dataset.state !== noticeSig) {
        stageOverlay.dataset.state = noticeSig
        const msg = node('p', activeNotice.text)
        const nextBtn = button('Next photo', () => advanceFromNotice(), 'primary')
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

    if (item.reason && !activeNotice) {
      stageReason.hidden = false
      stageReason.textContent = reviewFailureText(item.reason)
    } else {
      stageReason.hidden = true
      stageReason.textContent = ''
    }

    const nextCaption = reviewFormatCaption(item, now())
    if (captionLine.textContent !== nextCaption) captionLine.textContent = nextCaption
    syncStageGate()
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
    offlineLine.textContent = !view.offline ? ''
      : navigator.onLine === false ? 'This device isn’t connected. Check its Wi-Fi.' : 'Can’t reach Hafa TV. Trying again…'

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
        const errEl = node('p', '', 'inline-error review-skipped-error')
        errEl.setAttribute('role', 'status')
        errEl.hidden = true
        entry = { tile, frame, thumbFailed: false, actionSlot, actionKey: '', errEl }
        img.addEventListener('error', () => {
          if (frame.firstChild === img) {
            entry.thumbFailed = true
            frame.replaceChildren(makePlainTile())
          }
        })
        img.src = '/api/review/' + item.id + '/thumb'
        frame.append(img)
        tile.append(frame, actionSlot, errEl)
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
      const tileError = view.skippedErrors.get(item.id) ?? ''
      if (entry.errEl.textContent !== tileError) entry.errEl.textContent = tileError
      entry.errEl.hidden = !tileError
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
      if (mode === 'manual' && view.mode === 'skipped') void loadSkipped('reset')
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
      const requestedCurrentId = view.currentId
      const path = requestedCurrentId ? '/api/review?current=' + requestedCurrentId : '/api/review'
      const data = await api(path)
      if (!view.active || viewer.role !== 'owner') return
      if (startEpoch !== view.writeEpoch) {
        // A write completed while this read was in flight; discard stale snapshot and re-read once.
        view.needsRefresh = true
        return
      }
      applyOverviewSnapshot(data, requestedCurrentId)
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
          : 'Couldn’t load photos from Immich.' + (error.reason ? ' ' + error.reason : '')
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
    const startEpoch = view.writeEpoch
    let stale = false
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
      if (startEpoch !== view.writeEpoch) {
        // A choice was saved while this read was in flight, so it may still list a photo that has left.
        stale = true
        return
      }
      const incoming = Array.isArray(result.items) ? result.items : []
      const known = new Set(view.skippedItems.map(item => item.id))
      // With nothing in common, photos are missing in between: start again so Show more reaches them.
      const gap = Boolean(result.next) && !incoming.some(item => known.has(item.id))
      if (mode === 'more') {
        const seen = new Set(view.skippedItems.map(item => item.id))
        for (const item of incoming) {
          if (!seen.has(item.id)) {
            view.skippedLaterItems.push(item)
            seen.add(item.id)
          }
        }
        view.skippedItems = [...view.skippedFirstPage, ...view.skippedLaterItems]
        view.skippedNext = result.next ?? null
      } else if (mode === 'head' && view.skippedLoaded && !gap) {
        // Drop first-page tiles the server no longer returns while preserving later pages and any items pushed off page 1.
        const incomingIds = new Set(incoming.map(item => item.id))
        const oldFirstIds = new Set(view.skippedFirstPage.map(item => item.id))
        const laterIds = new Set(view.skippedLaterItems.map(item => item.id))
        const newCount = incoming.filter(item => !oldFirstIds.has(item.id) && !laterIds.has(item.id)).length
        let pushedOff = []
        if (result.next && newCount > 0) {
          let lastSurvivingIdx = -1
          for (let i = view.skippedFirstPage.length - 1; i >= 0; i--) {
            if (incomingIds.has(view.skippedFirstPage[i].id)) {
              lastSurvivingIdx = i
              break
            }
          }
          const trailing = lastSurvivingIdx === -1
            ? view.skippedFirstPage
            : view.skippedFirstPage.slice(lastSurvivingIdx + 1)
          pushedOff = trailing.slice(0, newCount)
        }
        view.skippedFirstPage = incoming
        const nextLater = []
        const seenLater = new Set(incomingIds)
        for (const item of [...pushedOff, ...view.skippedLaterItems]) {
          if (!seenLater.has(item.id)) {
            nextLater.push(item)
            seenLater.add(item.id)
          }
        }
        view.skippedLaterItems = nextLater
        view.skippedItems = [...view.skippedFirstPage, ...view.skippedLaterItems]
        if (view.skippedLaterItems.length === 0) {
          view.skippedNext = result.next ?? null
        }
      } else {
        view.skippedFirstPage = incoming
        view.skippedLaterItems = []
        view.skippedItems = incoming
        view.skippedNext = result.next ?? null
        view.skippedErrors.clear()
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
        : 'Couldn’t load skipped photos from Immich.' + (error.reason ? ' ' + error.reason : '')
    } finally {
      if (view.skippedSeq === seq) {
        view.skippedLoading = false
        view.skippedMoreLoading = false
        if (stale) void loadSkipped(mode)
        else if (view.active && viewer.role === 'owner') {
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
      syncStageGate()
      if (prev !== 'immich') retryFailedThumbs()
      renderAll()
      if (!view.loaded && !view.refreshing) void refresh('initial')
    } else if (nextMode === 'skipped') {
      clearImagePool()
      clearStageGate()
      disconnectStageObserver()
      if (prev !== 'skipped') retryFailedThumbs()
      renderSkipped()
      if (prev !== 'skipped') {
        void loadSkipped(view.skippedLoaded ? 'head' : 'reset')
      }
    } else {
      clearImagePool()
      clearStageGate()
      disconnectStageObserver()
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
      clearStageGate()
    } else {
      syncStageGate()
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
    clearStageGate()
    disconnectStageObserver()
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
    onDialogChange: onViewportChange,
    onOnline,
    stop
  }
}
