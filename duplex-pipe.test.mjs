// Isolated offline tests for duplex-pipe.mjs: framing, chunk splits, byte limits,
// early EOF, truncated lines, malformed/wrong messages, and clean/fail-closed shutdown.
// All streams and fixtures stay in memory; no child processes, network, or hardware.
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import {
  NATIVE_CONTROL_LIMIT,
  NATIVE_PREFIX,
  NATIVE_READY_LIMIT,
  OPERATOR_IN_LIMIT,
  OPERATOR_OUT_LIMIT,
  OPERATOR_PREFIX,
  createDuplexPipe,
  formatOutboundFrame,
  parseInboundFrame
} from './duplex-pipe.mjs'
import { createNativeBridge } from './native-bridge.mjs'
import { channel } from './operator.mjs'
import { supervisedFavoritesTrial } from './supervised-favorites.mjs'
import { combinedFixture, navigateTo } from './combined-grid.fixture.mjs'
import { vmGrid } from './served-grid.fixture.mjs'
import { ORDER } from './destination.mjs'

const binding = 'a'.repeat(64)
const firmware = 'synthetic-fw-1'
const runtimeApp = { appId: 'synthetic-runtime', namespace: 4 }
const startApp = { appId: 'synthetic-start', namespace: 2 }
const readbacks = {
  YouTube: [{ appId: 'synthetic-yt-read', namespace: 2 }],
  'Disney+': [{ appId: 'synthetic-disney-read', namespace: 2 }],
  Netflix: [{ appId: 'synthetic-netflix-read', namespace: 3 }],
  Hulu: [{ appId: 'synthetic-hulu-read', namespace: 4 }],
  Spotify: [{ appId: 'synthetic-spotify-read', namespace: 5 }],
  Peacock: [{ appId: 'synthetic-peacock-read', namespace: 6 }],
  'Paramount+': [{ appId: 'synthetic-paramount-read', namespace: 7 }],
  Starz: [{ appId: 'synthetic-starz-read', namespace: 8 }]
}

function readyJson(overrides = {}) {
  return JSON.stringify({
    op: 'ready',
    generation: 1,
    binding,
    firmware,
    runtime: [runtimeApp],
    services: readbacks,
    ...overrides
  })
}

function collectLines(stream) {
  const lines = []
  let buf = ''
  stream.on('data', chunk => {
    buf += chunk.toString('latin1')
    let idx
    while ((idx = buf.indexOf('\n')) !== -1) {
      lines.push(buf.slice(0, idx))
      buf = buf.slice(idx + 1)
    }
  })
  return lines
}

function drain() {
  return new Promise(resolve => setImmediate(resolve))
}

test('parseInboundFrame and formatOutboundFrame enforce prefixes, limits, and existing validators', () => {
  const ready = readyJson()
  assert(Buffer.byteLength(ready, 'utf8') <= NATIVE_READY_LIMIT)
  const parsedReady = parseInboundFrame(NATIVE_PREFIX + ready, { expectReady: true })
  assert.equal(parsedReady.ok, true)
  assert.equal(parsedReady.channel, 'N')
  assert.equal(parsedReady.parsed.op, 'ready')

  // First frame must be N ready; O or non-ready N are rejected.
  assert.equal(
    parseInboundFrame('O{"action":"start","revision":0}', { expectReady: true }).reason,
    'expected-native-ready'
  )
  assert.equal(
    parseInboundFrame('N{"op":"sessionEnded","generation":1}', { expectReady: true }).reason,
    'expected-native-ready'
  )

  // Subsequent frames allow N control and O actions, never a second ready.
  assert.equal(parseInboundFrame(NATIVE_PREFIX + ready, { expectReady: false }).ok, false)
  const ctrl = parseInboundFrame('N{"op":"stopped","seq":1,"generation":1}')
  assert.equal(ctrl.ok, true)
  assert.equal(ctrl.channel, 'N')
  const op = parseInboundFrame('O{"action":"start","revision":0}')
  assert.equal(op.ok, true)
  assert.equal(op.channel, 'O')

  // Rejects unknown prefix, lowercase prefix, separator space, empty, non-ASCII, and extra fields.
  for (const bad of [
    '',
    'N',
    'O',
    'X{"action":"start","revision":0}',
    'n{"op":"stopped","seq":1,"generation":1}',
    'o{"action":"start","revision":0}',
    'N {"op":"stopped","seq":1,"generation":1}',
    'O {"action":"start","revision":0}',
    'O{"action":"start","revision":0,"extra":1}',
    'O{"action":"unknown","revision":0}',
    'N{"op":"stopped","seq":1,"generation":1,"extra":true}',
    'O{"action":"start","revision":0}\r',
    Buffer.concat([Buffer.from('O{"action":"start","revision":0}'), Buffer.from([0x80])])
  ]) {
    assert.equal(parseInboundFrame(bad).ok, false, `expected reject for ${String(bad)}`)
  }

  // Exact outbound limits: N <= 256, O <= 160 (excluding prefix and LF).
  const nExact = '{' + ' '.repeat(NATIVE_CONTROL_LIMIT - 2) + '}'
  const oExact = '{' + ' '.repeat(OPERATOR_OUT_LIMIT - 2) + '}'
  assert.equal(formatOutboundFrame('N', nExact)?.length, NATIVE_CONTROL_LIMIT + 2)
  assert.equal(formatOutboundFrame('O', oExact)?.length, OPERATOR_OUT_LIMIT + 2)
  assert.equal(formatOutboundFrame('N', 'a'.repeat(NATIVE_CONTROL_LIMIT + 1)), null)
  assert.equal(formatOutboundFrame('O', 'b'.repeat(OPERATOR_OUT_LIMIT + 1)), null)
  assert.equal(formatOutboundFrame('N', ''), null)
  for (const prefix of ['N', 'O']) assert.equal(formatOutboundFrame(prefix, ' {}'), null)
  assert.equal(formatOutboundFrame('X', 'ok'), null)
  assert.equal(formatOutboundFrame('O', 'bad\nline'), null)
  assert.equal(formatOutboundFrame('N', Buffer.from([0x7f])), null)
})

