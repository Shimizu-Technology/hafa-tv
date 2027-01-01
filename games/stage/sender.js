/* The staged renderer opens a separate peer for every measured setting. */
(function (root, wire, mp4, media) {
  'use strict'
  const canvas = document.querySelector('canvas')
  const g = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
  const lanternHost = document.querySelector('#lantern')
  const key = location.pathname
  const WARM = 400
  const WALK_MS = 1500
  const FLASH_PERIOD = 400
  const FLASHES = 20
  let lantern, audio, cueSent
  let runAt, endAt, worstGap, identity, startup = null, roundTrip = Infinity
  let runClock = 'sampled'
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

  async function trial(settings, index, probe, phaseEnd, lastPart) {
    const { mode, width, height, rate, fps, duration, tiles } = settings
    const mse = mode === 'mse'
    const walking = settings.walk === 'on'
    const frameMs = 1000 / fps
    const catching = settings.catch !== null && !!settings.catch
    const paced = mse && (settings.catch === 'rate' || settings.catch === 'prefill' || settings.steer === 'on')
    const prefill = settings.catch === 'prefill'
    const codecName = settings.codec === 'vp8' || settings.codec === 'vp9' ? settings.codec : 'h264'
    const pc = new RTCPeerConnection({ iceServers: [] })
    const control = pc.createDataChannel('stage', { ordered: false, maxRetransmits: 0 })
    const data = mse ? pc.createDataChannel('video', { ordered: false, maxRetransmits: 2 }) : null
    const stamps = new Map()
    const p = {
      phase: index, scene: lantern ? 'lantern' : 'pattern', mode, height, rate, stride: mse ? 0 : tiles > 1 ? 1 : 4,
      sent: 0, shown: 0, freezes: 0, dropped: tiles > 1 ? null : 0, width: 0, decodedHeight: 0, minWidth: 0, minHeight: 0,
      jumps: 0, seekLimit: null, rateChanges: null, startup: null, steady: null, reorder: null, dpb: null, spsRewritten: null,
      encoder: 'unknown', decoder: 'unknown',
      e2e: [], ack: [], gaps: [], arrival: [], kbps: [], encode: [], line: [], buffer: [], decode: [], frameDecode: [],
      read: [], appendFrames10: [], head: [], jumpGap: [], steps: [],
      clock: 'unknown', targetMs: null, fastDrops: null, prefillMs: null, gapRecovery: null,
      pixels: 'unknown', pixelMs: null,
      waits: null, totalFrames: null, counterStep: null, timeStep: null, holds: [],
    }
    const streak = []
    let nextPaint = 0, tick, burstTimer, sampleTimer, deadline, videoEncoder
    const captures = []
    let id = 0, mediaId = 0, lastEncoded = 0, recovery = true, lastKey = 0, init, profile, byteCount = 0
    let opened, firstFrame, lastFrame, lastPresentedAt, lastSeen, offset, clockBest = Infinity
    const outbound = new Map()
    let dropBase, finished = false, finishAt, flashAt, lastFlash = -1
    let firstDraw, lastDraw
    let step, walkIndex = 0, walkTarget = wire.walkTargets[0], hold = false
    let frameCount, gapUntil, gapRestart, meterMotion = 0, meterAt = -Infinity, holdComplete = false
    let resolve
    const result = new Promise(done => { resolve = done })
    let completion

    function finish(status, immediate = false) {
      if (finished) return completion
      finished = true
      cancelAnimationFrame(tick)
      clearTimeout(burstTimer)
      clearTimeout(deadline)
      clearInterval(sampleTimer)
      completion = (async () => {
        if (!immediate && walking && step && !step.saved) {
          saveStep(performance.now(), status === 'stall' ? 'freeze' : 'budget')
        }
        if (!immediate && p.sent) await new Promise(done => setTimeout(done, 280))
        if (videoEncoder && videoEncoder.state !== 'closed') videoEncoder.close()
        for (const capture of captures) capture.track.stop()
        pc.close()
        if (!immediate) {
          if (!p.sent && firstDraw !== undefined) {
            p.sent = id
            p.firstSent = firstDraw
            p.lastSent = lastDraw
          }
          const timings = p.sent ? wire.phaseTiming(p, fps, mse) : { fps10: 0, freezes: 0, gaps: null }
          if (mse) timings.gaps = p.motionGaps || null
          if (timings.worst && (!worstGap || worstGap[0] < timings.worst[0])) worstGap = timings.worst
          const { sent, shown, dropped, width, decodedHeight, minWidth, minHeight, jumps, seekLimit, rateChanges, startup, steady, reorder, dpb, spsRewritten,
            encoder, decoder, phase, scene, mode, height, rate, stride } = p
          const response = await wire.json(key + '/phase', {
            status, sent, shown, dropped, width, decodedHeight, minWidth, minHeight, jumps, seekLimit, rateChanges, startup, steady, reorder, dpb, spsRewritten,
            encoder, decoder, phase, scene, mode, height, rate, stride,
            fps10: timings.fps10, freezes: timings.freezes, clockRtt: Number.isFinite(clockBest) ? ms(clockBest) : null,
            gaps: timings.gaps, worstAt: timings.worst ? ms(timings.worst[1] - runAt) : null, reads: p.read.length,
            e2e: bounds(p.e2e), ack: bounds(p.ack), arrival: bounds(p.arrival), kbps: bounds(p.kbps),
            encode: bounds(p.encode), line: bounds(p.line), buffer: bounds(p.buffer), decode: bounds(p.decode),
            frameDecode: bounds(p.frameDecode), read: bounds(p.read), head: bounds(p.head),
            decoderFrames10: bounds((p.frameDecode.length ? p.frameDecode : p.decode).map(duration => duration * fps / 100)),
            appendFrames10: bounds(p.appendFrames10), jumpGap: bounds(p.jumpGap), steps: p.steps,
            clock: p.clock, targetMs: p.targetMs, fastDrops: p.fastDrops, prefillMs: p.prefillMs,
            gapRecovery: p.gapRecovery, pixels: p.pixels, pixelMs: p.pixelMs, holds: p.holds,
            waits: p.waits, totalFrames: p.totalFrames, counterStep: p.counterStep, timeStep: p.timeStep,
          })
          resolve(response)
        } else {
          resolve({})
        }
      })().catch(() => resolve(false))
      return completion
    }
    stopPart = finish

    function steady(shown, gap, count) {
      if (p.steady !== null || shown < opened) return
      if (gap > 100) streak.length = 0
      streak.push([shown, count])
      while (streak.length > 1 && shown - streak[1][0] >= 1000) streak.shift()
      const elapsed = shown - streak[0][0]
      if (elapsed >= 1000 && (count - streak[0][1]) * 1000 >= Math.ceil(fps * 0.96) * elapsed) p.steady = ms(shown - opened)
    }

    function newStep(at) {
      step = { at, freezeBase: p.freezes, shown: 0, last: at, end: [], head: [], pixels: 'unknown', pixelMs: null }
      sendTarget()
    }

    function saveStep(at, outcome) {
      const span = step.reached === undefined ? 0 : at - step.reached
      const sampleSpan = step.last - step.reached
      const rate = sampleSpan > 0 ? Math.round(step.shown * 10000 / sampleSpan) : null
      const head = bounds(step.head.length ? step.head : step.lastHead === undefined ? [] : [step.lastHead])
      const freezes = p.freezes - step.freezeBase
      const waits = step.waitBase === undefined ? 0 : step.waits - step.waitBase
      const drops = step.dropBase === undefined ? null : step.drops - step.dropBase
      const status = outcome || (freezes ? 'freeze' : waits ? 'waiting' : drops > 0 ? 'drops' :
        rate < Math.ceil(fps * 0.96) * 10 ? 'slow' :
        !head || head[0] > walkTarget + wire.targetSlop(walkTarget, fps) ? 'lag' : 'smooth')
      step.saved = true
      p.steps.push({
        target: walkTarget, fps10: rate, e2e: bounds(step.end), freezes, head, status, hold,
        waited: step.reached === undefined ? null : ms(step.reached - step.at), waits, drops, pixels: step.pixels, pixelMs: step.pixelMs,
        ms: ms(span),
      })
      return status
    }

    function sendTarget() {
      if (walking && walkIndex) wire.send(control, ['target', walkIndex, walkTarget, hold])
    }

    function finishStep(at, outcome) {
      const status = saveStep(at, outcome)
      if (hold) return void finish(status === 'smooth' ? 'ok' : 'slow')
      const best = p.steps.filter(item => item.status === 'smooth').at(-1)
      if (status === 'smooth' && walkIndex + 1 < wire.walkTargets.length) {
        walkIndex++
        walkTarget = wire.walkTargets[walkIndex]
      } else if (best) {
        hold = true
        walkIndex++
        walkTarget = best.target
      } else return void finish('slow')
      newStep(at)
    }

    function inTarget(head, target) {
      return Number.isFinite(head) && Math.abs(head - target) <= wire.targetSlop(target, fps)
    }

    function receive(event) {
      if (typeof event.data !== 'string' || event.data.length > 1024) return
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
          if (!mse && row[3] >= 0 && dropBase !== undefined) p.dropped = Math.max(0, row[3] - dropBase)
        } else if (row[3] >= 0 && !p.sent) dropBase = row[3]
        return
      }
      if (row[0] === 'playback' && mse) {
        if (Number.isInteger(row[1]) && row[1] >= 0) p.jumps = Math.max(p.jumps, row[1])
        if (Number.isInteger(row[2]) && row[2] >= 20 && row[2] <= 1500) p.seekLimit = Math.max(p.seekLimit || 0, row[2])
        if (Number.isInteger(row[3]) && row[3] >= 0) p.rateChanges = Math.max(p.rateChanges || 0, row[3])
        if (Number.isInteger(row[4]) && row[4] >= 0) p.fastDrops = Math.max(p.fastDrops || 0, row[4])
        return
      }
      if (row[0] === 'meter' && mse) {
        const [, motion, total, drops, waits, freezes, worst, worstAt, counterStep, timeStep, gaps, holds, at] = row
        if (!Number.isFinite(at) || at <= meterAt || !Array.isArray(holds)) return
        meterAt = at
        if (motion > meterMotion && firstFrame !== undefined) lastFrame = now
        meterMotion = motion
        if (flashAt !== undefined) return
        p.totalFrames = total
        p.dropped = drops
        p.waits = waits
        p.freezes = freezes
        p.counterStep = counterStep
        p.timeStep = timeStep
        p.motionGaps = gaps
        if (worst > 0) p.worst = [worst, offset === undefined ? now : worstAt + offset]
        p.holds = holds
        const firstReached = holds.find(item => item[1] !== null)
        if (firstReached && p.targetMs === null) p.targetMs = firstReached[1] + firstReached[3]
        holdComplete = (holds.at(-1)?.[2] ?? 0) >= settings.seconds * 1000
        return
      }
      if (row[0] === 'quality' && walking && step && step.reached !== undefined && !step.saved) {
        if (Number.isInteger(row[1])) step.waits = Math.max(step.waits, row[1])
        if (Number.isInteger(row[2])) step.drops = Math.max(step.drops, row[2])
        return
      }
      if (row[0] !== 'frame' || !Number.isFinite(row[2]) ||
          (lastPresentedAt !== undefined && row[2] <= lastPresentedAt)) return
      const stamp = stamps.get(row[1])
      const seen = offset === undefined ? now : row[2] + offset
      const gap = lastPresentedAt === undefined ? 0 : row[2] - lastPresentedAt
      const priorSeen = lastSeen
      const count = Number.isInteger(row[13]) && row[13] > 0 ? row[13] : (frameCount || 0) + 1
      const delta = frameCount === undefined ? 1 : Math.max(0, count - frameCount)
      frameCount = count
      p.clock = ['polled', 'presented'].includes(row[12]) ? row[12] : 'sampled'
      if (runClock !== 'polled' && p.clock !== 'sampled') runClock = p.clock
      lastPresentedAt = row[2]
      lastSeen = seen
      if (!mse || firstFrame === undefined) lastFrame = now
      if (firstFrame === undefined) {
        firstFrame = now
        if (!catching) finishAt = now + settings.seconds * 1000
        if (walking) newStep(now)
        p.startup = ms(now - opened)
        if (startup === null) startup = p.startup
      }
      if (!mse && gap > 0 && (!worstGap || gap > worstGap[0])) worstGap = [gap, priorSeen]
      steady(seen, mse ? 0 : gap, count)
      const desired = walking ? walkTarget : settings.behind
      const atTarget = inTarget(row[9], desired)
      if (p.targetMs === null && atTarget && !paced) {
        p.targetMs = ms(now - firstFrame)
        if (catching && !walking) finishAt = now + settings.seconds * 1000
      }
      const measuredLag = paced ? row[19] === true : !catching || p.targetMs !== null
      if (gapRestart !== undefined && p.gapRecovery === null && stamp?.at >= gapRestart && (paced ? measuredLag : atTarget)) {
        p.gapRecovery = ms(seen - gapRestart)
      }
      const pixels = ['yes', 'black', 'error'].includes(row[16]) ? row[16] : 'unknown'
      const pixelStamp = stamps.get(row[17])
      const pixelMs = pixels === 'yes' && pixelStamp && offset !== undefined && Number.isFinite(row[18])
        ? ms(row[18] + offset - pixelStamp.at) : null
      if (p.pixels === 'unknown' && pixels !== 'unknown') { p.pixels = pixels; p.pixelMs = pixelMs }
      if (Number.isFinite(row[10])) p.jumpGap.push(row[10])
      if (walking && step && !step.saved && row[11] === walkIndex && seen >= step.at) {
        if (Number.isFinite(row[9])) step.lastHead = row[9]
        if (step.pixels === 'unknown' && pixels !== 'unknown') { step.pixels = pixels; step.pixelMs = pixelMs }
        if (step.reached === undefined && atTarget) {
          step.reached = step.last = seen
          step.waitBase = row[14]
          if (Number.isInteger(row[15])) step.dropBase = row[15]
        } else if (step.reached !== undefined) {
          step.shown += delta
          step.last = seen
          if (Number.isFinite(row[9])) step.head.push(row[9])
          if (stamp && offset !== undefined) step.end.push(seen - stamp.at)
        }
        step.waits = Math.max(step.waits || 0, row[14] || 0)
        step.drops = Math.max(step.drops || 0, row[15] || 0)
      }
      if (!p.sent || seen < p.firstSent || seen > p.lastSent + frameMs) return
      // The flash period has its own physical clock reference.
      if (flashAt !== undefined && seen >= flashAt) return
      p.shown += delta
      p.width = row[5]
      p.decodedHeight = row[6]
      p.minWidth = Math.min(p.minWidth || p.width, p.width)
      p.minHeight = Math.min(p.minHeight || p.decodedHeight, p.decodedHeight)
      if (Number.isFinite(row[7])) p.read.push(row[7])
      if (stamp) {
        p.ack.push(now - stamp.at)
        if (offset !== undefined) {
          if (measuredLag) p.e2e.push(seen - stamp.at)
          if (row[3] > 0) p.arrival.push(row[3] + offset - stamp.at)
        }
      }
      if (Number.isFinite(row[4]) && row[4] >= 0) p.frameDecode.push(row[4] * 1000)
      if (Number.isFinite(row[8])) p.appendFrames10.push(row[8] * fps / 100)
      if (Number.isFinite(row[9]) && measuredLag) p.head.push(row[9])
      if (mse) return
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
      sendTarget()
      if (mse && previousSample && p.sent && flashAt === undefined) {
        p.kbps.push(8 * byteCount / (now - previousSample))
      }
      previousSample = now
      byteCount = 0
      const stats = await pc.getStats()
      if (finished) return
      let framesEncoded = 0, encodeTime = 0, videoKbps = 0, sampled = false
      stats.forEach(row => {
        if (row.type === 'transport' && p.sent && flashAt === undefined) {
          const pair = stats.get(row.selectedCandidatePairId)
          if (pair && pair.currentRoundTripTime >= 0) p.line.push(500 * pair.currentRoundTripTime)
        }
        if (mse || row.type !== 'outbound-rtp' || (row.kind || row.mediaType) !== 'video') return
        const before = outbound.get(row.id)
        outbound.set(row.id, row)
        if (row.framesEncoded > 0 && stats.get(row.codecId)?.mimeType.toLowerCase() === 'video/' + codecName) codec = codecName
        const implementation = wire.hardware(row, 'encoder')
        if (implementation !== 'unknown') p.encoder = encoder = implementation
        if (!before || !p.sent || flashAt !== undefined) return
        const frames = row.framesEncoded - before.framesEncoded
        const time = row.totalEncodeTime - before.totalEncodeTime
        if (frames > 0 && time >= 0) { framesEncoded += frames; encodeTime += time }
        const elapsed = row.timestamp - before.timestamp
        if (elapsed > 0 && row.bytesSent >= before.bytesSent) {
          videoKbps += 8 * (row.bytesSent - before.bytesSent) / elapsed
          sampled = true
        }
      })
      if (sampled) p.kbps.push(videoKbps)
      if (framesEncoded) p.encode.push(1000 * encodeTime / framesEncoded)
    }

    function encoded(chunk, meta) {
      if (finished) return
      try {
        const sequence = Math.round(chunk.timestamp * fps / 1000000) + 1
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
          init = mp4.init(width, height, fixed.avcc, fps, duration)
        }
        const sample = new Uint8Array(chunk.byteLength)
        chunk.copyTo(sample)
        const picture = mp4.lowDelaySample(sample)
        if (!init || (recovery && !picture.idr)) return
        if (stamp.measured) p.encode.push(performance.now() - stamp.queued)
        // Keep the fragment timeline consecutive when the encoder omits an input.
        const fragment = mp4.fragment(mediaId + 1, picture.data, picture.idr, fps)
        const sent = media.send(data, mediaId + 1, sequence, fragment, picture.idr ? init : null, profile)
        if (sent) {
          mediaId++
          if (prefill && mediaId === fps) p.prefillMs = ms(performance.now() - opened)
          byteCount += picture.data.length
          codec = 'h264'
        }
        if (picture.idr) lastKey = sequence
        recovery = !sent
      } catch (_) { void finish('h264') }
    }

    function draw(at) {
      if (finished) return
      if (at >= phaseEnd) return void finish('timeout')
      const bursting = prefill && id < fps
      if (!bursting && at + 0.8 < nextPaint) { tick = requestAnimationFrame(paint); return }
      if (!bursting) nextPaint = Math.max(at, nextPaint + frameMs)
      const elapsed = at - opened
      if (flashAt === undefined) {
        if (elapsed > (mse || startup === null ? 8000 : 4300) && lastFrame === undefined) return void finish('no-picture')
        if (walking && step && !step.saved) {
          if (!hold && phaseEnd - at <= 5500 && p.steps.some(item => item.status === 'smooth')) finishStep(at, 'budget')
          else if (at - Math.max(lastFrame, step.at) > 1350) finishStep(at, 'freeze')
          else if (step.reached === undefined && at - step.at >= 3000) finishStep(at, 'lag')
          else if (step.reached !== undefined && at - step.reached >= (hold ? 4000 : WALK_MS)) finishStep(at)
          if (finished) return
        } else if (lastFrame !== undefined && at - lastFrame > 1350) return void finish('stall')
        if (!walking && catching && !paced && firstFrame !== undefined && p.targetMs === null && at - firstFrame > 4400) {
          return void finish('slow')
        }
        if (!walking && (catching && paced ? holdComplete : finishAt !== undefined && at >= finishAt)) {
          if (probe || !lastPart || flashes || p.shown < 15 || phaseEnd - at < FLASHES * FLASH_PERIOD + 1200) return void finish(p.shown ? 'ok' : 'no-picture')
          flashAt = at
        }
      }
      if (settings.gap && gapUntil === undefined && p.targetMs !== null && at - firstFrame >= p.targetMs + 600) {
        gapUntil = at + settings.gap
      }
      if (gapUntil !== undefined && at < gapUntil) { tick = requestAnimationFrame(paint); return }
      if (bursting && (videoEncoder.encodeQueueSize >= 3 || data.bufferedAmount > 128000)) {
        burstTimer = setTimeout(() => paint(performance.now()), 4)
        return
      }
      const sceneTime = prefill ? Math.max(elapsed, id * frameMs) : elapsed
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
      } else if (lantern) drawLantern(sceneTime, at)
      else pattern(sceneTime)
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
      if (!mse) {
        if (tiles === 1) wire.band(g, width, sequence)
        else for (const capture of captures) {
          const { x, y, width, height } = capture.box
          capture.ctx.drawImage(canvas, x, y, width, height, 0, 0, width, height)
          wire.band(capture.ctx, width, sequence)
          capture.track.requestFrame()
        }
      }
      else if (videoEncoder.encodeQueueSize < 3 && data.readyState === 'open') {
        wire.band(g, width, sequence)
        if (gapUntil !== undefined && gapRestart === undefined) gapRestart = at
        const frame = new VideoFrame(canvas, { timestamp: Math.round((sequence - 1) * 1000000 / fps) })
        const keyInterval = settings.catch === 'jump' ? 0.25 : walking ? 0.5 : 1
        try { videoEncoder.encode(frame, { keyFrame: recovery || sequence - lastKey >= fps * keyInterval }) }
        finally { frame.close() }
      }
      if (prefill && id < fps) burstTimer = setTimeout(() => paint(performance.now()), 0)
      else tick = requestAnimationFrame(paint)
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
        const config = { codec: settings.codec === 'high' ? 'avc1.64002a' : 'avc1.42002a', width, height, bitrate: rate * 1000000, framerate: fps,
          latencyMode: 'realtime', hardwareAcceleration: 'prefer-software', avc: { format: 'avc' } }
        if (!root.VideoEncoder || !(await VideoEncoder.isConfigSupported(config)).supported) return void finish('h264')
        if (finished) return
        videoEncoder = new VideoEncoder({ output: encoded, error: () => finish('encoder') })
        videoEncoder.configure(config)
      } else {
        pattern(0)
        const supported = RTCRtpSender.getCapabilities('video').codecs.filter(item => {
          if (item.mimeType.toLowerCase() !== 'video/' + codecName) return false
          if (codecName !== 'h264') return codecName !== 'vp9' || /profile-id=0/.test(item.sdpFmtpLine || 'profile-id=0')
          return (settings.codec === 'high' ? /profile-level-id=64/i : /profile-level-id=42[ec]0/i).test(item.sdpFmtpLine)
        })
        if (!supported.length) return void finish('h264')
        for (let i = 0; i < tiles; i++) {
          const box = wire.tileBox(settings, i)
          const tileCanvas = tiles === 1 ? canvas : document.createElement('canvas')
          if (tiles > 1) { tileCanvas.width = box.width; tileCanvas.height = box.height }
          const ctx = tileCanvas.getContext('2d')
          const track = tileCanvas.captureStream(tiles === 1 ? fps : 0).getVideoTracks()[0]
          captures.push({ box, ctx, track })
          track.contentHint = 'motion'
          const transceiver = pc.addTransceiver(track, { direction: 'sendonly',
            sendEncodings: [{ maxFramerate: fps, maxBitrate: rate * 1000000 / tiles }] })
          transceiver.setCodecPreferences(supported)
          const params = transceiver.sender.getParameters()
          params.degradationPreference = 'maintain-resolution'
          await transceiver.sender.setParameters(params)
          if (finished) return
        }
      }
      control.onmessage = receive
      function begin() {
        if (finished || opened !== undefined || control.readyState !== 'open' || (data && data.readyState !== 'open')) return
        clearTimeout(deadline)
        opened = performance.now()
        deadline = setTimeout(() => finish('timeout'), Math.max(0, phaseEnd - opened))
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
      while (!finished && performance.now() < phaseEnd) {
        const answer = await wire.json(key + '/answer')
        if (finished) return
        if (answer.sdp && answer.phase === index) {
          await pc.setRemoteDescription({ type: 'answer', sdp: mse ? answer.sdp : wire.startFast(answer.sdp, rate / tiles) })
          return
        }
        await new Promise(done => setTimeout(done, 100))
      }
    }
    deadline = setTimeout(() => finish('timeout'), Math.min(index ? 4300 : 6500, Math.max(0, phaseEnd - performance.now())))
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
        const later = config.parts.length - index - 1
        const reserve = config.parts.slice(index + 1).reduce((ms, part) => ms + part.seconds * 1000 + 2400, 0)
        const phaseEnd = endAt - reserve
        const result = await trial(settings, index, config.probe, phaseEnd, later === 0)
        if (!result) { error = 'stage'; break }
        if (later && result.next) config.parts[index + 1] = result.next
      }
      if (error === 'ok' && startup === null) error = 'no-picture'
    } catch (_) { error = 'stage' }
    await wire.json(key + '/result', {
      error, encoder, decoder, graphics, codec, startup, videoEncode, flashes, clicks,
      worstGap: worstGap ? ms(worstGap[0]) : null, worstAt: worstGap ? ms(worstGap[1] - runAt) : null,
      stageCores: navigator.hardwareConcurrency || 0, tvCores: identity ? identity[1] : 0,
      clock: runClock,
      clockRtt: Number.isFinite(roundTrip) ? ms(roundTrip) : null, lantern: !!lantern,
    }).catch(() => {})
  }
  void run()
}(window, window.HafaStageWire, window.HafaStageMp4, window.HafaStageMedia))
