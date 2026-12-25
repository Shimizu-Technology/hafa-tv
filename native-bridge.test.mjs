import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { nativeTrial } from './native-trial.mjs'
import {
  CONTROL_LINE_LIMIT,
  HANDSHAKE_LINE_LIMIT,
  MAX_TTL_MS,
  NATIVE_APPS,
  createNativeBridge,
  formatChildMessage,
  parseParentMessage,
  toObservePayload
} from './native-bridge.mjs'

const origin = 'https://trial.invalid:8754'
const firmware = 'synthetic-fw-1'
const binding = 'a'.repeat(64)
const drain = () => new Promise(resolve => setImmediate(resolve))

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

function readyFrame(overrides = {}) {
  return {
    op: 'ready',
    generation: 1,
    binding,
    firmware,
    runtime: [runtimeApp],
    services: readbacks,
    ...overrides
  }
}

async function signedViewer({ page, operator }, action = 'start') {
  const start = await operator[action]()
  assert(start.ok)
  const { id, tiles, challenge } = page.begin()
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const match = createHash('sha256').update(JSON.stringify([origin, id, pub])).digest('hex').slice(0, 12)
  let next = challenge
  function packet(name) {
    const data = Buffer.from(JSON.stringify([origin, id, next, name]))
    const sig = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })
    return [name, name === 'focus' ? pub : null, sig.toString('base64')]
  }
  const focus = await page.submit(packet('focus'))
  assert.equal(focus.state, 'comparing')
  next = focus.challenge
  assert.equal(page.comparison(), match)
  return { tiles, packet, id: start.attempt, approve: () => operator.match(start.attempt, match) }
}

function createFakeParent({ onMessage, ready = readyFrame() } = {}) {
  const toChild = new PassThrough()
  const fromChild = new PassThrough()
  const received = []
  let buf = ''
  fromChild.on('data', chunk => {
    buf += chunk.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\n')) !== -1) {
      const raw = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      const msg = JSON.parse(raw)
      received.push(msg)
      onMessage?.(msg, send, toChild)
    }
  })
  function send(obj) {
    toChild.write(JSON.stringify(obj) + '\n')
  }
  if (ready) send(ready)
  return { toChild, fromChild, received, send }
}

async function bridgedTrial({ onMessage, ready = readyFrame(), disk, requestTimeoutMs = MAX_TTL_MS } = {}) {
  let time = 0
  let record = null
  const store = disk ?? {
    binding,
    load: async () => record,
    save: async value => { record = value }
  }
  const parent = createFakeParent({ onMessage, ready })
  const bridge = await createNativeBridge({
    input: parent.toChild,
    output: parent.fromChild,
    expectedBinding: binding,
    expectedFirmware: firmware,
    now: () => time,
    requestTimeoutMs
  })
  const trial = await nativeTrial({ origin, store, mac: bridge.mac, now: () => time })
  return {
    ...trial,
    bridge,
    parent,
    store,
    advance(ms) {
      time += ms
      trial.operator.tick()
    }
  }
}