test('demuxes split 1-byte chunks and coalesced frames and muxes split outbound writes atomically', async () => {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const duplex = createDuplexPipe({ input: stdin, output: stdout })

  const nativeInLines = collectLines(duplex.native.input)
  const operatorInLines = collectLines(duplex.operator.input)
  const stdoutLines = collectLines(stdout)

  const ready = readyJson()
  const start = '{"action":"start","revision":0}'
  const curRes = '{"op":"currentResult","seq":1,"generation":1,"status":"none","ended":false}'
  const stop = '{"action":"stop","revision":1}'

  // Deliver first frame split into 1-byte chunks.
  const firstFrame = Buffer.from(`N${ready}\n`, 'latin1')
  for (let i = 0; i < firstFrame.length; i++) {
    stdin.write(firstFrame.subarray(i, i + 1))
  }
  // Deliver multiple N and O frames coalesced into one chunk.
  stdin.write(Buffer.from(`O${start}\nN${curRes}\nO${stop}\n`, 'latin1'))
  await drain()

  assert.deepEqual(nativeInLines, [ready, curRes])
  assert.deepEqual(operatorInLines, [start, stop])

  // Split outbound writes across both channels must not interleave mid-line.
  duplex.operator.output.write('{"revision":0,')
  duplex.native.output.write('{"op":"stop","seq":1,')
  duplex.operator.output.write('"state":"idle"}\n{"revision":1,"state":"ended"}\n')
  duplex.native.output.write('"generation":1}\n')
  duplex.native.output.end()
  duplex.operator.output.end()

  const result = await duplex.done
  assert.deepEqual(result, { violation: null, clean: true })
  assert.deepEqual(stdoutLines, [
    'O{"revision":0,"state":"idle"}',
    'O{"revision":1,"state":"ended"}',
    'N{"op":"stop","seq":1,"generation":1}'
  ])
  assert.equal(stdin.listenerCount('data'), 0)
})

test('enforces exact inbound byte limits including 4096 ready, 256 native, and 128 operator', async () => {
  // 4096-byte N ready payload (padded with spaces in valid JSON) is accepted; 4097 fails.
  const baseReady = readyJson()
  const pad4096 = ' '.repeat(NATIVE_READY_LIMIT - Buffer.byteLength(baseReady, 'utf8'))
  const exactReady = baseReady.slice(0, -1) + pad4096 + '}'
  assert.equal(Buffer.byteLength(exactReady, 'utf8'), NATIVE_READY_LIMIT)
  assert.equal(parseInboundFrame('N' + exactReady, { expectReady: true }).ok, true)

  const overReady = baseReady.slice(0, -1) + pad4096 + ' }'
  assert.equal(Buffer.byteLength(overReady, 'utf8'), NATIVE_READY_LIMIT + 1)
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    // Mid-stream overflow before LF must fail immediately.
    stdin.write('N' + overReady)
    const done = await duplex.done
    assert.deepEqual(done, { violation: 'overflow', clean: false })
  }

  // Subsequent N control payload > 256 bytes fails immediately.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    stdin.write(`N${readyJson()}\n`)
    stdin.write('N' + ' '.repeat(NATIVE_CONTROL_LIMIT + 1))
    const done = await duplex.done
    assert.deepEqual(done, { violation: 'overflow', clean: false })
  }

  // Inbound O payload > 128 bytes fails immediately.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    stdin.write(`N${readyJson()}\n`)
    stdin.write('O' + ' '.repeat(OPERATOR_IN_LIMIT + 1))
    const done = await duplex.done
    assert.deepEqual(done, { violation: 'overflow', clean: false })
  }
})

