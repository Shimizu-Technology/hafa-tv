import { icon } from './parts.js'
import { photoIcon } from './photo-icons.js'
import { photoImagePath } from './photo-changes.js'

const MOST_AT_ONCE = 100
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
  'access-denied': 'You can’t add photos any more. Reload the page to check.',
  'upload-request-used': 'Another photo was sent in its place. Check if it arrived.',
  'server-error': 'Hafa TV had a problem. Try again.'
}
const needsReplacement = new Set([
  'body-too-large', 'unsupported-photo', 'damaged-photo', 'photo-dimensions', 'prepared-photo-too-large'
])
const NOT_IN_ALBUM = { waiting: 'It’s waiting to be checked.', skipped: 'It was skipped.' } // The server leaves these out.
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
const receivedWords = {
  shown: 'Added', hidden: 'Hidden from the TV', waiting: 'Waiting to be checked', skipped: 'Skipped', deleted: 'Received. This photo has since been deleted.'
}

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

// Sending photos: one after another, on whatever tab somebody is meanwhile. A quiet strip above the tabs says how far it
// is, and opens the list, where each photo has its own line, its own problem and its own Try again.
//   openList(content, opener)  opens the list in the sheet, and closeList(content) closes it
//   say(text, action)          the toast at the end
//   known()                    the ids that are there now, to tell which ones were sent twice
//   describe(photo)            what a sent photo is by now: { state, notPlaying, showing }
//   chooseAlbum(photos, opener)  "Add to album" for what was just sent
export function uploadPanel({
  node, button, api, readDraft, saveDraft, key, refresh, openPhoto, canEdit, describe, chooseAlbum, onSendingChange, openList, closeList, say, known, albums,
  onAlbums, onAccessLost, onChosen
}) {
  let entries
  try { entries = JSON.parse(readDraft(key)) } catch { /* Start a new list. */ }
  if (!Array.isArray(entries)) entries = []
  entries = entries.filter(row => /^[0-9a-f]{32}$/.test(row?.id)).slice(0, MOST_AT_ONCE)
  for (const row of entries) {
    if (/^[0-9a-f]{32}$/.test(row.album)) row.album = { id: row.album }
    else delete row.album
    if (row.phase === 'sending' || !validPhases.has(row.phase)) row.phase = 'unknown'
    row.told = row.phase === 'received'
  }
  let busy = false
  let paused = false
  let stopped = false
  let abort
  let cancelWait
  let activeSend = false
  let lastProgress = null
  let slowTimer
  let activeWork
  let recovering = false
  let album = null // Where the photos that are being chosen go: { id, name }
  const rowViews = new Map()
  const picker = node('input')
  picker.type = 'file'
  picker.multiple = true
  picker.hidden = true
  const retryPicker = node('input')
  retryPicker.type = 'file'
  retryPicker.hidden = true
  let retryRow
  let before = new Set() // The photos that were there when these were chosen.
  const continueButton = button('Continue sending', () => {
    paused = false
    void resume()
  }, 'primary')
  // For a cut connection: everything that can go without choosing a file. The ones that haven't had a turn go first, so
  // one photo that keeps failing never holds up the rest.
  const againButton = button('Try all again', () => {
    recentlyChosen = true
    paused = false
    void run(async () => {
      await sendQueued()
      for (const row of entries.filter(canGoAgain)) if (stopped || paused || !(await attempt(row))) break
    })?.then(() => void resume())
  }, 'primary')
  const doneButton = button('Clear the list', () => {
    if (busy) return
    entries = entries.filter(row => row.phase === 'received' && !row.albumProblem)
    persist()
    render()
    closeList(wrapper)
  })
  const listActions = node('div', '', 'actions')
  listActions.append(againButton, continueButton, doneButton)
  const title = node('h2', 'Adding photos')
  title.id = 'dialog-title'
  title.tabIndex = -1
  const results = node('ol', '', 'upload-results')
  results.setAttribute('aria-label', 'Upload results')
  const wrapper = node('div', '', 'stack upload-results-panel')
  wrapper.append(title, listActions, results)

  const stripWords = node('span', '', 'sending-words')
  const stripBar = node('span', '', 'sending-bar')
  const stripIcon = node('span', '', 'sending-icon')
  const more = icon('up')
  const strip = button('', () => openList(wrapper, strip), 'sending')
  strip.dataset.control = 'sending'
  strip.append(stripIcon, stripWords, more, stripBar)
  strip.hidden = true
  const announced = node('p', '', 'sr-only')
  announced.setAttribute('role', 'status')
  document.body.append(strip, picker, retryPicker, announced)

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
    const draft = entries.map(({ id, phase, error, receipt, album, filed }) =>
      ({ id, phase, error, receipt: receipt && !receipt.photo ? receipt : undefined, album: album && !filed ? album.id : undefined }))
    saveDraft(key, JSON.stringify(draft))
  }

  const needsHelp = row => ['unknown', 'missing', 'failed'].includes(row.phase) || (row.phase === 'queued' && (!row.file || (paused && !busy))) || Boolean(row.albumProblem)

  const isQueued = row => row.phase === 'queued' && Boolean(row.file)

  const canGoAgain = row => ['unknown', 'missing', 'failed'].includes(row.phase) && Boolean(row.file || row.picked) && !needsReplacement.has(row.error)

  // "Sending 3 of 12", or how many need somebody. When all went well it goes, and the toast says so.
  function renderStrip() {
    const waiting = entries.filter(row => row.phase === 'sending' || (row.phase === 'queued' && row.file && !paused))
    const problems = entries.filter(needsHelp)
    const sending = waiting.length > 0 && !recovering
    const active = entries.find(row => row.phase === 'sending')
    strip.hidden = !sending && !problems.length
    if (strip.hidden) return
    const tone = sending ? 'sending' : 'problem'
    if (strip.dataset.tone !== tone) {
      strip.dataset.tone = tone
      stripIcon.replaceChildren(sending ? photoIcon('send') : icon('alert'))
    }
    const at = entries.length - waiting.length + 1
    const text = sending
      ? (active?.waiting ? 'Waiting for a turn…' : 'Sending ' + Math.min(at, entries.length) + ' of ' + entries.length) + (problems.length ? ' · ' + problems.length + (problems.length === 1 ? ' problem' : ' problems') : '')
      : problems.some(isQueued) ? 'Sending stopped · ' + problems.filter(row => isQueued(row) || canGoAgain(row)).length + ' to go'
      : problems.length === 1 ? '1 photo needs a look' : problems.length + ' photos need a look'
    if (stripWords.textContent !== text) {
      stripWords.textContent = text
      strip.setAttribute('aria-label', text + '. Open the list')
    }
    const part = active?.total ? Math.min(1, (active.loaded ?? 0) / active.total) : 0
    stripBar.hidden = !sending
    stripBar.style.transform = 'scaleX(' + ((entries.length - waiting.length + part * .95) / entries.length).toFixed(3) + ')'
  }

  function sendingStatus(row) {
    if (row.checking) return 'Checking what arrived…'
    if (row.waiting) return 'Waiting for a turn…'
    if (row.total && row.loaded < row.total) return 'Sending ' + Math.floor(100 * row.loaded / row.total) + '%'
    return 'Preparing…'
  }

  function updateProgress(row) {
    renderStrip()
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
    renderStrip()
    continueButton.hidden = busy || !entries.some(isQueued)
    const again = entries.filter(canGoAgain).length
    againButton.hidden = busy || !again || again + entries.filter(isQueued).length < 2
    if (!againButton.hidden) continueButton.hidden = true // It goes on with the rest too.
    doneButton.hidden = busy || !entries.some(needsHelp)
    listActions.hidden = againButton.hidden && continueButton.hidden && doneButton.hidden
    rowViews.clear()
    results.replaceChildren()
    for (const [index, row] of entries.entries()) {
      const number = 'Photo ' + (index + 1)
      const title = row.file?.name ?? row.name ?? number
      const item = node('li', '', 'upload-result')
      const line = node('p')
      line.setAttribute('role', 'status')
      const photo = row.receipt?.photo
      const state = row.phase === 'received' && !row.albumProblem && photo?.state !== 'deleted' ? 'done' : row.phase === 'sending' ? 'sending' : needsHelp(row) && !(isQueued(row) && !row.error) ? 'problem' : 'ready'
      item.dataset.state = state
      const picture = node('span', '', 'upload-picture')
      if (photo && canEdit() && photo.state !== 'deleted') {
        const image = node('img')
        image.alt = ''
        image.loading = 'lazy'
        image.src = photoImagePath(photo, 'thumb')
        picture.append(image)
      } else picture.append(state === 'problem' ? icon('alert') : state === 'done' ? icon('check') : icon('photos'))
      item.append(picture)
      const photoInfo = row.phase === 'received' && row.receipt?.photo ? describe(row.receipt.photo) : null
      if (photoInfo) row.receipt.photo.state = photoInfo.state
      row.described = JSON.stringify(photoInfo)
      const receivedMessage = row.receipt?.message ?? (row.receipt?.photo
        ? (row.receipt.photo.state === 'deleted' ? 'Received. This photo has since been deleted.'
          : photoInfo?.notPlaying
            ? 'Added. Not playing' + (photoInfo.showing ? ', because the TV is showing ' + photoInfo.showing + '.' : ', because no chosen album is playing.')
            : row.albumProblem ? (row.already ? 'Already there, but not in the album yet. ' : 'Added, but not to the album yet. ') + row.albumProblem
              : photo.state === 'shown' && row.already && !row.filed ? 'Already there'
                : photo.state === 'shown' && row.album ? 'Added to ' + albumName(row.album)
                  : (row.already ? 'Already there. ' : '') + receivedWords[photo.state])
        : 'Received')
      const message = {
        queued: row.file ? (reasons[row.error] ?? (paused && !busy ? 'Not sent yet' : 'Next in line')) : 'Not sent. Choose the file again.',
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
      if (!busy && row.phase === 'unknown') action('Check if it arrived', () => void recover([row]))
      if (!busy && (row.phase === 'failed' || row.phase === 'unknown' || row.phase === 'missing' || (row.phase === 'queued' && !row.file))) {
        if ((row.file || row.picked) && !needsReplacement.has(row.error)) action('Try again', () => void retry(row))
        else action(needsReplacement.has(row.error) ? 'Choose another photo' : 'Choose file again', () => {
          if (stopped || busy) return
          retryRow = row
          retryPicker.click()
        }, { singleTap: true })
      }
      if (canEdit() && row.receipt?.photo && row.receipt.photo.state !== 'deleted') {
        if (row.albumProblem && !busy) action('Try again', () => void run(fileInAlbums))
        else if (photoInfo?.notPlaying) action('Add to album', opener => chooseAlbum([row.receipt.photo], opener))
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
        row.already = before.has(data.photo?.id) || entries.some(other => other !== row && data.photo && other.receipt?.photo?.id === data.photo.id)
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
    const promise = work().then(fileInAlbums).finally(() => {
      busy = false
      recovering = false
      activeWork = undefined
      if (stopped) return
      render()
      if (!paused && entries.some(isQueued)) void resume() // Chosen while the others went into their album.
      else tellEnd()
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
      row.already = false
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

  const albumName = ({ id, name }) => name ?? albums().find(other => other.id === id)?.name ?? 'the album'

  // Photos that were sent straight into an album go into it together, once they're all here.
  async function fileInAlbums() {
    const rows = entries.filter(row => row.phase === 'received' && row.receipt?.photo && row.album && !row.filed)
    for (const id of new Set(rows.map(row => row.album.id))) {
      if (stopped || !canEdit()) return
      const group = rows.filter(row => row.album.id === id)
      try {
        const reply = await api('/api/albums/' + id + '/photos', { add: group.map(row => row.receipt.photo.id), remove: [] })
        if (stopped) return
        for (const row of group) {
          const { id: photo, state } = row.receipt.photo
          row.filed = !reply.ignored || reply.changed.includes(photo) || state === 'shown' || state === 'hidden'
          row.albumProblem = row.filed ? '' : NOT_IN_ALBUM[state] ?? ''
        }
        onAlbums(reply)
      } catch (error) {
        if (stopped) return
        if (error.message === 'access-denied') return onAccessLost()
        for (const row of group) row.albumProblem = error.message === 'not-found' ? 'That album is no longer there.' : 'Try again.'
      }
      persist()
    }
  }

  // Says once how it ended, for the photos that arrived since the last time.
  function tellEnd() {
    if (!paused && entries.some(isQueued)) return
    const rows = entries.filter(row => row.phase === 'received' && !row.told && !row.albumProblem)
    for (const row of rows) row.told = true
    if (!rows.length || !recentlyChosen) return
    const count = (number, one, many) => number === 1 ? one : number.toLocaleString('en') + many
    const sent = rows.filter(row => !row.receipt.photo)
    if (sent.length) {
      const check = sent[0].receipt.message === 'Sent to be checked'
      return say(count(sent.length, 'Photo', ' photos') + (check ? ' sent. Somebody checks ' + (sent.length === 1 ? 'it' : 'them') + ' first.'
        : ' received. New photos go straight to Hafa TV.'), null, 'good')
    }
    const already = rows.filter(row => row.already)
    const fresh = rows.filter(row => !row.already)
    const filed = rows.filter(row => row.filed)
    const hidden = rows.filter(row => row.receipt.photo.state === 'hidden').length
    const out = fresh.map(row => describe(row.receipt.photo)).filter(info => info?.notPlaying)
    const parts = []
    if (filed.length === rows.length) parts.push(count(filed.length, 'Photo', ' photos') + ' added to ' + albumName(filed[0].album) + '.')
    else if (fresh.length) parts.push(count(fresh.length, 'Photo', ' photos') + ' added.')
    if (already.length && filed.length !== rows.length) {
      parts.push(!fresh.length ? (already.length === 1 ? 'This photo was already there.' : 'These photos were already there.')
        : already.length === 1 ? '1 was already there.' : already.length + ' were already there.')
    }
    if (hidden) parts.push(rows.length === 1 ? 'It’s hidden from the TV.' : hidden + (hidden === 1 ? ' is' : ' are') + ' hidden from the TV.')
    if (out.length && !filed.length) {
      parts.push((out.length === rows.length ? (out.length === 1 ? 'It isn’t' : 'They aren’t') : out.length + (out.length === 1 ? ' isn’t' : ' aren’t')) + ' playing, because ' +
        (out[0].showing ? 'the TV is showing ' + out[0].showing + '.' : 'no chosen album is playing.'))
    }
    const photos = rows.map(row => row.receipt.photo).filter(({ state }) => state === 'shown')
    say(parts.join(' '), canEdit() && photos.length && !filed.length
      ? { label: 'Add to album', onClick: opener => chooseAlbum(photos, opener) } : null, 'good')
  }
  let recentlyChosen = false // After a reload nobody waits to hear how an earlier sending ended.

  // A photo can still be saved after a check said it hadn't arrived, so those are asked about again.
  function unsettled() {
    return entries.filter(row => row.phase === 'unknown' || row.phase === 'missing' ||
      (row.phase === 'received' && row.album && !row.filed && !row.receipt))
  }

  function retry(row) {
    recentlyChosen = true
    return run(() => attempt(row))
  }

  // Asks first whether it arrived after all. Whether the ones after it can go.
  async function attempt(row) {
    if (row.picked || row.phase === 'unknown' || row.phase === 'missing' || row.error === 'server-error') {
      const outcome = await check(row)
      if (outcome !== 'missing') {
        if (outcome === 'error' && !stopped && document.visibilityState === 'visible') paused = true
        return outcome === 'received'
      }
    }
    if (row.picked) {
      // Only now, so the receipt of an earlier photo never gets this one's name.
      row.file = row.picked
      row.picked = null
    }
    if (stopped) return false
    if (await send(row)) return true
    if (document.visibilityState === 'visible') paused = true
    return false
  }

  function resume() {
    if (document.visibilityState !== 'visible') return
    if (entries.some(isQueued)) return paused ? undefined : run(sendQueued)
    return recover(unsettled())
  }

  async function sendQueued() {
    const next = () => entries.find(isQueued)
    for (let row = next(); row; row = next()) { // More may be added meanwhile.
      if (stopped || document.visibilityState !== 'visible') break
      if (!(await send(row))) {
        if (document.visibilityState === 'visible') paused = true
        break
      }
    }
  }

  // Checking receipts can start while a picker is open. What was chosen then waits for it.
  async function afterRecovery() {
    if (recovering) await activeWork
    return !stopped && !busy
  }

  picker.addEventListener('change', async () => {
    const files = Array.from(picker.files)
    picker.value = ''
    const into = album
    if (!files.length) return
    if (recovering) await activeWork
    if (stopped) return
    const unsent = entries.filter(isQueued)
    const limit = MOST_AT_ONCE - unsent.length
    if (files.length > limit) return say('Choose up to ' + MOST_AT_ONCE + ' photos at a time.')
    retryRow = undefined
    recentlyChosen = true
    onChosen(into)
    const added = files.map(file => ({ id: crypto.randomUUID().replaceAll('-', ''), file, phase: 'queued', ...(into && { album: into }) }))
    announced.textContent = 'Sending ' + (files.length === 1 ? '1 photo' : files.length + ' photos') + '.'
    if (!busy) before = known()
    if (unsent.length || busy) {
      let kept = [...entries]
      while (kept.length + added.length > MOST_AT_ONCE) {
        const drop = kept.findIndex(row => row.phase === 'received')
        const fallback = drop !== -1 ? drop : kept.findIndex(row => row.phase !== 'sending' && !(row.phase === 'queued' && row.file))
        if (fallback === -1) break
        kept.splice(fallback, 1)
      }
      entries = [...kept, ...added]
    } else {
      entries = added
    }
    paused = false
    persist()
    if (busy) render()
    else void resume()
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
    wrapper, resume, render, sendingSlow,
    // A newer list is here. Only what reads differently now is made again.
    sync() {
      if (entries.some(row => row.phase === 'received' && row.receipt?.photo && row.described !== JSON.stringify(describe(row.receipt.photo)))) render()
    },
    // Straight to the phone's photos. It has to happen within the tap. With an album ({ id, name }) they go into it.
    choose(into = null) {
      album = into
      picker.click()
    },
    stop() {
      stopped = true
      clearSendingState()
      persist()
      abort?.()
      cancelWait?.()
      for (const element of [strip, picker, retryPicker, announced]) element.remove()
    }
  }
}
