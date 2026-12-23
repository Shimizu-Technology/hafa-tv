// Reusable bounded duplex pipe multiplexer for one private stdin/stdout channel.
// Frame format: single uppercase ASCII prefix ('N' for native bridge, 'O' for operator),
// immediately followed by the existing JSON line unchanged, terminated by LF (0x0a).
// No separator. Enforces per-channel byte limits (excluding prefix and LF) and keeps
// existing payload validators from native-bridge.mjs and operator.mjs.
import { PassThrough } from 'node:stream'
import {
  CONTROL_LINE_LIMIT,
  HANDSHAKE_LINE_LIMIT,
  parseParentMessage
} from './native-bridge.mjs'
import { LINE as OPERATOR_IN_LIMIT, parse as parseOperator } from './operator.mjs'

export const NATIVE_PREFIX = 'N'
export const OPERATOR_PREFIX = 'O'
export const NATIVE_READY_LIMIT = HANDSHAKE_LINE_LIMIT
export const NATIVE_CONTROL_LIMIT = CONTROL_LINE_LIMIT
export { OPERATOR_IN_LIMIT }
export const OPERATOR_OUT_LIMIT = 160

const NATIVE_BYTE = 0x4e
const OPERATOR_BYTE = 0x4f
const LF = 0x0a
const ASCII_LINE = /^[\x20-\x7e]+$/

export function parseInboundFrame(frame, { expectReady = false, allowProbeHandoff = false } = {}) {
  const buf = Buffer.isBuffer(frame)
    ? frame
    : typeof frame === 'string'
      ? Buffer.from(frame, 'utf8')
      : null
  if (!buf || buf.length === 0) return { ok: false, reason: 'malformed' }

  const prefixByte = buf[0]
  let channel
  if (prefixByte === NATIVE_BYTE) channel = NATIVE_PREFIX
  else if (prefixByte === OPERATOR_BYTE) channel = OPERATOR_PREFIX
  else return { ok: false, reason: 'invalid-prefix' }

  if (expectReady && channel !== NATIVE_PREFIX) {
    return { ok: false, reason: 'expected-native-ready' }
  }

  const payloadLength = buf.length - 1
  if (payloadLength === 0) return { ok: false, reason: 'malformed' }

  const limit = expectReady
    ? NATIVE_READY_LIMIT
    : channel === NATIVE_PREFIX
      ? NATIVE_CONTROL_LIMIT
      : OPERATOR_IN_LIMIT
  if (payloadLength > limit) return { ok: false, reason: 'overflow' }

  const payload = buf.subarray(1).toString('latin1')
  if (!payload.startsWith('{') || !ASCII_LINE.test(payload)) return { ok: false, reason: 'malformed' }

  if (channel === NATIVE_PREFIX) {
    const parsed = parseParentMessage(payload, { expectReady })
    if (!parsed) {
      return { ok: false, reason: expectReady ? 'expected-native-ready' : 'malformed' }
    }
    return { ok: true, channel, payload, parsed }
  }

  if (allowProbeHandoff && payload === '{"probe":"handoff"}') {
    return { ok: true, channel, payload, parsed: { probe: 'handoff' } }
  }
  const parsed = parseOperator(payload)
  if (!parsed) return { ok: false, reason: 'malformed' }
  return { ok: true, channel, payload, parsed }
}

export function formatOutboundFrame(channel, payload) {
  if (channel !== NATIVE_PREFIX && channel !== OPERATOR_PREFIX) return null
  const limit = channel === NATIVE_PREFIX ? NATIVE_CONTROL_LIMIT : OPERATOR_OUT_LIMIT
  const text = Buffer.isBuffer(payload)
    ? payload.toString('latin1')
    : typeof payload === 'string'
      ? payload
      : null
  if (text === null || !text.startsWith('{')) return null
  if (Buffer.byteLength(text, 'utf8') > limit || !ASCII_LINE.test(text)) return null
  return Buffer.from(channel + text + '\n', 'latin1')
}

