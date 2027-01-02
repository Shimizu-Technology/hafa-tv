// Both camera pages wait for the same files, try the same chips and give up at the same times.
import { share } from './numbers.mjs'

const TRY_MS = 3_000 // For the processor and for the graphics chip, with somebody in the picture.
const TRY_ALONE_MS = 8_000 // Or this long with nobody.
const WARM_UP = 5 // The first pictures are slow for everybody.
const GIVE_UP_TRY_MS = 15_000 // Each, so 30 s when neither works. A graphics chip can hang. Then its worker goes, and the other one is taken.
const FAST_ENOUGH_MS = 30 // On the processor: done before the next look, 33 ms later. Trying the other chip takes up to 15 s.
const QUIET_MS = 20_000 // The line brings nothing of the body model for so long: it's given up. However slow it is, it may go on.
const GIVE_UP_START_MS = 30_000 // The camera, and the model that was chosen, up to its first answer.
const GIVE_UP_ALL_MS = 60_000 // From the camera to the count, whatever has to be tried on the way.
const GIVE_UP_MODEL_MS = 5_000 // Nothing for so long while it runs: it hangs.
// A faster camera takes a sharper picture. The game looks at every second one of 60, and at every one of 30, also when
// one comes a little early.
const LOOK_GAP_MS = 20
// Where the people themselves are on the TV: live-picture.mjs. The same part of the room as the small one, which a phone may crop if it's asked for 16:9.
const LIVE_SIZE = [1280, 960]
const clock = () => performance.now()

export function isIPad() {
  // An iPad can say it's a Mac. A Mac doesn't have a touch screen.
  return /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
}

export function namedLenses(devices) {
  const cameras = devices.filter(device => device.kind === 'videoinput' && device.deviceId)
  const wider = device => /\bultra[ -]*wide\b|\b0[.,]5\s*[x×]/i.test(device.label)
  const back = cameras.find(device => /^(back|rear|environment)( camera)?$/i.test(device.label))
    ?? cameras.find(device => /\b(back|rear|environment)\b/i.test(device.label) && !wider(device) && !/telephoto/i.test(device.label))
  return { wide: cameras.find(device => wider(device) && !/\bfront\b/i.test(device.label))?.deviceId, back: back?.deviceId }
}

