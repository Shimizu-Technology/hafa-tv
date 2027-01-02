// The large, moving picture of whoever plays, for a game that shows them as they are ("mirror": "live" in its game.json). It goes straight
// from this device to the page on the Mac that draws the game for the TV, over a line of its own: never through the server, never to a file,
// and never further than the home's network. The other end is games/stage/camera-picture.js.
//
//   const live = createLivePicture({ now, ask(sdp) -> the Mac's answer or null, changed() })
//   live.start(), live.stop()
//   live.take(frame, at, turn)     a VideoFrame of the camera, which is closed here, and when it was taken
//   live.check()                   now and then: gives the line up for good when the camera stands still because of it
//   live.words()                   one line for the camera's report: how large, how many, and how long the encoder takes
//   live.joints(at, wide, people)  what the body model saw in the picture of that moment: 26 numbers each in % of it, or null
//
// The browser's own encoder makes H.264 of it, each picture from the one before. So none may be missing over there: what has been encoded is
// sent until it arrives, and when the line has no room a picture is left out before it's encoded. Every picture and every set of joints
// has the moment in it at which the camera took it. That's what puts a shape exactly on the person, however late either of them is.

const PART = 15_000
export const HEADER = 20
const BITRATE = 4.5e6
const LEAST_BITRATE = 1.2e6
const GAP_MS = 28 // At most 30 a second, also of a camera that takes 60.
const MOST_LINE_MS = 90 // What waits longer than this for the line would be too old.
const BUSY_MS = 25
const LOOKS = 30
const CALM_LOOKS = 5
const KEY_EVERY_MS = 10_000
const AGAIN_MS = 700
const OPEN_MS = 5_000
const MOST_ENCODING = 3
const STUCK_MS = 1_200
const STUCK_TIMES = 3
const QUIET_MS = 2_000 // The other end asks for the time four times a second. Without that it's gone.

// [picture number, its moment in ms, whole or not, part, parts] and then the bytes.
export function packets(number, at, isKey, bytes) {
  const parts = Math.ceil(bytes.byteLength / PART)
  return Array.from({ length: parts }, (_, i) => {
    const body = bytes.subarray(i * PART, (i + 1) * PART), packet = new Uint8Array(HEADER + body.byteLength), head = new DataView(packet.buffer)
    head.setUint32(0, number)
    head.setFloat64(4, at)
    head.setUint8(12, isKey ? 1 : 0)
    head.setUint8(13, i)
    head.setUint8(14, parts)
    packet.set(body, HEADER)
    return packet
  })
}

