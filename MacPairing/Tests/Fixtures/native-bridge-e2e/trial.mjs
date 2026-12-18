// Dedicated opt-in offline E2E fixture for NativeBridgeTests.
// Never packaged into Stage A/B bundles. Uses real nativeTrial, native-bridge.mjs,
// supervisedJournal, and ECDSA P-256 signed synthetic viewer choices over stdin/stdout.
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { supervisedJournal } from '../../../../journal.mjs'
import { createNativeBridge } from '../../../../native-bridge.mjs'
import { combinedFixture, openGrid, navigateTo, destination } from '../../../../combined-grid.fixture.mjs'
import { ORDER } from '../../../../destination.mjs'
import { nativeTrial } from '../../../../native-trial.mjs'

const { HOME, NAME, TV_BINDING, HAFATV_NATIVE_FIRMWARE, HAFATV_NATIVE_BRIDGE_FIXTURE } = process.env
const matched = HOME && isAbsolute(HOME) &&
  /^hafatv-native-bridge-([a-z0-9-]+)-[0-9a-f-]{36}$/i.exec(basename(HOME))
assert(HAFATV_NATIVE_BRIDGE_FIXTURE === '1', 'Opt-in fixture flag required')
assert(matched && NAME === 'launcher.example.invalid', 'Synthetic fixture environment required')
assert(/^[0-9a-f]{64}$/.test(TV_BINDING), 'Synthetic recovery binding required')
assert(/^[A-Za-z0-9._-]{1,64}$/.test(HAFATV_NATIVE_FIRMWARE), 'Synthetic firmware required')

const mode = matched[1]
const origin = 'https://' + NAME + ':8754'
const drain = () => new Promise(resolve => setImmediate(resolve))

const safety = setTimeout(() => { process.exit(2) }, 20_000)
safety.unref()

function writeSummary(data) {
  // Sanitized summary only: outcome labels, counts, and booleans; never bindings or app IDs.
  writeFileSync(join(HOME, 'summary.json'), JSON.stringify(data))
}