test('wire parser enforces bounds, strict allowlists, and invariants', () => {
  const validReady = JSON.stringify(readyFrame())
  assert(parseParentMessage(validReady, { expectReady: true }))
  assert.equal(parseParentMessage(validReady, { expectReady: false }), null)

  // Jellyfin, unknown keys, colliding readback/runtime, invalid binding, non-ASCII, and overflow are rejected.
  assert.equal(parseParentMessage(JSON.stringify(readyFrame({
    services: { Jellyfin: [{ appId: 'jf', namespace: 1 }] }
  })), { expectReady: true }), null)
  assert.equal(parseParentMessage(JSON.stringify({ ...readyFrame(), extra: true }), { expectReady: true }), null)
  assert.equal(parseParentMessage(JSON.stringify(readyFrame({
    services: { YouTube: [runtimeApp] }
  })), { expectReady: true }), null)
  assert.equal(parseParentMessage(JSON.stringify(readyFrame({ binding: 'z'.repeat(64) })), { expectReady: true }), null)
  assert.equal(parseParentMessage('a'.repeat(HANDSHAKE_LINE_LIMIT + 1), { expectReady: true }), null)
  assert.equal(parseParentMessage(JSON.stringify({ op: 'sessionEnded', generation: 1 }) + '\u007f'), null)

  // Control replies enforce exact keys, status allowlists, and ended invariants.
  assert(parseParentMessage(JSON.stringify({
    op: 'currentResult', seq: 1, generation: 1, status: 'app', appId: 'synthetic-start', namespace: 2, ended: false
  })))
  assert.equal(parseParentMessage(JSON.stringify({
    op: 'currentResult', seq: 1, generation: 1, status: 'app', appId: 'synthetic-start', namespace: 2, ended: true
  })), null)
  assert.equal(parseParentMessage(JSON.stringify({
    op: 'currentResult', seq: 1, generation: 1, status: 'none', appId: 'synthetic-start', ended: false
  })), null)
  assert.equal(parseParentMessage(JSON.stringify({
    op: 'currentResult', seq: 1, generation: 1, status: 'pairingRejected', ended: false
  })), null)
  assert.equal(parseParentMessage(JSON.stringify({
    op: 'launchResult', seq: 2, generation: 1, status: 'accepted', ended: true
  })), null)
  assert.equal(parseParentMessage(JSON.stringify({
    op: 'launchResult', seq: 2, generation: 1, status: 'uncertain', ended: false
  })), null)
  assert.equal(parseParentMessage('{"op":"sessionEnded","generation":1,' + '"a":"' + 'x'.repeat(CONTROL_LINE_LIMIT) + '"}'), null)

  // Child formatter allows only bounded semantic requests; refuses Jellyfin, URLs, arbitrary payloads, bad TTL.
  assert(formatChildMessage({ op: 'launch', seq: 2, generation: 1, attempt: 'att-1', app: 'YouTube', ttlMs: 10000 }))
  assert.equal(formatChildMessage({ op: 'launch', seq: 2, generation: 1, attempt: 'att-1', app: 'Jellyfin', ttlMs: 10000 }), null)
  assert.equal(formatChildMessage({ op: 'launch', seq: 2, generation: 1, attempt: 'att-1', app: 'YouTube', ttlMs: 10001 }), null)
  assert.equal(formatChildMessage({ op: 'launch', seq: 2, generation: 1, attempt: 'att-1', app: 'YouTube', ttlMs: 0 }), null)
  assert.equal(formatChildMessage({
    op: 'launch', seq: 2, generation: 1, attempt: 'att-1', app: 'YouTube', ttlMs: 1000, url: 'https://evil.invalid'
  }), null)
  assert.equal(formatChildMessage({ op: 'cancel', seq: 2, generation: 1, targetSeq: 2 }), null)
  assert.equal(formatChildMessage({ op: 'forget', seq: 2, generation: 1 }), null)

  assert.equal(toObservePayload({ status: 'unknown' }), null)
  assert.equal(toObservePayload({ status: 'failed' }), null)
  assert.equal(toObservePayload({ status: 'pairingRejected' }), null)
})

for (const appName of NATIVE_APPS) {
  test(`${appName} executes one semantic launch and requires independent changed readback over pipe`, async () => {
    let reads = 0
    let targetActive = false
    const launches = []
    const h = await bridgedTrial({
      onMessage(msg, send) {
        if (msg.op === 'current') {
          reads++
          const app = targetActive ? readbacks[appName][0] : startApp
          send({
            op: 'currentResult',
            seq: msg.seq,
            generation: msg.generation,
            status: 'app',
            appId: app.appId,
            namespace: app.namespace,
            ended: false
          })
        } else if (msg.op === 'launch') {
          launches.push(msg)
          send({ op: 'launchResult', seq: msg.seq, generation: msg.generation, status: 'accepted', ended: false })
        } else if (msg.op === 'stop') {
          send({ op: 'stopped', seq: msg.seq, generation: msg.generation })
        }
      }
    })

    const v = await signedViewer(h)
    assert(!v.tiles[0].enabled, 'Jellyfin must stay disabled in native trial')
    assert(v.approve())
    const choice = v.packet(appName)
    const first = h.page.submit(choice)
    assert.equal(await h.page.submit(choice), null)
    assert.deepEqual(await first, { state: 'nativeChoice' })
    await drain()

    assert.equal(launches.length, 1)
    assert.equal(launches[0].app, appName)
    assert.deepEqual(Object.keys(launches[0]).sort(), ['app', 'attempt', 'generation', 'op', 'seq', 'ttlMs'])
    assert.equal(h.operator.outcomes().length, 1) // start only; tile not yet verified!

    // Disconnect page and verify unchanged readback does not grant credit.
    h.operator.disconnect(v.id)
    h.advance(249)
    await drain()
    assert.equal(reads, 2)
    assert.equal(h.operator.outcomes().length, 1)

    // Independent changed readback verifies the opening.
    targetActive = true
    h.advance(1)
    await drain()
    assert.equal(h.operator.outcomes().at(-1).outcome, 'verified')
    assert.equal(h.operator.status().warning, null)
    assert.equal(launches.length, 1)

    // Forget is never sent over the pipe.
    assert.equal(h.bridge.mac.forget(), false)
    assert(!h.parent.received.some(m => m.op === 'forget'))
    assert.equal(await h.operator.stop(), true)
    assert.equal((await h.bridge.done).clean, true)
  })
}