export function createLivePicture({ now = () => performance.now(), ask, changed = () => {}, newPeer = () => new RTCPeerConnection({ iceServers: [] }), newWorker = () => new Worker('/camera/live-picture-worker.js', { type: 'module' }) }) {
  let line = null // { pc, pictures, words, isOpen, out, total }
  let worker = null
  let isOn = false
  let timer = null
  let number = 0
  let encoding = 0
  let takenAt = null // The camera's last picture since the encoder is there.
  let stuck = 0
  let isOver = false
  let isReady = false // The encoder has done its first one.
  let lastAt = -Infinity
  let needsKey = true
  let keyAt = -Infinity
  let bitrate = BITRATE
  let looks = 0, busy = 0, calm = 0
  const stats = { sent: 0, bytes: 0, left: 0, full: 0, keys: 0, least: BITRATE, encode: [], lines: 0, openMs: 0, size: null }

  function drop(again = true) {
    const mine = line
    line = null
    worker?.terminate() // And with it the last picture.
    worker = null
    encoding = 0
    isReady = false
    takenAt = null
    clearTimeout(timer)
    if (mine) {
      if (mine.isOpen) stats.openMs += now() - mine.since
      clearTimeout(mine.timer)
      mine.pc.close()
      changed()
    }
    if (isOn && again) timer = setTimeout(() => void open(), AGAIN_MS)
  }

  async function open() {
    if (!isOn || line) return
    const pc = newPeer(), mine = line = { pc, isOpen: false, out: [], total: 0 }
    const gone = () => { if (line === mine) drop() }
    try {
      mine.pictures = pc.createDataChannel('pictures', { ordered: false })
      mine.words = pc.createDataChannel('words', { ordered: false, maxRetransmits: 2 })
      for (const channel of [mine.pictures, mine.words]) {
        channel.onclose = gone
        channel.onopen = () => {
          if (line !== mine || mine.pictures.readyState !== 'open' || mine.words.readyState !== 'open') return
          clearTimeout(mine.timer)
          mine.isOpen = needsKey = true
          mine.heardAt = mine.since = now()
          stats.lines++
          changed()
        }
      }
      mine.words.onmessage = ({ data }) => {
        mine.heardAt = now()
        if (data === 'key') needsKey = true
        else if (/^t\d{1,12}$/.test(data)) mine.words.send(`${data}:${now().toFixed(1)}`) // So that the other end knows how old a picture is.
      }
      pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) gone() }
      mine.timer = setTimeout(gone, OPEN_MS)
      await pc.setLocalDescription(await pc.createOffer())
      if (pc.iceGatheringState !== 'complete') await new Promise(done => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done() } })
      if (line !== mine) return
      const sdp = await ask(pc.localDescription.sdp)
      if (line !== mine) return
      if (!sdp) return gone()
      await pc.setRemoteDescription({ type: 'answer', sdp })
    } catch { gone() }
  }

  function encoded({ bytes, at, isKey, ms, size, error, ready }) {
    if (ready !== undefined) { isReady = true; stats.ready = ready; return }
    encoding = Math.max(0, encoding - 1)
    if (error) return drop()
    if (!line?.isOpen || !bytes) return
    if (isKey) { stats.keys++; keyAt = now() }
    for (const packet of packets(++number, at, isKey, new Uint8Array(bytes))) line.pictures.send(packet)
    line.total += bytes.byteLength
    line.out.push({ end: line.total, at: now() })
    stats.sent++
    stats.bytes += bytes.byteLength
    stats.size = size
    if (stats.encode.length < 5_000) stats.encode.push(ms)
  }

  function warm({ displayWidth, displayHeight }, turn) {
    const mine = worker = newWorker()
    mine.onmessage = ({ data }) => { if (worker === mine) encoded(data) }
    mine.onerror = () => { if (worker === mine) drop() }
    mine.postMessage({ trial: turn ? [displayHeight, displayWidth] : [displayWidth, displayHeight], bitrate })
  }

  // How long the oldest thing that hasn't left yet has waited.
  function waited() {
    const gone = line.total - line.pictures.bufferedAmount
    while (line.out.length && line.out[0].end <= gone) line.out.shift()
    return line.out.length ? now() - line.out[0].at : 0
  }

  // Where there's no room for a good part of the time, smaller pictures come sooner.
  function fit(ms) {
    if (ms > BUSY_MS) busy++
    if (++looks < LOOKS) return
    const share = busy / looks
    looks = busy = 0
    calm = share < 0.15 ? calm + 1 : 0
    if (share > 0.35) bitrate = Math.max(LEAST_BITRATE, Math.round(bitrate * 0.65))
    else if (calm >= CALM_LOOKS) { calm = 0; bitrate = Math.min(BITRATE, Math.round(bitrate * 1.25)) }
    stats.least = Math.min(stats.least, bitrate)
  }

  return {
    stats,
    isOpen: () => Boolean(line?.isOpen),
    words() {
      const open = (stats.openMs + (line?.isOpen ? now() - line.since : 0)) / 1_000, ms = [...stats.encode].sort((a, b) => a - b), part = share => Math.round(ms[Math.floor(ms.length * share)] ?? 0)
      if (!stats.lines) return 'Large picture to the Mac: never got through'
      return `Large picture to the Mac: ${stats.size ?? 'none yet'}, ${open ? (stats.sent / open).toFixed(1) : 0} a second, ${open ? (stats.bytes * 8e-6 / open).toFixed(1) : 0} Mbit/s, encoder ${part(0.5)} / ${part(0.95)} ms, left out ${stats.left + stats.full}, lines ${stats.lines}${stats.stuck ? ', given up: the camera stood still' : ''}`
    },
    start() {
      if (isOn || isOver) return
      isOn = true
      void open()
    },
    stop() {
      isOn = false
      drop(false)
    },
    // A browser can lend out all its camera pictures to an encoder that hangs, and then none comes any more, for the body model either. The game
    // goes before the picture: the line ends, the camera goes on, and the small pictures come back.
    check() {
      const isStuck = worker && takenAt !== null && now() - takenAt >= STUCK_MS
      stuck = isStuck ? stuck + 1 : 0
      if (stuck < STUCK_TIMES) return // After a pause of the whole page, this may be asked before the next picture is there.
      isOver = true
      isOn = false
      stats.stuck = true
      drop(false)
    },
    take(frame, at, turn = 0) {
      if (line && !worker) warm(frame, turn)
      if (worker) takenAt = now()
      stuck = 0
      if (line?.isOpen && now() - line.heardAt > QUIET_MS) drop()
      if (!line?.isOpen || !isReady || at - lastAt < GAP_MS) return frame.close()
      const late = waited()
      fit(late)
      if (late > MOST_LINE_MS || encoding >= MOST_ENCODING) {
        stats[late > MOST_LINE_MS ? 'full' : 'left']++
        return frame.close()
      }
      lastAt = at
      const isKey = needsKey || now() - keyAt > KEY_EVERY_MS
      if (isKey) { needsKey = false; keyAt = now() }
      encoding++
      worker.postMessage({ frame, at, turn, isKey, bitrate }, [frame])
    },
    joints(at, wide, people) {
      if (line?.isOpen && line.words.bufferedAmount < 20_000) line.words.send(JSON.stringify([Math.round(at * 10) / 10, wide, ...people]))
    },
  }
}