test('rejects early EOF and truncated lines on inbound and outbound streams', async () => {
  // Immediate EOF before N ready.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    const bridgePromise = createNativeBridge({
      input: duplex.native.input,
      output: duplex.native.output,
      handshakeTimeoutMs: 500
    })
    stdin.end()
    await assert.rejects(bridgePromise)
    assert.deepEqual(await duplex.done, { violation: 'early-eof', clean: false })
  }

  // Truncated partial line before N ready.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    stdin.end('N{"op":"ready"')
    assert.deepEqual(await duplex.done, { violation: 'truncated', clean: false })
  }

  // Truncated partial line after N ready.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    stdin.write(`N${readyJson()}\n`)
    stdin.end('O{"action":"start"')
    assert.deepEqual(await duplex.done, { violation: 'truncated', clean: false })
  }

  // Truncated outbound line on end.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    stdin.write(`N${readyJson()}\n`)
    duplex.operator.output.end('{"revision":0,"state":"idle"}')
    assert.deepEqual(await duplex.done, { violation: 'output-truncated', clean: false })
  }
})

test('rejects wrong messages and oversized outbound frames without leaking invalid output', async () => {
  // First line O instead of N fails immediately even before LF.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    stdin.write('O')
    assert.deepEqual(await duplex.done, { violation: 'expected-native-ready', clean: false })
  }

  // Unknown prefix after ready fails immediately.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    stdin.write(`N${readyJson()}\n`)
    stdin.write('Z{"action":"start","revision":0}\n')
    assert.deepEqual(await duplex.done, { violation: 'invalid-prefix', clean: false })
  }

  // Oversized outbound O line (> 160 bytes) is never written to stdout.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const written = []
    stdout.on('data', chunk => written.push(chunk.toString('latin1')))
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    stdin.write(`N${readyJson()}\n`)
    duplex.operator.output.write('x'.repeat(OPERATOR_OUT_LIMIT + 1) + '\n')
    assert.deepEqual(await duplex.done, { violation: 'output-overflow', clean: false })
    assert.deepEqual(written, [])
  }

  // Oversized outbound N line (> 256 bytes) is never written to stdout.
  {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const written = []
    stdout.on('data', chunk => written.push(chunk.toString('latin1')))
    const duplex = createDuplexPipe({ input: stdin, output: stdout })
    stdin.write(`N${readyJson()}\n`)
    duplex.native.output.write('y'.repeat(NATIVE_CONTROL_LIMIT + 1) + '\n')
    assert.deepEqual(await duplex.done, { violation: 'output-overflow', clean: false })
    assert.deepEqual(written, [])
  }
})

test('destroying either producer before end fails both channels', async () => {
  for (const producer of ['native', 'operator']) {
    const input = new PassThrough()
    const duplex = createDuplexPipe({ input, output: new PassThrough() })
    input.write(`N${readyJson()}\n`)
    duplex[producer].output.destroy()
    assert.deepEqual(await duplex.done, { violation: 'output-closed', clean: false })
    assert.equal(input.listenerCount('data'), 0)
    assert(duplex.native.output.destroyed && duplex.operator.output.destroyed)
  }
})

