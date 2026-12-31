// The small picture of whoever plays, on its way to the TV at home: mirror-picture.mjs, on the server, has the other
// half. Only the newest one is worth anything. So there's one request at a time, and one that failed isn't sent again.
// Whether this phone may send one at all is asked first, without a picture: one that's away never lets one go.

import { drawPicture } from './rotation.mjs'

const STANDING_MS = 100
const LARGE_MS = 84 // 12 requests per second at most, even with a free connection.
const LARGE_BYTES = 96 * 1024
const RUN_MS = 166
const SLOW_LINE_MS = 150 // The moves need the line more than the picture does.
const FINE_AGAIN_MS = 110
const LOOK_AGAIN_MS = 1_000
const BUSY_MS = 30
const SLOW_MODEL_MS = 45
const GIVE_UP_MS = 1_000
const NO_JPEGS = 3 // So many in a row, and this browser can't make any.
// The server says these for as long as this connection lasts: the phone isn't at home, or it isn't a picture.
const NEVER = new Set([400, 401, 403, 410, 411, 413, 415])

export const pictureGap = ({ running, model, large }) => (large ? LARGE_MS : running ? RUN_MS : STANDING_MS) * (model > SLOW_MODEL_MS ? 2 : 1)

// aim()                    this seat's connection and round, or null while the TV may not have a picture
// seat()                   the same for as long as this device is the camera, also between two pictures
// take()                   the picture as a JPEG, null when there's none now, or false when this browser can't make one
// letGo()                  forget the last one here too
// send(to, jpeg, signal)   the answer's status and, for home-only, its reason. Without a JPEG it takes away the one the TV has, and asks if one may come
// reply(), gap()           how long the line takes, and how far apart the pictures are now
// hasRoom()                a browser has six places for one address, and the moves come first
export function createPictures({
  now, aim, seat = aim, large = () => false, take, letGo = () => {}, send, reply, gap, hasRoom = () => true, changed = () => {},
  setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let connection = null
  let n = 0 // The server takes only a higher one, so a late picture never comes back.
  let mayCome = false // The server said so on this connection.
  let refusal = null // What the page says. It stays until another answer comes.
  let isClosed = false // This connection needn't be asked again.
  let failed = 0
  let isOff = false
  let isSlow = false
  let job = null
  let timer = null

  function known(to) {
    if (to && to.connection !== connection) {
      connection = to.connection
      n = 0
      mayCome = isClosed = false
    }
    return to
  }

  function refuse(reason) {
    isClosed = reason !== null
    if (refusal === reason) return
    refusal = reason
    changed()
  }

  function stop() {
    clearTimer(timer)
    job?.stop.abort()
    timer = job = null
    letGo()
  }

  function plan(ms) {
    timer = setTimer(() => {
      timer = null
      void next()
    }, Math.max(0, ms))
  }

  async function post(mine, to, jpeg, check = false) {
    const late = setTimer(() => mine.stop.abort(), GIVE_UP_MS)
    const answer = await send({ ...to, n: ++n }, jpeg, mine.stop.signal, check)
    clearTimer(late)
    return answer
  }

  // Safe to call at any time, and it goes on by itself from there.
  async function next() {
    if (job || timer !== null || isOff || failed >= NO_JPEGS) return
    const to = known(aim())
    if (!to || isClosed) return
    isSlow = reply() > (isSlow ? FINE_AGAIN_MS : SLOW_LINE_MS)
    if (isSlow) return plan(LOOK_AGAIN_MS)
    if (!hasRoom()) return plan(BUSY_MS)
    const began = now()
    const mine = job = { stop: new AbortController() }
    const big = large()
    if (big || !mayCome) {
      const { status, error } = await post(mine, to, null, big)
      if (job !== mine) return
      const still = known(aim())
      mayCome = status === 200 && still?.connection === to.connection && still.round === to.round
      if (mayCome) refuse(null)
      if (!big || !mayCome || !hasRoom() || reply() > SLOW_LINE_MS) {
        job = null
        if (still?.connection !== to.connection) return plan(0)
        if (NEVER.has(status)) return refuse(error === 'home-only' ? 'home-only' : 'unavailable')
        return plan(status === 429 ? LARGE_MS : mayCome ? (big ? BUSY_MS : 0) : LOOK_AGAIN_MS)
      }
    }
    const jpeg = await take()
    if (job !== mine) return
    failed = jpeg === false ? failed + 1 : 0
    if (failed >= NO_JPEGS) {
      job = null
      return refuse('unavailable')
    }
    const at = known(aim())
    // One from before a new round, or before Stop, is nobody's picture any more.
    if (jpeg && at && (at.connection !== to.connection || at.round !== to.round)) {
      job = null
      return plan(0)
    }
    if (!jpeg || !at || !mayCome || (big && (!hasRoom() || reply() > SLOW_LINE_MS))) {
      job = null
      return plan(LOOK_AGAIN_MS)
    }
    const { status, error } = await post(mine, at, jpeg)
    if (job !== mine) return
    job = null
    if (at.connection !== connection) return plan(0)
    if (NEVER.has(status)) return refuse(error === 'home-only' ? 'home-only' : 'unavailable')
    // No TV any more, or another camera: ask again before the next one.
    if (status === 409) mayCome = false
    plan(began + gap() - now())
  }

  return {
    next, stop,
    refused: () => refusal !== null,
    refusal: () => refusal,
    busy: () => !isOff && !isSlow && failed < NO_JPEGS && known(aim()) !== null && !isClosed, // It needs one of the browser's places.
    outlineOnly(on) {
      isOff = on
      if (!on) return void next()
      stop()
      const to = known(seat())
      if (to) void post({ stop: new AbortController() }, to, null)
    },
  }
}

// Off the page's thread, and not in the model's worker either: that one has the moves to look for.
export function createShrinker(video, rotation = () => 0) {
  let worker = null
  let number = 0

  function letGo() {
    number += 1 // Also for a picture that's just being taken.
    worker?.terminate() // And with it the last picture.
    worker = null
  }

  async function take() {
    if (typeof OffscreenCanvas === 'undefined') return false
    if (!video.videoWidth) return null
    let picture = null
    try {
      const mine = ++number
      const turn = rotation()
      picture = await createImageBitmap(video)
      if (number !== mine) {
        picture.close()
        return null
      }
      worker ??= new Worker('/camera/picture-worker.js', { type: 'module' })
      const here = worker
      return await new Promise(resolve => {
        const end = jpeg => {
          clearTimeout(late)
          resolve(jpeg)
        }
        const late = setTimeout(end, GIVE_UP_MS, null)
        here.onmessage = ({ data }) => { if (data.number === mine) end(data.jpeg ?? false) }
        here.onerror = () => {
          if (worker === here) letGo()
          end(false)
        }
        here.postMessage({ picture, number: mine, turn }, [picture])
      })
    } catch {
      picture?.close()
      return null
    }
  }

  return { take, letGo }
}


// One request for a JPEG from the next model look, after the connection has been allowed to send. Nothing is queued.
export function createPicturePair() {
  let next = 0
  let waiting = null
  function finish(value) {
    if (!waiting) return
    const { resolve, timer } = waiting
    waiting = null
    clearTimeout(timer)
    resolve(value)
  }
  return {
    take() {
      finish(null)
      return new Promise(resolve => {
        waiting = { resolve, id: ++next, asked: false, timer: setTimeout(() => finish(null), 800) }
      })
    },
    request() {
      if (!waiting || waiting.asked) return 0
      waiting.asked = true
      return waiting.id
    },
    heard(id, value) { if (waiting?.id === id) finish(value) },
    letGo() { finish(null) },
  }
}

export async function encodeLargePicture(picture, turn, constrained = false) {
  try {
    const tall = turn ? picture.width >= picture.height : picture.height >= picture.width
    const [width, height] = tall ? [480, 640] : [640, 480]
    const canvas = new OffscreenCanvas(width, height)
    drawPicture(canvas.getContext('2d', { alpha: false }), picture, width, height, turn)
    const budget = constrained ? 48 * 1024 : LARGE_BYTES
    for (const quality of constrained ? [0.44, 0.22, 0.10] : [0.55, 0.32, 0.17]) {
      const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality })
      if (jpeg.type === 'image/jpeg' && jpeg.size <= budget) return jpeg
    }
  } catch {
    // The drawings can keep going on their own.
  }
  return null
}
