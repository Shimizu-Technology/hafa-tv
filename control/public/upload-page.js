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
  'upload-request-used': 'Another file was sent for this item. Check its receipt.'
}
const needsReplacement = new Set([
  'body-too-large', 'unsupported-photo', 'damaged-photo', 'photo-dimensions', 'prepared-photo-too-large'
])
const states = { shown: 'Shown', hidden: 'Hidden', waiting: 'Waiting', skipped: 'Skipped', deleted: 'Deleted' }

function sendPhoto(id, file, progress) {
  const xhr = new XMLHttpRequest()
  const result = new Promise(resolve => {
    try {
      xhr.open('POST', '/api/photos/upload/' + id)
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')
      xhr.responseType = 'json'
      xhr.timeout = 370_000
      xhr.upload.addEventListener('progress', event => progress(event.loaded, event.total))
      xhr.addEventListener('load', () => resolve(xhr.response ?? {}))
      for (const event of ['abort', 'timeout', 'error']) xhr.addEventListener(event, () => resolve({}))
      xhr.send(file)
    } catch {
      // Browsers can reject a send as the document is being dismissed.
      resolve({})
    }
  })
  return { result, abort: () => xhr.abort() }
}

export function uploadPanel({ node, button, panel, api, readDraft, saveDraft, key, refresh, openPhoto, role }) {
  let entries
  try { entries = JSON.parse(readDraft(key)) } catch { /* Start a new list. */ }
  if (!Array.isArray(entries)) entries = []
  entries = entries.filter(row => /^[0-9a-f]{32}$/.test(row?.id)).slice(0, 30)
  for (const row of entries) if (row.phase === 'sending') row.phase = 'unknown'
  let busy = false
  let stopped = false
  let visible = true
  let abort
  const picker = node('input')
  picker.type = 'file'
  picker.multiple = true
  picker.hidden = true
  const retryPicker = node('input')
  retryPicker.type = 'file'
  retryPicker.hidden = true
  let retryRow
  const add = button('Add photos', () => picker.click(), 'primary')
  const continueButton = button('Continue uploads', () => void resume())
  const notice = node('p', '', 'upload-notice')
  notice.setAttribute('role', 'status')
  const results = node('ol', '', 'upload-results')
  results.setAttribute('aria-label', 'Upload results')
  const wrapper = panel(picker, retryPicker, notice, continueButton, results)
  wrapper.classList.add('upload-results-panel')

  function persist() {
    // Browser storage holds only opaque receipt IDs and status, scoped to this device and tab.
    const draft = entries.map(({ id, phase, error, receipt }) => ({ id, phase, error, receipt: receipt && !receipt.photo ? receipt : undefined }))
    saveDraft(key, JSON.stringify(draft))
  }

  function updateVisibility() {
    add.hidden = !visible
    wrapper.hidden = !visible || (!entries.length && !notice.textContent)
  }

  function render() {
    const active = document.activeElement?.dataset.uploadRow
    add.disabled = busy
    continueButton.hidden = busy || !entries.some(row => row.phase === 'queued' && row.file)
    updateVisibility()
    results.replaceChildren()
    for (const [index, row] of entries.entries()) {
      const number = 'Photo ' + (index + 1)
      const title = row.file?.name ?? row.name ?? number
      const item = node('li', '', 'upload-result')
      const line = node('p')
      line.setAttribute('role', 'status')
      const message = {
        queued: row.file ? 'Ready to send' : 'Not sent. Choose the file again.',
        sending: row.checking ? 'Checking what arrived…' : row.total && row.loaded < row.total ?
          'Sending ' + Math.floor(100 * row.loaded / row.total) + '%' : 'Preparing…',
        unknown: 'Connection lost. Hafa TV couldn’t confirm this photo.',
        failed: reasons[row.error] ?? 'The photo couldn’t be sent. Try again.',
        received: row.receipt?.message ?? (row.receipt?.photo ?
          (row.receipt.photo.state === 'deleted' ? 'Received. This photo has since been deleted.' :
            'Received · ' + states[row.receipt.photo.state]) : 'Received')
      }[row.phase]
      item.append(node('strong', title))
      line.textContent = message
      item.append(line)
      if (row.phase === 'sending' && row.total && row.loaded < row.total) {
        const bar = node('progress')
        bar.max = row.total
        bar.value = row.loaded
        bar.setAttribute('aria-label', 'Sending ' + title)
        item.append(bar)
      }
      function action(label, handle) {
        const control = button(label, handle)
        control.dataset.uploadRow = row.id + label
        control.setAttribute('aria-label', label + ' · ' + title)
        item.append(control)
        if (control.dataset.uploadRow === active) queueMicrotask(() => control.focus({ preventScroll: true }))
      }
      if (!busy && row.phase === 'unknown') action('Check receipt', () => void recover([row]))
      if (!busy && (row.phase === 'failed' || row.phase === 'unknown' || (row.phase === 'queued' && !row.file))) {
        if (row.file && !needsReplacement.has(row.error)) action('Retry', () => void retry(row))
        else action(needsReplacement.has(row.error) ? 'Choose another photo' : 'Choose file again', () => {
          retryRow = row
          retryPicker.click()
        })
      }
      if (role() === 'owner' && row.receipt?.photo && row.receipt.photo.state !== 'deleted') {
        action('View photo', () => openPhoto(row.receipt.photo))
      }
      results.append(item)
    }
  }

  async function send(row) {
    if (row.file.size > 40 * 1024 * 1024) {
      row.phase = 'failed'
      row.error = 'body-too-large'
      persist()
      render()
      return true
    }
    row.phase = 'sending'
    row.loaded = 0
    row.total = row.file.size
    persist()
    render()
    const call = sendPhoto(row.id, row.file, (loaded, total) => {
      row.loaded = loaded
      row.total = total
      if (!stopped) render()
    })
    abort = call.abort
    const result = await call.result
    abort = undefined
    if (stopped) return false
    if (result.message || result.photo) {
      row.phase = 'received'
      row.receipt = result
      row.name = row.file.name
      row.file = null
      void refresh()
    } else if (reasons[result.error] && result.error !== 'upload-request-used') {
      row.phase = 'failed'
      row.error = result.error
    } else {
      row.phase = 'unknown'
    }
    persist()
    render()
    return row.phase !== 'unknown'
  }

  function run(work) {
    if (stopped || busy) return
    busy = true
    render()
    return work().finally(() => {
      busy = false
      if (!stopped) render()
    })
  }

  async function check(row) {
    row.phase = 'sending'
    row.checking = true
    render()
    try {
      const result = await api('/api/photos/receipt/' + row.id)
      if (stopped) return false
      if (result.received === false) {
        row.phase = 'unknown'
        return false
      }
      row.phase = 'received'
      row.receipt = result
      row.name = row.file?.name ?? row.name
      row.file = null
      void refresh()
      return true
    } catch {
      if (!stopped) row.phase = 'unknown'
      return false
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
        if (stopped) break
        await check(row)
      }
    })
  }

  function retry(row) {
    return run(async () => {
      if (row.phase === 'unknown' && await check(row)) return
      if (!stopped) await send(row)
    })
  }

  function resume() {
    if (document.visibilityState !== 'visible') return
    const waiting = entries.filter(row => row.phase === 'queued' && row.file)
    if (waiting.length) {
      return run(async () => {
        for (const row of waiting) {
          if (stopped || document.visibilityState !== 'visible') break
          if (!(await send(row))) break
        }
      })
    }
    return recover(entries.filter(row => row.phase === 'unknown'))
  }

  picker.addEventListener('change', () => {
    const files = Array.from(picker.files)
    picker.value = ''
    if (!files.length || busy) return
    if (files.length > 30) {
      notice.textContent = 'Choose up to 30 photos at a time.'
      render()
      return
    }
    notice.textContent = ''
    entries = files.map(file => ({ id: crypto.randomUUID().replaceAll('-', ''), file, phase: 'queued' }))
    persist()
    void resume()
  })

  retryPicker.addEventListener('change', () => {
    const file = retryPicker.files[0]
    retryPicker.value = ''
    if (!file || busy || !retryRow) return
    retryRow.file = file
    void retry(retryRow)
  })

  render()
  void recover(entries.filter(row => row.phase === 'unknown'))
  return {
    add, wrapper, resume, render,
    show(value) {
      visible = value
      updateVisibility()
    },
    stop() {
      stopped = true
      persist()
      abort?.()
    }
  }
}
