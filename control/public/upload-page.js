const reasons = {
  'body-too-large': 'This file is over 40 MB.',
  'unsupported-photo': 'Choose a JPEG, HEIC, PNG or WebP photo. Videos aren’t supported.',
  'damaged-photo': 'This photo couldn’t be opened. Try a different copy.',
  'photo-dimensions': 'This photo is too large to open. Try a smaller copy.',
  'prepared-photo-too-large': 'This photo is too large to save. Try a smaller copy.',
  'converter-unavailable': 'Photos can’t be prepared right now. Try again later.',
  'photos-unavailable': 'Photos can’t be prepared right now. Try again later.',
  'photo-storage-full': 'Hafa TV is low on space. Try again later.',
  'uploads-busy': 'Other photos are being sent. Try again in a moment.',
  'slow-down': 'Wait a minute and try again.',
  'access-denied': 'This device can’t add photos. Reload to check access.',
  'upload-request-used': 'Another file was sent for this item. Check its receipt.',
  'server-error': 'Hafa TV had a problem. Try again.'
}
const needsReplacement = new Set([
  'body-too-large', 'unsupported-photo', 'damaged-photo', 'photo-dimensions', 'prepared-photo-too-large'
])
const retryableBusy = new Set(['uploads-busy', 'slow-down'])
const busyDelays = [2_000, 4_000, 8_000, 15_000]
const maxBusyWait = 120_000
// A browser reports progress in steps of up to about half a megabyte, so on a slow connection
// a working upload can say nothing for close to a minute.
const stallTimeout = 90_000
const answerTimeout = 120_000 // The server prepares a photo within a minute.
const wakeGrace = 30_000
const slowNoticeWindow = 20_000
const validPhases = new Set(['queued', 'unknown', 'missing', 'failed', 'received'])
const videoExtension = /\.(?:mov|mp4|m4v|webm|avi|mkv|3gp|3g2|mts|m2ts|wmv|flv|ogv)$/i
const states = { shown: 'Shown', hidden: 'Hidden', waiting: 'Waiting', skipped: 'Skipped', deleted: 'Deleted' }

function isVideo(file) {
  const type = typeof file?.type === 'string' ? file.type.toLowerCase() : ''
  if (type.startsWith('video/')) return true
  return (!type || type === 'application/octet-stream') && typeof file?.name === 'string' && videoExtension.test(file.name)
}

function sendPhoto(id, file, { onProgress, onUploadDone }) {
  const xhr = new XMLHttpRequest()
  let done = false
  let timer
  let maxLoaded = 0
  let bytesSent = !(file.size > 0)
  let unanswered = false

  function abort() {
    clearTimeout(timer)
    if (!done) xhr.abort()
  }

  function giveUpAfter(limit) {
    clearTimeout(timer)
    if (done) return
    const from = performance.now()
    timer = setTimeout(() => {
      // A phone that slept runs this before the progress that arrived meanwhile. Let that come in first.
      if (performance.now() - from > limit + 2_000) return giveUpAfter(wakeGrace)
      unanswered = bytesSent
      abort()
    }, limit)
  }

  function allSent() {
    if (bytesSent) return
    bytesSent = true
    giveUpAfter(answerTimeout)
  }

  const result = new Promise(resolve => {
    function finish(value) {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(value)
    }
    try {
      xhr.open('POST', '/api/photos/upload/' + id)
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')
      xhr.responseType = 'json'
      xhr.timeout = 370_000
      xhr.upload.addEventListener('progress', event => {
        if (done) return
        const loaded = event.loaded
        const total = event.total
        const moved = loaded > maxLoaded
        if (moved) maxLoaded = loaded
        const effectiveTotal = total > 0 ? total : file.size
        if (effectiveTotal > 0 && loaded >= effectiveTotal) {
          allSent()
        } else if (moved && !bytesSent) {
          giveUpAfter(stallTimeout)
        }
        onProgress(loaded, total, moved)
      })
      xhr.upload.addEventListener('load', () => {
        if (done) return
        allSent()
        onUploadDone?.()
      })
      xhr.addEventListener('load', () => finish({
        status: xhr.status,
        data: xhr.response && typeof xhr.response === 'object' ? xhr.response : {}
      }))
      for (const event of ['abort', 'timeout', 'error']) {
        xhr.addEventListener(event, () => finish({ status: 0, data: {}, unanswered }))
      }
      giveUpAfter(bytesSent ? answerTimeout : stallTimeout)
      xhr.send(file)
    } catch {
      // Browsers can reject a send as the document is being dismissed.
      finish({ status: 0, data: {} })
    }
  })
  return { result, abort }
}

