// Offline private-pipe adapter between native-trial.mjs and Swift HafaTVPairing.
// Packaged only in the separately signed Hafa TV favorites app, never in Stage A/B bundles.
// No arbitrary commands, destination URLs, launch IDs, or pairing operations cross this pipe.
import { ORDER } from './destination.mjs'
import { BINDING } from './recovery.mjs'

export const CONTROL_LINE_LIMIT = 256
export const HANDSHAKE_LINE_LIMIT = 4096
export const MAX_TTL_MS = 10_000
export const NATIVE_APPS = Object.freeze(ORDER.filter(name => name !== 'Jellyfin'))

const NATIVE_APP_SET = new Set(NATIVE_APPS)
const IDENTIFIER = /^[A-Za-z0-9._-]{1,64}$/
const ASCII_LINE = /^[\x20-\x7e]+$/
const CURRENT_STATUSES = new Set(['app', 'none', 'unknown', 'failed', 'pairingRejected'])
const LAUNCH_STATUSES = new Set(['accepted', 'notSent', 'uncertain', 'pairingRejected'])
const MAX_CANCELLED_SEQS = 32
const MAX_ATTEMPTS_PER_SESSION = 256

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const exactKeys = (v, expected) => plain(v) && Object.keys(v).sort().join() === expected
const posInt = v => Number.isSafeInteger(v) && v >= 1
const validSpace = v => Number.isInteger(v) && v >= 0 && v <= 99
const appKey = v => `${v.namespace}:${v.appId}`

function parseAppIdentifier(value) {
  if (!exactKeys(value, 'appId,namespace')) return null
  if (typeof value.appId !== 'string' || !IDENTIFIER.test(value.appId)) return null
  if (!validSpace(value.namespace)) return null
  return Object.freeze({ appId: value.appId, namespace: value.namespace })
}

function parseAppList(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 4) return null
  const items = []
  const seen = new Set()
  for (const raw of list) {
    const parsed = parseAppIdentifier(raw)
    if (!parsed) return null
    const k = appKey(parsed)
    if (seen.has(k)) return null
    seen.add(k)
    items.push(parsed)
  }
  return Object.freeze(items)
}

function parseReady(value) {
  if (!exactKeys(value, 'binding,firmware,generation,op,runtime,services')) return null
  if (!posInt(value.generation)) return null
  if (typeof value.binding !== 'string' || !BINDING.test(value.binding)) return null
  if (typeof value.firmware !== 'string' || !IDENTIFIER.test(value.firmware)) return null
  const runtime = parseAppList(value.runtime)
  if (!runtime || !plain(value.services)) return null

  const claimed = new Set(runtime.map(appKey))
  const services = {}
  for (const name of Object.keys(value.services)) {
    if (!NATIVE_APP_SET.has(name)) return null
    const readback = parseAppList(value.services[name])
    if (!readback) return null
    for (const entry of readback) {
      const k = appKey(entry)
      if (claimed.has(k)) return null
      claimed.add(k)
    }
    services[name] = readback
  }
  return Object.freeze({
    op: 'ready',
    generation: value.generation,
    binding: value.binding,
    firmware: value.firmware,
    runtime,
    services: Object.freeze(services)
  })
}