test('already-open and unreadable baselines never dispatch a launch', async () => {
  for (const [status, extra, expectedState, expectedOutcome] of [
    ['app', readbacks.Netflix[0], 'alreadyOpen', 'already-open'],
    ['none', {}, 'preDispatchFailed', 'not-sent'],
    ['unknown', {}, 'preDispatchFailed', 'not-sent']
  ]) {
    const launches = []
    const h = await bridgedTrial({
      onMessage(msg, send) {
        if (msg.op === 'current') {
          send({ op: 'currentResult', seq: msg.seq, generation: msg.generation, status, ...extra, ended: false })
        } else if (msg.op === 'launch') {
          launches.push(msg)
        } else if (msg.op === 'stop') {
          send({ op: 'stopped', seq: msg.seq, generation: msg.generation })
        }
      }
    })
    const v = await signedViewer(h)
    assert(v.approve())
    assert.deepEqual(await h.page.submit(v.packet('Netflix')), { state: expectedState })
    await drain()
    assert.equal(launches.length, 0)
    assert.equal(h.operator.outcomes().at(-1).outcome, expectedOutcome)
    assert.equal(h.operator.status().warning, null)
    assert.equal(await h.operator.stop(), true)
  }
})

test('terminal notSent settles grant cleanly without a warning before retiring session', async () => {
  let reads = 0
  const h = await bridgedTrial({
    onMessage(msg, send, toChild) {
      if (msg.op === 'current') {
        reads++
        send({
          op: 'currentResult', seq: msg.seq, generation: msg.generation,
          status: 'app', appId: startApp.appId, namespace: startApp.namespace, ended: false
        })
      } else if (msg.op === 'launch') {
        send({ op: 'launchResult', seq: msg.seq, generation: msg.generation, status: 'notSent', ended: true })
        toChild.end()
      }
    }
  })
  const v = await signedViewer(h)
  assert(v.approve())
  assert.deepEqual(await h.page.submit(v.packet('YouTube')), { state: 'nativeChoice' })
  await drain()
  assert.equal(reads, 1)
  assert.equal(h.operator.outcomes().at(-1).outcome, 'not-sent')
  assert.equal(h.operator.status().warning, null)
  assert.equal(h.bridge.mac.snapshot().authenticated, false)
  assert.equal(await h.operator.stop(), true)
})

test('EOF during baseline drops unsent choice; EOF during in-flight launch persists warning', async () => {
  // Baseline EOF -> zero launches, no warning.
  {
    const launches = []
    const h = await bridgedTrial({
      onMessage(msg, _send, toChild) {
        if (msg.op === 'current') toChild.end()
        if (msg.op === 'launch') launches.push(msg)
      }
    })
    const v = await signedViewer(h)
    assert(v.approve())
    assert.equal(await h.page.submit(v.packet('Hulu')), null)
    await h.bridge.done
    await drain()
    assert.equal(launches.length, 0)
    assert.equal(h.operator.status().warning, null)
    await h.operator.stop()
  }

  // Launch EOF -> unresolved warning persisted across restart.
  {
    const h = await bridgedTrial({
      onMessage(msg, send, toChild) {
        if (msg.op === 'current') {
          send({
            op: 'currentResult', seq: msg.seq, generation: msg.generation,
            status: 'app', appId: startApp.appId, namespace: startApp.namespace, ended: false
          })
        } else if (msg.op === 'launch') {
          toChild.end()
        }
      }
    })
    const v = await signedViewer(h)
    assert(v.approve())
    assert.deepEqual(await h.page.submit(v.packet('Hulu')), { state: 'nativeChoice' })
    await h.bridge.done
    await drain()
    assert.equal(h.operator.outcomes().at(-1).outcome, 'unconfirmed')
    assert(h.operator.status().warning)
    await h.operator.stop()

    const restarted = await bridgedTrial({
      disk: h.store,
      onMessage(msg, send) {
        if (msg.op === 'stop') send({ op: 'stopped', seq: msg.seq, generation: msg.generation })
      }
    })
    assert.equal((await restarted.operator.start()).reason, 'warning')
    assert(await restarted.operator.acknowledge(restarted.operator.status().warning.attempt))
    assert.equal(restarted.parent.received.filter(m => m.op === 'launch').length, 0)
    assert.equal(await restarted.operator.stop(), true)
  }
})