async function until(condition, limitMs = 5000) {
  const end = Date.now() + limitMs
  while (!condition()) {
    assert(Date.now() < end, `Fixture condition timed out in mode ${mode}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

async function signedViewer({ page, operator }, action = 'start') {
  const start = await operator[action]()
  assert(start.ok, `Expected ${action} to succeed`)
  const offer = page.begin()
  assert(offer, 'Expected page.begin() offer')
  const { id, tiles, challenge } = offer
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
  assert.equal(focus?.state, 'comparing')
  next = focus.challenge
  assert.equal(page.comparison(), match)
  return { id: start.attempt, tiles, packet, approve: () => operator.match(start.attempt, match) }
}

function createLineReader(stream) {
  const queue = []
  let waiter = null
  let closed = false
  let buf = ''
  stream.on('data', chunk => {
    buf += chunk.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      if (waiter) {
        const resolve = waiter
        waiter = null
        resolve(line)
      } else {
        queue.push(line)
      }
    }
  })
  const onEnd = () => {
    closed = true
    if (waiter) {
      const resolve = waiter
      waiter = null
      resolve(null)
    }
  }
  stream.once('end', onEnd)
  stream.once('close', onEnd)
  return {
    nextLine() {
      if (queue.length) return Promise.resolve(queue.shift())
      if (closed) return Promise.resolve(null)
      return new Promise(resolve => { waiter = resolve })
    }
  }
}

async function runAdversarial() {
  const reader = createLineReader(process.stdin)
  const rawReady = await reader.nextLine()
  assert(rawReady, 'Expected ready handshake')
  const ready = JSON.parse(rawReady)
  assert.equal(ready.op, 'ready')
  const gen = ready.generation

  const send = obj => process.stdout.write(JSON.stringify(obj) + '\n')

  if (mode === 'adv-jellyfin') {
    send({ op: 'launch', seq: 1, generation: gen, attempt: 'att-adv', app: 'Jellyfin', ttlMs: 10000 })
    await reader.nextLine()
  } else if (mode === 'adv-payload') {
    send({ op: 'launch', seq: 1, generation: gen, attempt: 'att-adv', app: 'YouTube', ttlMs: 10000, url: 'https://evil.invalid' })
    await reader.nextLine()
  } else if (mode === 'adv-stale-gen') {
    send({ op: 'current', seq: 1, generation: gen + 1, attempt: 'att-adv', ttlMs: 10000 })
    await reader.nextLine()
  } else if (mode === 'adv-ttl') {
    send({ op: 'current', seq: 1, generation: gen, attempt: 'att-adv', ttlMs: 10001 })
    await reader.nextLine()
  } else if (mode === 'adv-overflow') {
    process.stdout.write('{"op":"current","seq":1,"generation":1,"attempt":"' + 'a'.repeat(300) + '","ttlMs":1000}\n')
    await reader.nextLine()
  } else if (mode === 'adv-stale-seq') {
    send({ op: 'current', seq: 1, generation: gen, attempt: 'att-adv', ttlMs: 10000 })
    const first = await reader.nextLine()
    assert(first && JSON.parse(first).op === 'currentResult')
    send({ op: 'current', seq: 1, generation: gen, attempt: 'att-adv', ttlMs: 10000 })
    await reader.nextLine()
  } else if (mode === 'adv-no-baseline') {
    send({ op: 'launch', seq: 1, generation: gen, attempt: 'att-no-base', app: 'YouTube', ttlMs: 10000 })
    const reply = JSON.parse(await reader.nextLine())
    assert.equal(reply.op, 'launchResult')
    assert.equal(reply.status, 'notSent')
    send({ op: 'stop', seq: 2, generation: gen })
    const stopped = JSON.parse(await reader.nextLine())
    assert.equal(stopped.op, 'stopped')
    writeSummary({ mode, launchStatus: reply.status })
  } else if (mode === 'adv-dup-launch') {
    send({ op: 'current', seq: 1, generation: gen, attempt: 'att-dup', ttlMs: 10000 })
    const base = JSON.parse(await reader.nextLine())
    assert.equal(base.status, 'app')
    send({ op: 'launch', seq: 2, generation: gen, attempt: 'att-dup', app: 'YouTube', ttlMs: 10000 })
    const first = JSON.parse(await reader.nextLine())
    assert.equal(first.status, 'accepted')
    send({ op: 'launch', seq: 3, generation: gen, attempt: 'att-dup', app: 'YouTube', ttlMs: 10000 })
    const second = JSON.parse(await reader.nextLine())
    assert.equal(second.status, 'notSent')
    send({ op: 'stop', seq: 4, generation: gen })
    const stopped = JSON.parse(await reader.nextLine())
    assert.equal(stopped.op, 'stopped')
    writeSummary({ mode, firstStatus: first.status, secondStatus: second.status })
  } else if (mode === 'eof-mid-baseline') {
    send({ op: 'current', seq: 1, generation: gen, attempt: 'att-eof', ttlMs: 10000 })
    // Give Swift a turn to enter the held peer read, then close stdout abruptly (EOF).
    await new Promise(resolve => setTimeout(resolve, 60))
    process.exit(0)
  } else {
    assert.fail('Unknown adversarial mode: ' + mode)
  }
}

// The same journal, Mac channel and frontend survive all seven page lifetimes.
async function sevenChoices(trial) {
  for (const [index, name] of ORDER.entries()) {
    const { screen, attempt } = await openGrid(trial, { action: index ? 'relaunch' : 'start' })
    assert.equal(screen.focused, 'Jellyfin')
    navigateTo(screen, index)
    screen.press()
    screen.press()
    if (!index) {
      await until(() => screen.navigation.length === 1)
      assert.deepEqual(screen.navigation, [destination])
      const handoff = trial.operator.status().attempt
      assert.equal(handoff.target, 'Jellyfin')
      assert.equal(trial.operator.confirmJellyfin(handoff.id)?.outcome, 'verified')
    } else {
      await until(() => screen.status.includes(name + ' choice received'))
      assert.deepEqual(screen.navigation, [])
      await until(() => trial.operator.outcomes().at(-1)?.attempt !== attempt &&
        trial.operator.outcomes().at(-1)?.target === name)
    }
    assert.equal(trial.operator.outcomes().at(-1).outcome, 'verified')
    assert.equal(trial.operator.status().warning, null)
    assert(trial.server.listening)
    screen.hide()
    trial.operator.disconnect(attempt)
  }
  assert(await trial.operator.stop())
  assert(!trial.server.listening)
  writeSummary({ mode, count: ORDER.length, cleanStop: true })
}

async function runTrial() {
  let time = 0
  const store = supervisedJournal(HOME, TV_BINDING)
  let bridge
  let trial
  try {
    bridge = await createNativeBridge({
      input: process.stdin,
      output: process.stdout,
      expectedBinding: TV_BINDING,
      expectedFirmware: HAFATV_NATIVE_FIRMWARE,
      now: () => trial?.now?.() ?? time
    })
    if (mode === 'seven') {
      trial = await combinedFixture({ driver: bridge.mac, origin, disk: store })
      return await sevenChoices(trial)
    }
    trial = await nativeTrial({ origin, store, mac: bridge.mac, now: () => time })
    const { operator: op, page } = trial
    const advance = ms => { time += ms; op.tick() }

    if (mode === 'happy-youtube' || mode === 'happy-netflix' || mode === 'happy-disney') {
      const appName = mode === 'happy-youtube' ? 'YouTube' : mode === 'happy-netflix' ? 'Netflix' : 'Disney+'
      const v = await signedViewer(trial)
      assert(!v.tiles[0].enabled, 'Jellyfin must remain disabled in native trial')
      assert.equal(await page.submit(v.packet(appName)), null)
      assert(v.approve())
      assert.equal(await page.submit(v.packet('Hulu')), null)
      const forged = v.packet('Jellyfin')
      forged[0] = appName
      assert.equal(await page.submit(forged), null)
      const ok = v.packet(appName)
      const first = page.submit(ok)
      assert.equal(await page.submit(ok), null, 'Duplicate OK must be rejected')
      assert.equal(await page.submit(v.packet('Netflix' === appName ? 'YouTube' : 'Netflix')), null, 'Competing tile must be rejected')
      assert.deepEqual(await first, { state: 'nativeChoice' })
      await drain()
      assert.equal(op.status().attempt?.sent, true)
      assert.equal((await op.relaunch()).reason, 'busy')
      // Page disconnects after dispatch; host must finish independent readback within 10s.
      op.disconnect(v.id)
      // Step virtual time smoothly so first unchanged readback runs and a later tick
      // polls the changed target readback regardless of host scheduling speed.
      let elapsed = 0
      await until(() => {
        if (elapsed < 5000) {
          elapsed += 50
          advance(50)
        } else {
          op.tick()
        }
        return op.outcomes().at(-1)?.kind === 'tile'
      })
      const last = op.outcomes().at(-1)
      assert.equal(last.outcome, 'verified')
      assert.equal(op.status().warning, null)
      assert.equal(page.begin(), null)
      const cleanStop = await op.stop()
      assert.equal(cleanStop, true)
      writeSummary({ mode, outcome: last.outcome, warning: false, cleanStop })
    } else if (mode === 'already-open') {
      const v = await signedViewer(trial)
      assert(v.approve())
      assert.deepEqual(await page.submit(v.packet('YouTube')), { state: 'alreadyOpen' })
      const last = op.outcomes().at(-1)
      assert.equal(last.outcome, 'already-open')
      assert.equal(op.status().warning, null)
      assert((await signedViewer(trial, 'relaunch')).approve())
      const cleanStop = await op.stop()
      assert.equal(cleanStop, true)
      writeSummary({ mode, outcome: last.outcome, warning: false, cleanStop })
    } else if (mode === 'unreadable-baseline') {
      const v = await signedViewer(trial)
      assert(v.approve())
      assert.deepEqual(await page.submit(v.packet('YouTube')), { state: 'preDispatchFailed' })
      const last = op.outcomes().at(-1)
      assert.equal(last.outcome, 'not-sent')
      assert.equal(op.status().warning, null)
      const cleanStop = await op.stop()
      assert.equal(cleanStop, true)
      writeSummary({ mode, outcome: last.outcome, warning: false, cleanStop })
    } else if (mode === 'definite-refusal' || mode === 'terminal-refusal') {
      const v = await signedViewer(trial)
      assert(v.approve())
      assert.deepEqual(await page.submit(v.packet('YouTube')), { state: 'nativeChoice' })
      await until(() => op.outcomes().at(-1)?.kind === 'tile')
      const last = op.outcomes().at(-1)
      assert.equal(last.outcome, 'not-sent')
      assert.equal(op.status().warning, null)
      const cleanStop = await op.stop()
      assert.equal(cleanStop, true)
      writeSummary({ mode, outcome: last.outcome, warning: false, cleanStop })
    } else if (mode === 'timeout-unchanged') {
      const v = await signedViewer(trial)
      assert(v.approve())
      assert.deepEqual(await page.submit(v.packet('YouTube')), { state: 'nativeChoice' })
      // Advance virtual time in steps so unchanged readbacks run before the 10s deadline expires.
      await until(() => {
        advance(500)
        return op.outcomes().at(-1)?.kind === 'tile'
      })
      const last = op.outcomes().at(-1)
      assert.equal(last.outcome, 'unconfirmed')
      assert.equal(last.detail, 'deadline')
      assert.equal(op.status().warning?.reason, 'deadline')
      const cleanStop = await op.stop()
      assert.equal(cleanStop, true)
      writeSummary({ mode, outcome: last.outcome, detail: last.detail, warning: true, cleanStop })
    } else if (mode === 'recover-warning') {
      const blocked = await op.start()
      assert.equal(blocked.ok, false)
      assert.equal(blocked.reason, 'warning')
      const warning = op.status().warning
      assert.equal(warning?.set, 'this')
      assert.equal(await op.acknowledge(warning.attempt), true)
      assert.equal(op.status().warning, null)
      assert.equal(page.begin(), null)
      const cleanStop = await op.stop()
      assert.equal(cleanStop, true)
      writeSummary({ mode, acknowledged: true, warning: false, cleanStop })
    } else if (mode === 'intervening-app') {
      const v = await signedViewer(trial)
      assert(v.approve())
      assert.deepEqual(await page.submit(v.packet('YouTube')), { state: 'nativeChoice' })
      await until(() => op.outcomes().at(-1)?.kind === 'tile')
      const last = op.outcomes().at(-1)
      assert.equal(last.outcome, 'unconfirmed')
      assert.equal(last.detail, 'changed')
      assert.equal(op.status().warning?.reason, 'changed')
      advance(500)
      await drain()
      assert.equal(op.outcomes().at(-1).outcome, 'unconfirmed')
      const cleanStop = await op.stop()
      assert.equal(cleanStop, true)
      writeSummary({ mode, outcome: last.outcome, detail: last.detail, warning: true, cleanStop })
    } else if (mode === 'hold-baseline-stop') {
      const v = await signedViewer(trial)
      assert(v.approve())
      const reply = await page.submit(v.packet('YouTube'))
      assert.equal(reply, null)
      await bridge.done
      await op.stop()
      writeSummary({
        mode,
        outcome: op.outcomes().at(-1)?.outcome ?? 'none',
        warning: op.status().warning !== null
      })
    } else if (mode === 'hold-launch-stop' || mode === 'pairing-rejected') {
      const v = await signedViewer(trial)
      assert(v.approve())
      assert.deepEqual(await page.submit(v.packet('YouTube')), { state: 'nativeChoice' })
      const final = await bridge.done
      assert.equal(final.pairingRejected, mode === 'pairing-rejected')
      await drain()
      await op.stop()
      writeSummary({
        mode,
        outcome: op.outcomes().at(-1)?.outcome ?? 'none',
        warning: op.status().warning !== null
      })
    } else {
      assert.fail('Unknown trial mode: ' + mode)
    }
  } finally {
    if (trial) await trial.operator.stop().catch(() => {})
    if (!store.closed) store.close()
  }
}

if (mode.startsWith('adv-') || mode === 'eof-mid-baseline') {
  await runAdversarial()
} else {
  await runTrial()
}
