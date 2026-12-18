// Synthetic duplex fixture for one Node child driven by Swift OperatorMachine
// and NativeBridgeHost over one stdin/stdout pipe. No env vars, network, hardware,
// or Keychain access required. Uses real createNativeBridge, supervisedFavoritesTrial,
// served vmGrid, fake frontend, and one in-memory store bound to Swift's ready handshake.
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { createDuplexPipe } from '../../../duplex-pipe.mjs'
import { createNativeBridge } from '../../../native-bridge.mjs'
import { channel } from '../../../operator.mjs'
import { supervisedFavoritesTrial } from '../../../supervised-favorites.mjs'
import { combinedFixture, navigateTo, destination } from '../../../combined-grid.fixture.mjs'
import { vmGrid } from '../../../served-grid.fixture.mjs'
import { ORDER } from '../../../destination.mjs'

const timeout = setTimeout(() => process.exit(1), 15_000)
const duplex = createDuplexPipe({ input: process.stdin, output: process.stdout })
const expectedNative = ORDER.slice(1)

let exitCode = 1
let f

try {
  const nativeOut = new PassThrough()
  nativeOut.pipe(duplex.native.output)

  let nativeCurrents = 0
  const nativeLaunches = []
  let nativeStopSent = false

  createInterface({ input: nativeOut }).on('line', line => {
    const message = JSON.parse(line)
    if (message.op === 'current') nativeCurrents++
    else if (message.op === 'launch') nativeLaunches.push(message.app)
    else if (message.op === 'stop') nativeStopSent = true
  })

  const bridge = await createNativeBridge({
    input: duplex.native.input,
    output: nativeOut,
    now: () => f?.now?.() ?? 0,
    handshakeTimeoutMs: 5_000
  })

  assert.deepEqual(
    Object.keys(bridge.ready.services).sort(),
    [...expectedNative].sort(),
    'Synthetic handshake must map all six native favorites'
  )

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

  const operatorOut = new PassThrough()
  operatorOut.pipe(duplex.operator.output)

  let screen
  let index = 0

  createInterface({ input: operatorOut }).on('line', line => {
    const message = JSON.parse(line)
    switch (message.state) {
      case 'waiting':
        vmGrid(f).then(view => { screen = view }).catch(() => process.exit(1))
        break
      case 'comparing':
        assert.equal(screen.status.replaceAll(' ', ''), 'MatchonMac:' + message.comparison)
        break
      case 'matchSaved':
        screen.advance(500)
        break
      case 'active':
        navigateTo(screen, index)
        screen.press()
        screen.press()
        break
      case 'confirmingJellyfin':
        assert.deepEqual(screen.navigation, [destination])
        assert.equal(nativeCurrents, 0)
        assert.equal(nativeLaunches.length, 0)
        break
      case 'confirmedJellyfin':
      case 'nativeVerified':
        if (index) {
          assert.equal(message.tile, ORDER[index])
          assert.deepEqual(screen.navigation, [])
        }
        screen?.hide()
        index++
        break
    }
  })

  let requiredClear = false
  const session = channel({
    // A refused Start echoes idle and leaves no reservation to revoke.
    trial: {
      ...trial,
      line: process.env.STOP_ON_BOOT === 'refused'
        ? async action => { assert.equal(action, 'start'); return false }
        : trial.line,
      close(options) {
        requiredClear = options?.requireClear === true
        return trial.close(options)
      }
    },
    input: duplex.operator.input,
    output: operatorOut,
    schedule: fn => setInterval(() => {
      if (trial.snapshot().state === 'nativePending') f.advance(50)
      fn()
    }, 25)
  })

  const channelCode = await session.done
  const bridgeDone = await bridge.done
  const duplexDone = await duplex.done

  assert.equal(channelCode, 0)
  assert.deepEqual(bridgeDone, { violation: null, pairingRejected: false, clean: true })
  assert.deepEqual(duplexDone, { violation: null, clean: true })
  assert.equal(nativeStopSent, true)
  if (process.env.STOP_ON_BOOT) {
    assert.equal(requiredClear, process.env.STOP_ON_BOOT === 'unread')
    assert.equal(index, 0)
    assert.equal(nativeCurrents, 0)
    assert.deepEqual(nativeLaunches, [])
    if (requiredClear) assert.deepEqual(record, { v: 1, unresolved: null })
    else assert.equal(record, null)
  } else {
    assert.equal(index, ORDER.length)
    assert.deepEqual(nativeLaunches, expectedNative)
    assert(nativeCurrents >= expectedNative.length * 2)
  }
  assert(released && !f.server.listening)
  exitCode = 0
} finally {
  await duplex.close()
  clearTimeout(timeout)
  if (exitCode) process.exitCode = exitCode
}