export function uploadPanel({ node, button, panel, api, readDraft, saveDraft, key, refresh, openPhoto, canEdit, albumContext, addToAlbum, onSendingChange }) {
  let entries
  try { entries = JSON.parse(readDraft(key)) } catch { /* Start a new list. */ }
  if (!Array.isArray(entries)) entries = []
  entries = entries.filter(row => /^[0-9a-f]{32}$/.test(row?.id)).slice(0, 30)
  for (const row of entries) {
    if (row.phase === 'sending' || !validPhases.has(row.phase)) row.phase = 'unknown'
  }
  let busy = false
  let paused = false
  let stopped = false
  let visible = true
  let abort
  let cancelWait
  let activeSend = false
  let lastProgress = null
  let slowTimer
  let activeWork
  let recovering = false
  const rowViews = new Map()
  const picker = node('input')
  picker.type = 'file'
  picker.multiple = true
  picker.hidden = true
  const retryPicker = node('input')
  retryPicker.type = 'file'
  retryPicker.hidden = true
  let retryRow
  const add = button('Add photos', () => picker.click(), 'primary')
  add.dataset.singleTap = ''
  const continueButton = button('Continue uploads', () => {
    paused = false
    void resume()
  })
  const notice = node('p', '', 'upload-notice')
  notice.setAttribute('role', 'status')
  const results = node('ol', '', 'upload-results')
  results.setAttribute('aria-label', 'Upload results')
  const wrapper = panel(picker, retryPicker, notice, continueButton, results)
  wrapper.classList.add('upload-results-panel')

  function sendingSlow() {
    return activeSend && lastProgress !== null && performance.now() - lastProgress < slowNoticeWindow
  }

  function noteProgress() {
    const wasSlow = sendingSlow()
    lastProgress = performance.now()
    clearTimeout(slowTimer)
    slowTimer = setTimeout(() => {
      slowTimer = undefined
      lastProgress = null
      if (!stopped) onSendingChange?.()
    }, slowNoticeWindow)
    if (!wasSlow && !stopped) onSendingChange?.()
  }

  function clearSendingState() {
    const wasActive = activeSend
    activeSend = false
    lastProgress = null
    clearTimeout(slowTimer)
    slowTimer = undefined
    if (wasActive && !stopped) onSendingChange?.()
  }

  function persist() {
    // Browser storage holds only opaque receipt IDs and status, scoped to this device and tab.
    const draft = entries.map(({ id, phase, error, receipt }) => ({ id, phase, error, receipt: receipt && !receipt.photo ? receipt : undefined }))
    saveDraft(key, JSON.stringify(draft))
  }

  function updateVisibility() {
    add.hidden = !visible
    wrapper.hidden = !visible || (!entries.length && !notice.textContent)
  }

  function sendingStatus(row) {
    if (row.checking) return 'Checking what arrived…'
    if (row.waiting) return 'Waiting for a turn…'
    if (row.total && row.loaded < row.total) return 'Sending ' + Math.floor(100 * row.loaded / row.total) + '%'
    return 'Preparing…'
  }

  function updateProgress(row) {
    const view = rowViews.get(row.id)
    if (!view) {
      render()
      return
    }
    view.line.textContent = sendingStatus(row)
    if (row.phase === 'sending' && !row.checking && !row.waiting && row.total && row.loaded < row.total) {
      if (!view.bar) {
        view.bar = node('progress')
        view.bar.setAttribute('aria-label', 'Sending ' + view.title)
        view.item.append(view.bar)
      }
      view.bar.max = row.total
      view.bar.value = row.loaded
    } else if (view.bar) {
      view.bar.remove()
      view.bar = null
    }
  }

  function render() {
    const active = document.activeElement?.dataset.uploadRow
    add.disabled = busy
    continueButton.hidden = busy || !entries.some(row => row.phase === 'queued' && row.file)
    updateVisibility()
    rowViews.clear()
    results.replaceChildren()
    for (const [index, row] of entries.entries()) {
      const number = 'Photo ' + (index + 1)
      const title = row.file?.name ?? row.name ?? number
      const item = node('li', '', 'upload-result')
      const line = node('p')
      line.setAttribute('role', 'status')
      const photoInfo = row.phase === 'received' && canEdit() && row.receipt?.photo && row.receipt.photo.state === 'shown'
        ? albumContext?.(row.receipt.photo) : null
      const receivedMessage = row.receipt?.message ?? (row.receipt?.photo
        ? (row.receipt.photo.state === 'deleted' ? 'Received. This photo has since been deleted.'
          : photoInfo?.notPlaying
            ? 'Added. Not playing' + (photoInfo.showing ? ', because the TV is showing ' + photoInfo.showing + '.' : ', because no chosen album is playing.')
            : 'Received · ' + states[row.receipt.photo.state])
        : 'Received')
      const message = {
        queued: row.file ? (reasons[row.error] ?? 'Ready to send') : 'Not sent. Choose the file again.',
        sending: sendingStatus(row),
        unknown: 'Connection lost. Hafa TV couldn’t confirm this photo.',
        missing: row.file || row.picked ? 'This photo didn’t arrive. Try again.' : 'This photo didn’t arrive. Choose it again.',
        failed: reasons[row.error] ?? 'Hafa TV had a problem. Try again.',
        received: receivedMessage
      }[row.phase]
      item.append(node('strong', title))
      line.textContent = message
      item.append(line)
      let bar = null
      if (row.phase === 'sending' && !row.checking && !row.waiting && row.total && row.loaded < row.total) {
        bar = node('progress')
        bar.max = row.total
        bar.value = row.loaded
        bar.setAttribute('aria-label', 'Sending ' + title)
        item.append(bar)
      }
      rowViews.set(row.id, { item, line, bar, title })
      function action(label, handle, { singleTap = false } = {}) {
        const control = button(label, event => handle(event.currentTarget))
        control.dataset.uploadRow = row.id + label
        control.dataset.control = 'upload:' + label + ':' + row.id
        if (singleTap) control.dataset.singleTap = ''
        control.setAttribute('aria-label', label + ' · ' + title)
        item.append(control)
        if (control.dataset.uploadRow === active) queueMicrotask(() => control.focus({ preventScroll: true }))
      }
      if (!busy && row.phase === 'unknown') action('Check receipt', () => void recover([row]))
      if (!busy && (row.phase === 'failed' || row.phase === 'unknown' || row.phase === 'missing' || (row.phase === 'queued' && !row.file))) {
        if ((row.file || row.picked) && !needsReplacement.has(row.error)) action('Retry', () => void retry(row))
        else action(needsReplacement.has(row.error) ? 'Choose another photo' : 'Choose file again', () => {
          if (stopped || busy) return
          retryRow = row
          retryPicker.click()
        }, { singleTap: true })
      }
      if (canEdit() && row.receipt?.photo && row.receipt.photo.state !== 'deleted') {
        if (photoInfo?.notPlaying && addToAlbum) {
          action('Add to album', opener => addToAlbum(row.receipt.photo, opener))
        }
        action('View photo', () => openPhoto(row.receipt.photo))
      }
      results.append(item)
    }
  }

  function waitTurn(ms) {
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        cancelWait = undefined
        resolve(true)
      }, ms)
      cancelWait = () => {
        clearTimeout(timer)
        cancelWait = undefined
        resolve(false)
      }
    })
  }

  async function send(row) {
    if (isVideo(row.file)) {
      row.phase = 'failed'
      row.error = 'unsupported-photo'
      persist()
      render()
      return true
    }
    if (row.file.size > 40 * 1024 * 1024) {
      row.phase = 'failed'
      row.error = 'body-too-large'
      persist()
      render()
      return true
    }
    let busyStart
    let busyAttempt = 0
    let busyWaited = 0
    for (;;) {
      row.phase = 'sending'
      row.error = undefined
      row.waiting = false
      row.loaded = 0
      row.total = row.file.size
      persist()
      render()
      activeSend = true
      lastProgress = null
      clearTimeout(slowTimer)
      slowTimer = undefined
      const call = sendPhoto(row.id, row.file, {
        onProgress(loaded, total, moved) {
          row.loaded = loaded
          row.total = total || row.file.size
          if (moved && !stopped) noteProgress()
          if (!stopped) updateProgress(row)
        },
        onUploadDone() {
          if (row.total && row.loaded < row.total) {
            row.loaded = row.total
            if (!stopped) noteProgress()
            if (!stopped) updateProgress(row)
          }
        }
      })
      abort = call.abort
      const { status, data, unanswered } = await call.result
      abort = undefined
      clearSendingState()
      if (stopped) return false
      if (status >= 200 && status < 300 && (data.message || data.photo)) {
        row.phase = 'received'
        row.receipt = data
        row.name = row.file.name
        row.file = null
        void refresh()
        persist()
        render()
        return true
      }
      if (retryableBusy.has(data.error)) {
        busyStart ??= performance.now()
        const delayMs = busyDelays[Math.min(busyAttempt, busyDelays.length - 1)]
        const elapsed = Math.max(performance.now() - busyStart, busyWaited)
        if (elapsed + delayMs > maxBusyWait) {
          row.phase = 'queued'
          row.waiting = false
          row.error = data.error
          persist()
          render()
          return false
        }
        busyAttempt++
        row.waiting = true
        render()
        const waited = await waitTurn(delayMs)
        busyWaited += delayMs
        row.waiting = false
        if (!waited || stopped) return false
        if (document.visibilityState !== 'visible') {
          row.phase = 'queued'
          persist()
          render()
          return false
        }
        continue
      }
      if (data.error === 'upload-request-used') {
        row.file = null
        await check(row)
        return row.phase !== 'unknown'
      }
      if (unanswered) {
        await check(row)
        return !stopped && row.phase !== 'unknown'
      }
      if (reasons[data.error]) {
        row.phase = 'failed'
        row.error = data.error
      } else if (status === 0) {
        row.phase = 'unknown'
      } else {
        row.phase = 'failed'
        row.error = 'server-error'
      }
      persist()
      render()
      return row.phase !== 'unknown'
    }
  }

  function run(work, { isRecovery = false } = {}) {
    if (stopped || busy) return
    busy = true
    recovering = isRecovery
    render()
    const promise = work().finally(() => {
      busy = false
      recovering = false
      activeWork = undefined
      if (!stopped) render()
    })
    activeWork = promise
    return promise
  }

  async function check(row, { keepMissing = false } = {}) {
    const wasMissing = row.phase === 'missing'
    row.phase = 'sending'
    row.checking = true
    render()
    try {
      const result = await api('/api/photos/receipt/' + row.id)
      if (stopped) return 'stopped'
      if (result.received === false) {
        row.phase = 'missing'
        return 'missing'
      }
      row.phase = 'received'
      row.receipt = result
      row.name = row.file?.name ?? row.name
      row.file = null
      row.picked = null
      void refresh()
      return 'received'
    } catch {
      if (!stopped) row.phase = keepMissing && wasMissing ? 'missing' : 'unknown'
      return 'error'
    } finally {
      row.checking = false
      if (!stopped) {
        persist()
        render()
      }
    }
  }

  function recover(rows) {
    if (!rows.length) return
    return run(async () => {
      for (const row of rows) {
        // One failed check means the server can't be reached. Don't wait for each of the others too.
        if (stopped || await check(row, { keepMissing: true }) === 'error') break
      }
    }, { isRecovery: true })
  }

  // A photo can still be saved after a check said it hadn't arrived, so those are asked about again.
  function unsettled() {
    return entries.filter(row => row.phase === 'unknown' || row.phase === 'missing')
  }

  function retry(row) {
    return run(async () => {
      if (row.picked || row.phase === 'unknown' || row.phase === 'missing' || row.error === 'server-error') {
        const outcome = await check(row)
        if (outcome !== 'missing') {
          if (outcome === 'error' && !stopped && document.visibilityState === 'visible') paused = true
          return
        }
      }
      if (row.picked) {
        // Only now, so the receipt of an earlier photo never gets this one's name.
        row.file = row.picked
        row.picked = null
      }
      if (!stopped && !(await send(row)) && document.visibilityState === 'visible') paused = true
    })
  }

  function resume() {
    if (document.visibilityState !== 'visible') return
    const waiting = entries.filter(row => row.phase === 'queued' && row.file)
    if (waiting.length) {
      if (paused) return
      return run(async () => {
        for (const row of waiting) {
          if (stopped || document.visibilityState !== 'visible') break
          if (!(await send(row))) {
            if (document.visibilityState === 'visible') paused = true
            break
          }
        }
      })
    }
    return recover(unsettled())
  }

  // Checking receipts can start while a picker is open. What was chosen then waits for it.
  async function afterRecovery() {
    if (recovering) await activeWork
    return !stopped && !busy
  }

  picker.addEventListener('change', async () => {
    const files = Array.from(picker.files)
    picker.value = ''
    if (!files.length || !(await afterRecovery())) return
    const unsent = entries.filter(row => row.phase === 'queued' && row.file)
    const limit = unsent.length ? 30 - unsent.length : 30
    if (files.length > limit) {
      notice.textContent = 'Choose up to 30 photos at a time.'
      render()
      return
    }
    notice.textContent = ''
    retryRow = undefined
    const added = files.map(file => ({ id: crypto.randomUUID().replaceAll('-', ''), file, phase: 'queued' }))
    if (unsent.length) {
      let kept = [...entries]
      while (kept.length + added.length > 30) {
        const drop = kept.findIndex(row => row.phase === 'received')
        const fallback = drop !== -1 ? drop : kept.findIndex(row => !(row.phase === 'queued' && row.file))
        if (fallback === -1) break
        kept.splice(fallback, 1)
      }
      entries = [...kept, ...added]
    } else {
      entries = added
    }
    paused = false
    persist()
    void resume()
  })

  retryPicker.addEventListener('change', async () => {
    const file = retryPicker.files[0]
    retryPicker.value = ''
    const row = retryRow
    if (!file || !row) return
    retryRow = undefined
    if (!(await afterRecovery()) || !entries.includes(row) || row.phase === 'received') return
    if (needsReplacement.has(row.error)) row.file = file
    else row.picked = file
    void retry(row)
  })

  render()
  void recover(unsettled())
  return {
    add, wrapper, resume, render, sendingSlow,
    choose() { if (!add.disabled) picker.click() },
    show(value) {
      visible = value
      updateVisibility()
    },
    stop() {
      stopped = true
      clearSendingState()
      persist()
      abort?.()
      cancelWait?.()
    }
  }
}