export function createCamera({ video, change, frame, stopped, poses = 1, light = false, rememberChip = false, handsFree = false, previewFirst = false, playing, live = null }) {
  const FILES = { library: 'vision_bundle.mjs', loader: 'vision_wasm_module_internal.js', wasm: 'vision_wasm_module_internal.wasm', model: 'pose_landmarker_lite.task' }
  const got = {} // For each: { size, have, bytes }. What has come once stays while this page is open.
  let getting = null
  let filesReady = false

  async function getFile(name, { signal, heardFrom }) {
    if (got[name]?.bytes) return
    const file = got[name] = { size: null, have: 0, bytes: null }
    // The worker asks for the first two itself. They're here so that the browser has them by then.
    const answer = await fetch(`/camera/model/${FILES[name]}`, { credentials: 'same-origin', signal })
    if (!answer.ok) throw new Error(String(answer.status))
    heardFrom()
    file.size = Number(answer.headers.get('Hafa-Size')) || null // The browser may still have one from before it said so.
    const parts = []
    const reader = answer.body.getReader()
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      heardFrom()
      parts.push(part.value)
      file.have += part.value.length
      change()
    }
    if (file.size !== null && file.have !== file.size) throw new Error('not all of it')
    file.bytes = new Uint8Array(await new Blob(parts).arrayBuffer())
  }

  // The files share one line, so one may wait long for another. It's gone when nothing comes of any of them.
  function lineWatch() {
    const line = new AbortController()
    let quiet
    const heardFrom = () => {
      clearTimeout(quiet)
      quiet = setTimeout(() => line.abort(), QUIET_MS)
    }
    heardFrom()
    return { signal: line.signal, heardFrom, end: () => clearTimeout(quiet) }
  }

  function getFiles() {
    // All of them come to an end before the next try, so none is ever asked for twice at a time.
    if (getting) return getting
    const watch = lineWatch()
    // Two at a time: a browser has six places for one address, and the game needs the others.
    const both = names => names.reduce(async (before, name) => [...await before, ...await Promise.allSettled([getFile(name, watch)])], [])
    getting = Promise.all([both(['library', 'wasm']), both(['loader', 'model'])]).then(all => {
      const ends = all.flat()
      watch.end()
      const failed = ends.find(({ status }) => status === 'rejected')
      if (failed) getting = null
      filesReady = !failed
      change()
      if (failed) throw failed.reason
    })
    return getting
  }

  function percent() {
    const files = Object.keys(FILES).map(name => got[name])
    if (files.some(file => !file?.size)) return null
    const add = what => files.reduce((sum, file) => sum + file[what], 0)
    return Math.min(99, Math.floor(100 * add('have') / add('size')))
  }

  // --- The camera. All that belongs to it is in `camera`, and goes with it ---

  let camera = null
  let best = null // Which of the two was faster here, while this page is open.
  const chipKey = 'hafa-camera-chip'
  if (rememberChip) {
    try {
      const used = sessionStorage.getItem(chipKey)
      if (used === 'CPU' || used === 'GPU') best = { used, speeds: { [used]: {} } }
    } catch { /* The chip can still be picked while the page is open. */ }
  }

  function setBest(chosen) {
    best = chosen
    if (rememberChip) {
      try { sessionStorage.setItem(chipKey, best.used) } catch { /* Storage is off. */ }
    }
  }

  function forgetChip() {
    best = null
    if (rememberChip) {
      try { sessionStorage.removeItem(chipKey) } catch { /* Storage is off. */ }
    }
  }

  async function open(facing, fast = false, lens = {}) {
    const mine = camera = {
      facing, media: null, worker: null, busy: false, next: null, step: 'get', clock: 'camera',
      asked: fast ? 60 : 30, lastSent: -Infinity, frames: 0, dropped: 0,
    }
    change(mine)
    if (!previewFirst && !await loadFiles(mine)) return
    if (camera !== mine) return
    waitFor(mine, GIVE_UP_START_MS, () => finish('The camera did not start.', { again: true }))
    try {
      // 4:3 sees more of a person than 16:9, and the model makes it small anyway.
      const [wide, high] = live?.wanted() ? LIVE_SIZE : [640, 480]
      const size = { facingMode: { ideal: facing }, width: { ideal: wide }, height: { ideal: high } }
      if (lens.deviceId) size.deviceId = { exact: lens.deviceId }
      mine.size = size
      const ask = video => navigator.mediaDevices.getUserMedia({ audio: false, video })
      let media
      try {
        media = await ask({ ...size, frameRate: { ideal: mine.asked } })
      } catch (error) {
        if (camera !== mine || !previewFirst || !['OverconstrainedError', 'TypeError'].includes(error.name)) throw error
        mine.asked = null
        media = await ask(size)
      }
      if (camera === mine && !document.hidden && previewFirst) {
        mine.media = media
        let devices = []
        try { devices = await navigator.mediaDevices.enumerateDevices() } catch {}
        if (camera !== mine) return
        mine.lenses = namedLenses(devices)
        if (lens.preferWide && !lens.deviceId && mine.lenses.wide &&
          media.getVideoTracks()[0].getSettings().deviceId !== mine.lenses.wide) {
          for (const track of media.getTracks()) track.stop()
          try {
            media = await ask({ ...size, deviceId: { exact: mine.lenses.wide }, frameRate: { ideal: mine.asked ?? 60 } })
          } catch (error) {
            if (camera !== mine || document.hidden) return
            media = await ask(size)
          }
        }
      }
      if (camera !== mine || document.hidden) {
        for (const track of media.getTracks()) track.stop()
        if (camera === mine) finish('The page was hidden.')
        return
      }
      waitFor(mine, GIVE_UP_START_MS, () => finish('The camera did not start.', { again: true }))
      useMedia(mine, media)
      await video.play()
      if (camera !== mine) return
      mine.preview = true
      change(mine)
      void stayAwake(mine)
      if (previewFirst) {
        clearTimeout(mine.late)
        if (!await loadFiles(mine)) return
      }
      if (camera !== mine) return
      mine.startBy = clock() + GIVE_UP_ALL_MS
      newWorker(mine)
      mine.tries = best ? { left: [], ...best } : { left: ['CPU', 'GPU'], speeds: {} }
      startModel(mine, best ? best.used : mine.tries.left.shift())
      everyPicture(mine)
    } catch (error) {
      if (camera !== mine) return
      finish(error.name === 'NotAllowedError' ? 'This page may not use the camera. Allow it in the browser’s settings for this address.'
        : error.name === 'NotFoundError' ? 'No camera was found.' : 'The camera could not be opened.', { again: true, permission: error.name === 'NotAllowedError', error: error.name })
    }
  }

  function useMedia(mine, media) {
    const [track] = media.getVideoTracks()
    mine.media = media
    mine.settings = track.getSettings()
    track.addEventListener('ended', () => { if (camera === mine && mine.media === media) finish('The camera stopped by itself.') })
    video.srcObject = media
  }

  async function loadFiles(mine) {
    try {
      await getFiles()
    } catch {
      if (camera === mine) finish('The connection is too slow or gone, so the body model didn’t get here.', { again: true })
      return false
    }
    if (camera !== mine) return false
    mine.step = 'load'
    change(mine)
    return true
  }

  function newWorker(mine) {
    mine.worker?.terminate()
    const worker = mine.worker = new Worker('/camera/worker.js', { type: 'module' })
    worker.onerror = () => { if (camera === mine && mine.worker === worker) finish('The body model could not be loaded.', { again: true }) }
    worker.onmessage = ({ data }) => { if (camera === mine && mine.worker === worker) heard(mine, data) }
    worker.postMessage({ files: { wasm: got.wasm.bytes, model: got.model.bytes }, poses: typeof poses === 'function' ? poses() : poses, light })
  }

  // One thing at a time is waited for, and this is what happens when it doesn't come.
  function waitFor(mine, ms, late) {
    clearTimeout(mine.late)
    mine.late = setTimeout(() => { if (camera === mine) late() }, ms)
  }

  function giveUp(why) {
    finish(why, { again: true })
    forgetChip() // The next start tries both again: it may be the chip that hangs.
  }

  function waitForAnswer(mine) {
    waitFor(mine, GIVE_UP_MODEL_MS, () => giveUp(mine.busy
      ? 'The body model stopped answering, so the camera stopped.' : 'The camera sent no more pictures, so it stopped.'))
  }

  function startModel(mine, delegate) {
    const atMost = ms => Math.min(ms, Math.max(0, mine.startBy - clock()))
    if (mine.tries.speeds[delegate]) {
      waitFor(mine, atMost(GIVE_UP_START_MS), () => {
        if (handsFree && !mine.again) startAgain(mine)
        else giveUp('The body model did not start, so the camera stopped.')
      })
    } else {
      waitFor(mine, atMost(GIVE_UP_TRY_MS), () => {
        mine.tries.speeds[delegate] = { error: 'too slow' }
        newWorker(mine)
        nextTry(mine)
      })
    }
    mine.next?.frame?.close()
    Object.assign(mine, { step: 'load', trying: delegate, seen: 0, times: [], withBody: [], tryUntil: null, bodyUntil: null, busy: false, next: null })
    mine.worker.postMessage({ start: delegate })
    change(mine)
  }

  // Nobody is near the page to press the button, so it starts once more by itself. With only one of the two and
  // nothing to measure: its first answer counts.
  function startAgain(mine) {
    const one = mine.tries.speeds.CPU?.error ? 'GPU' : 'CPU'
    mine.again = true
    mine.startBy = clock() + GIVE_UP_START_MS
    mine.tries = { left: [], used: one, speeds: { [one]: {} } }
    forgetChip() // Until this one has really answered.
    newWorker(mine)
    startModel(mine, one)
  }

  function everyPicture(mine) {
    const take = (now, { captureTime, presentedFrames } = {}) => {
      if (camera !== mine) return
      mine.firstFrameAt ??= now
      mine.lastFrameAt = now
      mine.frames = presentedFrames ?? mine.frames + 1
      // When the camera took it. Not every browser says so, or says something that can be true.
      const told = Number.isFinite(captureTime) && captureTime <= clock() && clock() - captureTime < 1_000
      if (!told) mine.clock = 'page'
      mine.next?.frame?.close()
      mine.next = { at: told ? captureTime : now }
      if (live?.wanted()) {
        // The same picture for the TV and for the body model, or the shape wouldn't be where the person is.
        try {
          const frame = new VideoFrame(video, { timestamp: Math.round(mine.next.at * 1000) })
          if (mine.step === 'ready') live.take(frame.clone(), mine.next.at)
          mine.next.frame = frame
        } catch { mine.dropped++ }
      }
      if (!mine.busy) void send(mine)
      mine.frameRequest = video.requestVideoFrameCallback(take)
    }
    mine.frameRequest = video.requestVideoFrameCallback(take)
  }

  // The camera stands still, and nobody is near to start it again. So it's opened once more with what it was opened with. The body model
  // stays, and so does the permission. When that doesn't work either, it stops as before.
  async function refresh() {
    const mine = camera
    if (mine?.step !== 'ready' || mine.isNew) return
    const old = mine.media, { deviceId } = mine.settings
    const failed = () => finish('The camera sent no more pictures, so it stopped.', { again: true })
    mine.isNew = true
    waitFor(mine, GIVE_UP_START_MS, failed)
    if (mine.frameRequest !== undefined) video.cancelVideoFrameCallback(mine.frameRequest)
    mine.next?.frame?.close()
    mine.next = null
    for (const track of old.getTracks()) track.stop() // A phone lends its camera only once.
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        ...mine.size, ...(deviceId ? { deviceId: { exact: deviceId } } : {}), ...(mine.asked ? { frameRate: { ideal: mine.asked } } : {}) } })
      if (camera !== mine) return media.getTracks().forEach(track => track.stop())
      useMedia(mine, media)
      await video.play()
      if (camera !== mine) return
      mine.isNew = false
      waitForAnswer(mine)
      everyPicture(mine)
    } catch {
      if (camera === mine) failed()
    }
  }

  // One picture at a time, always the newest. What came while the model was busy is left out.
  async function send(mine) {
    if (mine.step === 'load' || !mine.next || (previewFirst && clock() - mine.lastSent < LOOK_GAP_MS)) return
    mine.lastSent = clock()
    const { at, frame } = mine.next
    mine.next = null
    mine.busy = true
    const worker = mine.worker
    const trying = mine.trying
    try {
      const picture = frame ?? await createImageBitmap(video)
      if (camera !== mine || mine.worker !== worker || mine.trying !== trying) return picture.close()
      worker.postMessage({ picture, at, playing: playing?.(), running: mine.step === 'ready' }, [picture])
    } catch {
      mine.dropped++
      if (mine.worker === worker && mine.trying === trying) mine.busy = false
    }
  }

  function heard(mine, data) {
    const { started, error, joints, people, model } = data
    if (started) {
      mine.step = mine.tries.speeds[started] ? 'ready' : 'try'
      return change(mine)
    }
    if (error) {
      if (!mine.trying || mine.tries.speeds[mine.trying]) return giveUp(`The body model stopped: ${error}`)
      mine.tries.speeds[mine.trying] = { error }
      return nextTry(mine)
    }
    if (mine.step === 'load') return // A picture from before the other chip.
    mine.busy = false
    void send(mine)
    const now = clock()
    const measuring = mine.step === 'try'
    if (measuring) tryOut(mine, now, model, people ? true : joints)
    else {
      if (mine.again && !best) setBest(mine.tries)
      if (!mine.isNew) waitForAnswer(mine)
    }
    if (camera === mine) frame(mine, data, now, measuring)
  }

  // How long the model takes on this chip, on this camera's pictures.
  function tryOut(mine, now, model, joints) {
    if (++mine.seen <= WARM_UP) return
    mine.tryUntil ??= now + TRY_ALONE_MS
    mine.times.push(model)
    if (joints) {
      mine.bodyUntil ??= now + TRY_MS
      mine.withBody.push(model)
    }
    if (now < Math.min(mine.tryUntil, mine.bodyUntil ?? Infinity)) return
    const bodies = mine.withBody.length >= 3
    mine.tries.speeds[mine.trying] = { half: share(bodies ? mine.withBody : mine.times, 0.5), bodies }
    mine.bodyUntil = undefined
    nextTry(mine)
  }

  function nextTry(mine) {
    clearTimeout(mine.late)
    const { left, speeds } = mine.tries
    // The graphics chip can hang and hold up the processor's next start. Without a need for it, it isn't tried.
    if (left.length > 0 && !(handsFree && speeds.CPU?.half <= FAST_ENOUGH_MS)) return startModel(mine, left.shift())
    const worked = Object.keys(speeds).filter(name => !speeds[name].error).sort((a, b) => speeds[a].half - speeds[b].half)
    if (worked.length === 0) {
      const why = ['CPU', 'GPU'].map(name => speeds[name].error)
      return finish(why.every(error => error === 'too slow') ? 'The body model didn’t start in time. Close other apps and pages, then try again.'
        : `This browser can’t run the body model. Processor: ${why[0]}. Graphics chip: ${why[1]}.`, { again: true })
    }
    setBest({ speeds, used: worked[0] })
    if (mine.trying === best.used) {
      mine.step = 'ready'
      waitForAnswer(mine)
      change(mine)
    } else startModel(mine, best.used)
  }

  function stop() {
    const mine = camera
    if (!mine) return null
    camera = null
    for (const track of mine.media?.getTracks() ?? []) track.stop()
    clearTimeout(mine.late)
    mine.worker?.terminate() // And with it the last picture and joints.
    mine.next?.frame?.close()
    if (mine.frameRequest !== undefined) video.cancelVideoFrameCallback(mine.frameRequest)
    video.srcObject = null
    mine.awake?.release().catch(() => {})
    return mine
  }

  function finish(why, options) {
    const mine = stop()
    if (mine) stopped(why, options, mine)
  }

  async function stayAwake(mine) {
    try {
      const lock = await navigator.wakeLock.request('screen')
      if (camera === mine) mine.awake = lock
      else await lock.release()
    } catch { /* Then the person keeps it awake. */ }
  }

  return {
    open, stop, refresh, getFiles, percent, current: () => camera,
    filesReady: () => filesReady,
    best: () => best,
    forgetChip,
  }
}
