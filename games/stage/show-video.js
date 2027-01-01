/* Sends the painter's canvas to the TV: one H.264 picture a piece, over a line straight to it. mp4.js packs them, media.js
 * cuts them into packets, and on the TV media.js puts them together again (show-tv.js).
 *
 *   const video = HafaShowVideo.create({ width, height, offer(n, sdp), broke(word) })
 *   video.picture(canvas, at, [round, step])   right after each picture, with its moment of the game
 *   video.answer(n, sdp)                       what the TV said to offer n
 *   video.offered                              a promise: the first offer is out, or it won't be
 *   video.stats, video.begin()                 how it did since then: pictures that went out, ones that stood for more than their own
 *                                              time, ones the encoder (`left`) or the line (`full`) had no room for, ms in the encoder for each, and
 *                                              the rest as it's made in begin()
 *
 * Every picture is made from the one before it, so none may be missing on the TV. That's why the line says no before the encoder
 * and never after it: a picture that isn't encoded breaks nothing, and the next one stands for it too. What was encoded goes out, and
 * the line sends it until it's there. Before, each refusal and each lost packet took a whole picture, a big one on a line that was full
 * already, and that one was refused as well. Where the line has less room than the pictures need, they get smaller.
 *
 * A line that ends gives a new offer at once, so a TV that loads its page again, or that gave the video up, can have another.
 */
