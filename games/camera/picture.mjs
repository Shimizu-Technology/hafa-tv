// The small picture of whoever plays, on its way to the TV at home: mirror-picture.mjs, on the server, has the other
// half. Only the newest one is worth anything. So there's one request at a time, and one that failed isn't sent again.

const STANDING_MS = 100
const RUN_MS = 166
const SLOW_LINE_MS = 150 // The moves need the line more than the picture does.
const FINE_AGAIN_MS = 110
const LOOK_AGAIN_MS = 1_000
const SLOW_MODEL_MS = 45
const GIVE_UP_MS = 1_000
// The server says these for as long as this connection lasts: the phone isn't at home, or it isn't a picture.
const NEVER = new Set([400, 401, 403, 410, 411, 413, 415])

export const pictureGap = ({ running, model }) => (running ? RUN_MS : STANDING_MS) * (model > SLOW_MODEL_MS ? 2 : 1)

// aim()                    this seat's connection and round, or null while the TV may not have a picture
// take()                   the picture as a JPEG, or null
// send(to, jpeg, signal)   the answer's status. Without a JPEG it takes away the one the TV has
// reply(), gap()           how long the line takes, and how far apart the pictures are now
export function createPictures({ now, aim, take, send, reply, gap, changed = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let connection = null
  let n = 0 // The server takes only a higher one, so a late picture never comes back.
  let isRefused = false
  let isOff = false
  let isSlow = false
  let job = null
  let timer = null

  function where() {
    const to = aim()
    if (to && to.connection !== connection) {
      connection = to.connection
      n = 0
      if (isRefused) changed()
      isRefused = false
    }
    return to
  }

  function stop() {
    clearTimer(timer)
    job?.stop.abort()
    timer = job = null
  }

  function plan(ms) {
    timer = setTimer(() => {
      timer = null
      void next()
    }, Math.max(0, ms))
  }

  // Safe to call at any time, and it goes on by itself from there.
  async function next() {
    if (job || timer !== null || isOff || !where() || isRefused) return
    isSlow = reply() > (isSlow ? FINE_AGAIN_MS : SLOW_LINE_MS)
    if (isSlow) return plan(LOOK_AGAIN_MS)
    const began = now()
    const mine = job = { stop: new AbortController() }
    const jpeg = await take()
    if (job !== mine) return
    const to = where()
    if (!jpeg || !to) {
      job = null
      return plan(LOOK_AGAIN_MS)
    }
    const late = setTimer(() => mine.stop.abort(), GIVE_UP_MS)
    const status = await send({ ...to, n: ++n }, jpeg, mine.stop.signal)
    clearTimer(late)
    if (job !== mine) return
    job = null
    if (NEVER.has(status)) {
      isRefused = true
      return changed()
    }
    plan(began + gap() - now())
  }

  return {
    next, stop,
    refused: () => isRefused,
    outlineOnly(on) {
      isOff = on
      if (!on) return void next()
      stop()
      const to = where()
      if (to) void send({ ...to, n: ++n }, null)
    },
  }
}

// Off the page's thread, and not in the model's worker either: that one has the moves to look for.
export function createShrinker(video) {
  let worker = null
  let number = 0
  return async () => {
    if (!video.videoWidth || typeof OffscreenCanvas === 'undefined') return null
    try {
      const picture = await createImageBitmap(video)
      worker ??= new Worker('/camera/picture-worker.js')
      const mine = ++number
      return await new Promise(resolve => {
        const late = setTimeout(resolve, GIVE_UP_MS, null)
        worker.onmessage = ({ data }) => {
          if (data.number !== mine) return
          clearTimeout(late)
          resolve(data.jpeg)
        }
        worker.postMessage({ picture, number: mine }, [picture])
      })
    } catch { return null }
  }
}
