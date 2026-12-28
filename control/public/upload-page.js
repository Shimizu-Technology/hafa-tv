import { icon } from './parts.js'
import { photoIcon } from './photo-icons.js'
import { photoImagePath } from './photo-changes.js'
import { canRead, droppedPhotos } from './dropped-photos.js'
import { chosenPictures } from './upload-pictures.js'

const CANT_TELL = 'Hafa TV couldn’t tell if this photo arrived. Look in Photos, or add it again.'
const reasons = {
  'body-too-large': 'This photo is too big to send. Try a smaller copy.',
  'unsupported-photo': 'Hafa TV can’t show this kind of file. Regular phone photos work. JPEG, HEIC, PNG and WebP photos work.',
  'damaged-photo': 'This photo couldn’t be opened. Try a different copy.',
  'photo-dimensions': 'This photo is too large to open. Try a smaller copy.',
  'prepared-photo-too-large': 'This photo is too large to save. Try a smaller copy.',
  'converter-unavailable': 'Photos can’t be prepared right now. Try again later.',
  'photos-unavailable': 'Photos can’t be prepared right now. Try again later.',
  'photo-storage-full': 'Hafa TV is full. Somebody has to make room first.',
  'uploads-busy': 'Other photos are being sent. Try again in a moment.',
  'slow-down': 'Wait a minute and try again.',
  'access-denied': 'You can’t add photos any more. Reload the page to check.',
  'upload-request-used': CANT_TELL,
  'server-error': 'Hafa TV had a problem. Try again.',
  video: 'That’s a video. Hafa TV shows photos only.'
}
const needsReplacement = new Set([
  'video', 'body-too-large', 'unsupported-photo', 'damaged-photo', 'photo-dimensions', 'prepared-photo-too-large'
])
const NOT_IN_ALBUM = { waiting: 'Somebody checks it first, so it isn’t in the album yet.', skipped: 'It was skipped.' } // The server leaves these out.
const NOTHING_TO_PLAY = 'the chosen albums have nothing to play right now.'
const TRY_AGAIN = 'Try again.'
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
const MOST_BYTES = 40 * 1024 * 1024 // Hafa TV takes no larger file.
const MOST_LANES = 2 // One is on its way while the one before is being prepared.
const PACE_FROM_MS = 8_000 // Before that nobody can say how long it takes.
const JUST_BACK_MS = 10_000
const OFFER_MS = 10_000 // As long as a line with a button stays.
const MOST_TRIES = 4 // For one photo that never gets through, though Hafa TV answers.
// A browser may only see a cut connection when Hafa TV refused a photo until the next minute. So it keeps trying past that.
const MIN_TRYING_MS = 120_000
const validPhases = new Set(['queued', 'unknown', 'missing', 'failed', 'received'])
const videoExtension = /\.(?:mov|mp4|m4v|webm|avi|mkv|3gp|3g2|mts|m2ts|wmv|flv|ogv)$/i
const receivedWords = {
  shown: 'Added', hidden: 'Hidden from the TV', waiting: 'Waiting to be checked', skipped: 'Skipped', deleted: 'This photo was added, then deleted.'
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

const newId = () => crypto.randomUUID().replaceAll('-', '')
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
      xhr.setRequestHeader('Hafa-Deleted', 'ask') // One that was deleted stays deleted, and the answer says so.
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

// Adding photos, as many as somebody likes. It goes on whatever tab they're on meanwhile. Its page shows a small picture of
// each one, with a sign for how far it is, and opens by itself when more than one was chosen. A strip above the tabs says
// how many are in, and opens the page again.
//   openList(content, opener)  opens the page over whatever is there, and closeList(content) closes it
//   isFree()                   whether nothing else is open over the page
//   say(text, action)          the toast at the end, for one photo
//   seeThem()                  the library, with what was just added
//   known()                    resolves to the ids that are there now, to tell which ones were sent twice
//   describe(photo)            what a sent photo is by now: { state, gone, notPlaying, showing }. `gone` is deleted for good
//   chooseAlbum(photos, opener)  "Add to album" for what was just sent
//   bringBack(photos, opener)  for the ones that were deleted before. It resolves once that's done, or 'nothing-to-do'
//   onHeard(photo)             Hafa TV said what became of a photo that was sent. That's newer than the list
export function uploadPanel({
  node, button, api, readDraft, saveDraft, key, refresh, openPhoto, canEdit, describe, chooseAlbum, onSendingChange, openList, closeList, isFree, seeThem, bringBack, say, known, albums, onHeard,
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
    return rows.length === 1 && rows[0].phase === 'received' && (!rows[0].album || rows[0].filed) ? []
      : rows.filter(row => row.phase !== 'received' || row.album || row.size !== undefined)
  }

  let entries = readRows(readDraft(key))
  let busy = false
  let paused = false
  let stopped = false
  const aborts = new Set()
  const waits = new Set()
  const turns = new Set() // The ones for sending.
  let activeSends = 0
  let lanes = MOST_LANES
  let lastProgress = null
  let slowTimer
  let activeWork
  let recovering = false
  let looking = 0 // Photos that were just chosen, and aren't in the list yet.
  let opening = 0 // Folders and files that were dropped, and are still being read.
  let choosing = Promise.resolve()
  let lost = false // Hafa TV can't be reached, or can't take photos right now. It goes on by itself.
  let over = false // What ended it would end every other photo too, such as no space. Nothing goes by itself after that.
  let leaving = false // Somebody wants to be done while photos are still to go.
  let goOnTimer
  let goOnTries = 0
  let troubles = 0
  let refusals = null // { from, count }: since when Hafa TV answers with an error when it's asked what arrived.
  let album = null // Where the photos that are being chosen go: { id, name }
  let pace = null // { from, bytes }: since when, and how much went since.
  let away = false // The page was put away while photos were going.
  let backAt = null // When somebody came back to that.
  let wake = null // Keeps the screen on.
  let asking = false
  const rowViews = new Map()
  const pictures = chosenPictures({ node, none: image => image.remove() })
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
    paused = over = false
    void resume()
  }, 'primary')
  // Everything that didn't go and can go without choosing a file. The ones that haven't had a turn go first, so one photo
  // that keeps failing never holds up the rest.
  const againButton = button('Try all again', () => {
    recentlyChosen = true
    leaving = false
    refusals = null
    for (const row of entries) Object.assign(row, { tries: 0, cutAt: undefined, spent: false })
    void goAgain(canGoAgain)
  }, 'primary')
  const chooseAgain = button('Choose the photos again', () => {
    album = null
    picker.click()
  }, 'primary')
  chooseAgain.dataset.singleTap = ''
  const seeButton = button('See them', () => {
    if (entries.some(row => row.phase !== 'received' || missesAlbum(row) || isOut(row))) closeList(wrapper) // Those are still to deal with.
    else finishList()
    seeThem()
  }, 'primary')
  const backButton = button('Bring them back', () => {
    const rows = entries.filter(isOut)
    if (rows.length) void bringThemBack(rows, backButton)
  })
  const sendAgainButton = button('Send them again', () => sendAgain(entries))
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
    lost = over = leaving = false
    clearTimeout(goOnTimer)
    persist()
    hold()
    render()
    closeList(wrapper)
  }
  const doneButton = button('Done', () => {
    if (!entries.some(wouldMiss)) return finishList()
    leaving = true
    render()
    keepButton.focus({ preventScroll: true })
  })
  const keepButton = button('Keep trying', () => {
    leaving = false
    render()
    waitAgain()
    doneButton.focus({ preventScroll: true })
  }, 'primary')
  const leaveButton = button('Stop', async () => {
    if (busy) await activeWork // Such as putting the others in their album.
    if (!stopped && leaving) finishList()
  }, 'danger')
  const listActions = node('div', '', 'actions')
  listActions.append(seeButton, againButton, continueButton, chooseAgain, backButton, sendAgainButton, albumButton, moreButton, doneButton, keepButton, leaveButton)
  const title = node('h2', 'Adding photos')
  title.id = 'dialog-title'
  title.tabIndex = -1
  const big = node('p', '', 'upload-count')
  const bigBar = node('span', '', 'upload-bar')
  bigBar.append(node('span'))
  const about = node('p', '', 'upload-about')
  about.id = 'upload-about'
  keepButton.setAttribute('aria-describedby', about.id)
  const results = node('ol', '', 'upload-results')
  results.setAttribute('aria-label', 'The photos you chose')
  const wrapper = node('div', '', 'stack upload-results-panel')
  wrapper.append(title, big, bigBar, about, listActions, results)

  const stripWords = node('span', '', 'sending-words')
  const stripBar = node('span', '', 'sending-bar')
  const stripIcon = node('span', '', 'sending-icon')
  const more = icon('up')
  const strip = button('', () => {
    showList(strip)
  }, 'sending')
  strip.dataset.control = 'sending'
  strip.append(stripIcon, stripWords, more, stripBar)
  strip.hidden = true
  const announced = node('p', '', 'sr-only')
  announced.setAttribute('role', 'status')
  document.body.append(strip, picker, retryPicker, announced)
  // With a reason in it, or large text, it's higher. Messages above it make room for all of it.
  const stripRoom = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (strip.offsetHeight) document.body.style.setProperty('--sending', 'calc(' + strip.offsetHeight + 'px + var(--s2))')
    else document.body.style.removeProperty('--sending')
  }) : null
  stripRoom?.observe(strip)

  function showList(opener) {
    openList(wrapper, opener)
    render()
  }

  function followVisibility() {
    if (document.visibilityState !== 'visible') {
      if (activeSends) away = true
      backAt = null
    } else if (away) {
      away = false
      backAt = performance.now()
      pace = null
      renderNow()
      setTimeout(() => { if (!stopped) renderNow() }, JUST_BACK_MS)
    }
    void keepAwake()
  }
  document.addEventListener('visibilitychange', followVisibility)

  // The phone would go to sleep in the middle otherwise.
  async function keepAwake() {
    const wanted = () => !stopped && activeSends > 0 && document.visibilityState === 'visible'
    if (!wanted()) {
      const held = wake
      wake = null
      return void held?.release().catch(() => {})
    }
    const lock = globalThis.navigator?.wakeLock
    if (!lock || wake || asking) return
    asking = true
    try {
      const held = wake = await lock.request('screen')
      held.addEventListener('release', () => { if (wake === held) wake = null })
    } catch { /* The battery is low, or the browser won't. */ } finally { asking = false }
    if (!wanted()) void keepAwake()
  }

  function sendingSlow() {
    return activeSends > 0 && lastProgress !== null && performance.now() - lastProgress < slowNoticeWindow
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
    const wasActive = activeSends > 0
    activeSends = Math.max(0, activeSends - 1)
    if (activeSends) return
    lastProgress = null
    clearTimeout(slowTimer)
    slowTimer = undefined
    if (wasActive && !stopped) onSendingChange?.()
    setTimeout(() => void keepAwake(), 1_000) // Unless the next one goes at once.
  }

  function persist() {
    // Browser storage holds no names and no pictures, only what's needed to go on: receipt IDs, how far each one is,
    // and a mark to know the same photo by when it's chosen again.
    const text = needsAlbum => entries.length ? JSON.stringify(entries.map(row => {
      const { id, phase, error, receipt, already, album, size, called, mark, deletedBefore } = row
      return {
        id, phase, error, album: album && (row.filed || needsAlbum(row)) ? album.id : undefined, filed: row.filed || undefined, size, called, mark, already: already || undefined, deletedBefore,
        receipt: receipt?.photo ? { photo: { id: receipt.photo.id, state: receipt.photo.state } } : receipt
      }
    })) : null
    saveDraft(key, text(row => row.album && !row.filed))
    if (!keeps) return
    try {
      // Somebody was told about the ones that can't go into their album. Another tab needn't start on them again.
      const later = text(row => row.album && !row.filed && !isOut(row) && (!row.albumProblem || row.albumProblem === TRY_AGAIN))
      if (later) localStorage.setItem(keptKey, later)
      else localStorage.removeItem(keptKey)
    } catch { /* Then it's only kept with the tab. */ }
  }

  // Its file is no longer there, so somebody has to choose the photo again.
  const isGone = row => !row.file && (['queued', 'missing', 'unknown'].includes(row.phase) || (row.phase === 'failed' && !needsReplacement.has(row.error)))

  // What it is now, not what it was when it came in.
  const isDeleted = row => Boolean(row.receipt?.photo) && describe(row.receipt.photo)?.state === 'deleted'

  // It was deleted from Hafa TV before, and nobody has brought it back.
  const isOut = row => row.phase === 'received' && Boolean(row.deletedBefore) && isDeleted(row)

  // Not even in Recently deleted any more.
  const isForGood = row => isOut(row) && Boolean(describe(row.receipt.photo)?.gone)

  const missesAlbum = row => Boolean(row.albumProblem) && !isDeleted(row)

  const needsHelp = row => ['unknown', 'missing', 'failed'].includes(row.phase) || (row.phase === 'queued' && (!row.file || (paused && !busy))) || missesAlbum(row)

  const isQueued = row => row.phase === 'queued' && Boolean(row.file)

  const canGoAgain = row => ['unknown', 'missing', 'failed'].includes(row.phase) && Boolean(row.file) && !needsReplacement.has(row.error)

  // How far it all is. It says so until somebody is done with the list, so nobody has to guess what arrived.
  function progress() {
    const total = entries.length
    const out = entries.filter(isOut).length
    const since = entries.filter(row => row.phase === 'received' && !row.unasked && isDeleted(row) && !isOut(row)).length // It came in, and somebody deleted it.
    const arrived = entries.filter(row => row.phase === 'received').length - out - since
    const failed = entries.filter(row => !isGone(row) && row.phase !== 'received' && needsHelp(row) && !isQueued(row) && !wasCut(row)).length
    const notFiled = entries.filter(missesAlbum).length
    const gone = entries.filter(isGone).length
    const sending = !recovering && entries.some(row => row.phase === 'sending' || (isQueued(row) && !paused))
    const stoppedNow = !sending && entries.some(isQueued)
    const forGood = entries.filter(isForGood).length
    const all = total === 1 ? 'Your photo is in' : total === 2 ? 'Both photos are in' : 'All ' + photosWord(total) + ' are in'
    const videos = entries.filter(row => row.error === 'video').length
    const unasked = entries.some(row => row.unasked)
    const toCheck = arrived === total && !gone && entries.some(row => row.receipt?.message === 'Sent to be checked')
    const count = toCheck && total > 1 ? photosWord(total) + ' sent. Somebody checks them before they show on the TV' : arrived === total ? all : arrived.toLocaleString('en') + ' of ' + total.toLocaleString('en') + (total === 1 ? ' is in' : ' are in')
    const failedWords = failed === videos ? (videos === 1 ? '1 video' : videos + ' videos') : photosWord(failed)
    return { total, arrived, out, since, forGood, failed, failedWords, unasked, toCheck, notFiled, gone, sending, stoppedNow, count, finished: total > 0 && !sending && !busy && !looking }
  }

  function renderStrip() {
    const now = progress()
    const { total, arrived, out, since, failed, failedWords, unasked, notFiled, gone, sending, stoppedNow, count } = now
    const active = entries.filter(row => row.phase === 'sending')
    const allWell = total > 0 && arrived === total && !notFiled && !unasked
    // One photo that went well has the toast, and needs nothing more.
    strip.hidden = !looking && (!total || (total === 1 && (allWell || out + since > 0)) || (busy && !recovering && !sending && total === 1))
    if (strip.hidden) return
    const tone = looking || sending || (busy && !recovering) ? 'sending' : arrived + out + since === total && !notFiled ? 'done' : 'problem'
    if (strip.dataset.tone !== tone) {
      strip.dataset.tone = tone
      stripIcon.replaceChildren(tone === 'sending' ? photoIcon('send') : icon(tone === 'done' ? 'check' : 'alert'))
    }
    const text = looking ? 'Adding ' + photosWord(looking) + '…'
      : unasked && !sending ? 'Checking what arrived…'
      : sending && active.length && active.every(row => row.waiting) ? 'Waiting to send · ' + count
        : sending && isJustBack() ? 'Continuing · ' + count
        : (lost || entries.some(wasCut)) && !sending ? 'Trying again soon · ' + count
          : stoppedNow ? 'Stopped · ' + count
            : count + (gone && !sending ? ' · Choose them again'
              : failed ? ' · ' + (failedWords.includes('video') ? failedWords : failed.toLocaleString('en')) + ' couldn’t be sent'
                : notFiled ? ' · ' + notFiled.toLocaleString('en') + ' not in the album'
                  : out && !sending ? ' · ' + out.toLocaleString('en') + ' deleted before'
                  : since && !sending ? ' · ' + since.toLocaleString('en') + ' deleted since'
                    : !sending && entries.some(row => row.albumGone) ? ' · That album is no longer there' : '')
    if (stripWords.textContent !== text) {
      stripWords.textContent = text
      strip.setAttribute('aria-label', text + '. Show the photos')
    }
    const part = active.reduce((sum, row) => sum + (row.total ? Math.min(1, (row.loaded ?? 0) / row.total) : 0), 0)
    const length = 'scaleX(' + (total ? (arrived + out + since + failed + part * .95) / total : 0).toFixed(3) + ')'
    stripBar.hidden = !sending || !total
    stripBar.style.transform = length
    bigBar.hidden = stripBar.hidden
    bigBar.firstChild.style.transform = length
  }

  const isJustBack = () => backAt !== null && performance.now() - backAt < JUST_BACK_MS

  // How long it still takes, once a few have gone.
  function timeLeft() {
    if (!pace || !pace.bytes || pace.count < 3) return ''
    const spent = performance.now() - pace.from
    if (spent < PACE_FROM_MS) return ''
    const left = entries.reduce((sum, row) => sum + (row.phase === 'sending' || isQueued(row) ? row.size || 0 : 0), 0)
    const minutes = left / pace.bytes * spent / 60_000
    return minutes < 1 ? 'Less than a minute left.' : 'About ' + (minutes < 1.5 ? '1 minute' : Math.round(minutes) + ' minutes') + ' left.'
  }

  // The strip and the words on the page, without the photos.
  function renderNow() {
    renderStrip()
    if (wrapper.isConnected) renderHead()
  }

  function renderHead() {
    const now = progress()
    const { total, arrived, out, since, forGood, failed, failedWords, unasked, toCheck, notFiled, gone, sending, count, finished } = now
    const large = sending && !looking ? count : ''
    if (big.textContent !== large) big.textContent = large
    const words = looking ? 'Adding ' + photosWord(looking) + '…' : unasked && !sending ? 'Checking what arrived…' : sending ? 'Adding ' + photosWord(total) : count + '.'
    if (title.textContent !== words) title.textContent = words
    const lines = []
    if (sending) {
      if (isJustBack()) lines.push('Continuing where it stopped.')
      lines.push(timeLeft(), 'Keep Hafa TV open until ' + (total === 1 ? 'it’s in.' : 'they’re all in.'))
    }
    else if (lost) lines.push('Hafa TV can’t take photos right now. It will keep trying by itself.')
    if (!sending && gone) {
      lines.push('Choose the same photos again, and we’ll skip the ones that are there.')
      if (gone < total - arrived - out - since) lines.push(photosWord(gone) + ' to choose again.')
    }
    const soon = entries.filter(wasCut).length
    if (soon && !sending && !lost) lines.push((soon === 1 ? '1 photo isn’t' : photosWord(soon) + ' aren’t') + ' in yet. We’ll try again soon.')
    if (failed && !lost) lines.push(failedWords + ' couldn’t be sent.')
    if (finished && notFiled) lines.push((notFiled === 1 ? '1 photo isn’t' : photosWord(notFiled) + ' aren’t') + ' in the album.')
    if (finished && !canEdit() && entries.some(row => row.albumProblem === NO_ALBUM_RIGHT)) lines.push('You can’t change albums any more. Ask somebody who can to put them in.')
    if (finished && !toCheck) lines.push(...endWords(entries.filter(row => row.phase === 'received' && !missesAlbum(row) && !row.unasked && !isOut(row))))
    const kept = out - forGood
    if (kept && !sending) {
      lines.push((kept === 1 ? '1 photo was deleted before, so it isn’t' : photosWord(kept) + ' were deleted before, so they aren’t') + ' on Hafa TV.')
    }
    const here = entries.filter(row => isForGood(row) && row.picture).length
    if (forGood && !sending) {
      lines.push((forGood === 1 ? '1 photo was' : photosWord(forGood) + ' were') + ' deleted for good.')
      if (here < forGood) lines.push('To have ' + (forGood === 1 ? 'it' : 'them') + ' back, choose ' + (forGood === 1 ? 'it' : 'them') + ' again.')
    }
    if (looking || !entries.some(wouldMiss)) leaving = false
    if (leaving) {
      const tries = lost || soon > 0
      const left = entries.filter(row => row.phase !== 'received' && !neverGoes(row)).length
      lines.splice(0, lines.length, (left === 1 ? '1 photo isn’t' : photosWord(left) + ' aren’t') + (tries ? ' in yet. If you stop now, ' : ' in. If you’re done now, ') +
        (left === 1 ? 'it' : 'they') + ' won’t be added.')
      keepButton.textContent = tries ? 'Keep trying' : 'Not yet'
      leaveButton.textContent = tries ? 'Stop' : left === 1 ? 'Leave it out' : 'Leave them out'
    }
    const text = lines.filter(Boolean).join(' ')
    if (about.textContent !== text) about.textContent = text
    const idle = !busy && !looking
    const again = entries.filter(canGoAgain).length
    againButton.hidden = !idle || !again || again + entries.filter(isQueued).length < 2
    continueButton.hidden = !idle || !entries.some(isQueued) || !againButton.hidden // That one goes on with the rest too.
    chooseAgain.hidden = !idle || !gone || !againButton.hidden || !continueButton.hidden
    const ended = finished && !entries.some(isQueued) && !gone
    const toSee = new Set(shownRows().map(row => row.receipt.photo.id)).size + entries.filter(row => row.receipt?.message?.startsWith('Received.')).length
    seeButton.hidden = !ended || !toSee
    const seeWords = toSee === 1 ? 'See it' : 'See them'
    if (seeButton.textContent !== seeWords) seeButton.textContent = seeWords
    againButton.classList.toggle('primary', seeButton.hidden) // One main button at a time.
    albumButton.hidden = !ended || !canEdit() || !shownRows().length || entries.some(row => row.album)
    moreButton.hidden = !ended
    backButton.hidden = !ended || !kept || !canEdit()
    sendAgainButton.hidden = !ended || !here
    const againWords = here === 1 ? 'Send it again' : 'Send them again'
    if (sendAgainButton.textContent !== againWords) sendAgainButton.textContent = againWords
    const backWords = kept === 1 ? 'Bring it back' : 'Bring them back'
    if (backButton.textContent !== backWords) backButton.textContent = backWords
    doneButton.hidden = !idle || !total
    if (leaving) for (const control of listActions.children) control.hidden = true
    keepButton.hidden = leaveButton.hidden = !leaving
    listActions.hidden = [...listActions.children].every(control => control.hidden)
  }

  const shownRows = () => entries.filter(row => row.phase === 'received' && row.receipt?.photo && describe(row.receipt.photo)?.state === 'shown')

  function sendingStatus(row) {
    if (row.checking) return 'Checking what arrived…'
    if (row.waiting) return 'Waiting to send…'
    if (row.total && row.loaded < row.total) return 'Sending ' + Math.floor(100 * row.loaded / row.total) + '%'
    return 'Preparing…'
  }

  function updateProgress(row) {
    renderStrip()
    const view = rowViews.get(row.id)
    if (view) view.line.textContent = sendingStatus(row)
  }

  function forgetView(id) {
    const view = rowViews.get(id)
    if (!view) return
    rowViews.delete(id)
    view.item.remove()
  }

  // Only while somebody looks at the page, and only the photos that read differently now: there may be hundreds.
  function render() {
    renderStrip()
    if (!wrapper.isConnected) {
      for (const id of [...rowViews.keys()]) forgetView(id)
      pictures.clear()
      return
    }
    renderHead()
    const lines = [...entries.entries()].filter(([, row]) => !isGone(row))
    // The ones with a problem come first.
    lines.sort(([, a], [, b]) => Number(hasProblem(b)) - Number(hasProblem(a)))
    const there = new Set(lines.map(([, row]) => row.id))
    for (const id of [...rowViews.keys()]) if (!there.has(id)) {
      forgetView(id)
      pictures.forget(id)
    }
    for (const [place, [index, row]] of lines.entries()) {
      const photoInfo = row.phase === 'received' && row.receipt?.photo ? describe(row.receipt.photo) : null
      if (photoInfo) row.receipt.photo.state = photoInfo.state
      row.described = JSON.stringify(photoInfo)
      const reads = JSON.stringify([index, row.phase, row.error, row.checking, row.waiting, row.already, isFiled(row), row.albumProblem, row.albumGone, row.unasked,
        row.album && albumName(row.album), row.receipt, row.described, Boolean(row.file), canEdit(), busy, paused])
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

  // The one that waits to be checked says all of it already.
  const albumWords = (row, start) => (row.albumProblem === NOT_IN_ALBUM.waiting ? (row.already ? 'Already there. ' : '') : start) + row.albumProblem

  // A photo is a small picture with a sign on it. One with a problem has a line of its own, with what to do about it.
  function drawRow(row, index, photoInfo, active) {
    const title = 'Photo ' + (index + 1)
    const item = node('li', '', 'upload-result')
    const line = node('p')
    const photo = row.receipt?.photo
    const out = isOut(row)
    const state = row.phase === 'received' && photo?.state === 'deleted' && !row.unasked ? 'out' : row.phase === 'received' && !row.albumProblem && !row.unasked ? 'done' : row.phase === 'sending' ? 'sending' : hasProblem(row) ? 'problem' : 'ready'
    item.dataset.state = state
    const picture = node('span', '', 'upload-picture')
    const chosenFile = row.file ?? row.picture // It's still there while the page is, for its small picture.
    const drawn = chosenFile && row.error !== 'video' ? pictures.of(row.id, chosenFile) : null
    if (drawn) picture.append(drawn)
    else if (photo && canEdit()) {
      const image = node('img')
      image.alt = ''
      image.loading = 'lazy'
      image.src = photoImagePath(photo, 'thumb')
      picture.append(image)
    }
    const sign = node('span', '', 'upload-sign')
    sign.append(state === 'sending' ? photoIcon('send') : state === 'out' ? photoIcon('delete') : icon({ done: 'check', problem: 'alert', ready: 'clock' }[state]))
    picture.append(sign)
    item.append(picture)
    const receivedMessage = row.unasked ? 'Checking what arrived…' : row.receipt?.message && row.albumProblem ? albumWords(row, 'It’s in, but not in the album. ') : row.receipt?.message ?? (row.receipt?.photo
      ? (out ? (photoInfo?.gone ? 'Deleted for good' : 'Deleted before')
        : row.receipt.photo.state === 'deleted' ? receivedWords.deleted
        : photoInfo?.notPlaying
          ? (photoInfo.showing ? 'Added. Not playing, because the TV is showing ' + photoInfo.showing + '.' : 'Added, but ' + NOTHING_TO_PLAY)
          : row.albumProblem ? albumWords(row, row.already ? 'Already there, but not in the album yet. ' : 'Added, but not to the album yet. ')
            : photo.state === 'shown' && row.already && !isFiled(row) ? 'Already there'
              : photo.state === 'shown' && isFiled(row) ? 'Added to ' + albumName(row.album)
                : (row.already ? 'Already there. ' : '') + receivedWords[photo.state])
      : 'Received') + (row.albumGone && photo?.state !== 'deleted' ? '. That album is no longer there.' : '')
    const message = {
      queued: reasons[row.error] ?? (paused && !busy ? 'Not sent yet' : 'Next in line'),
      sending: sendingStatus(row),
      unknown: CANT_TELL,
      missing: 'This photo didn’t arrive. Try again.',
      failed: reasons[row.error] ?? 'Hafa TV had a problem. Try again.',
      received: receivedMessage
    }[row.phase]
    item.append(node('strong', title))
    line.textContent = message
    item.append(line)
    function action(label, handle, { singleTap = false } = {}) {
      const control = button(label, event => handle(event.currentTarget))
      control.dataset.uploadRow = row.id + label
      control.dataset.control = 'upload:' + label + ':' + row.id
      if (singleTap) control.dataset.singleTap = ''
      control.setAttribute('aria-label', label + ' · ' + title)
      item.append(control)
      if (control.dataset.uploadRow === active) queueMicrotask(() => control.focus({ preventScroll: true }))
      return control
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
      const view = action('View photo', () => openPhoto(row.receipt.photo))
      if (state === 'done') view.classList.add('upload-view') // It lies over the whole picture.
    }
    return { item, line }
  }

  function waitTurn(ms, sends = false) {
    return new Promise(resolve => {
      function end(value) {
        clearTimeout(timer)
        waits.delete(stop)
        turns.delete(stop)
        resolve(value)
      }
      const stop = () => end(false)
      const timer = setTimeout(() => end(true), ms)
      waits.add(stop)
      if (sends) turns.add(stop)
    })
  }

  function countTry(row) {
    row.tries = (row.tries ?? 0) + 1
    row.spent = row.tries >= MOST_TRIES && !(performance.now() - row.cutAt < MIN_TRYING_MS)
  }

  async function send(row, lane = 0) {
    if (isVideo(row.file)) {
      row.phase = 'failed'
      row.error = 'video'
      persist()
      render()
      return true
    }
    if (row.file.size > MOST_BYTES) {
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
    // It never had its turn, so it stays in line.
    function endTurn() {
      row.phase = 'queued'
      persist()
      render()
      return false
    }
    let askedAccess = false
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
      if (!activeSends++) {
        lastProgress = null
        clearTimeout(slowTimer)
        slowTimer = undefined
        void keepAwake()
      }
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
      aborts.add(call.abort)
      const { status, data, unanswered, retryAfter } = await call.result
      aborts.delete(call.abort)
      clearSendingState()
      if (stopped) return false
      if (status >= 200 && status < 300 && (data.message || data.photo)) {
        row.phase = 'received'
        row.receipt = data
        if (data.photo) onHeard(data.photo)
        row.already = data.photo?.state !== 'deleted' && (before.has(data.photo?.id) || entries.some(other => other !== row && data.photo && other.receipt?.photo?.id === data.photo.id))
        goOnTries = troubles = 0
        row.file = null
        // The same photo from before a reload, which couldn't be told by its file.
        if (data.photo) entries = entries.filter(other => other === row || !other.restored || other.receipt?.photo?.id !== data.photo.id)
        row.picture = file
        row.deletedBefore = data.photo?.state === 'deleted' || undefined
        backAt = null
        if (pace) {
          pace.bytes += row.size || 0
          pace.count++
        }
        void refresh()
        persist()
        render()
        return true
      }
      if (lane > 0 && data.error === 'uploads-busy') {
        lanes = 1 // It takes one at a time from here. The other one goes on.
        row.phase = 'queued'
        render()
        return true
      }
      if (retryableBusy.has(data.error)) {
        if (over) return endTurn() // Nothing can go, so there's nothing to wait for.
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
        await waitTurn(delayMs, true)
        busyWaited += delayMs
        row.waiting = false
        if (stopped) return false
        if (over) return endTurn() // The other one found out meanwhile.
        continue
      }
      if (data.error === 'upload-request-used') {
        row.file = null
        await check(row)
        return row.phase !== 'unknown'
      }
      if (unanswered) {
        countTry(row)
        await check(row)
        return !stopped && row.phase !== 'unknown'
      }
      if (data.error === 'access-denied') {
        await askAccess()
        if (stopped) return false
        // Still here: the browser had only stopped sending the sign-in for a moment, and this phone is in again.
        if (!askedAccess) {
          askedAccess = true
          continue
        }
      }
      if (reasons[data.error]) {
        row.phase = 'failed'
        row.error = data.error
      } else if (status === 0) {
        row.phase = 'unknown'
        row.cutAt ??= performance.now()
        countTry(row)
        if (!(await canRead(row.file))) row.file = null
        if (stopped) return false
      } else {
        row.phase = 'failed'
        row.error = 'server-error'
      }
      if (passing.has(row.error)) {
        countTry(row)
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
      refusals = null
      row.unasked = false
      if (result.received === false) {
        row.phase = 'missing'
        row.receipt = undefined
        return 'missing'
      }
      row.phase = 'received'
      row.receipt = result
      if (result.photo) onHeard(result.photo)
      if (was !== 'received') {
        row.already = false
        row.deletedBefore = result.photo?.state === 'deleted' || undefined
        row.picture = row.file
      }
      row.file = null
      void refresh()
      return 'received'
    } catch (error) {
      if (error.message === 'access-denied') await onAccessLost()
      if (stopped) return 'error'
      row.phase = was === 'received' || (keepMissing && was === 'missing') ? was : 'unknown'
      if (error.status !== undefined) noteRefusal()
      return 'error'
    } finally {
      row.checking = false
      if (!stopped) {
        persist()
        render()
      }
    }
  }

  // Without a connection it goes on asking. When Hafa TV answers and can't say it, that ends after a while, as for one that
  // can't be sent. Somebody can try again, and one without its file has to be chosen again: then Hafa TV can tell.
  function noteRefusal() {
    refusals ??= { from: performance.now(), count: 0 }
    refusals.count++
    if (refusals.count < MOST_TRIES || performance.now() - refusals.from < MIN_TRYING_MS) return
    for (const row of entries) {
      if (row.unasked) Object.assign(row, { unasked: false, phase: 'unknown', receipt: undefined })
      if (['unknown', 'missing'].includes(row.phase) || wasCut(row)) row.spent = true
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
    paused = lost = over = false
    clearTimeout(goOnTimer)
    hold({ sends: true })
    return run(async () => {
      await sendQueued()
      for (const row of entries.filter(which)) if (stopped || paused || !(await attempt(row))) break
    })
  }

  // It goes again by itself.
  const wasCut = row => !over && (['unknown', 'missing'].includes(row.phase) || (row.phase === 'failed' && passing.has(row.error))) &&
    Boolean(row.file) && !row.spent

  // It's still to go, by itself or once somebody says so.
  const stillGoes = row => isQueued(row) || wasCut(row)

  // Such as a video, also one that hasn't had its turn. Waiting doesn't bring it in, so being done loses nothing.
  const neverGoes = row => needsReplacement.has(row.error) || (Boolean(row.file) && (isVideo(row.file) || row.file.size > MOST_BYTES))
  const wouldMiss = row => stillGoes(row) && !neverGoes(row)

  function goOn() {
    clearTimeout(goOnTimer)
    if (stopped || busy || leaving || document.visibilityState !== 'visible') return
    if (!over && entries.some(stillGoes)) return goAgain(wasCut)
    return recover(unsettled())
  }

  function goOnLater() {
    clearTimeout(goOnTimer)
    if (stopped || busy || !(lost || entries.some(row => wasCut(row) || row.unasked))) return
    // Nothing is left that goes by itself, so nobody should wait for it. Each has its own Try again.
    if ((over || !entries.some(stillGoes)) && !unsettled().some(row => !row.file && !row.spent)) {
      lost = false
      return render()
    }
    goOnTimer = setTimeout(() => void goOn(), goOnDelays[Math.min(goOnTries++, goOnDelays.length - 1)])
  }

  // The question at Done held it up.
  function waitAgain() {
    goOnTries = Math.max(0, goOnTries - 1)
    goOnLater()
  }

  const albumName = ({ id, name }) => name ?? albums().find(other => other.id === id)?.name ?? 'the album'

  // After a reload the list says whether it's still in there.
  const isFiled = row => Boolean(row.filed) && !(row.restored && describe(row.receipt?.photo ?? {})?.albums?.includes(row.album.id) === false)

  const waitsForAlbum = row => row.phase === 'received' && !row.unasked && Boolean(row.album) && !row.filed && !isDeleted(row)

  // Photos that were sent straight into an album. Only what Hafa TV says went in counts as in it.
  async function fileInAlbums() {
    const rows = entries.filter(waitsForAlbum)
    for (const id of new Set(rows.map(row => row.album.id))) {
      if (stopped) return
      const all = rows.filter(row => row.album.id === id)
      const group = canEdit() ? all.filter(row => row.receipt?.photo) : []
      for (const row of all) if (!group.includes(row)) row.albumProblem = NO_ALBUM_RIGHT
      if (!group.length) {
        persist()
        continue
      }
      try {
        const reply = await putIn(id, group.map(row => row.receipt.photo.id))
        if (stopped) return
        for (const row of group) {
          row.filed = !reply.ignored || reply.changed.includes(row.receipt.photo.id)
          if (!row.filed && ['shown', 'hidden'].includes(row.receipt.photo.state)) {
            // It was in the album already, or somebody took it away meanwhile.
            const now = await api('/api/photos/receipt/' + row.id)
            if (stopped) return
            if (now.photo) {
              row.receipt = now
              onHeard(now.photo)
            }
            row.filed = ['shown', 'hidden'].includes(now.photo?.state)
          }
          row.albumProblem = row.filed || row.receipt.photo.state === 'deleted' ? '' : NOT_IN_ALBUM[row.receipt.photo.state] ?? TRY_AGAIN
        }
        onAlbums(reply)
      } catch (error) {
        if (stopped) return
        if (error.message === 'access-denied' && canEdit()) return onAccessLost()
        if (error.message === 'not-found') {
          // Nothing is in it any more, also what went in before.
          for (const row of entries) if (row.album?.id === id) Object.assign(row, { album: undefined, filed: false, albumProblem: '', albumGone: true })
        } else for (const row of group.filter(row => !row.filed)) row.albumProblem = error.message === 'access-denied' ? NO_ALBUM_RIGHT : TRY_AGAIN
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
    const filed = known.filter(row => isFiled(row) && !isDeleted(row))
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
        (out[0].showing ? 'the TV is showing ' + out[0].showing + '.' : NOTHING_TO_PLAY))
    }
    return parts
  }

  // Says once how it ended. For one photo that's all. For more, the line above the tabs stays until somebody is done with it.
  function tellEnd() {
    if (looking || lost || (!paused && entries.some(isQueued))) return
    const rows = entries.filter(row => row.phase === 'received' && !row.told && !missesAlbum(row))
    for (const row of rows) row.told = true
    if (!rows.length || !recentlyChosen) return
    if (entries.length === 1 && isOut(rows[0])) {
      const { photo } = rows[0].receipt
      offer = { row: rows[0], at: performance.now() }
      return say('This photo was deleted before, so it isn’t on Hafa TV.', { label: 'Bring it back', onClick: opener => void bringThemBack([rows[0]], opener) })
    }
    if (entries.length > 1) {
      announced.textContent = progress().count + '. ' + endWords(rows.filter(row => !isOut(row))).join(' ')
      return
    }
    const { photo } = rows[0].receipt
    say(endWords(rows, true).join(' '), canEdit() && photo?.state === 'shown' && !rows[0].filed
      ? { label: 'Add to album', onClick: opener => chooseAlbum([photo], opener) } : null, 'good')
  }

  const sayItsBack = row => say('This photo was brought back.' + (describe(row.receipt.photo)?.state === 'hidden' ? ' It’s hidden from the TV.' : ''), null, 'good')

  async function bringThemBack(rows, opener) {
    offer = null
    const outcome = await bringBack(rows.map(row => row.receipt.photo), opener)
    if (stopped) return
    render()
    const [row] = rows
    if (entries.length > 1 || !entries.includes(row)) return // The page says it.
    if (!isOut(row)) return outcome === 'nothing-to-do' ? sayItsBack(row) : undefined // Somebody else was first.
    if (!isForGood(row)) return
    say('This photo was deleted for good.' + (row.picture ? '' : ' To have it back, choose it again.'),
      row.picture ? { label: 'Send it again', onClick: () => sendAgain([row]) } : null)
  }

  // As new photos: Hafa TV has forgotten them. Without the file somebody has to choose it again.
  function sendAgain(rows) {
    if (stopped) return
    const again = rows.filter(row => entries.includes(row) && isForGood(row) && row.picture)
    if (!again.length) return
    for (const row of again) {
      pictures.forget(row.id)
      Object.assign(row, {
        id: newId(), file: row.picture, picture: undefined, phase: 'queued', error: undefined, receipt: undefined, deletedBefore: undefined, already: false,
        filed: false, albumProblem: '', told: false, restored: false, tries: 0, cutAt: undefined, spent: false
      })
    }
    recentlyChosen = true
    paused = lost = over = false
    clearTimeout(goOnTimer)
    hold({ sends: true })
    persist()
    if (busy) render()
    else void run(sendQueued)
  }
  let offer = null // The one photo whose "Bring it back" is in the line at the bottom: { row, at }
  let recentlyChosen = false // After a reload nobody waits to hear how an earlier sending ended.

  // A photo can still be saved after a check said it hadn't arrived, so those are asked about again.
  function unsettled() {
    return entries.filter(row => row.phase === 'unknown' || row.phase === 'missing' || row.unasked)
  }

  function retry(row) {
    recentlyChosen = true
    Object.assign(row, { tries: 0, cutAt: undefined, spent: false })
    lost = over = leaving = false
    refusals = null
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
    if (endsHere.has(row.error)) {
      over = true
      for (const stopWaiting of [...turns]) stopWaiting()
    }
    lost = !over && (row.phase === 'unknown' || passing.has(row.error) || retryableBusy.has(row.error))
    if (over || document.visibilityState === 'visible') paused = true
  }

  function resume() {
    if (document.visibilityState !== 'visible') return
    if (!entries.length) return adopt().catch(() => {})
    if (!busy && (lost || entries.some(wasCut))) return goOn()
    if (entries.some(isQueued)) return paused ? undefined : run(sendQueued)
    return recover(unsettled())
  }

  // Two at a time, so one is on its way while the one before is prepared.
  async function sendQueued() {
    const next = () => entries.find(isQueued)
    let halted = false
    let filing = false
    async function go(lane) {
      for (let row = next(); row && !halted && !stopped && lane < lanes; row = next()) { // More may be added meanwhile.
        if (!(await send(row, lane))) {
          if (!halted || endsHere.has(row.error)) stopFor(row) // That counts, whatever stopped the other one.
          halted = true
        } else if (!filing && entries.filter(row => waitsForAlbum(row) && !row.albumProblem).length >= ALBUM_PART) {
          filing = true // The other one goes on sending meanwhile.
          await fileInAlbums()
          filing = false
        }
      }
    }
    lanes = MOST_LANES
    pace = { from: performance.now(), bytes: 0, count: 0 }
    while (!halted && !stopped && next()) await Promise.all(Array.from({ length: MOST_LANES }, (_, lane) => go(lane)))
    pace = null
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
          if (receipt.photo) onHeard(receipt.photo)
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
    const added = files.map(file => ({ id: newId(), file, name: file.name, called: nameMark(file.name), size: file.size, mark: marks.get(file), phase: 'queued', ...(into && { album: into }) }))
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
      const isDone = row => row.phase === 'received' && !row.albumProblem && !row.unasked && (!isOut(row) || entries.length === 1) // One alone had its offer in the line at the bottom.
      if (!busy && entries.every(isDone)) {
        entries = [] // The last ones went well.
        pictures.clear()
      }
      if (!busy) before = await known()
      const marks = new Map()
      const rest = await withoutThoseThatAreIn(files, marks)
      if (stopped) return
      place(rest, into, marks)
      if (!rest.length) announced.textContent = progress().count + '.'
    } finally { looking -= files.length }
    paused = lost = over = leaving = false
    refusals = null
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
    chosen(files)
  })

  function chosen(files, into = album) {
    if (!files.length || stopped) return
    retryRow = undefined
    recentlyChosen = true
    looking += files.length
    announced.textContent = 'Adding ' + photosWord(files.length) + '.'
    onChosen(into)
    if ((files.length > 1 || entries.length) && !wrapper.isConnected && isFree()) showList(strip)
    else render()
    choosing = choosing.then(() => take(files, into))
  }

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
    if (!rows.some(row => row.phase !== 'received' || (row.album && !row.filed))) return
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
    // Only this page has the photos themselves. Without them they'd have to be chosen again.
    wouldLose: () => (busy || looking > 0 || opening > 0 || entries.some(row => row.phase !== 'received' && row.file)) &&
      'Some photos aren’t in yet. You’d have to choose them again.',
    // A newer list is here. Only what reads differently now is made again.
    sync() {
      if (offer && !isOut(offer.row)) {
        if (entries.includes(offer.row) && performance.now() - offer.at < OFFER_MS) sayItsBack(offer.row) // Somebody else did it.
        offer = null
      }
      if (entries.some(row => row.phase === 'received' && row.receipt?.photo && row.described !== JSON.stringify(describe(row.receipt.photo)))) render()
      // Brought back: now it can go into the album it was meant for.
      if (!busy && entries.some(row => waitsForAlbum(row) && !row.albumProblem)) void run(fileInAlbums)
    },
    // Straight to the phone's photos. It has to happen within the tap. With an album ({ id, name }) they go into it.
    choose(into = null) {
      album = into
      picker.click()
    },
    async drop(data) {
      opening++
      const { files, unopened } = await droppedPhotos(data).finally(() => { opening-- })
      if (stopped) return
      chosen(files, null)
      if (unopened) say('Couldn’t open ' + (unopened === 1 ? 'one of the files or folders' : unopened + ' of the files or folders') + ' you dropped.' + (files.length ? ' The photos in the others are being added.' : ' Try “Add photos” instead.'))
      else if (!files.length) say('There are no photos in what you dropped.')
    },
    // The sheet closed.
    close() {
      const asked = leaving
      leaving = false
      wrapper.remove()
      render()
      if (asked) waitAgain()
    },
    stop() {
      stopped = true
      pictures.clear()
      clearSendingState()
      persist()
      clearTimeout(goOnTimer)
      letGo?.()
      for (const abort of aborts) abort()
      for (const stopWaiting of waits) stopWaiting()
      stripRoom?.disconnect()
      document.body.style.removeProperty?.('--sending')
      document.removeEventListener('visibilitychange', followVisibility)
      pictures.clear()
      void keepAwake()
      for (const element of [strip, picker, retryPicker, announced]) element.remove()
    }
  }
}
