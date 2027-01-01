/* The staged renderer opens a separate peer for every measured setting. */
(function (root, wire, mp4, media) {
  'use strict'
  const canvas = document.querySelector('canvas')
  const g = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
  const lanternHost = document.querySelector('#lantern')
  const key = location.pathname
  const FRAME = 1000 / 60
  const PACE = 3300
  const WARM = 400
  const FLASH_PERIOD = 400
  const FLASHES = 20
  let lantern, audio, cueSent
  let runAt, endAt, worstGap, identity, startup = null, roundTrip = Infinity
  let encoder = 'unknown', decoder = 'unknown', codec = 'unknown', graphics = 'unknown'
  let flashes = 0, clicks = 0, videoEncode = 'unknown', stopPart
  const ms = stamp => Math.min(60000, Math.max(0, Math.round(stamp)))
  const bounds = wire.bounds
  addEventListener('pagehide', () => {
    if (stopPart) stopPart('stage', true)
    if (lantern) lantern.close()
    if (audio) audio.close().catch(() => {})
  })

  function pattern(t) {
    const w = canvas.width, h = canvas.height
    g.fillStyle = '#081923'
    g.fillRect(0, 0, w, h)
    for (let i = 0; i < 96; i++) {
      g.fillStyle = ['#3f7278', '#8abeb3', '#44a1a2', '#edce85', '#a45155'][i % 5]
      const x = (i * 113 + t * (0.017 + i % 5 * 0.03)) % w
      const y = ((i * 71) % h + Math.sin(t / 160 + i) * 42 + h) % h
      g.fillRect(x, y, w / 17, h / 13)
    }
  }

  // Repeat the same excerpt and inputs at every bitrate so scene complexity is comparable.
  function drawLantern(t, at) {
    const clock = 20000 + t
    const rows = [
      [1, 21500, 1, 2, 0, 2, 1, 0, 0, 15050, 0],
      [2, 23400, 0, 3, 1, 0, 0, 0, 0, 16380, 0],
      [3, 25700, 1, 0, 2, 1, 1, 0, 0, 17990, 0],
    ]
    if (t >= 1300 && !cueSent) {
      lantern.intent([3], at, [0])
      cueSent = true
    }
    const runner = [3, 0, 0, t < 1000 ? 0 : 1, Number(t > 2400), 0, 0, 0, 0, rows, Number(t >= 1300)]
    const live = [1, Math.round(clock * 0.7), [runner]]
    lantern.draw({ at, ms: clock, newest: live, from: live, to: live, mix: 0 })
    g.save()
    g.setTransform(canvas.width / 1280, 0, 0, canvas.height / 720, 0, 0)
    lantern.copy(g)
    g.restore()
  }

  function click() {
    if (!audio || audio.state !== 'running') return
    const tone = audio.createOscillator()
    const gain = audio.createGain()
    tone.frequency.value = 1000
    gain.gain.setValueAtTime(0.15, audio.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.026)
    tone.connect(gain)
    gain.connect(audio.destination)
    tone.start()
    clicks++
    tone.stop(audio.currentTime + 0.03)
  }

  async function trial(settings, index, probe) {
    const { mode, width, height, rate } = settings
    const mse = mode === 'mse'
    const pc = new RTCPeerConnection({ iceServers: [] })
    const control = pc.createDataChannel('stage', { ordered: false, maxRetransmits: 0 })
    const data = mse ? pc.createDataChannel('video', { ordered: false, maxRetransmits: 2 }) : null
    const stamps = new Map()
    const p = {
      phase: index, scene: lantern ? 'lantern' : 'pattern', mode, height, rate, stride: mse ? 0 : 4,
      sent: 0, shown: 0, freezes: 0, dropped: 0, width: 0, decodedHeight: 0, minWidth: 0, minHeight: 0,
      jumps: 0, seekLimit: null, rateChanges: null, startup: null, steady: null, reorder: null, dpb: null, spsRewritten: null,
      encoder: 'unknown', decoder: 'unknown',
      e2e: [], ack: [], gaps: [], arrival: [], kbps: [], encode: [], line: [], buffer: [], decode: [], frameDecode: [],
      read: [], appendFrames10: [], head: [], jumpGap: [],
    }
    const streak = []
    let nextPaint = 0, tick, sampleTimer, deadline, closeTrack, videoEncoder
    let id = 0, mediaId = 0, lastEncoded = 0, recovery = true, lastKey = 0, init, profile, byteCount = 0
    let opened, firstFrame, lastFrame, lastPresentedAt, lastSeen, offset, clockBest = Infinity
    let outbound, dropBase, finished = false, finishAt, flashAt, lastFlash = -1
    let taggedStamp, firstDraw, lastDraw
    let resolve
    const result = new Promise(done => { resolve = done })
    let completion

    function finish(status, immediate = false) {
      if (finished) return completion
      finished = true
      cancelAnimationFrame(tick)
      clearTimeout(deadline)
      clearInterval(sampleTimer)
      completion = (async () => {
        if (!immediate && p.sent) await new Promise(done => setTimeout(done, 300))
        if (videoEncoder && videoEncoder.state !== 'closed') videoEncoder.close()
        if (closeTrack) closeTrack.stop()
        pc.close()
        if (!immediate) {
          if (!p.sent && firstDraw !== undefined) {
            p.sent = id
            p.firstSent = firstDraw
            p.lastSent = lastDraw
          }
          const timings = p.sent ? wire.phaseTiming(p) : { fps10: 0, freezes: 0, gaps: null }
          if (timings.worst && (!worstGap || worstGap[0] < timings.worst[0])) worstGap = timings.worst
          const { sent, shown, dropped, width, decodedHeight, minWidth, minHeight, jumps, seekLimit, rateChanges, startup, steady, reorder, dpb, spsRewritten,
            encoder, decoder, phase, scene, mode, height, rate, stride } = p
          await wire.json(key + '/phase', {
            status, sent, shown, dropped, width, decodedHeight, minWidth, minHeight, jumps, seekLimit, rateChanges, startup, steady, reorder, dpb, spsRewritten,
            encoder, decoder, phase, scene, mode, height, rate, stride,
            fps10: timings.fps10, freezes: timings.freezes, clockRtt: Number.isFinite(clockBest) ? ms(clockBest) : null,
            gaps: timings.gaps, worstAt: timings.worst ? ms(timings.worst[1] - runAt) : null, reads: p.read.length,
            e2e: bounds(p.e2e), ack: bounds(p.ack), arrival: bounds(p.arrival), kbps: bounds(p.kbps),
            encode: bounds(p.encode), line: bounds(p.line), buffer: bounds(p.buffer), decode: bounds(p.decode),
            frameDecode: bounds(p.frameDecode), read: bounds(p.read), head: bounds(p.head),
            decoderFrames10: bounds((p.frameDecode.length ? p.frameDecode : p.decode).map(duration => duration * 0.6)),
            appendFrames10: bounds(p.appendFrames10), jumpGap: bounds(p.jumpGap),
          })
        }
        resolve(true)
      })().catch(() => resolve(false))
      return completion
    }
    stopPart = finish

    function steady(shown, gap) {
      if (p.steady !== null || shown < opened) return
      if (gap > 100) streak.length = 0
      streak.push(shown)
      while (streak.length > 1 && shown - streak[1] >= 1000) streak.shift()
      const elapsed = shown - streak[0]
      if (elapsed >= 1000 && (streak.length - 1) * 1000 >= 58 * elapsed) p.steady = ms(shown - opened)
    }

    function receive(event) {
      if (typeof event.data !== 'string' || event.data.length > 340) return
      let row
      try { row = JSON.parse(event.data) } catch (_) { return }
      if (!Array.isArray(row)) return
      const now = performance.now()
      if (row[0] === 'tv') identity = row
      if (row[0] === 'key') recovery = true
      if (row[0] === 'fault') void finish('media')
      if (row[0] === 'clock' && Number.isFinite(row[1]) && Number.isFinite(row[2])) {
        const rtt = now - row[1]
        if (rtt >= 0 && rtt < clockBest) {
          clockBest = rtt
          roundTrip = Math.min(roundTrip, rtt)
          offset = (row[1] + now) / 2 - row[2]
        }
      }
      if (row[0] === 'decode') {
        if (row[4] === 'yes' || row[4] === 'no') p.decoder = decoder = row[4]
        if (p.sent && flashAt === undefined) {
          if (row[1] >= 0) p.buffer.push(row[1])
          if (row[2] >= 0) p.decode.push(row[2])
          if (row[3] >= 0 && dropBase !== undefined) p.dropped = Math.max(0, row[3] - dropBase)
        } else if (row[3] >= 0 && !p.sent) dropBase = row[3]
        return
      }
      if (row[0] === 'playback' && mse) {
        if (Number.isInteger(row[1]) && row[1] >= 0) p.jumps = Math.max(p.jumps, row[1])
        if (Number.isInteger(row[2]) && row[2] >= 80 && row[2] <= 250) p.seekLimit = Math.max(p.seekLimit || 0, row[2])
        if (Number.isInteger(row[3]) && row[3] >= 0) p.rateChanges = Math.max(p.rateChanges || 0, row[3])
        return
      }
      if (row[0] !== 'frame' || !Number.isFinite(row[2]) ||
          (lastPresentedAt !== undefined && row[2] <= lastPresentedAt)) return
      const stamp = stamps.get(row[1])
      if (stamp) taggedStamp = stamp
      const seen = offset === undefined ? now : row[2] + offset
      const gap = lastPresentedAt === undefined ? 0 : row[2] - lastPresentedAt
      const priorSeen = lastSeen
      lastPresentedAt = row[2]
      lastSeen = seen
      lastFrame = now
      if (firstFrame === undefined) {
        firstFrame = now
        finishAt = now + PACE
        p.startup = ms(now - opened)
        if (startup === null) startup = p.startup
      }
      if (gap > 0 && (!worstGap || gap > worstGap[0])) worstGap = [gap, priorSeen]
      steady(seen, gap)
      if (Number.isFinite(row[10])) p.jumpGap.push(row[10])
      if (!p.sent || seen < p.firstSent || seen > p.lastSent + 300 || (taggedStamp && !taggedStamp.measured)) return
      // The flash period has its own physical clock reference.
      if (flashAt !== undefined && seen >= flashAt + 300) return
      p.shown++
      p.width = row[5]
      p.decodedHeight = row[6]
      p.minWidth = Math.min(p.minWidth || p.width, p.width)
      p.minHeight = Math.min(p.minHeight || p.decodedHeight, p.decodedHeight)
      if (Number.isFinite(row[7])) p.read.push(row[7])
      if (stamp) {
        p.ack.push(now - stamp.at)
        if (offset !== undefined) {
          p.e2e.push(seen - stamp.at)
          if (row[3] > 0) p.arrival.push(row[3] + offset - stamp.at)
        }
      }
      if (Number.isFinite(row[4]) && row[4] >= 0) p.frameDecode.push(row[4] * 1000)
      if (Number.isFinite(row[8])) p.appendFrames10.push(row[8] * 0.6)
      if (Number.isFinite(row[9])) p.head.push(row[9])
      if (p.lastSeen !== undefined) {
        const within = row[2] - p.lastPresentation
        if (within > 0) p.gaps.push(within)
        if (within > 100) p.freezes++
        if (!p.worst || within > p.worst[0]) p.worst = [within, p.lastSeen]
      } else p.firstSeen = seen
      p.lastSeen = seen
      p.lastPresentation = row[2]
    }

    let previousSample
    async function sample() {
      const now = performance.now()
      wire.send(control, ['clock', now])
      if (mse && previousSample && p.sent && flashAt === undefined) {
        p.kbps.push(8 * byteCount / (now - previousSample))
      }
      previousSample = now
      byteCount = 0
      const stats = await pc.getStats()
      if (finished) return
      stats.forEach(row => {
        if (row.type === 'transport' && p.sent && flashAt === undefined) {
          const pair = stats.get(row.selectedCandidatePairId)
          if (pair && pair.currentRoundTripTime >= 0) p.line.push(500 * pair.currentRoundTripTime)
        }
        if (mse || row.type !== 'outbound-rtp' || (row.kind || row.mediaType) !== 'video') return
        const before = outbound
        outbound = row
        if (row.framesEncoded > 0 && stats.get(row.codecId)?.mimeType.toLowerCase() === 'video/h264') codec = 'h264'
        const implementation = wire.hardware(row, 'encoder')
        if (implementation !== 'unknown') p.encoder = encoder = implementation
        if (!before || !p.sent || flashAt !== undefined) return
        const frames = row.framesEncoded - before.framesEncoded
        const time = row.totalEncodeTime - before.totalEncodeTime
        if (frames > 0 && time >= 0) p.encode.push(1000 * time / frames)
        const elapsed = row.timestamp - before.timestamp
        if (elapsed > 0 && row.bytesSent >= before.bytesSent) p.kbps.push(8 * (row.bytesSent - before.bytesSent) / elapsed)
      })
    }

    function encoded(chunk, meta) {
      if (finished) return
      try {
        const sequence = Math.round(chunk.timestamp * 60 / 1000000) + 1
        if (sequence <= lastEncoded) throw new Error('AVC output reordered')
        const stamp = stamps.get(sequence)
        if (!stamp) throw new Error('unknown AVC timestamp')
        lastEncoded = sequence
        if (meta.decoderConfig?.description) {
          const fixed = mp4.lowDelayConfig(meta.decoderConfig.description)
          p.reorder = 0
          p.spsRewritten = Math.max(p.spsRewritten || 0, Number(fixed.rewritten))
          p.dpb = fixed.buffer
          profile = Number.parseInt(fixed.codec.slice(5), 16)
          init = mp4.init(width, height, fixed.avcc)
        }
        const sample = new Uint8Array(chunk.byteLength)
        chunk.copyTo(sample)
        const picture = mp4.lowDelaySample(sample)
        if (!init || (recovery && !picture.idr)) return
        if (stamp.measured) p.encode.push(performance.now() - stamp.queued)
        // Keep the fragment timeline consecutive when the encoder omits an input.
        const fragment = mp4.fragment(mediaId + 1, picture.data, picture.idr)
        const sent = media.send(data, mediaId + 1, sequence, fragment, picture.idr ? init : null, profile)
        if (sent) {
          mediaId++
          byteCount += picture.data.length
          codec = 'h264'
        }
        if (picture.idr) lastKey = sequence
        recovery = !sent
      } catch (_) { void finish('h264') }
    }

    function draw(at) {
      if (finished) return
      if (at >= endAt) return void finish('timeout')
      if (at + 0.8 < nextPaint) { tick = requestAnimationFrame(paint); return }
      nextPaint = Math.max(at, nextPaint + FRAME)
      const elapsed = at - opened
      if (flashAt === undefined) {
        if (elapsed > (startup === null ? 8000 : 3600) && lastFrame === undefined) return void finish('no-picture')
        if (lastFrame !== undefined && at - lastFrame > 1350) return void finish('stall')
        if (elapsed > 2100 && p.e2e.length >= 10 && p.e2e.slice(-10).every(n => n > 500)) return void finish('slow')
        if (finishAt !== undefined && at >= finishAt) {
          if (probe || flashes || p.shown < 45 || endAt - at < FLASHES * FLASH_PERIOD + 1200) return void finish(p.shown ? 'ok' : 'no-picture')
          flashAt = at
        }
      }
      if (flashAt !== undefined) {
        const elapsedFlash = at - flashAt
        const flash = Math.floor(elapsedFlash / FLASH_PERIOD)
        if (flash >= FLASHES) return void finish('ok')
        g.fillStyle = '#11212c'
        g.fillRect(0, 0, width, height)
        if (elapsedFlash % FLASH_PERIOD < 67) {
          g.fillStyle = '#fff'
          g.fillRect(width * 0.38, height * 0.38, width * 0.24, height * 0.24)
          if (flash !== lastFlash) { lastFlash = flash; flashes++; click() }
        }
      } else if (lantern) drawLantern(elapsed, at)
      else pattern(elapsed)
      const sequence = ++id
      firstDraw ??= at
      lastDraw = at
      const stamp = { at, queued: performance.now(), measured: firstFrame !== undefined &&
        at - firstFrame >= WARM && flashAt === undefined }
      stamps.set(sequence, stamp)
      stamps.delete(sequence - 420)
      if (stamp.measured) {
        if (p.sent++ === 0) p.firstSent = stamp.at
        p.lastSent = stamp.at
      }
      if (!mse) wire.band(g, width, sequence)
      else if (videoEncoder.encodeQueueSize < 3 && data.readyState === 'open') {
        const frame = new VideoFrame(canvas, { timestamp: Math.round((sequence - 1) * 1000000 / 60) })
        try { videoEncoder.encode(frame, { keyFrame: recovery || sequence - lastKey >= 60 }) }
        finally { frame.close() }
      }
      tick = requestAnimationFrame(paint)
    }

    function paint(at) {
      try { draw(at) } catch (_) { void finish('stage') }
    }

    async function setup() {
      canvas.width = width
      canvas.height = height
      cueSent = false
      if (lantern) lantern.view({ step: 'play', people: 1, stageNumber: index })
      if (mse) {
        // A launchd service can't open the Mac's hardware encoder (it says it can, then fails at the first picture), and
        // the processor is as quick: 8 ms a picture at 1080p on an M4, 10 ms at p95.
        const config = { codec: 'avc1.42002a', width, height, bitrate: rate * 1000000, framerate: 60,
          latencyMode: 'realtime', hardwareAcceleration: 'prefer-software', avc: { format: 'avc' } }
        if (!root.VideoEncoder || !(await VideoEncoder.isConfigSupported(config)).supported) return void finish('h264')
        if (finished) return
        videoEncoder = new VideoEncoder({ output: encoded, error: () => finish('encoder') })
        videoEncoder.configure(config)
      } else {
        pattern(0)
        closeTrack = canvas.captureStream(60).getVideoTracks()[0]
        closeTrack.contentHint = 'motion'
        const transceiver = pc.addTransceiver(closeTrack, { direction: 'sendonly',
          sendEncodings: [{ maxFramerate: 60, maxBitrate: rate * 1000000 }] })
        const supported = RTCRtpSender.getCapabilities('video').codecs.filter(item =>
          item.mimeType.toLowerCase() === 'video/h264' && /profile-level-id=42e0/i.test(item.sdpFmtpLine))
        if (!supported.length) return void finish('h264')
        transceiver.setCodecPreferences(supported)
        const params = transceiver.sender.getParameters()
        params.degradationPreference = 'maintain-resolution'
        await transceiver.sender.setParameters(params)
      }
      control.onmessage = receive
      function begin() {
        if (finished || opened !== undefined || control.readyState !== 'open' || (data && data.readyState !== 'open')) return
        clearTimeout(deadline)
        opened = performance.now()
        deadline = setTimeout(() => finish('timeout'), Math.max(0, endAt - opened))
        sampleTimer = setInterval(() => sample().catch(() => {}), 240)
        wire.send(control, ['clock', opened])
        tick = requestAnimationFrame(paint)
      }
      control.onopen = begin
      if (data) data.onopen = begin
      await pc.setLocalDescription(await pc.createOffer())
      if (pc.iceGatheringState !== 'complete') await new Promise(done => {
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done() }
      })
      if (finished) return
      await wire.json(key + '/offer', { sdp: pc.localDescription.sdp, phase: index })
      while (!finished && performance.now() < endAt) {
        const answer = await wire.json(key + '/answer')
        if (finished) return
        if (answer.sdp && answer.phase === index) {
          await pc.setRemoteDescription({ type: 'answer', sdp: mse ? answer.sdp : wire.startFast(answer.sdp, rate) })
          return
        }
        await new Promise(done => setTimeout(done, 100))
      }
    }
    deadline = setTimeout(() => finish('timeout'), Math.min(index ? 4800 : 6500, Math.max(0, endAt - performance.now())))
    void setup().catch(() => finish('stage'))
    return result
  }

  async function run() {
    let error = 'stage'
    try {
      const config = await wire.json(key + '/config')
      const at = performance.now()
      endAt = at + config.ms - 3800
      runAt = at + config.ms - config.windowMs
      videoEncode = config.videoEncode
      const gl = document.createElement('canvas').getContext('webgl')
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info')
        if (ext) graphics = /metal/i.test(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) ? 'metal' : 'other'
        const lose = gl.getExtension('WEBGL_lose_context')
        if (lose) lose.loseContext()
      }
      if (root.HafaLanternScene) {
        lantern = root.HafaLanternScene.create(lanternHost, { sound: () => {}, quality: 3 })
        if (!lantern.isReady()) { lantern.close(); lantern = null }
      }
      if (!config.probe) {
        try { audio = new AudioContext(); audio.resume().catch(() => {}) } catch (_) {}
      }
      error = 'ok'
      for (const [index, settings] of config.parts.entries()) {
        if (performance.now() > endAt - 700) { error = 'timeout'; break }
        if (!(await trial(settings, index, config.probe))) { error = 'stage'; break }
      }
      if (error === 'ok' && startup === null) error = 'no-picture'
    } catch (_) { error = 'stage' }
    await wire.json(key + '/result', {
      error, encoder, decoder, graphics, codec, startup, videoEncode, flashes, clicks,
      worstGap: worstGap ? ms(worstGap[0]) : null, worstAt: worstGap ? ms(worstGap[1] - runAt) : null,
      stageCores: navigator.hardwareConcurrency || 0, tvCores: identity ? identity[1] : 0,
      clock: identity && identity[2] ? 'presented' : 'sampled',
      clockRtt: Number.isFinite(roundTrip) ? ms(roundTrip) : null, lantern: !!lantern,
    }).catch(() => {})
  }
  void run()
}(window, window.HafaStageWire, window.HafaStageMp4, window.HafaStageMedia))