test('late, stale-seq, stale-generation, and unsolicited parent replies are refused', async () => {
  // 1. Late launchResult after local 10s deadline cannot verify or continue session.
  {
    let heldLaunch = null
    const h = await bridgedTrial({
      onMessage(msg, send) {
        if (msg.op === 'current') {
          send({
            op: 'currentResult', seq: msg.seq, generation: msg.generation,
            status: 'app', appId: startApp.appId, namespace: startApp.namespace, ended: false
          })
        } else if (msg.op === 'launch') {
          heldLaunch = { msg, send }
        }
      }
    })
    const v = await signedViewer(h)
    assert(v.approve())
    assert.deepEqual(await h.page.submit(v.packet('Spotify')), { state: 'nativeChoice' })
    await drain()
    assert(heldLaunch)
    // Expire the 10-second attempt window; nativeTrial aborts request.signal and sends cancel.
    h.advance(10_000)
    await drain()
    assert(h.parent.received.some(m => m.op === 'cancel' && m.targetSeq === heldLaunch.msg.seq))
    // A late reply for the cancelled seq cannot verify or clear the warning.
    heldLaunch.send({
      op: 'launchResult', seq: heldLaunch.msg.seq, generation: heldLaunch.msg.generation, status: 'accepted', ended: false
    })
    await drain()
    assert.equal(h.operator.outcomes().at(-1).outcome, 'unconfirmed')
    assert(h.operator.status().warning)
    // A duplicate reply for the same cancelled seq is a protocol violation.
    heldLaunch.send({
      op: 'launchResult', seq: heldLaunch.msg.seq, generation: heldLaunch.msg.generation, status: 'accepted', ended: false
    })
    await drain()
    assert.equal(h.bridge.status().violation, 'stale-sequence')
    assert.equal(h.bridge.mac.snapshot().authenticated, false)
  }

  // 2. Intervening app change settles unconfirmed and ignores late target readback.
  {
    let phase = 'start'
    const h = await bridgedTrial({
      onMessage(msg, send) {
        if (msg.op === 'current') {
          const app = phase === 'start' ? startApp : phase === 'other' ? readbacks.Netflix[0] : readbacks.YouTube[0]
          send({
            op: 'currentResult', seq: msg.seq, generation: msg.generation,
            status: 'app', appId: app.appId, namespace: app.namespace, ended: false
          })
        } else if (msg.op === 'launch') {
          phase = 'other'
          send({ op: 'launchResult', seq: msg.seq, generation: msg.generation, status: 'accepted', ended: false })
        } else if (msg.op === 'stop') {
          send({ op: 'stopped', seq: msg.seq, generation: msg.generation })
        }
      }
    })
    const v = await signedViewer(h)
    assert(v.approve())
    assert.deepEqual(await h.page.submit(v.packet('YouTube')), { state: 'nativeChoice' })
    await drain()
    assert.equal(h.operator.outcomes().at(-1).outcome, 'unconfirmed')
    assert.equal(h.operator.outcomes().at(-1).detail, 'changed')
    assert(h.operator.status().warning)
    phase = 'target'
    h.advance(500)
    await drain()
    assert.equal(h.operator.outcomes().at(-1).outcome, 'unconfirmed')
    assert.equal(await h.operator.stop(), true)
  }

  // 3. Direct bridge deadline check refuses a late accepted reply even without signal abort.
  {
    let time = 0
    let held = null
    const parent = createFakeParent({
      onMessage(msg, send) {
        if (msg.op === 'launch') held = { msg, send }
      }
    })
    const bridge = await createNativeBridge({
      input: parent.toChild,
      output: parent.fromChild,
      expectedBinding: binding,
      expectedFirmware: firmware,
      now: () => time,
      requestTimeoutMs: 500
    })
    const pending = bridge.mac.launch('YouTube', { generation: 1, attempt: 'att-late', signal: new AbortController().signal })
    await drain()
    assert(held)
    time = 500
    held.send({ op: 'launchResult', seq: held.msg.seq, generation: 1, status: 'accepted', ended: false })
    assert.equal(await pending, 'uncertain')
    assert.equal(bridge.mac.snapshot().authenticated, false)
  }

  // 4. Wrong generation and unsolicited result invalidate the bridge immediately.
  for (const [badReply, expectedViolation] of [
    [{ op: 'currentResult', seq: 99, generation: 1, status: 'none', ended: false }, 'stale-sequence'],
    [{ op: 'sessionEnded', generation: 2 }, 'stale-generation']
  ]) {
    const h = await bridgedTrial({ onMessage() {} })
    h.parent.send(badReply)
    await drain()
    assert.equal(h.bridge.status().violation, expectedViolation)
    assert.equal(h.bridge.mac.snapshot().authenticated, false)
    assert.equal(await h.operator.stop(), false)
  }
})

