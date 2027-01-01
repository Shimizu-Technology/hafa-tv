/* The private stage draws at the browser's refresh rate and labels every captured picture. */
(function (root, wire) {
  'use strict'
  const canvas = document.querySelector('canvas')
  const g = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
  const lanternHost = document.querySelector('#lantern')
  const PACE = 3000
  const WARM_MS = 450
  const FLASH_PERIOD = 400
  const FLASHES = 20
  const phases = ['pattern', 'lantern'].flatMap(scene => [720, 1080].flatMap(height => [6, 10, 15].map(rate => ({
    scene, height, rate, gaps: [], end: [], arrival: [], ack: [], kbps: [], encode: [], line: [], buffer: [], decode: [], frameDecode: [],
    sent: 0, shown: 0, freezes: 0, dropped: 0, width: 0, decodedHeight: 0,
  }))))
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

  function configure(height) {
    if (canvas.height === height) return
    canvas.width = height === 720 ? 1280 : 1920
    canvas.height = height
  }

  function bounds(values) {
    if (!values.length) return null
    values.sort((a, b) => a - b)
    const mid = Math.floor(values.length / 2)
    const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
    const ms = value => Math.max(0, Math.min(60000, Math.round(value)))
    return [ms(median), ms(values[Math.ceil(values.length * 0.95) - 1]), ms(values[values.length - 1])]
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
    const rows = phases.filter(p => p.sent).map(p => ({
      scene: p.scene, height: p.height, rate: p.rate, sent: p.sent, shown: p.shown,
      fps10: p.gaps.length && p.lastShown > p.firstShown ? Math.round(10000 * p.gaps.length / (p.lastShown - p.firstShown)) : 0,
      freezes: p.freezes, dropped: p.dropped, width: p.width, decodedHeight: p.decodedHeight,
      e2e: bounds(p.end), ack: bounds(p.ack), gaps: bounds(p.gaps),
      arrival: bounds(p.arrival), kbps: bounds(p.kbps), encode: bounds(p.encode), line: bounds(p.line), buffer: bounds(p.buffer),
      decode: bounds(p.decode), frameDecode: bounds(p.frameDecode),
    }))
    if (error === 'ok' && !rows.some(row => row.shown > 0)) error = 'no-picture'
    await wire.json(key + '/result', {
      error, rows, encoder, decoder, graphics, codec, startup, videoEncode, flashes, clicks, stageCores: navigator.hardwareConcurrency || 0,
      tvCores: identity ? identity[1] : 0, clock: identity && identity[2] ? 'presented' : 'sampled',
      clockRtt: Number.isFinite(roundTrip) ? Math.round(roundTrip) : null, lantern: !!lantern,
    }).catch(() => {})
    wire.send(channel, ['done'])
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
    if (row[0] === 'frame' && Number.isFinite(row[2]) && row[1] > lastId) {
      const sent = stamps.get(row[1])
      if (!sent) return
      stamps.delete(row[1])
      lastId = row[1]
      if (started === undefined) {
        startup = Math.round(now - opened)
        started = now + 250
      }
      const p = sent.phase
      if (!p) return
      p.shown++
      p.width = row[5]
      p.decodedHeight = row[6]
      p.ack.push(now - sent.at)
      if (offset !== undefined) {
        p.end.push(row[2] + offset - sent.at)
        if (row[3] > 0) p.arrival.push(row[3] + offset - sent.at)
      }
      if (row[4] > 0) p.frameDecode.push(row[4] * 1000)
      if (p.lastShown !== undefined) {
        const gap = row[2] - p.lastShown
        if (gap > 0) p.gaps.push(gap)
        if (gap > 100) p.freezes++
      } else p.firstShown = row[2]
      p.lastShown = row[2]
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
    phase = next
    outboundBefore = null
    cueSent = false
    if (next.scene === 'lantern') lantern.view({ step: 'play', people: 1, stageNumber: phases.indexOf(next) })
    configure(next.height)
    next.warmAt = at + WARM_MS
    const params = sender.getParameters()
    params.degradationPreference = 'maintain-framerate'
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
      if (started === undefined && at - opened > 8500) return finish('no-picture')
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
    capture(phase && at >= phase.warmAt ? phase : null)
  }

  function capture(sampled) {
    wire.band(g, canvas.width, ++id)
    if (sampled) sampled.sent++
    stamps.set(id, { at: performance.now(), phase: sampled })
    stamps.delete(id - 120)
    tick = requestAnimationFrame(draw)
  }

  async function connect() {
    const config = await wire.json(key + '/config')
    probe = config.probe
    videoEncode = config.videoEncode
    endAt = performance.now() + config.ms - 4000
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
    else if (!lantern) phases.splice(6)
    track = canvas.captureStream(60).getVideoTracks()[0]
    track.contentHint = 'motion'
    const transceiver = pc.addTransceiver(track, { direction: 'sendonly', sendEncodings: [{ maxFramerate: 60, maxBitrate: 6000000 }] })
    sender = transceiver.sender
    const codecs = RTCRtpSender.getCapabilities('video').codecs.filter(codec =>
      codec.mimeType.toLowerCase() === 'video/h264' && /profile-level-id=42/i.test(codec.sdpFmtpLine))
    if (!codecs.length) return finish('h264')
    transceiver.setCodecPreferences(codecs)
    channel.onmessage = receive
    connectTimer = setTimeout(() => finish('timeout'), Math.min(config.ms - 4000, 11000))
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
        await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
        return
      }
      await new Promise(resolve => setTimeout(resolve, 130))
    }
    return finish('timeout')
  }
  connect().catch(() => finish('stage'))
}(window, window.HafaStageWire))