test('clean duplex shutdown sends N stop on O stop and waits for N stopped before O ended', { timeout: 5000 }, async () => {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const duplex = createDuplexPipe({ input: stdin, output: stdout })

  const observed = []
  let outBuf = ''
  let launched = false
  let stoppedSent = false

  stdout.on('data', chunk => {
    outBuf += chunk.toString('latin1')
    let idx
    while ((idx = outBuf.indexOf('\n')) !== -1) {
      const frame = outBuf.slice(0, idx)
      outBuf = outBuf.slice(idx + 1)
      const prefix = frame[0]
      const msg = JSON.parse(frame.slice(1))
      observed.push({ prefix, msg })
      // The other process replies on a later turn, after the current action settles.
      setImmediate(() => {
        if (prefix === 'N') {
          if (msg.op === 'current') {
            const app = launched ? readbacks.YouTube[0] : startApp
            stdin.write(`N${JSON.stringify({
              op: 'currentResult',
              seq: msg.seq,
              generation: 1,
              status: 'app',
              appId: app.appId,
              namespace: app.namespace,
              ended: false
            })}\n`)
          } else if (msg.op === 'launch') {
            launched = true
            stdin.write(`N${JSON.stringify({
              op: 'launchResult',
              seq: msg.seq,
              generation: 1,
              status: 'accepted',
              ended: false
            })}\n`)
          } else if (msg.op === 'stop') {
            stoppedSent = true
            stdin.write(`N${JSON.stringify({
              op: 'stopped',
              seq: msg.seq,
              generation: 1
            })}\n`)
          }
        } else if (prefix === 'O') {
          if (msg.state === 'idle') {
            stdin.write(`O{"action":"start","revision":${msg.revision}}\n`)
          } else if (msg.state === 'launchPending') {
            stdin.write(`O{"action":"launchAccepted","revision":${msg.revision}}\n`)
          } else if (msg.state === 'waiting') {
            vmGrid(f).then(view => { screen = view })
          } else if (msg.state === 'comparing') {
            stdin.write(`O{"action":"match","revision":${msg.revision}}\n`)
          } else if (msg.state === 'matchSaved') {
            screen.advance(500)
          } else if (msg.state === 'active') {
            navigateTo(screen, ORDER.indexOf('YouTube'))
            screen.press()
            screen.press()
          } else if (msg.state === 'nativeVerified') {
            assert.equal(msg.tile, 'YouTube')
            stdin.write(`O{"action":"stop","revision":${msg.revision}}\n`)
          }
        }
      })
    }
  })

  stdin.write(`N${readyJson()}\n`)

  let f
  let screen
  const bridge = await createNativeBridge({
    input: duplex.native.input,
    output: duplex.native.output,
    now: () => f?.now?.() ?? 0,
    handshakeTimeoutMs: 2_000
  })

  let record = null
  let released = false
  const store = {
    binding: bridge.ready.binding,
    async load() { return record },
    async save(value) { record = value },
    close() { released = true }
  }

  let trial
  f = await combinedFixture({
    driver: bridge.mac,
    disk: store,
    async createTrial(options) {
      trial = await supervisedFavoritesTrial(options)
      return trial
    }
  })

  const session = channel({
    trial,
    input: duplex.operator.input,
    output: duplex.operator.output,
    schedule: fn => setInterval(() => { f.advance(50); fn() }, 15)
  })

  const channelCode = await session.done
  const bridgeDone = await bridge.done
  const duplexDone = await duplex.done

  assert.equal(channelCode, 0)
  assert.deepEqual(bridgeDone, { violation: null, pairingRejected: false, clean: true })
  assert.deepEqual(duplexDone, { violation: null, clean: true })
  assert.equal(stoppedSent, true)
  assert.equal(released, true)
  assert.equal(f.server.listening, false)

  // N stop must be emitted before O ended.
  const nStopIdx = observed.findIndex(e => e.prefix === 'N' && e.msg.op === 'stop')
  const oEndedIdx = observed.findIndex(e => e.prefix === 'O' && e.msg.state === 'ended')
  assert(nStopIdx !== -1 && oEndedIdx !== -1 && nStopIdx < oEndedIdx)
  assert.equal(stdin.listenerCount('data'), 0)
})

test('parent EOF during shutdown fails closed without deadlock', async () => {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const duplex = createDuplexPipe({ input: stdin, output: stdout })

  stdin.write(`N${readyJson()}\n`)

  let f
  const bridge = await createNativeBridge({
    input: duplex.native.input,
    output: duplex.native.output,
    now: () => f?.now?.() ?? 0,
    handshakeTimeoutMs: 2_000
  })

  let record = null
  let released = false
  const store = {
    binding: bridge.ready.binding,
    async load() { return record },
    async save(value) { record = value },
    close() { released = true }
  }

  let trial
  f = await combinedFixture({
    driver: bridge.mac,
    disk: store,
    async createTrial(options) {
      trial = await supervisedFavoritesTrial(options)
      return trial
    }
  })

  const session = channel({
    trial,
    input: duplex.operator.input,
    output: duplex.operator.output,
    schedule: fn => setInterval(() => { f.advance(50); fn() }, 15)
  })

  // Parent drops stdin abruptly without sending N stopped.
  stdin.end()

  const channelCode = await session.done
  const bridgeDone = await bridge.done
  const duplexDone = await duplex.done

  // Bridge did not receive N stopped or sessionEnded, so shutdown is not clean (fail-closed).
  assert.equal(channelCode, 1)
  assert.equal(bridgeDone.clean, false)
  assert.equal(duplexDone.violation, null)
  assert.equal(released, true)
  assert.equal(f.server.listening, false)
  assert.equal(stdin.listenerCount('data'), 0)
})
