/* The private stage draws at the browser's refresh rate and labels every captured picture. */
(function (root, wire) {
  'use strict'
  const canvas = document.querySelector('canvas')
  const g = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
  const lanternHost = document.querySelector('#lantern')
  const PACE = 2500
  const WARM_MS = 450
  const FLASH_PERIOD = 400
  const FLASHES = 20
  function windowFor(scene, height, rate, stride = 1) {
    return {
      scene, height, rate, stride, gaps: [], end: [], arrival: [], ack: [], kbps: [], encode: [],
      line: [], buffer: [], decode: [], frameDecode: [], read: [], streak: [],
      sent: 0, shown: 0, presented: 0, freezes: 0, dropped: 0, width: 0, decodedHeight: 0,
      minWidth: 0, minHeight: 0, steady: null,
    }
  }
  const phases = ['pattern', 'lantern'].flatMap(scene =>
    [[720, 6], [720, 10], [1080, 6], [1080, 10], [1080, 15]].map(([height, rate]) => windowFor(scene, height, rate)))
  const posts = []
  const key = location.pathname
  const pc = new RTCPeerConnection({ iceServers: [] })
  const channel = pc.createDataChannel('stage', { ordered: false, maxRetransmits: 0 })
  const stamps = new Map()
  let track, sender, lantern, phase, started, opened, startup = null, endAt, audio, closed = false, id = 0, tick, schedule
  let nextPaint = 0, videoEncode = 'unknown'
  let offset, roundTrip = Infinity, lastId = 0, outboundBefore, lastDropped, identity = null
  let probe = false, graphics = 'unknown', codec = 'unknown'
  let encoder = 'unknown', decoder = 'unknown', flashes = 0, clicks = 0
  let lastFlash = -1, connectTimer, finishing = false, cueSent = false
  let runAt, worstGap = null, lastStamp, lastPresentedAt, lastSeen, lastNative

  function configure(height) {
    if (canvas.height === height) return
    canvas.width = height === 720 ? 1280 : 1920
    canvas.height = height
  }

  const bounds = wire.bounds
  const ms = time => Math.min(60000, Math.max(0, Math.round(time)))

  function worst(gap, at) {
    if (gap > 0 && (!worstGap || gap > worstGap[0])) worstGap = [gap, at]
  }

  function endPhase(p) {
    if (!p || p.sealing || !p.sent) return
    p.sealing = true
    posts.push(new Promise(resolve => setTimeout(resolve, 300)).then(() => {
      p.sealed = true
      const timing = wire.phaseTiming(p)
      if (timing.worst) worst(...timing.worst)
      return wire.json(key + '/phase', {
        scene: p.scene, height: p.height, rate: p.rate, stride: p.stride,
        sent: p.sent, shown: p.shown, fps10: timing.fps10, presentedFps10: timing.presentedFps10,
        freezes: timing.freezes, dropped: p.dropped, width: p.width, decodedHeight: p.decodedHeight,
        minWidth: p.minWidth, minHeight: p.minHeight, steady: p.steady,
        worstAt: timing.worst ? ms(timing.worst[1] - runAt) : null, reads: p.read.length,
        e2e: bounds(p.end), ack: bounds(p.ack), gaps: timing.gaps,
        arrival: bounds(p.arrival), kbps: bounds(p.kbps), encode: bounds(p.encode), line: bounds(p.line),
        buffer: bounds(p.buffer), decode: bounds(p.decode), frameDecode: bounds(p.frameDecode), read: bounds(p.read),
      }).then(() => true, () => false)
    }))
  }

  function trackSteady(p, shown, native, gap) {
    if (p.steady !== null) return
    if (gap > 100) p.streak.length = 0
    const streak = p.streak
    streak.push([shown, native])
    while (streak.length > 1 && shown - streak[1][0] >= 1000) streak.shift()
    const elapsed = shown - streak[0][0]
    const count = native && streak[0][1] ? native - streak[0][1] : streak.length - 1
    if (elapsed >= 1000 && count * 1000 >= 58 * elapsed) p.steady = ms(shown - p.setAt)
  }

  function close() {
    if (closed) return
    closed = true
    clearInterval(schedule)
    clearTimeout(connectTimer)
    cancelAnimationFrame(tick)
    if (track) track.stop()
    pc.close()
    if (lantern) lantern.close()
    if (audio) audio.close().catch(() => {})
  }
  addEventListener('pagehide', close)

  async function finish(error) {
    if (closed || finishing) return
    finishing = true
    clearTimeout(connectTimer)
    cancelAnimationFrame(tick)
    clearInterval(schedule)
    endPhase(phase)
    const written = await Promise.all(posts)
    if (error === 'ok' && written.some(ok => !ok)) error = 'stage'
    if (error === 'ok' && startup === null) error = 'no-picture'
    await wire.json(key + '/result', {
      error, encoder, decoder, graphics, codec, startup, videoEncode, flashes, clicks,
      worstGap: worstGap ? ms(worstGap[0]) : null, worstAt: worstGap ? ms(worstGap[1] - runAt) : null,
      stageCores: navigator.hardwareConcurrency || 0,
      tvCores: identity ? identity[1] : 0, clock: identity && identity[2] ? 'presented' : 'sampled',
      clockRtt: Number.isFinite(roundTrip) ? Math.round(roundTrip) : null, lantern: !!lantern,
    }).catch(() => {})
    wire.send(channel, ['done', error])
    // The TV also stops on the signed route if this last, unreliable datagram is lost.
    setTimeout(close, 250)
  }

  function receive(event) {
    if (typeof event.data !== 'string' || event.data.length > 256) return
    let row
    try { row = JSON.parse(event.data) } catch (_) { return }
    if (!Array.isArray(row)) return
    const now = performance.now()
    if (row[0] === 'tv') identity = row
    if (row[0] === 'clock' && Number.isFinite(row[1]) && Number.isFinite(row[2])) {
      const rtt = now - row[1]
      if (rtt >= 0 && rtt < roundTrip) {
        roundTrip = rtt
        offset = (row[1] + now) / 2 - row[2]
      }
    }
    if (row[0] === 'frame') {
      if (!Number.isFinite(row[2]) || (lastPresentedAt !== undefined && row[2] <= lastPresentedAt)) return
      const decoded = row[1] > lastId ? stamps.get(row[1]) : null
      const native = Number.isInteger(row[7]) && row[7] > 0 ? row[7] : 0
      const nativeDelta = native && lastNative ? Math.max(1, native - lastNative) : 1
      const seen = offset === undefined ? now : row[2] + offset
      const gap = lastPresentedAt === undefined ? 0 : row[2] - lastPresentedAt
      if (lastSeen !== undefined) worst(gap, lastSeen)
      lastPresentedAt = row[2]
      lastSeen = seen
      lastNative = native
      const previous = lastStamp
      if (decoded) {
        lastId = row[1]
        lastStamp = decoded
        if (started === undefined) {
          startup = Math.round(now - opened)
          started = now + 250
        }
      }
      // Unread callbacks inherit the latest visible tag. Warm-up and the phase end
      // grace keep the few callbacks around a resolution change out of timing.
      const p = lastStamp?.phase
      if (!p || p.sealed) return
      trackSteady(p, seen, native, gap)
      if (!lastStamp.measured || seen > p.lastSent + 300) return
      p.shown++
      if (native) p.presented += previous?.phase === p && previous.measured ? nativeDelta : 1
      p.width = row[5]
      p.decodedHeight = row[6]
      p.minWidth = Math.min(p.minWidth || p.width, p.width)
      p.minHeight = Math.min(p.minHeight || p.decodedHeight, p.decodedHeight)
      if (row[8] !== null && Number.isFinite(row[8])) p.read.push(row[8])
      if (decoded) {
        p.ack.push(now - decoded.at)
        if (offset !== undefined) {
          p.end.push(seen - decoded.at)
          if (row[3] > 0) p.arrival.push(row[3] + offset - decoded.at)
        }
      }
      if (row[4] > 0) p.frameDecode.push(row[4] * 1000)
      if (p.lastSeen !== undefined) {
        const within = row[2] - p.lastPresentation
        if (within > 0) p.gaps.push(within)
        if (within > 100) p.freezes++
        if (!p.worst || within > p.worst[0]) p.worst = [within, p.lastSeen]
      } else p.firstSeen = seen
      p.lastSeen = seen
      p.lastPresentation = row[2]
    }
    if (row[0] === 'decode') {
      if (row[4] !== 'unknown') decoder = row[4]
      if (phase && performance.now() >= phase.warmAt) {
        if (row[1] >= 0) phase.buffer.push(row[1])
        if (row[2] >= 0) phase.decode.push(row[2])
        if (row[3] >= 0 && lastDropped !== undefined) phase.dropped += Math.max(0, row[3] - lastDropped)
      }
      if (row[3] >= 0) lastDropped = row[3]
    }
  }

  async function sample() {
    wire.send(channel, ['clock', performance.now()])
    const p = phase
    const stats = await pc.getStats()
    if (closed) return
    stats.forEach(row => {
      if (row.type === 'outbound-rtp' && (row.kind || row.mediaType) === 'video') {
        const before = outboundBefore
        outboundBefore = row
        const format = stats.get(row.codecId)
        if (format && format.mimeType.toLowerCase() === 'video/h264' && row.framesEncoded > 0) codec = 'h264'
        const hardware = wire.hardware(row, 'encoder')
        if (hardware !== 'unknown') encoder = hardware
        if (p && p === phase && performance.now() >= p.warmAt && before) {
          const frames = row.framesEncoded - before.framesEncoded
          const time = row.totalEncodeTime - before.totalEncodeTime
          if (frames > 0 && time >= 0) p.encode.push(1000 * time / frames)
          const elapsed = row.timestamp - before.timestamp
          const bytes = row.bytesSent - before.bytesSent
          if (elapsed > 0 && bytes >= 0) p.kbps.push(8 * bytes / elapsed)
        }
      }
      if (row.type === 'transport' && p && p === phase && performance.now() >= p.warmAt) {
        const pair = stats.get(row.selectedCandidatePairId)
        if (pair && pair.currentRoundTripTime >= 0) p.line.push(500 * pair.currentRoundTripTime)
      }
    })
  }

  function change(next, at) {
    endPhase(phase)
    phase = next
    next.setAt = at
    outboundBefore = null
    cueSent = false
    if (next.scene === 'lantern') lantern.view({ step: 'play', people: 1, stageNumber: phases.indexOf(next) })
    configure(next.height)
    next.warmAt = at + WARM_MS
    const params = sender.getParameters()
    params.degradationPreference = 'maintain-resolution' // At home there's room for it. Smaller pictures would hide that there isn't.
    params.encodings[0].maxBitrate = next.rate * 1000000
    params.encodings[0].maxFramerate = 60
    // serialize changes by phase, and fail this check if the encoder cannot accept the requested cap
    sender.setParameters(params).catch(() => finish('bitrate'))
  }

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

  function draw(at) {
    if (closed) return
    if (at >= endAt) return finish('timeout')
    if (at + 0.8 < nextPaint) {
      tick = requestAnimationFrame(draw)
      return
    }
    nextPaint = Math.max(at, nextPaint + 1000 / 60)
    if (started === undefined || at < started) {
      if (started === undefined && at - opened > 14000) return finish('no-picture')
      pattern(at - opened)
      capture(null)
      return
    }
    const elapsed = Math.max(0, at - started)
    const index = Math.floor(elapsed / PACE)
    const next = phases[index]
    if (next) {
      if (phase !== next) change(next, at)
      if (next.scene === 'lantern') drawLantern(elapsed % PACE, at)
      else pattern(elapsed % PACE)
    } else {
      if (probe) return finish('ok')
      endPhase(phase)
      phase = null
      const elapsedFlashes = elapsed - phases.length * PACE
      const flash = Math.floor(elapsedFlashes / FLASH_PERIOD)
      if (flash >= FLASHES) return finish('ok')
      g.fillStyle = '#11212c'
      g.fillRect(0, 0, canvas.width, canvas.height)
      if (elapsedFlashes % FLASH_PERIOD < 65) {
        g.fillStyle = '#fff'
        g.fillRect(canvas.width * 0.38, canvas.height * 0.38, canvas.width * 0.24, canvas.height * 0.24)
        if (flash !== lastFlash) { lastFlash = flash; flashes++; click() }
      }
    }
    capture(phase, !!phase && at >= phase.warmAt)
  }

  function capture(current, measured) {
    const at = performance.now()
    wire.band(g, canvas.width, ++id | (current?.stride === 4 ? 32768 : 0))
    if (measured) {
      if (current.sent++ === 0) current.firstSent = at
      current.lastSent = at
    }
    stamps.set(id, { at, phase: current, measured })
    stamps.delete(id - 420)
    tick = requestAnimationFrame(draw)
  }

  async function connect() {
    const config = await wire.json(key + '/config')
    probe = config.probe
    videoEncode = config.videoEncode
    const at = performance.now()
    endAt = at + config.ms - 4000
    runAt = at + config.ms - config.windowMs
    const gl = document.createElement('canvas').getContext('webgl')
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      if (ext) graphics = /metal/i.test(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) ? 'metal' : 'other'
      const lose = gl.getExtension('WEBGL_lose_context')
      if (lose) lose.loseContext()
    }
    configure(720)
    if (root.HafaLanternScene) {
      lantern = root.HafaLanternScene.create(lanternHost, { sound: () => {}, quality: 3 })
      if (lantern.isReady()) lantern.view({ step: 'play', people: 1 })
      else { lantern.close(); lantern = null }
    }
    if (probe) phases.splice(1)
    else {
      if (!lantern) phases.splice(5)
      phases.push(windowFor(lantern ? 'lantern' : 'pattern', 1080, 10, 4))
    }
    track = canvas.captureStream(60).getVideoTracks()[0]
    track.contentHint = 'motion'
    const transceiver = pc.addTransceiver(track, { direction: 'sendonly', sendEncodings: [{ maxFramerate: 60, maxBitrate: 6000000 }] })
    sender = transceiver.sender
    const codecs = RTCRtpSender.getCapabilities('video').codecs.filter(codec =>
      codec.mimeType.toLowerCase() === 'video/h264' && /profile-level-id=42/i.test(codec.sdpFmtpLine))
    if (!codecs.length) return finish('h264')
    transceiver.setCodecPreferences(codecs)
    channel.onmessage = receive
    connectTimer = setTimeout(() => finish('timeout'), Math.min(config.ms - 4000, 14000))
    channel.onopen = () => {
      if (closed || finishing) return
      clearTimeout(connectTimer)
      try { audio = new AudioContext(); audio.resume().catch(() => {}) } catch (_) {}
      opened = performance.now()
      schedule = setInterval(() => sample().catch(() => {}), 300)
      wire.send(channel, ['clock', performance.now()])
      tick = requestAnimationFrame(draw)
    }
    await pc.setLocalDescription(await pc.createOffer())
    if (pc.iceGatheringState !== 'complete') {
      await new Promise(resolve => {
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') resolve() }
      })
    }
    if (finishing || closed) return
    await wire.json(key + '/offer', { sdp: pc.localDescription.sdp })
    while (!closed && performance.now() < endAt) {
      const answer = await wire.json(key + '/answer')
      if (answer.sdp) {
        await pc.setRemoteDescription({ type: 'answer', sdp: wire.startFast(answer.sdp) })
        return
      }
      await new Promise(resolve => setTimeout(resolve, 130))
    }
    return finish('timeout')
  }
  connect().catch(() => finish('stage'))
}(window, window.HafaStageWire))
