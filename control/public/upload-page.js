import { icon } from './parts.js'
import { photoIcon } from './photo-icons.js'
import { photoImagePath } from './photo-changes.js'

const reasons = {
  'body-too-large': 'This file is over 40 MB.',
  'unsupported-photo': 'This kind of file can’t be shown. Choose a JPEG, HEIC, PNG or WebP photo.',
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
  'server-error': 'Hafa TV had a problem. Try again.',
  video: 'That’s a video. Hafa TV shows photos only.'
}
const needsReplacement = new Set([
  'video', 'body-too-large', 'unsupported-photo', 'damaged-photo', 'photo-dimensions', 'prepared-photo-too-large'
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
const endsHere = new Set(['photo-storage-full', 'access-denied']) // The next photo would end the same way.
// These pass, such as while Hafa TV starts again. After a few in a row the others wait for a moment too.
const passing = new Set(['converter-unavailable', 'photos-unavailable', 'server-error'])
const MOST_TROUBLE = 3
const goOnDelays = [3_000, 6_000, 12_000, 30_000] // Then it goes on by itself, and after a cut connection too.
const MOST_TRIES = 4 // For one photo that never gets through, though Hafa TV answers.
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

// Enough to tell the same photo when it's chosen again: the size, all that's in it, and its name, without keeping the name.
async function fingerprint(file) {
  try {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    return Array.from(new Uint8Array(digest, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
  } catch { return null } // Then it's sent, and the server can tell.
}

function nameMark(name = '') {
  let mark = 0
  for (const letter of name) mark = (Math.imul(mark, 31) + letter.codePointAt(0)) >>> 0
  return mark.toString(36)
}

// A phone may let go of a chosen photo's file after a while.
async function canRead(file) {
  if (!file.slice) return true
  try {
    await file.slice(0, 1).arrayBuffer()
    return true
  } catch { return false }
}

const photosWord = count => count === 1 ? '1 photo' : count.toLocaleString('en') + ' photos'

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
//   seeThem()                  the library from its top
//   known()                    the ids that are there now, to tell which ones were sent twice
//   describe(photo)            what a sent photo is by now: { state, notPlaying, showing }
//   chooseAlbum(photos, opener)  "Add to album" for what was just sent
export function uploadPanel({
  node, button, api, readDraft, saveDraft, key, refresh, openPhoto, canEdit, describe, chooseAlbum, onSendingChange, openList, closeList, seeThem, say, known, albums,
  onAlbums, onAccessLost, onChosen
}) {
  // The list is kept with the tab, and once more for when the tab is gone. Only one tab at a time keeps that one.
  const keptKey = 'hafa-control:' + key
  let keeps = false
  let letGo
  function readKept() {
    try { return localStorage.getItem(keptKey) } catch { return null }
  }

  function readRows(text) {
    let rows
    try { rows = JSON.parse(text) } catch { /* Start a new list. */ }
    rows = (Array.isArray(rows) ? rows : []).filter(row => /^[0-9a-f]{32}$/.test(row?.id))
    for (const row of rows) {
      if (/^[0-9a-f]{32}$/.test(row.album)) {
        row.album = { id: row.album }
        delete row.receipt // Asked for again, and then it goes into its album.
      } else delete row.album
      if (row.phase === 'sending' || !validPhases.has(row.phase)) row.phase = 'unknown'
      row.told = row.phase === 'received'
      row.restored = true
    }
    // One that went well was said already, and an older page kept them without what's needed to tell them again.
    return rows.length === 1 && rows[0].phase === 'received' && !rows[0].album ? []
      : rows.filter(row => row.phase !== 'received' || row.album || row.size !== undefined)
  }

  let entries = readRows(readDraft(key))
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
  let looking = 0 // Photos that were just chosen, and aren't in the list yet.
  let choosing = Promise.resolve()
  let lost = false // Hafa TV can't be reached, or can't take photos right now. It goes on by itself.
  let goOnTimer
  let goOnTries = 0
  let troubles = 0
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
  // Everything that didn't go and can go without choosing a file. The ones that haven't had a turn go first, so one photo
  // that keeps failing never holds up the rest.
  const againButton = button('Try all again', () => {
    recentlyChosen = true
    for (const row of entries) row.tries = 0
    void goAgain(canGoAgain)
  }, 'primary')
  const chooseAgain = button('Choose the photos again', () => {
    album = null
    picker.click()
  }, 'primary')
  chooseAgain.dataset.singleTap = ''
  const seeButton = button('See them', () => {
    finishList()
    seeThem()
  }, 'primary')
  const albumButton = button('Add to album', () => chooseAlbum(shownRows().map(row => row.receipt.photo), albumButton))
  const moreButton = button('Add more', () => {
    album = null
    picker.click()
  })
  moreButton.dataset.singleTap = ''
  function finishList() {
    if (busy || looking) return
    entries = []
    lost = false
    clearTimeout(goOnTimer)
    persist()
    render()
    closeList(wrapper)
  }
  const doneButton = button('Done', finishList)
  const listActions = node('div', '', 'actions')
  listActions.append(againButton, continueButton, chooseAgain, seeButton, albumButton, moreButton, doneButton)
  const title = node('h2', 'Adding photos')
  title.id = 'dialog-title'
  title.tabIndex = -1
  const about = node('p', '', 'upload-about')
  const results = node('ol', '', 'upload-results')
  results.setAttribute('aria-label', 'Upload results')
  const wrapper = node('div', '', 'stack upload-results-panel')
  wrapper.append(title, about, listActions, results)

  const stripWords = node('span', '', 'sending-words')
  const stripBar = node('span', '', 'sending-bar')
  const stripIcon = node('span', '', 'sending-icon')
  const more = icon('up')
  const strip = button('', () => {
    openList(wrapper, strip)
    render()
  }, 'sending')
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
    // Browser storage holds no names and no pictures, only what's needed to go on: receipt IDs, how far each one is,
    // and a mark to know the same photo by when it's chosen again.
    const text = entries.length ? JSON.stringify(entries.map(({ id, phase, error, receipt, already, album, filed, size, called, mark }) => ({
      id, phase, error, album: album && !filed ? album.id : undefined, size, called, mark, already: already || undefined,
      receipt: receipt?.photo ? { photo: { id: receipt.photo.id, state: receipt.photo.state } } : receipt
    }))) : null
    saveDraft(key, text)
    if (!keeps) return
    try {
      if (text) localStorage.setItem(keptKey, text)
      else localStorage.removeItem(keptKey)
    } catch { /* Then it's only kept with the tab. */ }
  }

  // Its file is no longer there, so somebody has to choose the photo again.
  const isGone = row => !row.file && (['queued', 'missing', 'unknown'].includes(row.phase) || (row.phase === 'failed' && !needsReplacement.has(row.error)))

  const needsHelp = row => ['unknown', 'missing', 'failed'].includes(row.phase) || (row.phase === 'queued' && (!row.file || (paused && !busy))) || Boolean(row.albumProblem)

  const isQueued = row => row.phase === 'queued' && Boolean(row.file)

  const canGoAgain = row => ['unknown', 'missing', 'failed'].includes(row.phase) && Boolean(row.file) && !needsReplacement.has(row.error)

  // How far it all is. It says so until somebody is done with the list, so nobody has to guess what arrived.
  function progress() {
    const total = entries.length
    const arrived = entries.filter(row => row.phase === 'received').length
    const failed = entries.filter(row => !isGone(row) && row.phase !== 'received' && needsHelp(row) && !isQueued(row)).length
    const notFiled = entries.filter(row => row.albumProblem).length
    const gone = entries.filter(isGone).length
    const sending = !recovering && entries.some(row => row.phase === 'sending' || (isQueued(row) && !paused))
    const stoppedNow = !sending && entries.some(isQueued)
    const all = total === 1 ? 'Your photo is in' : total === 2 ? 'Both photos are in' : 'All ' + photosWord(total) + ' are in'
    const count = arrived === total ? all : arrived.toLocaleString('en') + ' of ' + total.toLocaleString('en') + (total === 1 ? ' is in' : ' are in')
    return { total, arrived, failed, notFiled, gone, sending, stoppedNow, count, finished: total > 0 && !sending && !busy && !looking }
  }

  function renderStrip() {
    const now = progress()
    const { total, arrived, failed, notFiled, gone, sending, stoppedNow, count } = now
    const active = entries.find(row => row.phase === 'sending')
    const allWell = total > 0 && arrived === total && !notFiled
    // One photo that went well has the toast, and needs nothing more.
    strip.hidden = !looking && (!total || (total === 1 && allWell) || (busy && !recovering && !sending && total === 1))
    if (strip.hidden) return
    const tone = looking || sending || (busy && !recovering) ? 'sending' : allWell ? 'done' : 'problem'
    if (strip.dataset.tone !== tone) {
      strip.dataset.tone = tone
      stripIcon.replaceChildren(tone === 'sending' ? photoIcon('send') : icon(tone === 'done' ? 'check' : 'alert'))
    }
    const text = looking ? 'Adding ' + photosWord(looking) + '…'
      : sending && active?.waiting ? 'Waiting for a turn · ' + count
        : lost && !sending ? 'Trying again soon · ' + count
          : stoppedNow ? 'Stopped · ' + count
            : count + (gone && !sending ? ' · Choose them again'
              : failed ? ' · ' + failed.toLocaleString('en') + ' couldn’t be sent'
                : notFiled ? ' · ' + notFiled.toLocaleString('en') + ' not in the album' : '')
    if (stripWords.textContent !== text) {
      stripWords.textContent = text
      strip.setAttribute('aria-label', text + '. Open the list')
    }
    const part = active?.total ? Math.min(1, (active.loaded ?? 0) / active.total) : 0
    stripBar.hidden = !sending || !total
    if (total) stripBar.style.transform = 'scaleX(' + ((arrived + part * .95) / total).toFixed(3) + ')'
  }

  function renderHead() {
    const now = progress()
    const { total, arrived, failed, gone, sending, count, finished } = now
    const words = looking ? 'Adding ' + photosWord(looking) + '…' : sending ? 'Adding ' + photosWord(total) : count + '.'
    if (title.textContent !== words) title.textContent = words
    const lines = []
    if (sending) lines.push(count + '. Keep Hafa TV open until ' + (total === 1 ? 'it’s in.' : 'they’re all in.'))
    else if (lost) lines.push('Hafa TV can’t take photos right now. It goes on by itself.')
    if (!sending && gone) {
      lines.push('Choose the same photos again, and we’ll skip the ones that are there.')
      if (gone < total - arrived) lines.push(photosWord(gone) + ' to choose again.')
    }
    if (failed && !lost) lines.push(photosWord(failed) + ' couldn’t be sent.')
    if (finished) lines.push(...endWords(entries.filter(row => row.phase === 'received' && !row.albumProblem)))
    const text = lines.join(' ')
    if (about.textContent !== text) about.textContent = text
    const idle = !busy && !looking
    const again = entries.filter(canGoAgain).length
    againButton.hidden = !idle || !again || again + entries.filter(isQueued).length < 2
    continueButton.hidden = !idle || !entries.some(isQueued) || !againButton.hidden // That one goes on with the rest too.
    chooseAgain.hidden = !idle || !gone || !againButton.hidden || !continueButton.hidden
    const ended = finished && !entries.some(isQueued) && !gone
    seeButton.hidden = !ended || failed > 0 || !entries.some(row => row.receipt?.photo?.state === 'shown' || row.receipt?.message?.startsWith('Received.'))
    albumButton.hidden = !ended || !canEdit() || !shownRows().length || entries.some(row => row.album)
    moreButton.hidden = !ended
    doneButton.hidden = !idle || !total
    listActions.hidden = [...listActions.children].every(control => control.hidden)
  }

  const shownRows = () => entries.filter(row => row.phase === 'received' && row.receipt?.photo && describe(row.receipt.photo)?.state === 'shown')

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

  function forgetView(id) {
    const view = rowViews.get(id)
    if (!view) return
    rowViews.delete(id)
    view.item.remove()
    if (view.picture) URL.revokeObjectURL(view.picture)
  }

  // Only while somebody looks at the list, and only the lines that read differently now: there may be hundreds.
  function render() {
    renderStrip()
    if (!wrapper.isConnected) {
      for (const id of [...rowViews.keys()]) forgetView(id)
      return
    }
    renderHead()
    const lines = [...entries.entries()].filter(([, row]) => !isGone(row))
    // At the end the ones with a problem come first.
    if (!busy) lines.sort(([, a], [, b]) => Number(hasProblem(b)) - Number(hasProblem(a)))
    const there = new Set(lines.map(([, row]) => row.id))
    for (const id of [...rowViews.keys()]) if (!there.has(id)) forgetView(id)
    for (const [place, [index, row]] of lines.entries()) {
      const photoInfo = row.phase === 'received' && row.receipt?.photo ? describe(row.receipt.photo) : null
      if (photoInfo) row.receipt.photo.state = photoInfo.state
      row.described = JSON.stringify(photoInfo)
      const reads = JSON.stringify([index, row.phase, row.error, row.checking, row.waiting, row.already, row.filed, row.albumProblem,
        row.album && albumName(row.album), row.receipt, row.described, row.name, Boolean(row.file), canEdit(), busy, paused])
      if (rowViews.get(row.id)?.reads !== reads) {
        const active = document.activeElement?.dataset.uploadRow
        forgetView(row.id)
        rowViews.set(row.id, { ...drawRow(row, index, photoInfo, active), reads })
      }
      const { item } = rowViews.get(row.id)
      if (results.children[place] !== item) results.insertBefore(item, results.children[place] ?? null)
    }
  }

  const hasProblem = row => needsHelp(row) && !(isQueued(row) && !row.error)

  function drawRow(row, index, photoInfo, active) {
    const number = 'Photo ' + (index + 1)
    const title = row.name ?? number
    const item = node('li', '', 'upload-result')
    const line = node('p')
    line.setAttribute('role', 'status')
    const photo = row.receipt?.photo
    const state = row.phase === 'received' && !row.albumProblem && photo?.state !== 'deleted' ? 'done' : row.phase === 'sending' ? 'sending' : hasProblem(row) ? 'problem' : 'ready'
    item.dataset.state = state
    const picture = node('span', '', 'upload-picture')
    let blob
    if (photo && canEdit() && photo.state !== 'deleted') {
      const image = node('img')
      image.alt = ''
      image.loading = 'lazy'
      image.src = photoImagePath(photo, 'thumb')
      picture.append(image)
    } else if (state === 'problem' && row.file?.slice && row.error !== 'video') {
      // The picture says which one it is.
      const image = node('img')
      image.alt = ''
      image.loading = 'lazy'
      image.src = blob = URL.createObjectURL(row.file)
      image.addEventListener('error', () => picture.replaceChildren(icon('alert')))
      picture.append(image)
    } else picture.append(state === 'problem' ? icon('alert') : state === 'done' ? icon('check') : icon('photos'))
    item.append(picture)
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
      queued: reasons[row.error] ?? (paused && !busy ? 'Not sent yet' : 'Next in line'),
      sending: sendingStatus(row),
      unknown: 'Connection lost. Hafa TV couldn’t confirm this photo.',
      missing: 'This photo didn’t arrive. Try again.',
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
    if (!busy && ['failed', 'unknown', 'missing'].includes(row.phase)) {
      if (!needsReplacement.has(row.error)) action('Try again', () => void retry(row))
      else if (row.error !== 'video') {
        action('Choose another photo', () => {
          if (stopped || busy) return
          retryRow = row
          retryPicker.click()
        }, { singleTap: true })
      }
    }
    if (canEdit() && row.receipt?.photo && row.receipt.photo.state !== 'deleted') {
      if (row.albumProblem && !busy) action('Try again', () => void run(fileInAlbums))
      else if (photoInfo?.notPlaying) action('Add to album', opener => chooseAlbum([row.receipt.photo], opener))
      action('View photo', () => openPhoto(row.receipt.photo))
    }
    return { item, line, bar, title, picture: blob }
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
      row.error = 'video'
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
        goOnTries = troubles = 0
        const { file } = row
        row.file = null
        void fingerprint(file).then(mark => {
          row.mark = mark ?? undefined
          if (!stopped && mark && entries.includes(row)) persist()
        })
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
        row.tries = (row.tries ?? 0) + 1
        await check(row)
        return !stopped && row.phase !== 'unknown'
      }
      if (reasons[data.error]) {
        row.phase = 'failed'
        row.error = data.error
      } else if (status === 0) {
        row.phase = 'unknown'
        row.tries = (row.tries ?? 0) + 1
        if (!(await canRead(row.file))) row.file = null
        if (stopped) return false
      } else {
        row.phase = 'failed'
        row.error = 'server-error'
      }
      if (passing.has(row.error)) {
        row.tries = (row.tries ?? 0) + 1
        troubles++
      } else troubles = 0
      persist()
      render()
      return row.phase !== 'unknown' && !endsHere.has(row.error) && !(troubles && troubles % MOST_TROUBLE === 0)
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
      goOnLater()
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
      row.file = null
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
        if (stopped) break
        const outcome = await check(row, { keepMissing: true })
        lost = outcome === 'error'
        if (lost) break
        goOnTries = 0
      }
    }, { isRecovery: true })
  }

  // After a cut connection. The ones that haven't had a turn go first, so one that keeps failing holds up nobody.
  function goAgain(which) {
    paused = lost = false
    clearTimeout(goOnTimer)
    return run(async () => {
      await sendQueued()
      for (const row of entries.filter(which)) if (stopped || paused || !(await attempt(row))) break
    })
  }

  const wasCut = row => (['unknown', 'missing'].includes(row.phase) || (row.phase === 'failed' && passing.has(row.error))) &&
    Boolean(row.file) && (row.tries ?? 0) < MOST_TRIES

  function goOn() {
    clearTimeout(goOnTimer)
    if (stopped || busy || document.visibilityState !== 'visible') return
    if (entries.some(row => isQueued(row) || wasCut(row))) return goAgain(wasCut)
    return recover(unsettled())
  }

  function goOnLater() {
    clearTimeout(goOnTimer)
    if (stopped || busy || !(lost || entries.some(wasCut))) return
    goOnTimer = setTimeout(() => void goOn(), goOnDelays[Math.min(goOnTries++, goOnDelays.length - 1)])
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

  // What there is to know about photos that arrived.
  function endWords(rows, alone = false) {
    if (!rows.length) return []
    const count = (number, one, many) => number === 1 ? one : number.toLocaleString('en') + many
    const parts = []
    const sent = rows.filter(row => !row.receipt?.photo)
    if (sent.some(row => row.receipt?.message === 'Sent to be checked')) {
      parts.push(alone ? 'Photo sent. Somebody checks it first.' : 'They show once somebody has checked them.')
    } else if (sent.length) parts.push(alone ? 'Photo received. New photos go straight to Hafa TV.' : 'New photos go straight to Hafa TV.')
    const known = rows.filter(row => row.receipt?.photo)
    if (!known.length) return parts
    const already = known.filter(row => row.already)
    const filed = known.filter(row => row.filed)
    const infos = known.map(row => describe(row.receipt.photo))
    const hidden = infos.filter(info => info?.state === 'hidden').length
    const deleted = infos.filter(info => info?.state === 'deleted').length
    const out = infos.filter((info, index) => info?.notPlaying && !known[index].already)
    if (filed.length) parts.push(count(filed.length, 'Photo', ' photos') + ' added to ' + albumName(filed[0].album) + '.')
    else if (alone && !already.length) parts.push('Photo added.')
    if (already.length && filed.length !== known.length) {
      parts.push(alone ? 'This photo was already there.' : already.length === entries.length ? 'They were all there already.'
        : count(already.length, '1 was', ' were') + ' there already.')
    }
    if (hidden) parts.push(alone ? 'It’s hidden from the TV.' : count(hidden, '1 is', ' are') + ' hidden from the TV.')
    if (deleted) parts.push(alone ? 'It has since been deleted.' : count(deleted, '1 has', ' have') + ' since been deleted.')
    if (out.length && !filed.length) {
      parts.push((alone ? 'It isn’t' : out.length === entries.length ? 'They aren’t' : count(out.length, '1 isn’t', ' aren’t')) + ' playing, because ' +
        (out[0].showing ? 'the TV is showing ' + out[0].showing + '.' : 'no chosen album is playing.'))
    }
    return parts
  }

  // Says once how it ended. For one photo that's all. For more, the line above the tabs stays until somebody is done with it.
  function tellEnd() {
    if (looking || lost || (!paused && entries.some(isQueued))) return
    const rows = entries.filter(row => row.phase === 'received' && !row.told && !row.albumProblem)
    for (const row of rows) row.told = true
    if (!rows.length || !recentlyChosen) return
    if (entries.length > 1) {
      announced.textContent = progress().count + '. ' + endWords(rows).join(' ')
      return
    }
    const { photo } = rows[0].receipt
    say(endWords(rows, true).join(' '), canEdit() && photo?.state === 'shown' && !rows[0].filed
      ? { label: 'Add to album', onClick: opener => chooseAlbum([photo], opener) } : null, 'good')
  }
  let recentlyChosen = false // After a reload nobody waits to hear how an earlier sending ended.

  // A photo can still be saved after a check said it hadn't arrived, so those are asked about again.
  function unsettled() {
    return entries.filter(row => row.phase === 'unknown' || row.phase === 'missing' ||
      (row.phase === 'received' && row.album && !row.filed && !row.receipt))
  }

  function retry(row) {
    recentlyChosen = true
    row.tries = 0
    lost = false
    return run(() => attempt(row))
  }

  // Asks first whether it arrived after all. Whether the ones after it can go.
  async function attempt(row) {
    if (row.phase === 'unknown' || row.phase === 'missing' || row.error === 'server-error') {
      const outcome = await check(row)
      if (outcome !== 'missing') {
        if (outcome === 'error' && !stopped) stopFor(row)
        return outcome === 'received'
      }
    }
    if (stopped) return false
    if (!row.file) return true
    if (await send(row)) return true
    stopFor(row)
    return false
  }

  // What passes goes on by itself. Anything else waits for somebody.
  function stopFor(row) {
    lost = row.phase === 'unknown' || passing.has(row.error) || retryableBusy.has(row.error)
    if (document.visibilityState === 'visible') paused = true
  }

  function resume() {
    if (document.visibilityState !== 'visible') return
    if (lost && !busy) return goOn()
    if (entries.some(isQueued)) return paused ? undefined : run(sendQueued)
    return recover(unsettled())
  }

  async function sendQueued() {
    const next = () => entries.find(isQueued)
    for (let row = next(); row; row = next()) { // More may be added meanwhile.
      if (stopped || document.visibilityState !== 'visible') break
      if (!(await send(row))) {
        stopFor(row)
        break
      }
    }
  }

  // Checking receipts can start while a picker is open. What was chosen then waits for it.
  async function afterRecovery() {
    if (recovering) await activeWork
    return !stopped && !busy
  }

  // Photos that are chosen again after the page was gone: the ones that are in stay as they are, and the others take the
  // place of the lines that lost their file. What can't be recognised for certain is sent, and the server can tell.
  async function withoutThoseThatAreIn(files) {
    const arrived = new Map() // By size, so hardly any other photo has to be read.
    for (const row of entries) {
      if (row.phase !== 'received' || !row.mark) continue
      if (!arrived.has(row.size)) arrived.set(row.size, [])
      arrived.get(row.size).push(row)
    }
    const matches = new Map()
    for (const file of files) {
      const rows = arrived.get(file.size)
      if (!rows?.length) continue
      const mark = await fingerprint(file)
      if (stopped) return []
      const at = rows.findIndex(row => row.mark === mark)
      if (at === -1) continue
      const [row] = rows.splice(at, 1)
      row.restored = false // Known now, so no other photo takes its place.
      matches.set(file, row)
    }
    // Somebody may have deleted one since.
    const asking = [...matches]
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let next = asking.pop(); next && !stopped; next = asking.pop()) {
        const [file, row] = next
        try {
          const receipt = await api('/api/photos/receipt/' + row.id)
          if (receipt.received !== false && receipt.photo?.state !== 'deleted') continue
          row.restored = true
          matches.delete(file)
          row.phase = 'missing' // The file that was just chosen takes its place.
          row.receipt = undefined
        } catch { asking.length = 0 } // It was in before, and nobody can say otherwise.
      }
    }))
    return files.filter(file => !matches.has(file))
  }

  function place(files, into) {
    const open = entries.filter(row => isGone(row) || (row.restored && !row.file && ['received', 'failed'].includes(row.phase)))
    const added = files.map(file => ({ id: crypto.randomUUID().replaceAll('-', ''), file, name: file.name, called: nameMark(file.name), size: file.size, phase: 'queued', ...(into && { album: into }) }))
    for (const exactly of [true, false]) {
      const byName = new Map()
      for (const row of open) if (entries.includes(row)) byName.set(row.called, [...(byName.get(row.called) ?? []), row])
      for (const row of added) {
        if (row.placed) continue
        const same = byName.get(row.called)?.find(other => entries.includes(other) && (!exactly || other.size === row.size))
        if (!same) continue
        row.placed = true
        if (!row.album && same.album) row.album = same.album
        entries[entries.indexOf(same)] = row
      }
    }
    entries.push(...added.filter(row => !row.placed))
  }

  async function take(files, into) {
    try {
      if (recovering) await activeWork
      if (stopped) return
      if (!busy && entries.every(row => row.phase === 'received' && !row.albumProblem)) entries = [] // The last ones went well.
      if (!busy) before = known()
      const rest = await withoutThoseThatAreIn(files)
      if (stopped) return
      place(rest, into)
      if (!rest.length) announced.textContent = progress().count + '.'
    } finally { looking -= files.length }
    paused = lost = false
    clearTimeout(goOnTimer)
    persist()
    if (busy) render()
    else if (entries.some(isQueued)) void run(sendQueued)
    else render()
  }

  // As many as somebody likes, also while others are being sent. The page holds on to the files and reads one at a time.
  picker.addEventListener('change', () => {
    const files = Array.from(picker.files)
    picker.value = ''
    if (!files.length || stopped) return
    const into = album
    retryRow = undefined
    recentlyChosen = true
    looking += files.length
    announced.textContent = 'Adding ' + photosWord(files.length) + '.'
    onChosen(into)
    render()
    choosing = choosing.then(() => take(files, into))
  })

  retryPicker.addEventListener('change', async () => {
    const file = retryPicker.files[0]
    retryPicker.value = ''
    const row = retryRow
    if (!file || !row) return
    retryRow = undefined
    if (!(await afterRecovery()) || !entries.includes(row) || row.phase === 'received') return
    Object.assign(row, { file, name: file.name, called: nameMark(file.name), size: file.size, mark: undefined })
    void retry(row)
  })

  function keep() {
    keeps = true
    if (!entries.length && !busy && !looking) {
      const rows = readRows(readKept())
      // With all of them in, whoever closed the page is done with them.
      if (rows.some(row => row.phase !== 'received')) entries = rows
    }
    persist()
    render()
    if (!busy) void recover(unsettled())
  }
  render()
  if (globalThis.navigator?.locks) {
    void recover(unsettled())
    navigator.locks.request('hafa-' + key, () => {
      if (stopped) return
      keep()
      return new Promise(resolve => { letGo = resolve })
    }).catch(() => {})
  } else keep()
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
      clearTimeout(goOnTimer)
      letGo?.()
      abort?.()
      cancelWait?.()
      for (const element of [strip, picker, retryPicker, announced]) element.remove()
    }
  }
}
