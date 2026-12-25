import { icon } from './parts.js'
import { photoIcon } from './photo-icons.js'
import { photoImagePath } from './photo-changes.js'
import { chosenPictures } from './upload-pictures.js'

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
const NO_ALBUM_RIGHT = 'You can’t change albums any more. Ask somebody who can to put it in.'
const ALBUM_PART = 25 // An album gets its photos in parts along the way.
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
// A browser may only see a cut connection when Hafa TV refused a photo until the next minute. So it keeps trying past that.
const MIN_TRYING_MS = 120_000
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
        data: xhr.response && typeof xhr.response === 'object' ? xhr.response : {},
        retryAfter: Number(xhr.getResponseHeader('Retry-After')) || 0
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
  // The list is kept with the tab, and once more for when the tab is gone. The tab that sent last keeps that one.
  const keptKey = 'hafa-control:' + key
  let keeps = false
  let letGo
  let turn = 0 // Which request for the lock was the last one.
  function readKept() {
    try { return localStorage.getItem(keptKey) } catch { return null }
  }

  function readRows(text) {
    let rows
    try { rows = JSON.parse(text) } catch { /* Start a new list. */ }
    rows = (Array.isArray(rows) ? rows : []).filter(row => /^[0-9a-f]{32}$/.test(row?.id))
    for (const row of rows) {
      if (/^[0-9a-f]{32}$/.test(row.album)) row.album = { id: row.album }
      else delete row.album
      if (row.phase === 'sending' || !validPhases.has(row.phase)) row.phase = 'unknown'
      row.told = row.unasked = row.phase === 'received' // Only Hafa TV knows what became of it since.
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
  const pictures = chosenPictures({ node, none: image => image.parentElement?.replaceChildren(icon('alert')) })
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
    for (const row of entries) Object.assign(row, { tries: 0, cutAt: undefined })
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
    pictures.clear()
    lost = false
    clearTimeout(goOnTimer)
    persist()
    hold()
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

  // What it is now, not what it was when it came in.
  const isDeleted = row => Boolean(row.receipt?.photo) && describe(row.receipt.photo)?.state === 'deleted'

  const missesAlbum = row => Boolean(row.albumProblem) && !isDeleted(row)

  const needsHelp = row => ['unknown', 'missing', 'failed'].includes(row.phase) || (row.phase === 'queued' && (!row.file || (paused && !busy))) || missesAlbum(row)

  const isQueued = row => row.phase === 'queued' && Boolean(row.file)

  const canGoAgain = row => ['unknown', 'missing', 'failed'].includes(row.phase) && Boolean(row.file) && !needsReplacement.has(row.error)

  // How far it all is. It says so until somebody is done with the list, so nobody has to guess what arrived.
  function progress() {
    const total = entries.length
    const arrived = entries.filter(row => row.phase === 'received').length
    const failed = entries.filter(row => !isGone(row) && row.phase !== 'received' && needsHelp(row) && !isQueued(row)).length
    const notFiled = entries.filter(missesAlbum).length
    const gone = entries.filter(isGone).length
    const sending = !recovering && entries.some(row => row.phase === 'sending' || (isQueued(row) && !paused))
    const stoppedNow = !sending && entries.some(isQueued)
    const all = total === 1 ? 'Your photo is in' : total === 2 ? 'Both photos are in' : 'All ' + photosWord(total) + ' are in'
    const videos = entries.filter(row => row.error === 'video').length
    const unasked = entries.some(row => row.unasked)
    const toCheck = arrived === total && !gone && entries.some(row => row.receipt?.message === 'Sent to be checked')
    const count = toCheck && total > 1 ? photosWord(total) + ' sent. Somebody checks them first' : arrived === total ? all : arrived.toLocaleString('en') + ' of ' + total.toLocaleString('en') + (total === 1 ? ' is in' : ' are in')
    const failedWords = failed === videos ? (videos === 1 ? '1 video' : videos + ' videos') : photosWord(failed)
    return { total, arrived, failed, failedWords, unasked, toCheck, notFiled, gone, sending, stoppedNow, count, finished: total > 0 && !sending && !busy && !looking }
  }

  function renderStrip() {
    const now = progress()
    const { total, arrived, failed, failedWords, unasked, notFiled, gone, sending, stoppedNow, count } = now
    const active = entries.find(row => row.phase === 'sending')
    const allWell = total > 0 && arrived === total && !notFiled && !unasked
    // One photo that went well has the toast, and needs nothing more.
    strip.hidden = !looking && (!total || (total === 1 && allWell) || (busy && !recovering && !sending && total === 1))
    if (strip.hidden) return
    const tone = looking || sending || (busy && !recovering) ? 'sending' : allWell ? 'done' : 'problem'
    if (strip.dataset.tone !== tone) {
      strip.dataset.tone = tone
      stripIcon.replaceChildren(tone === 'sending' ? photoIcon('send') : icon(tone === 'done' ? 'check' : 'alert'))
    }
    const text = looking ? 'Adding ' + photosWord(looking) + '…'
      : unasked && !sending ? 'Checking what arrived…'
      : sending && active?.waiting ? 'Waiting for a turn · ' + count
        : lost && !sending ? 'Trying again soon · ' + count
          : stoppedNow ? 'Stopped · ' + count
            : count + (gone && !sending ? ' · Choose them again'
              : failed ? ' · ' + (failedWords.includes('video') ? failedWords : failed.toLocaleString('en')) + ' couldn’t be sent'
                : notFiled ? ' · ' + notFiled.toLocaleString('en') + ' not in the album'
                  : !sending && entries.some(row => row.albumGone) ? ' · That album is no longer there' : '')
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
    const { total, arrived, failed, failedWords, unasked, toCheck, notFiled, gone, sending, count, finished } = now
    const words = looking ? 'Adding ' + photosWord(looking) + '…' : unasked && !sending ? 'Checking what arrived…' : sending ? 'Adding ' + photosWord(total) : count + '.'
    if (title.textContent !== words) title.textContent = words
    const lines = []
    if (sending) lines.push(count + '. Keep Hafa TV open until ' + (total === 1 ? 'it’s in.' : 'they’re all in.'))
    else if (lost) lines.push('Hafa TV can’t take photos right now. It goes on by itself.')
    if (!sending && gone) {
      lines.push('Choose the same photos again, and we’ll skip the ones that are there.')
      if (gone < total - arrived) lines.push(photosWord(gone) + ' to choose again.')
    }
    if (failed && !lost) lines.push(failedWords + ' couldn’t be sent.')
    if (finished && notFiled) lines.push((notFiled === 1 ? '1 photo isn’t' : photosWord(notFiled) + ' aren’t') + ' in the album.')
    if (finished && !canEdit() && entries.some(row => row.albumProblem === NO_ALBUM_RIGHT)) lines.push('You can’t change albums any more. Ask somebody who can to put them in.')
    if (finished && !toCheck) lines.push(...endWords(entries.filter(row => row.phase === 'received' && !missesAlbum(row) && !row.unasked)))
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
  }

  // Only while somebody looks at the list, and only the lines that read differently now: there may be hundreds.
  function render() {
    renderStrip()
    if (!wrapper.isConnected) {
      for (const id of [...rowViews.keys()]) forgetView(id)
      pictures.clear()
      return
    }
    renderHead()
    const lines = [...entries.entries()].filter(([, row]) => !isGone(row))
    // At the end the ones with a problem come first.
    if (!busy) lines.sort(([, a], [, b]) => Number(hasProblem(b)) - Number(hasProblem(a)))
    const there = new Set(lines.map(([, row]) => row.id))
    for (const id of [...rowViews.keys()]) if (!there.has(id)) {
      forgetView(id)
      pictures.forget(id)
    }
    for (const [place, [index, row]] of lines.entries()) {
      const photoInfo = row.phase === 'received' && row.receipt?.photo ? describe(row.receipt.photo) : null
      if (photoInfo) row.receipt.photo.state = photoInfo.state
      row.described = JSON.stringify(photoInfo)
      const reads = JSON.stringify([index, row.phase, row.error, row.checking, row.waiting, row.already, row.filed, row.albumProblem, row.albumGone, row.unasked,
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
    const state = row.phase === 'received' && !row.albumProblem && !row.unasked && photo?.state !== 'deleted' ? 'done' : row.phase === 'sending' ? 'sending' : hasProblem(row) ? 'problem' : 'ready'
    item.dataset.state = state
    const picture = node('span', '', 'upload-picture')
    if (photo && canEdit() && photo.state !== 'deleted') {
      const image = node('img')
      image.alt = ''
      image.loading = 'lazy'
      image.src = photoImagePath(photo, 'thumb')
      picture.append(image)
    } else {
      // The picture says which one it is.
      const image = state === 'problem' && row.file ? pictures.of(row.id, row.file) : null
      picture.append(image ?? (state === 'problem' ? icon('alert') : state === 'done' ? icon('check') : icon('photos')))
    }
    item.append(picture)
    const receivedMessage = row.unasked ? 'Checking what arrived…' : row.receipt?.message && row.albumProblem ? 'It’s in, but not in the album. ' + row.albumProblem : row.receipt?.message ?? (row.receipt?.photo
      ? (row.receipt.photo.state === 'deleted' ? 'Received. This photo has since been deleted.'
        : photoInfo?.notPlaying
          ? 'Added. Not playing' + (photoInfo.showing ? ', because the TV is showing ' + photoInfo.showing + '.' : ', because no chosen album is playing.')
          : row.albumProblem ? (row.already ? 'Already there, but not in the album yet. ' : 'Added, but not to the album yet. ') + row.albumProblem
            : photo.state === 'shown' && row.already && !row.filed ? 'Already there'
              : photo.state === 'shown' && row.filed ? 'Added to ' + albumName(row.album)
                : (row.already ? 'Already there. ' : '') + receivedWords[photo.state])
      : 'Received') + (row.albumGone && photo?.state !== 'deleted' ? '. That album is no longer there.' : '')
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
    return { item, line, bar, title }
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
    const { file } = row
    // Its mark is there before it's in, so it's known again however this ends.
    if (!row.mark) {
      void fingerprint(file).then(mark => {
        if (!mark || (row.file && row.file !== file)) return
        row.mark = mark
        if (!stopped && entries.includes(row)) persist()
      })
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
      const { status, data, unanswered, retryAfter } = await call.result
      abort = undefined
      clearSendingState()
      if (stopped) return false
      if (status >= 200 && status < 300 && (data.message || data.photo)) {
        row.phase = 'received'
        row.receipt = data
        row.already = before.has(data.photo?.id) || entries.some(other => other !== row && data.photo && other.receipt?.photo?.id === data.photo.id)
        goOnTries = troubles = 0
        row.file = null
        // The same photo from before a reload, which couldn't be told by its file.
        if (data.photo) entries = entries.filter(other => other === row || !other.restored || other.receipt?.photo?.id !== data.photo.id)
        void refresh()
        persist()
        render()
        return true
      }
      if (retryableBusy.has(data.error)) {
        busyStart ??= performance.now()
        const delayMs = retryAfter ? retryAfter * 1000 : busyDelays[Math.min(busyAttempt, busyDelays.length - 1)]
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
      if (data.error === 'access-denied') {
        await askAccess()
        if (stopped) return false
      }
      if (reasons[data.error]) {
        row.phase = 'failed'
        row.error = data.error
      } else if (status === 0) {
        row.phase = 'unknown'
        row.tries = (row.tries ?? 0) + 1
        row.cutAt ??= performance.now()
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
    const was = row.phase
    if (was !== 'received') row.phase = 'sending'
    row.checking = true
    render()
    try {
      const result = await api('/api/photos/receipt/' + row.id)
      if (stopped) return 'stopped'
      row.unasked = false
      if (result.received === false) {
        row.phase = 'missing'
        row.receipt = undefined
        return 'missing'
      }
      row.phase = 'received'
      row.receipt = result
      if (was !== 'received') row.already = false
      row.file = null
      void refresh()
      return 'received'
    } catch (error) {
      if (error.message === 'access-denied') await onAccessLost()
      if (!stopped) row.phase = was === 'received' || (keepMissing && was === 'missing') ? was : 'unknown'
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
      // A few at a time, for these may be hundreds.
      const asking = rows.filter(row => row.phase === 'received')
      lost = false
      await Promise.all(Array.from({ length: 4 }, async () => {
        for (let row = asking.shift(); row && !stopped && !lost; row = asking.shift()) if (await check(row) === 'error') lost = true
      }))
      if (lost) return
      for (const row of rows.filter(row => row.phase !== 'received')) {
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
    hold({ sends: true })
    return run(async () => {
      await sendQueued()
      for (const row of entries.filter(which)) if (stopped || paused || !(await attempt(row))) break
    })
  }

  const wasCut = row => (['unknown', 'missing'].includes(row.phase) || (row.phase === 'failed' && passing.has(row.error))) &&
    Boolean(row.file) && ((row.tries ?? 0) < MOST_TRIES || performance.now() - row.cutAt < MIN_TRYING_MS)

  function goOn() {
    clearTimeout(goOnTimer)
    if (stopped || busy || document.visibilityState !== 'visible') return
    if (entries.some(row => isQueued(row) || wasCut(row))) return goAgain(wasCut)
    return recover(unsettled())
  }

  function goOnLater() {
    clearTimeout(goOnTimer)
    if (stopped || busy || !(lost || entries.some(row => wasCut(row) || row.unasked))) return
    // Nothing is left that goes by itself, so nobody should wait for it. Each has its own Try again.
    if (!entries.some(row => isQueued(row) || wasCut(row)) && !unsettled().length) {
      lost = false
      return render()
    }
    goOnTimer = setTimeout(() => void goOn(), goOnDelays[Math.min(goOnTries++, goOnDelays.length - 1)])
  }

  const albumName = ({ id, name }) => name ?? albums().find(other => other.id === id)?.name ?? 'the album'

  const waitsForAlbum = row => row.phase === 'received' && !row.unasked && Boolean(row.album) && !row.filed && !isDeleted(row)

  // Photos that were sent straight into an album. Only what Hafa TV says went in counts as in it.
  async function fileInAlbums() {
    const rows = entries.filter(waitsForAlbum)
    for (const id of new Set(rows.map(row => row.album.id))) {
      if (stopped) return
      const all = rows.filter(row => row.album.id === id)
      const group = canEdit() ? all.filter(row => row.receipt?.photo) : []
      for (const row of all) if (!group.includes(row)) row.albumProblem = NO_ALBUM_RIGHT
      if (!group.length) continue
      try {
        const reply = await putIn(id, group.map(row => row.receipt.photo.id))
        if (stopped) return
        for (const row of group) {
          row.filed = !reply.ignored || reply.changed.includes(row.receipt.photo.id)
          if (!row.filed && ['shown', 'hidden'].includes(row.receipt.photo.state)) {
            // It was in the album already, or somebody took it away meanwhile.
            const now = await api('/api/photos/receipt/' + row.id)
            if (stopped) return
            if (now.photo) row.receipt = now
            row.filed = ['shown', 'hidden'].includes(now.photo?.state)
          }
          row.albumProblem = row.filed || row.receipt.photo.state === 'deleted' ? '' : NOT_IN_ALBUM[row.receipt.photo.state] ?? 'Try again.'
        }
        onAlbums(reply)
      } catch (error) {
        if (stopped) return
        if (error.message === 'access-denied' && canEdit()) return onAccessLost()
        if (error.message === 'not-found') {
          // Nothing is in it any more, also what went in before.
          for (const row of entries) if (row.album?.id === id) Object.assign(row, { album: undefined, filed: false, albumProblem: '', albumGone: true })
        } else for (const row of group.filter(row => !row.filed)) row.albumProblem = error.message === 'access-denied' ? NO_ALBUM_RIGHT : 'Try again.'
      }
      persist()
    }
  }

  async function putIn(id, add) {
    for (let left = 5; ; left--) {
      try { return await api('/api/albums/' + id + '/photos', { add, remove: [] }) } catch (error) {
        if (error.message !== 'slow-down' || !left || stopped || !(await waitTurn((error.retryAfter || 15) * 1000))) throw error
      }
    }
  }

  // Whether this person may still be here. If not, the page goes the way it always does then.
  async function askAccess() {
    try { await api('/api/session') } catch { return }
    await onAccessLost()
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
    const filed = known.filter(row => row.filed && !isDeleted(row))
    const inAlbum = new Set(filed.map(row => row.receipt.photo.id)).size // The same one may have been sent twice.
    const infos = known.map(row => describe(row.receipt.photo))
    const hidden = infos.filter(info => info?.state === 'hidden').length
    const deleted = infos.filter(info => info?.state === 'deleted').length
    const out = infos.filter((info, index) => info?.notPlaying && !known[index].already)
    if (filed.length) parts.push(count(inAlbum, 'Photo', ' photos') + ' added to ' + albumName(filed[0].album) + '.')
    else if (alone && !already.length) parts.push('Photo added.')
    if (already.length && filed.length !== known.length) {
      parts.push(alone ? 'This photo was already there.' : already.length === entries.length ? 'They were all there already.'
        : count(already.length, '1 was', ' were') + ' there already.')
    }
    if (known.some(row => row.albumGone)) parts.push('That album is no longer there.')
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
    const rows = entries.filter(row => row.phase === 'received' && !row.told && !missesAlbum(row))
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
    return entries.filter(row => row.phase === 'unknown' || row.phase === 'missing' || row.unasked)
  }

  function retry(row) {
    recentlyChosen = true
    Object.assign(row, { tries: 0, cutAt: undefined })
    lost = false
    hold({ sends: true })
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
    if (!entries.length) return adopt().catch(() => {})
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
      if (entries.filter(row => waitsForAlbum(row) && !row.albumProblem).length >= ALBUM_PART) await fileInAlbums()
    }
  }

  // Checking receipts can start while a picker is open. What was chosen then waits for it.
  async function afterRecovery() {
    if (recovering) await activeWork
    return !stopped && !busy
  }

  // Photos that are chosen again after the page was gone: the ones that are in stay as they are, and the others take the
  // place of the lines that lost their file. What can't be recognised for certain is sent, and the server can tell.
  async function withoutThoseThatAreIn(files, marks) {
    const sizes = new Set(entries.filter(row => row.mark).map(row => row.size))
    const arrived = new Map() // By size, so hardly any other photo has to be read.
    for (const row of entries) {
      if (row.phase !== 'received' || !row.mark) continue
      if (!arrived.has(row.size)) arrived.set(row.size, [])
      arrived.get(row.size).push(row)
    }
    const matches = new Map()
    for (const file of files) {
      if (!sizes.has(file.size)) continue
      const mark = await fingerprint(file)
      if (stopped) return []
      if (mark) marks.set(file, mark)
      const rows = arrived.get(file.size)
      if (!mark || !rows?.length) continue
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
          row.unasked = false
          if (receipt.received !== false && receipt.photo?.state !== 'deleted') {
            row.receipt = receipt
            continue
          }
          row.restored = true
          matches.delete(file)
          row.phase = 'missing' // The file that was just chosen takes its place.
          row.receipt = undefined
        } catch { asking.length = 0 } // It was in before, and nobody can say otherwise.
      }
    }))
    return files.filter(file => !matches.has(file))
  }

  // The others take the place of the lines that lost their file: by what's in it, or else its name and size, or its size,
  // for a phone may give it another name. Its name alone says little, so that comes last. What's in is never replaced.
  function place(files, into, marks) {
    const open = entries.filter(row => isGone(row) || (row.restored && !row.file && row.phase === 'failed'))
    const added = files.map(file => ({ id: crypto.randomUUID().replaceAll('-', ''), file, name: file.name, called: nameMark(file.name), size: file.size, mark: marks.get(file), phase: 'queued', ...(into && { album: into }) }))
    const differ = (a, b) => a.mark && b.mark && a.mark !== b.mark
    for (const isSame of [
      (a, b) => a.mark && a.mark === b.mark, (a, b) => a.called === b.called && a.size === b.size && !differ(a, b),
      (a, b) => a.size === b.size && !differ(a, b), (a, b) => a.called === b.called
    ]) {
      for (const row of added) {
        if (row.placed) continue
        const at = open.findIndex(other => isSame(row, other))
        if (at === -1) continue
        const [same] = open.splice(at, 1)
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
      if (!busy && entries.every(row => row.phase === 'received' && !row.albumProblem && !row.unasked)) entries = [] // The last ones went well.
      if (!busy) before = known()
      const marks = new Map()
      const rest = await withoutThoseThatAreIn(files, marks)
      if (stopped) return
      place(rest, into, marks)
      if (!rest.length) announced.textContent = progress().count + '.'
    } finally { looking -= files.length }
    paused = lost = false
    clearTimeout(goOnTimer)
    hold({ sends: true })
    persist()
    if (busy) render()
    else if (entries.some(isQueued)) void run(sendQueued)
    else {
      render()
      goOnLater()
    }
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
    pictures.forget(row.id)
    Object.assign(row, { file, name: file.name, called: nameMark(file.name), size: file.size, mark: undefined })
    void retry(row)
  })

  // This tab's list is the one to keep: when it sends, or else when no other tab has that.
  function hold({ sends = false } = {}) {
    if (keeps) return
    if (!globalThis.navigator?.locks) {
      keeps = true
      return
    }
    const mine = ++turn
    const lose = () => { if (mine === turn) keeps = false }
    navigator.locks.request('hafa-' + key, sends ? { steal: true } : { ifAvailable: true }, lock => {
      if (!lock || stopped || mine !== turn) return
      keeps = true
      persist()
      return new Promise(resolve => { letGo = resolve }).finally(lose)
    }).catch(lose) // Another tab sends now.
  }

  // What a closed tab left. With all of it in, whoever closed the page is done with it.
  async function adopt() {
    if (navigator.locks && (await navigator.locks.query()).held.some(({ name }) => name === 'hafa-' + key)) return // Another tab is at it.
    if (stopped || entries.length || busy || looking) return
    const rows = readRows(readKept())
    if (!rows.some(row => row.phase !== 'received')) return
    entries = rows
    hold()
    persist()
    render()
    void recover(unsettled())
  }

  render()
  if (entries.length) {
    hold()
    void recover(unsettled())
  } else void adopt().catch(() => {})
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
    // The sheet closed.
    close() {
      wrapper.remove()
      render()
    },
    stop() {
      stopped = true
      pictures.clear()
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