export function parseParentMessage(text, { expectReady = false } = {}) {
  if (typeof text !== 'string' || text.length === 0) return null
  const limit = expectReady ? HANDSHAKE_LINE_LIMIT : CONTROL_LINE_LIMIT
  if (Buffer.byteLength(text, 'utf8') > limit || !ASCII_LINE.test(text)) return null
  let value
  try { value = JSON.parse(text) } catch { return null }
  if (!plain(value) || typeof value.op !== 'string') return null

  if (expectReady) return value.op === 'ready' ? parseReady(value) : null
  if (value.op === 'ready') return null

  if (value.op === 'currentResult') {
    if (!CURRENT_STATUSES.has(value.status)) return null
    if (!posInt(value.seq) || !posInt(value.generation) || typeof value.ended !== 'boolean') return null
    if (value.status === 'app') {
      if (!exactKeys(value, 'appId,ended,generation,namespace,op,seq,status')) return null
      if (value.ended !== false) return null
      if (typeof value.appId !== 'string' || !IDENTIFIER.test(value.appId)) return null
      if (!validSpace(value.namespace)) return null
      return Object.freeze({
        op: 'currentResult',
        seq: value.seq,
        generation: value.generation,
        status: 'app',
        appId: value.appId,
        namespace: value.namespace,
        ended: false
      })
    }
    if (!exactKeys(value, 'ended,generation,op,seq,status')) return null
    if (value.status === 'pairingRejected' && value.ended !== true) return null
    return Object.freeze({
      op: 'currentResult',
      seq: value.seq,
      generation: value.generation,
      status: value.status,
      ended: value.ended
    })
  }

  if (value.op === 'launchResult') {
    if (!exactKeys(value, 'ended,generation,op,seq,status')) return null
    if (!LAUNCH_STATUSES.has(value.status)) return null
    if (!posInt(value.seq) || !posInt(value.generation) || typeof value.ended !== 'boolean') return null
    if (value.status === 'accepted' && value.ended !== false) return null
    if ((value.status === 'uncertain' || value.status === 'pairingRejected') && value.ended !== true) return null
    return Object.freeze({
      op: 'launchResult',
      seq: value.seq,
      generation: value.generation,
      status: value.status,
      ended: value.ended
    })
  }

  if (value.op === 'stopped') {
    if (!exactKeys(value, 'generation,op,seq')) return null
    if (!posInt(value.seq) || !posInt(value.generation)) return null
    return Object.freeze({ op: 'stopped', seq: value.seq, generation: value.generation })
  }

  if (value.op === 'sessionEnded') {
    if (!exactKeys(value, 'generation,op')) return null
    if (!posInt(value.generation)) return null
    return Object.freeze({ op: 'sessionEnded', generation: value.generation })
  }

  return null
}

export function formatChildMessage(message) {
  if (!plain(message) || typeof message.op !== 'string') return null
  let payload
  if (message.op === 'current') {
    if (!exactKeys(message, 'attempt,generation,op,seq,ttlMs')) return null
    if (!posInt(message.seq) || !posInt(message.generation)) return null
    if (typeof message.attempt !== 'string' || !IDENTIFIER.test(message.attempt)) return null
    if (!Number.isInteger(message.ttlMs) || message.ttlMs < 1 || message.ttlMs > MAX_TTL_MS) return null
    payload = {
      op: 'current',
      seq: message.seq,
      generation: message.generation,
      attempt: message.attempt,
      ttlMs: message.ttlMs
    }
  } else if (message.op === 'launch') {
    if (!exactKeys(message, 'app,attempt,generation,op,seq,ttlMs')) return null
    if (!posInt(message.seq) || !posInt(message.generation)) return null
    if (typeof message.attempt !== 'string' || !IDENTIFIER.test(message.attempt)) return null
    if (typeof message.app !== 'string' || !NATIVE_APP_SET.has(message.app)) return null
    if (!Number.isInteger(message.ttlMs) || message.ttlMs < 1 || message.ttlMs > MAX_TTL_MS) return null
    payload = {
      op: 'launch',
      seq: message.seq,
      generation: message.generation,
      attempt: message.attempt,
      app: message.app,
      ttlMs: message.ttlMs
    }
  } else if (message.op === 'cancel') {
    if (!exactKeys(message, 'generation,op,seq,targetSeq')) return null
    if (!posInt(message.seq) || !posInt(message.generation) || !posInt(message.targetSeq)) return null
    if (message.targetSeq >= message.seq) return null
    payload = {
      op: 'cancel',
      seq: message.seq,
      generation: message.generation,
      targetSeq: message.targetSeq
    }
  } else if (message.op === 'stop') {
    if (!exactKeys(message, 'generation,op,seq')) return null
    if (!posInt(message.seq) || !posInt(message.generation)) return null
    payload = {
      op: 'stop',
      seq: message.seq,
      generation: message.generation
    }
  } else {
    return null
  }

  const line = JSON.stringify(payload)
  if (Buffer.byteLength(line, 'utf8') > CONTROL_LINE_LIMIT || !ASCII_LINE.test(line)) return null
  return line + '\n'
}

export function toObservePayload(result) {
  if (!plain(result)) return null
  if (result.status === 'app' && typeof result.appId === 'string' &&
      IDENTIFIER.test(result.appId) && validSpace(result.namespace)) {
    return JSON.stringify({
      STATUS: { RESULT: 'SUCCESS' },
      ITEM: { VALUE: { APP_ID: result.appId, NAME_SPACE: result.namespace, MESSAGE: '' } }
    })
  }
  if (result.status === 'none') {
    return JSON.stringify({ STATUS: { RESULT: 'SUCCESS' }, ITEM: { VALUE: {} } })
  }
  return null
}

