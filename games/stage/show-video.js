/* Sends the painter's canvas to the TV: one H.264 picture a piece, over a line straight to it. mp4.js packs them, media.js
 * cuts them into packets, and on the TV media.js puts them together again (show-tv.js).
 *
 *   const video = HafaShowVideo.create({ width, height, offer(n, sdp), broke(word) })
 *   video.picture(canvas, at, [round, step])   right after each picture, with its moment of the game
 *   video.answer(n, sdp)                       what the TV said to offer n
 *
 * A line that ends gives a new offer at once, so a TV that loads its page again, or that gave the video up, can have another.
 */
(function (root, mp4, media) {
  'use strict'
  const FPS = 60
  const FRAME_MS = 1000 / FPS
  const KEY_EVERY = FPS // A whole picture each second. The TV also asks for one when it lost something.
  const BITRATE = { 720: 6e6, 1080: 10e6 }
  const MOST_QUEUED = 3
  const MOST_AGAIN = 2 // Pictures sent twice in a row to fill a hole, so that the video's clock stays the game's.
  const OPEN_MS = 8_000
  const AGAIN_MS = 250

  function create({ width, height, offer, broke }) {
    let encoder = null
    let peer = null // { n, pc, control, data, isOpen, pieces, isFresh }
    let n = 0
    let sequence = 0 // Pictures given to the encoder.
    let lastOut = 0
    let lastKey = 0
    let needsKey = true
    let init = null
    let codec = 0
    let first = null // When picture `firstSequence` was. Together: when each one is due.
    let isOver = false
    const moments = new Map()
    const stats = { sent: 0, again: 0, left: 0, encode: [] }

    function fail(word) {
      if (isOver) return
      close()
      broke(word)
    }

    function encoded(chunk, meta) {
      if (isOver) return
      try {
        const number = Math.round(chunk.timestamp * FPS / 1e6) + 1
        if (number <= lastOut) throw new Error('pictures out of order')
        lastOut = number
        const { moment, began } = moments.get(number)
        for (const old of moments.keys()) { if (old > number) break; moments.delete(old) }
        stats.encode.push(performance.now() - began)
        if (meta.decoderConfig?.description) {
          const fixed = mp4.lowDelayConfig(meta.decoderConfig.description)
          codec = Number.parseInt(fixed.codec.slice(5), 16)
          init = mp4.init(width, height, fixed.avcc, FPS, 'live')
        }
        const sample = new Uint8Array(chunk.byteLength)
        chunk.copyTo(sample)
        const picture = mp4.lowDelaySample(sample)
        if (!peer?.isOpen || !init || (peer.isFresh && !picture.idr)) return
        const piece = mp4.fragment(peer.pieces + 1, picture.data, picture.idr, FPS)
        if (media.send(peer.data, peer.pieces + 1, number, piece, picture.idr ? init : null, codec, moment)) {
          peer.pieces++
          peer.isFresh = false
          stats.sent++
        } else {
          stats.left++
          needsKey = peer.isFresh = true // What comes next would build on a picture the TV never got.
        }
      } catch (error) {
        console.error(error)
        fail('encoder')
      }
    }

    async function warm() {
      // A launchd service can't open the Mac's own encoder, and the processor is quick enough: 8 ms a picture at 1080p.
      const config = { codec: 'avc1.42002a', width, height, bitrate: BITRATE[height], framerate: FPS,
        latencyMode: 'realtime', hardwareAcceleration: 'prefer-software', avc: { format: 'avc' } }
      if (!root.VideoEncoder || !(await VideoEncoder.isConfigSupported(config)).supported) return fail('encoder')
      if (isOver) return
      encoder = new VideoEncoder({ output: encoded, error: () => fail('encoder') })
      encoder.configure(config)
      await connect()
    }

    function gone(mine) {
      if (isOver || peer !== mine) return
      clearTimeout(mine.timer)
      mine.pc.close()
      peer = null
      setTimeout(() => { if (!isOver && !peer) connect().catch(() => fail('line')) }, AGAIN_MS)
    }

    async function connect() {
      const pc = new RTCPeerConnection({ iceServers: [] })
      const mine = peer = { n: ++n, pc, isOpen: false, pieces: 0, isFresh: true, timer: null,
        control: pc.createDataChannel('stage', { ordered: false, maxRetransmits: 0 }),
        data: pc.createDataChannel('video', { ordered: false, maxRetransmits: 2 }) }
      for (const channel of [mine.control, mine.data]) {
        channel.onclose = () => gone(mine)
        channel.onopen = () => {
          if (mine.control.readyState !== 'open' || mine.data.readyState !== 'open') return
          clearTimeout(mine.timer)
          mine.isOpen = needsKey = true
          first = null
        }
      }
      pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) gone(mine) }
      mine.control.onmessage = ({ data }) => { if (data === '["key"]') needsKey = mine.isFresh = true }
      await pc.setLocalDescription(await pc.createOffer())
      if (pc.iceGatheringState !== 'complete') await new Promise(done => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done() } })
      if (peer === mine && !isOver) offer(mine.n, pc.localDescription.sdp)
    }

    function encode(canvas, moment) {
      if (encoder.encodeQueueSize >= MOST_QUEUED) { stats.left++; return }
      const number = ++sequence
      moments.set(number, { moment, began: performance.now() })
      const frame = new VideoFrame(canvas, { timestamp: Math.round((number - 1) * 1e6 / FPS) })
      const keyFrame = needsKey || number - lastKey >= KEY_EVERY
      if (keyFrame) { lastKey = number; needsKey = false }
      try { encoder.encode(frame, { keyFrame }) } finally { frame.close() }
    }

    function picture(canvas, at, moment) {
      if (isOver || !peer?.isOpen || !encoder) return
      if (first === null) first = { at, sequence }
      const due = Math.round((at - first.at) / FRAME_MS) + 1 - (sequence - first.sequence)
      if (due < 1) return
      for (let i = 0; i < Math.min(due, 1 + MOST_AGAIN); i++) { encode(canvas, moment); if (i) stats.again++ }
      if (due > 1 + MOST_AGAIN) first = null // The page stood still. The TV ran dry anyway, and it starts over from here.
    }

    function answer(number, sdp) {
      const mine = peer
      if (!mine || mine.n !== number || mine.pc.remoteDescription) return
      mine.timer = setTimeout(() => gone(mine), OPEN_MS)
      mine.pc.setRemoteDescription({ type: 'answer', sdp }).catch(() => gone(mine))
    }

    function close() {
      isOver = true
      if (encoder && encoder.state !== 'closed') encoder.close()
      if (peer) { clearTimeout(peer.timer); peer.pc.close() }
      peer = null
    }

    warm().catch(() => fail('line'))
    return { picture, answer, close, stats, isOn: () => Boolean(peer?.isOpen) }
  }

  root.HafaShowVideo = { create }
}(window, window.HafaStageMp4, window.HafaStageMedia))