export function createDuplexPipe({ input, output, allowProbeHandoff = false }) {
  if (!input || !output) throw Error('Duplex input and output streams required')

  const nativeIn = new PassThrough()
  const nativeOut = new PassThrough()
  const operatorIn = new PassThrough()
  const operatorOut = new PassThrough()

  let sawReady = false
  let closed = false
  let violation = null
  let inBuffer = Buffer.alloc(0)
  let nativeOutEnded = false
  let operatorOutEnded = false

  const outState = {
    [NATIVE_PREFIX]: { buf: Buffer.alloc(0), limit: NATIVE_CONTROL_LIMIT },
    [OPERATOR_PREFIX]: { buf: Buffer.alloc(0), limit: OPERATOR_OUT_LIMIT }
  }

  const doneWait = Promise.withResolvers()

  function inboundLimitFor(firstByte) {
    if (!sawReady) {
      if (firstByte === NATIVE_BYTE) return { limit: NATIVE_READY_LIMIT }
      if (firstByte === OPERATOR_BYTE) return { error: 'expected-native-ready' }
      return { error: 'invalid-prefix' }
    }
    if (firstByte === NATIVE_BYTE) return { limit: NATIVE_CONTROL_LIMIT }
    if (firstByte === OPERATOR_BYTE) return { limit: OPERATOR_IN_LIMIT }
    return { error: 'invalid-prefix' }
  }

  function finish({ clean }) {
    if (closed) return
    closed = true
    input.off('data', onInputData)
    input.off('end', onInputEnd)
    input.off('close', onInputClose)
    input.off('error', onInputError)
    output.off('error', onOutputError)
    input.pause?.()

    inBuffer = Buffer.alloc(0)
    outState[NATIVE_PREFIX].buf = Buffer.alloc(0)
    outState[OPERATOR_PREFIX].buf = Buffer.alloc(0)

    if (clean && !violation) {
      for (const s of [nativeIn, operatorIn, nativeOut, operatorOut]) {
        if (!s.destroyed && !s.writableEnded) s.end()
      }
    } else {
      const err = Error(violation ?? 'duplex-closed')
      for (const s of [nativeIn, operatorIn]) {
        if (s.destroyed) continue
        if (s.listenerCount('error') > 0) s.destroy(err)
        else if (!s.writableEnded) s.end()
      }
      for (const s of [nativeOut, operatorOut]) {
        if (!s.destroyed) s.destroy()
      }
    }

    if (output !== process.stdout && output !== process.stderr &&
        !output.destroyed && !output.writableEnded) {
      try { output.end() } catch {}
    }

    doneWait.resolve(Object.freeze({ violation, clean: Boolean(clean && !violation) }))
  }

  function fail(reason) {
    if (!violation) violation = reason
    finish({ clean: false })
  }

  function maybeFinishClean() {
    if (!closed && nativeOutEnded && operatorOutEnded) {
      finish({ clean: true })
    }
  }

  function onInputData(chunk) {
    if (closed) return
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    if (bytes.length === 0) return
    inBuffer = inBuffer.length ? Buffer.concat([inBuffer, bytes]) : bytes

    while (!closed) {
      const lf = inBuffer.indexOf(LF)
      if (lf === -1) {
        if (inBuffer.length === 0) break
        const check = inboundLimitFor(inBuffer[0])
        if (check.error) return fail(check.error)
        if (inBuffer.length > 1 + check.limit) return fail('overflow')
        break
      }

      if (lf === 0) return fail('malformed')
      const frame = inBuffer.subarray(0, lf)
      inBuffer = inBuffer.subarray(lf + 1)

      const parsed = parseInboundFrame(frame, { expectReady: !sawReady, allowProbeHandoff })
      if (!parsed.ok) return fail(parsed.reason)

      if (!sawReady) sawReady = true
      const target = parsed.channel === NATIVE_PREFIX ? nativeIn : operatorIn
      if (!target.destroyed && !target.writableEnded) {
        target.write(parsed.payload + '\n')
      }
    }
  }

  function onInputEnd() {
    if (closed) return
    if (inBuffer.length > 0) return fail('truncated')
    if (!sawReady) return fail('early-eof')
    if (!nativeIn.destroyed && !nativeIn.writableEnded) nativeIn.end()
    if (!operatorIn.destroyed && !operatorIn.writableEnded) operatorIn.end()
  }

  function onInputClose() {
    if (closed) return
    onInputEnd()
  }

  function onInputError() {
    fail('input-error')
  }

  function onOutputError() {
    fail('output-error')
  }

  function attachOutbound(channel, stream) {
    const st = outState[channel]
    stream.on('data', chunk => {
      if (closed) return
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (bytes.length === 0) return
      st.buf = st.buf.length ? Buffer.concat([st.buf, bytes]) : bytes

      while (!closed) {
        const lf = st.buf.indexOf(LF)
        if (lf === -1) {
          if (st.buf.length > st.limit) return fail('output-overflow')
          break
        }
        const payload = st.buf.subarray(0, lf)
        st.buf = st.buf.subarray(lf + 1)
        if (payload.length === 0) return fail('output-malformed')
        if (payload.length > st.limit) return fail('output-overflow')
        const framed = formatOutboundFrame(channel, payload)
        if (!framed) return fail('output-malformed')
        if (!output.writable || output.destroyed || output.writableEnded) {
          return fail('output-error')
        }
        try {
          output.write(framed)
        } catch {
          return fail('output-error')
        }
      }
    })

    stream.once('end', () => {
      if (closed) return
      if (st.buf.length > 0) return fail('output-truncated')
      if (channel === NATIVE_PREFIX) nativeOutEnded = true
      else operatorOutEnded = true
      maybeFinishClean()
    })

    stream.once('close', () => {
      if (!closed && !stream.readableEnded) fail('output-closed')
    })
    stream.once('error', () => fail('output-error'))
  }

  attachOutbound(NATIVE_PREFIX, nativeOut)
  attachOutbound(OPERATOR_PREFIX, operatorOut)

  input.on('data', onInputData)
  input.once('end', onInputEnd)
  input.once('close', onInputClose)
  input.once('error', onInputError)
  output.once('error', onOutputError)

  function close() {
    finish({ clean: !violation && nativeOutEnded && operatorOutEnded })
    return doneWait.promise
  }

  return Object.freeze({
    native: Object.freeze({ input: nativeIn, output: nativeOut }),
    operator: Object.freeze({ input: operatorIn, output: operatorOut }),
    done: doneWait.promise,
    close,
    status: () => Object.freeze({ sawReady, closed, violation })
  })
}