// Builds native-trial.mjs's mappings structure from Swift's readback-only handshake.
// Launch identifiers never leave Swift; non-colliding sentinels satisfy favorites() shape checks.
function buildMappings(ready) {
  const used = new Set(ready.runtime.map(appKey))
  for (const name of Object.keys(ready.services)) {
    for (const entry of ready.services[name]) used.add(appKey(entry))
  }
  let counter = 0
  const nextSentinel = () => {
    while (true) {
      const candidate = { appId: `swift-owned-${++counter}`, namespace: 99 }
      const k = appKey(candidate)
      if (!used.has(k)) {
        used.add(k)
        return candidate
      }
    }
  }
  const services = {}
  for (const name of Object.keys(ready.services)) {
    services[name] = {
      firmware: ready.firmware,
      launch: nextSentinel(),
      readback: ready.services[name].map(item => ({ appId: item.appId, namespace: item.namespace }))
    }
  }
  return {
    firmware: ready.firmware,
    runtime: ready.runtime.map(item => ({ appId: item.appId, namespace: item.namespace })),
    services
  }
}

export async function createNativeBridge({
  input,
  output,
  expectedBinding,
  expectedFirmware,
  now = () => performance.now(),
  requestTimeoutMs = MAX_TTL_MS,
  handshakeTimeoutMs = 5000
}) {
  if (!input || !output) throw Error('Bridge streams required')
  if (expectedBinding !== undefined && (typeof expectedBinding !== 'string' || !BINDING.test(expectedBinding))) {
    throw Error('Valid expectedBinding required')
  }
  if (expectedFirmware !== undefined && (typeof expectedFirmware !== 'string' || !IDENTIFIER.test(expectedFirmware))) {
    throw Error('Valid expectedFirmware required')
  }
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > MAX_TTL_MS) {
    throw Error('Valid requestTimeoutMs required')
  }
  if (!Number.isInteger(handshakeTimeoutMs) || handshakeTimeoutMs < 1) {
    throw Error('Valid handshakeTimeoutMs required')
  }

  let handshake = null
  let mappings = null
  let authenticated = false
  let closed = false
  let cleanParentEnd = false
  let violation = null
  let pairingRejected = false
  let seq = 0
  let inFlight = null
  let pendingStop = null
  let stopPromise = null
  let buffer = Buffer.alloc(0)
  const revocations = new Map()
  const cancelledSeqs = new Map()
  const launchedAttempts = new Set()
  const readyWait = Promise.withResolvers()
  const doneWait = Promise.withResolvers()

  function rememberCancelled(targetSeq, kind) {
    cancelledSeqs.set(targetSeq, kind + 'Result')
    while (cancelledSeqs.size > MAX_CANCELLED_SEQS) {
      const oldest = cancelledSeqs.keys().next().value
      cancelledSeqs.delete(oldest)
    }
  }

  function writeLine(message) {
    if (closed || !output.writable || output.destroyed || output.writableEnded) return false
    const line = formatChildMessage(message)
    if (!line) return false
    try {
      output.write(line)
      return true
    } catch {
      return false
    }
  }

  function settleInFlight(reason) {
    const active = inFlight
    if (!active) return
    inFlight = null
    active.cleanup()
    if (active.kind === 'current') active.resolve(null)
    else active.resolve(reason === 'not-sent' ? 'not-sent' : 'uncertain')
  }

  function teardown({ fail = null, clean = false } = {}) {
    if (fail && !violation) violation = fail
    if (clean && !violation) cleanParentEnd = true
    authenticated = false
    if (closed) return
    closed = true
    input.off('data', onData)
    buffer = Buffer.alloc(0)
    settleInFlight('ended')
    for (const finish of revocations.values()) finish('uncertain')
    if (pendingStop) {
      const stop = pendingStop
      pendingStop = null
      clearTimeout(stop.timer)
      stop.resolve(clean && !violation)
    }
    if (!handshake) readyWait.reject(Error(fail ?? 'Bridge closed before ready'))
    if (!output.destroyed) output.end()
    doneWait.resolve({ violation, pairingRejected, clean: cleanParentEnd && !violation })
  }

  function onLine(text) {
    if (closed) return
    const expectingReady = handshake === null
    const message = parseParentMessage(text, { expectReady: expectingReady })
    if (!message) return teardown({ fail: 'protocol-violation' })

    if (expectingReady) {
      if ((expectedBinding !== undefined && message.binding !== expectedBinding) ||
          (expectedFirmware !== undefined && message.firmware !== expectedFirmware)) {
        return teardown({ fail: 'selection-mismatch' })
      }
      handshake = message
      mappings = buildMappings(message)
      authenticated = true
      readyWait.resolve(message)
      return
    }

    if (message.generation !== handshake.generation) {
      return teardown({ fail: 'stale-generation' })
    }

    if (message.op === 'sessionEnded') {
      return teardown({ clean: true })
    }

    if (message.op === 'stopped') {
      if (!pendingStop || message.seq !== pendingStop.seq) {
        return teardown({ fail: 'unexpected-stop' })
      }
      const stop = pendingStop
      pendingStop = null
      clearTimeout(stop.timer)
      cleanParentEnd = true
      stop.resolve(true)
      return teardown({ clean: true })
    }

    if (message.op === 'currentResult' || message.op === 'launchResult') {
      if (cancelledSeqs.has(message.seq)) {
        if (cancelledSeqs.get(message.seq) !== message.op) return teardown({ fail: 'mismatched-reply' })
        pairingRejected = message.status === 'pairingRejected'
        cancelledSeqs.delete(message.seq)
        const revoked = message.op === 'launchResult' && message.status === 'notSent'
        revocations.get(message.seq)?.(revoked ? 'not-sent' : 'uncertain')
        if (message.ended) teardown({ clean: true })
        return
      }
      if (!inFlight || inFlight.seq !== message.seq) {
        return teardown({ fail: 'stale-sequence' })
      }
      const expectedOp = inFlight.kind === 'current' ? 'currentResult' : 'launchResult'
      if (message.op !== expectedOp) {
        return teardown({ fail: 'mismatched-reply' })
      }
      const active = inFlight
      inFlight = null
      active.cleanup()

      pairingRejected = message.status === 'pairingRejected'
      const late = now() >= active.deadline
      if (message.ended) {
        authenticated = false
        cleanParentEnd = true
      }

      if (active.kind === 'current') {
        active.resolve(late ? null : toObservePayload(message))
        if (message.ended) teardown({ clean: true })
        return
      }

      // Launch result: preserve definite 'not-sent' even when the refusal also retired the session.
      if (message.status === 'notSent') {
        active.resolve('not-sent')
        if (message.ended) teardown({ clean: true })
        return
      }
      if (message.status === 'accepted' && !late) {
        active.resolve('accepted')
        return
      }
      if (late) authenticated = false
      active.resolve('uncertain')
      if (message.ended || late) teardown({ clean: message.ended })
      return
    }

    teardown({ fail: 'protocol-violation' })
  }

  function onData(chunk) {
    if (closed) return
    buffer = Buffer.concat([buffer, chunk])
    let end
    while (!closed && (end = buffer.indexOf(0x0a)) !== -1) {
      const limit = handshake === null ? HANDSHAKE_LINE_LIMIT : CONTROL_LINE_LIMIT
      if (end > limit) return teardown({ fail: 'overflow' })
      const text = buffer.subarray(0, end).toString('latin1')
      buffer = buffer.subarray(end + 1)
      onLine(text)
    }
    const limit = handshake === null ? HANDSHAKE_LINE_LIMIT : CONTROL_LINE_LIMIT
    if (!closed && buffer.length > limit) teardown({ fail: 'overflow' })
  }

  input.on('data', onData)
  input.once('end', () => teardown({ clean: cleanParentEnd }))
  input.once('close', () => teardown({ clean: cleanParentEnd }))
  input.once('error', () => teardown({ fail: 'input-error' }))
  output.once('error', () => teardown({ fail: 'output-error' }))

  const handshakeTimer = setTimeout(() => {
    if (!handshake) teardown({ fail: 'handshake-timeout' })
  }, handshakeTimeoutMs)
  handshakeTimer.unref?.()

  try {
    await readyWait.promise
  } finally {
    clearTimeout(handshakeTimer)
  }

  function sendCancel(targetSeq, kind) {
    rememberCancelled(targetSeq, kind)
    if (closed || !handshake) return
    const cancelSeq = ++seq
    if (!writeLine({ op: 'cancel', seq: cancelSeq, generation: handshake.generation, targetSeq })) {
      teardown({ fail: 'write-failed' })
    }
  }

  function current(request) {
    if (!authenticated || closed || inFlight || !handshake) return Promise.resolve(null)
    if (!request || request.generation !== handshake.generation || request.signal?.aborted) {
      return Promise.resolve(null)
    }
    if (typeof request.attempt !== 'string' || !IDENTIFIER.test(request.attempt)) {
      return Promise.resolve(null)
    }
    const mySeq = ++seq
    const deadline = now() + requestTimeoutMs
    return new Promise(resolve => {
      const onAbort = () => {
        if (inFlight?.seq !== mySeq) return
        inFlight = null
        sendCancel(mySeq, 'current')
        resolve(null)
      }
      request.signal?.addEventListener('abort', onAbort, { once: true })
      inFlight = {
        kind: 'current',
        seq: mySeq,
        deadline,
        resolve,
        cleanup: () => request.signal?.removeEventListener('abort', onAbort)
      }
      if (!writeLine({
        op: 'current',
        seq: mySeq,
        generation: handshake.generation,
        attempt: request.attempt,
        ttlMs: requestTimeoutMs
      })) teardown({ fail: 'write-failed' })
    })
  }

  function launch(name, request) {
    if (!authenticated || closed || inFlight || !handshake) return Promise.resolve('not-sent')
    if (typeof name !== 'string' || !NATIVE_APP_SET.has(name) || !handshake.services[name]) {
      return Promise.resolve('not-sent')
    }
    if (!request || request.generation !== handshake.generation || request.signal?.aborted) {
      return Promise.resolve('not-sent')
    }
    if (typeof request.attempt !== 'string' || !IDENTIFIER.test(request.attempt)) {
      return Promise.resolve('not-sent')
    }
    if (launchedAttempts.has(request.attempt) || launchedAttempts.size >= MAX_ATTEMPTS_PER_SESSION) {
      return Promise.resolve('not-sent')
    }
    launchedAttempts.add(request.attempt)
    const mySeq = ++seq
    const deadline = now() + requestTimeoutMs
    return new Promise(resolve => {
      const onAbort = () => {
        if (inFlight?.seq !== mySeq) return
        inFlight = null
        // Only the exact Mac grant can prove cancellation won before the send.
        // Preserve the proof during nativeTrial's bounded shutdown grace.
        const timer = setTimeout(() => finish('uncertain'), 1000)
        function finish(result) {
          clearTimeout(timer)
          revocations.delete(mySeq)
          resolve(result)
        }
        revocations.set(mySeq, finish)
        sendCancel(mySeq, 'launch')
      }
      request.signal?.addEventListener('abort', onAbort, { once: true })
      inFlight = {
        kind: 'launch',
        seq: mySeq,
        deadline,
        resolve,
        cleanup: () => request.signal?.removeEventListener('abort', onAbort)
      }
      if (!writeLine({
        op: 'launch',
        seq: mySeq,
        generation: handshake.generation,
        attempt: request.attempt,
        app: name,
        ttlMs: requestTimeoutMs
      })) teardown({ fail: 'write-failed' })
    })
  }

  function stop() {
    if (stopPromise) return stopPromise
    authenticated = false
    if (inFlight) {
      rememberCancelled(inFlight.seq, inFlight.kind)
      settleInFlight('stopped')
    }
    if (closed) {
      stopPromise = Promise.resolve(cleanParentEnd && !violation)
      return stopPromise
    }
    const stopSeq = ++seq
    stopPromise = new Promise(resolve => {
      const timer = setTimeout(() => {
        if (pendingStop?.seq !== stopSeq) return
        pendingStop = null
        teardown({ fail: 'stop-timeout' })
        resolve(false)
      }, 2000)
      pendingStop = { seq: stopSeq, resolve, timer }
      if (!writeLine({ op: 'stop', seq: stopSeq, generation: handshake.generation })) teardown({ fail: 'write-failed' })
    })
    return stopPromise
  }

  const mac = Object.freeze({
    snapshot() {
      return {
        generation: handshake.generation,
        authenticated,
        binding: handshake.binding,
        firmware: handshake.firmware,
        mappings
      }
    },
    current,
    launch,
    stop,
    // Forget is strictly a local Mac operator action; never exposed over this pipe.
    forget: () => false
  })

  return Object.freeze({
    mac,
    ready: handshake,
    done: doneWait.promise,
    status: () => Object.freeze({ authenticated, closed, violation, pairingRejected })
  })
}