(function (root, mp4, media) {
  'use strict'
  const FPS = 60
  const FRAME_MS = 1000 / FPS
  const KEY_EVERY = 5 * FPS // Only so that the TV can throw away what's old: it can do that up to a whole picture.
  const BITRATE = { 720: 6e6, 1080: 10e6 }
  const LEAST_BITRATE = { 720: 2.5e6, 1080: 4e6 }
  const MOST_LINE_MS = 200 // A picture that waits longer than this for the line is too old when it comes, and so is all behind it.
  const BUSY_MS = 30 // With this much waiting, the line had no room at that moment.
  const LOOKS = FPS // So often it looks whether the pictures have the right size for the line.
  const CALM_LOOKS = 8 // And so many good looks in a row until they may be bigger again.
  const MOST_WAITING = 3 // Pictures that the encoder has and hasn't given back. Its own queue doesn't count the ones it's at, and more only get old.
  // The video's clock has to stay the game's, or the TV runs dry. So where pictures are missing, because the page or the encoder couldn't
  // keep up, the next one stands for them too. Once it was encoded again for each of them, which is no help to an encoder that is late.
  const MOST_LONG = 18 // As far as the TV goes behind (show-tv.js). What's longer, it has stood for anyway.
  const OPEN_MS = 8_000
  const AGAIN_MS = 250

  function create({ width, height, offer, broke }) {
    let encoder = null
    let peer = null // { n, pc, control, data, isOpen, pieces, isFresh, out, total }
    let n = 0
    let sequence = 0 // Pictures given to the encoder.
    let lastOut = 0
    let lastKey = 0
    let needsKey = true
    let init = null
    let codec = 0
    let first = null // When picture `firstSequence` was. Together: when each one is due.
    let isOver = false
    let config = null
    let looks = 0, busy = 0, calm = 0
    let inRow = 0 // Pictures that the line had no room for, one after the other.
    const moments = new Map()
    const stats = {}
    // `fullMost` of them in a row. `refused`: encoded, and then the line said no after all. `keyWaits`: thrown away, because a whole picture had
    // to come first. `asked`: so often the TV wanted one. `queue`: ms that the oldest byte had waited, at each picture. `rate`: the least, in kbit/s.
    function begin() {
      inRow = 0
      Object.assign(stats, { sent: 0, filled: 0, left: 0, full: 0, fullMost: 0, refused: 0, keyWaits: 0, asked: 0, keys: 0, rate: Math.round((config?.bitrate ?? BITRATE[height]) / 1000), queue: [], encode: [] })
    }
    begin()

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
        const { moment, began, long } = moments.get(number)
        for (const old of moments.keys()) { if (old > number) break; moments.delete(old) }
        if (stats.encode.length < 20_000) stats.encode.push(performance.now() - began)
        if (meta.decoderConfig?.description) {
          const fixed = mp4.lowDelayConfig(meta.decoderConfig.description)
          codec = Number.parseInt(fixed.codec.slice(5), 16)
          init = mp4.init(width, height, fixed.avcc, FPS, 'live')
        }
        const sample = new Uint8Array(chunk.byteLength)
        chunk.copyTo(sample)
        const picture = mp4.lowDelaySample(sample)
        if (!peer?.isOpen || !init) return
        if (peer.isFresh && !picture.idr) { stats.keyWaits++; return }
        const piece = mp4.fragment(peer.pieces + 1, picture.data, picture.idr, FPS, long)
        const before = peer.data.bufferedAmount
        if (media.send(peer.data, peer.pieces + 1, number, piece, picture.idr ? init : null, codec, moment, long)) {
          peer.total += peer.data.bufferedAmount - before
          peer.out.push({ end: peer.total, at: performance.now() })
          peer.pieces += long
          peer.isFresh = false
          stats.sent++
          if (picture.idr) stats.keys++
        } else {
          stats.refused++
          needsKey = peer.isFresh = true // What comes next would build on a picture the TV never got.
        }
      } catch (error) {
        console.error(error)
        fail('encoder')
      }
    }

    async function warm() {
      // A launchd service can't open the Mac's own encoder, and the processor is quick enough: 8 ms a picture at 1080p.
      config = { codec: 'avc1.42002a', width, height, bitrate: BITRATE[height], framerate: FPS,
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
      const mine = peer = { n: ++n, pc, isOpen: false, pieces: 0, isFresh: true, timer: null, out: [], total: 0,
        control: pc.createDataChannel('stage', { ordered: false, maxRetransmits: 0 }),
        data: pc.createDataChannel('video', { ordered: false }) }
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
      mine.control.onmessage = ({ data }) => { if (data === '["key"]') { stats.asked++; needsKey = mine.isFresh = true } }
      await pc.setLocalDescription(await pc.createOffer())
      if (pc.iceGatheringState !== 'complete') await new Promise(done => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done() } })
      if (peer === mine && !isOver) offer(mine.n, pc.localDescription.sdp)
    }

    function encode(canvas, moment, long) {
      const number = sequence + 1
      sequence += long
      stats.filled += long - 1
      moments.set(number, { moment, began: performance.now(), long })
      const frame = new VideoFrame(canvas, { timestamp: Math.round((number - 1) * 1e6 / FPS) })
      const keyFrame = needsKey || number - lastKey >= KEY_EVERY
      if (keyFrame) { lastKey = number; needsKey = false }
      try { encoder.encode(frame, { keyFrame }) } finally { frame.close() }
    }

    // How long the oldest thing that hasn't gone out yet has waited for it.
    function waited() {
      const { out, total, data } = peer, gone = total - data.bufferedAmount
      while (out.length && out[0].end <= gone) out.shift()
      return out.length ? performance.now() - out[0].at : 0
    }

    // A hole in the Wi-Fi is over soon, and then there's room again. But what was held up has to come through after it, next to what's new. So where
    // there's no room for a good part of the time, smaller pictures come sooner.
    function fit(ms) {
      looks++
      if (ms > BUSY_MS) busy++
      if (looks < LOOKS) return
      const share = busy / looks, { bitrate } = config
      looks = busy = 0
      calm = share < 0.2 ? calm + 1 : 0
      if (share > 0.35) config.bitrate = Math.max(LEAST_BITRATE[height], Math.round(bitrate * 0.7))
      else if (calm >= CALM_LOOKS) {
        calm = 0
        config.bitrate = Math.min(BITRATE[height], Math.round(bitrate * 1.2))
      }
      if (config.bitrate === bitrate) return
      encoder.configure(config) // It goes on with the next picture, and that needn't be a whole one.
      stats.rate = Math.min(stats.rate, Math.round(config.bitrate / 1000))
    }

    function picture(canvas, at, moment) {
      if (isOver || !peer?.isOpen || !encoder) return
      if (first === null) first = { at, sequence }
      const due = Math.round((at - first.at) / FRAME_MS) + 1 - (sequence - first.sequence)
      if (due < 1) return
      const late = waited()
      if (stats.queue.length < 20_000) stats.queue.push(late)
      fit(late)
      if (late > MOST_LINE_MS) {
        stats.full++
        stats.fullMost = Math.max(stats.fullMost, ++inRow)
        return
      }
      inRow = 0
      if (moments.size >= MOST_WAITING) { stats.left++; return }
      encode(canvas, moment, Math.min(due, MOST_LONG))
      if (due > MOST_LONG) first = null // It stood still. The TV ran dry anyway, and it starts over from here.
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

    const offered = warm().catch(() => fail('line'))
    return { picture, answer, close, stats, begin, offered, isOn: () => Boolean(peer?.isOpen) }
  }

  root.HafaShowVideo = { create }
}(window, window.HafaStageMp4, window.HafaStageMedia))