test('Stop clears the reservation only when Swift proves pre-send cancellation', async () => {
  for (const revoked of [true, false]) {
    const h = await bridgedTrial({
      onMessage({ op, seq, generation, targetSeq }, send) {
        if (op === 'current') send({ op: 'currentResult', seq, generation, status: 'app', ...startApp, ended: false })
        if (op === 'cancel' && revoked) {
          send({ op: 'launchResult', seq: targetSeq, generation, status: 'notSent', ended: false })
        }
        if (op === 'stop') send({ op: 'stopped', seq, generation })
      }
    })
    const viewer = await signedViewer(h)
    assert(viewer.approve())
    assert.deepEqual(await h.page.submit(viewer.packet('Netflix')), { state: 'nativeChoice' })
    assert.equal(await h.operator.stop(), true)
    assert.equal(Boolean((await h.store.load()).unresolved), !revoked)
  }
})

test('only the matched current page can reach the Mac after Relaunch or restart', async () => {
  const parent = {
    onMessage({ op, seq, generation }, send) {
      if (op === 'current') send({ op: 'currentResult', seq, generation, status: 'app', ...startApp, ended: false })
      if (op === 'launch') send({ op: 'launchResult', seq, generation, status: 'notSent', ended: false })
      if (op === 'stop') send({ op: 'stopped', seq, generation })
    }
  }
  const first = await bridgedTrial(parent)
  const old = await signedViewer(first)
  assert(old.approve())
  const stale = old.packet('YouTube')
  const second = await signedViewer(first, 'relaunch')
  assert(second.approve())
  assert.equal(await first.page.submit(stale), null)
  assert.deepEqual(first.parent.received, [])
  assert(await first.operator.stop())

  const fresh = await bridgedTrial({ ...parent, disk: first.store })
  const viewer = await signedViewer(fresh)
  assert.equal(await fresh.page.submit(viewer.packet('YouTube')), null)
  assert(viewer.approve())
  assert.equal(await fresh.page.submit(second.packet('YouTube')), null)
  assert.equal(await fresh.page.submit(viewer.packet('Jellyfin')), null)
  const forged = viewer.packet('Netflix')
  forged[0] = 'YouTube'
  assert.equal(await fresh.page.submit(forged), null)
  assert.deepEqual(fresh.parent.received, [])
  assert.deepEqual(await fresh.page.submit(viewer.packet('YouTube')), { state: 'nativeChoice' })
  await drain()
  assert.deepEqual(fresh.parent.received.map(m => m.op), ['current', 'launch'])
  assert(await fresh.operator.stop())
})

test('a cancelled read cannot receive a launch reply', async () => {
  const h = await bridgedTrial()
  const controller = new AbortController()
  const pending = h.bridge.mac.current({ generation: 1, attempt: 'att-read', signal: controller.signal })
  controller.abort()
  assert.equal(await pending, null)
  h.parent.send({ op: 'launchResult', seq: 1, generation: 1, status: 'notSent', ended: false })
  assert.equal(h.bridge.status().violation, 'mismatched-reply')
  assert.equal(await h.operator.stop(), false)
})
