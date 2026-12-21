import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeFile, mkdtemp, open as openHandle, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { integratedTrial, supervisedHandoffTrial } from './integrated-trial.mjs'
import { channel } from './operator.mjs'
import { journal } from './journal.mjs'
import { ORDER } from './destination.mjs'

// Synthetic values only. 192.0.2.0/24 is documentation space and .invalid never resolves.
const origin = 'https://trial.invalid:8754'
const firmware = 'test-fw'
const app = n => ({ namespace: 1, appId: 'fixture-' + n })
// Native mappings are supplied on purpose. The trial must still disable them.
const mappings = { firmware, runtime: [app(0)], services: Object.fromEntries(ORDER.map((name, i) =>
  [name, i ? { firmware, launch: app(i + 10), readback: [app(i)] } : { manual: true }])) }
const shape = /^\{"revision":\d+,"state":"(idle|launchPending|waiting|active|confirmingJellyfin|confirmedJellyfin|warning|acknowledged|pageEnded|ended|failed)"\}$|^\{"revision":\d+,"state":"comparing","comparison":"[0-9a-f]{12}"\}$/
// Set only when this file runs itself as a child that exits abruptly.
const abrupt = process.env.HAFATV_ABRUPT
const it = abrupt ? () => {} : test

const settle = () => new Promise(setImmediate)

// Real journal in a disposable directory. hold() delays the next save until release().
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htv-trial-'))
  t.after(() => rm(dir, { recursive: true }))
  return dir
}

function slow(disk) {
  let gate = null, fail = false
  const saves = [], writing = new Set()
  return {
    saves,
    // Settle every write the recovery chain has started, including ones queued behind it.
    async drain() {
      do {
        await settle()
        await Promise.allSettled([...writing])
      } while (writing.size)
      // Let the awaiting recovery and channel continuations run.
      await settle()
    },
    hold() { gate = Promise.withResolvers() },
    release() { gate?.resolve(); gate = null },
    failNext() { fail = true },
    load: () => disk.load(),
    save(value) {
      const write = (async () => {
        if (gate) await gate.promise
        if (fail) { fail = false; throw Error('synthetic write failure') }
        await disk.save(value)
        saves.push(value)
      })()
      writing.add(write)
      write.finally(() => writing.delete(write)).catch(() => {})
      return write
    },
    close: () => disk.close(),
    get closed() { return disk.closed }
  }
}

// Fake frontend and Mac. The Mac fixture has no command path. current() must never run for Jellyfin.
async function fixture(dir, { enabled = () => true, authenticated = true, supervised = false } = {}) {
  let time = 0
  const calls = []
  const session = { generation: 1, authenticated, firmware }
  const server = new EventEmitter()
  server.listening = false
  server.listen = (_, __, done) => { calls.push('bind'); server.listening = true; done() }
  server.close = done => { server.listening = false; calls.push('close'); done() }
  server.closeAllConnections = () => calls.push('drain')
  const frontend = { local: '192.0.2.1', tv: '192.0.2.2', jellyfin: '192.0.2.3',
    review: { operatorApproved: true, trustedLan: true, storageReviewed: true,
      provenanceVerified: true, licenseCompatible: true, browserCompatible: true, tvLayoutVerified: true,
      approvedVersion: 'synthetic', observedVersion: 'synthetic' },
    createFrontend: () => server,
    quickConnectEnabled: () => { calls.push('quick connect'); return enabled() } }
  const mac = { snapshot: () => session,
    current() { calls.push('current'); throw Error('no TV') },
    stop() { calls.push('stop') }, forget() { calls.push('forget'); return true } }
  const store = slow(journal(dir))
  const create = supervised ? supervisedHandoffTrial : integratedTrial
  const trial = await create({ origin, store, mappings, mac, frontend, now: () => time })
  return { trial, store, session, server, calls, elapse(ms) { time += ms } }
}

// Signed viewer for the current launcher attempt, as in integrated-host.test.mjs.
function viewer(page) {
  const start = page.begin()
  assert(start)
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  let next = start.challenge
  return {
    tiles: start.tiles,
    destination: start.jellyfinDestination,
    comparison: createHash('sha256').update(JSON.stringify([origin, start.id, pub])).digest('hex').slice(0, 12),
    packet(event) {
      const data = Buffer.from(JSON.stringify([origin, start.id, next, event]))
      const sig = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')
      return [event, event === 'focus' ? pub : null, sig]
    },
    async submit(event) {
      const reply = await page.submit(this.packet(event))
      if (reply?.challenge) next = reply.challenge
      return reply
    }
  }
}

// Pipes stand in for the Mac app. The schedule hook replaces the 200 ms timer.
function connect(f) {
  let tick, shut = 0
  const input = new PassThrough(), output = new PassThrough()
  const lines = []
  let waiters = []
  output.on('data', chunk => {
    for (const text of chunk.toString().split('\n').filter(Boolean)) {
      assert.match(text, shape)
      lines.push(JSON.parse(text))
    }
    waiters = waiters.filter(w => !w())
  })
  const session = channel({ trial: f.trial, input, output, shutdown() { shut++ },
    schedule(fn) { tick = fn; return 1 }, cancel() { tick = null } })
  const last = () => lines.at(-1)
  return {
    lines, session, last, input,
    get shut() { return shut },
    advance(ms) { f.elapse(ms); tick?.() },
    send(action, revision = last().revision) {
      const count = lines.length
      const reply = new Promise(resolve => waiters.push(() => lines.length > count && (resolve(last()), true)))
      input.write(JSON.stringify({ action, revision }) + '\n')
      return reply
    }
  }
}

// Start or relaunch, verify focus, publish the comparison and match it.
async function open(c, page, action = 'start') {
  assert.equal((await c.send(action)).state, 'waiting')
  const v = viewer(page)
  assert(v.tiles[0].enabled && v.tiles.slice(1).every(tile => !tile.enabled))
  assert.equal((await v.submit('focus')).state, 'comparing')
  c.advance(0)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'comparing', comparison: v.comparison })
  assert.equal((await c.send('match')).state, 'active')
  return v
}

async function choose(c, v) {
  assert.equal((await v.submit('Jellyfin')).state, 'simulated')
  c.advance(0)
  assert.equal(c.last().state, 'confirmingJellyfin')
}

const saved = async dir => JSON.parse(await readFile(join(dir, 'recovery.json'), 'utf8')).unresolved

it('supervised opening waits for durability and keeps signed focus private until acceptance', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir, { supervised: true })
  const c = connect(f)
  const idle = c.last()
  assert.deepEqual(await c.send('launchAccepted'), idle)
  f.store.hold()
  const start = c.send('start')
  await settle()
  c.advance(4000)
  assert.deepEqual(c.last(), idle)
  assert.equal(f.trial.page.begin(), null)
  f.store.release()
  const pending = await start
  assert.deepEqual(pending, { revision: idle.revision + 1, state: 'launchPending' })
  assert.equal((await saved(dir)).reason, 'pending')

  const v = viewer(f.trial.page)
  assert.equal((await v.submit('focus')).state, 'comparing')
  c.advance(5999)
  assert.deepEqual(c.last(), pending)
  for (const action of ['match', 'start', 'relaunch', 'confirmJellyfin', 'acknowledge']) {
    assert.deepEqual(await c.send(action), pending)
  }
  assert.equal(await v.submit('Jellyfin'), null)
  assert.deepEqual(await c.send('launchAccepted', idle.revision), pending)
  const comparison = await c.send('launchAccepted', pending.revision)
  assert.deepEqual(comparison, { revision: pending.revision + 1, state: 'comparing', comparison: v.comparison })
  assert.equal((await saved(dir)).reason, 'pending')
  assert.deepEqual(await c.send('launchNotSent', pending.revision), comparison)
  assert.deepEqual(await c.send('launchAccepted'), comparison)
  assert.equal(await v.submit('Jellyfin'), null)
  assert.equal((await c.send('match')).state, 'active')
  assert.equal(await saved(dir), null)
  let release
  await f.trial.page.submit(v.packet('Jellyfin'), undefined, (payload, dispatch) => {
    assert(dispatch())
    release = payload
    return true
  })
  assert.deepEqual(release, { state: 'jellyfinHandoff', destination: v.destination })
  c.advance(0)
  assert.equal(c.last().state, 'confirmingJellyfin')
  assert.equal((await c.send('confirmJellyfin')).state, 'confirmedJellyfin')
  await c.send('stop')
})

it('acceptance before focus leaves only the original opening window for explicit Match', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir, { supervised: true })
  const c = connect(f)
  await c.send('start')
  c.advance(9999)
  assert.equal((await c.send('launchAccepted')).state, 'waiting')
  const v = viewer(f.trial.page)
  assert.equal((await v.submit('focus')).state, 'comparing')
  c.advance(0)
  const comparison = c.last()
  assert.equal(comparison.state, 'comparing')
  f.elapse(1) // No timer tick before the operator input.
  assert.equal((await c.send('match', comparison.revision)).state, 'warning')
  assert.equal(await v.submit('Jellyfin'), null)
  await c.send('stop')
  assert.equal((await saved(dir)).reason, 'deadline')
})

it('definite non-dispatch retires the page before clearing and requires a fresh Relaunch', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir, { supervised: true })
  const c = connect(f)
  const first = await c.send('start')
  const v = viewer(f.trial.page)
  await v.submit('focus')
  f.store.hold()
  const result = c.send('launchNotSent', first.revision)
  await settle()
  c.input.write(JSON.stringify({ action: 'relaunch', revision: first.revision }) + '\n')
  c.advance(10000)
  assert.deepEqual(c.last(), first)
  assert.deepEqual(f.trial.snapshot(), { state: 'launchPending' })
  assert.equal((await saved(dir)).reason, 'pending')
  assert.equal(f.trial.page.begin(), null)
  assert.equal(f.trial.page.comparison(), null)
  assert.equal(await v.submit('pulse'), null)
  assert.equal(await v.submit('Jellyfin'), null)

  f.store.release()
  const ended = await result
  assert.deepEqual(ended, { revision: first.revision + 1, state: 'ended' })
  assert.equal(await saved(dir), null)
  assert.deepEqual(await c.send('start'), ended)
  assert.equal(f.trial.page.begin(), null)
  const fresh = await c.send('relaunch')
  assert.equal(fresh.state, 'launchPending')
  assert.deepEqual(await c.send('launchAccepted', first.revision), fresh)
  assert.deepEqual(await c.send('launchNotSent', first.revision), fresh)
  assert.equal(await v.submit('pulse'), null)
  const next = viewer(f.trial.page)
  assert.equal((await next.submit('focus')).state, 'comparing')
  assert.equal((await c.send('launchAccepted')).comparison, next.comparison)
  assert.equal((await c.send('match')).state, 'active')
  await c.send('stop')
  assert.equal(await saved(dir), null)
})

for (const action of ['launchAccepted', 'launchNotSent']) {
  it('deadline beats ' + action + ' when the last wire state is still pending', async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: true })
    const c = connect(f)
    const pending = await c.send('start')
    const v = viewer(f.trial.page)
    const lateFocus = v.packet('focus')
    f.elapse(10000)
    assert.equal(c.last(), pending)
    assert.equal((await c.send(action, pending.revision)).state, 'warning')
    assert.equal(await f.trial.page.submit(lateFocus), null)
    assert.equal((await c.send('relaunch')).state, 'warning')
    await c.send('stop')
    assert.equal((await saved(dir)).reason, 'deadline')
  })
}

for (const end of ['Stop', 'EOF']) {
  it(end + ' before a launcher result preserves the warning across restart', async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: true })
    const c = connect(f)
    await c.send('start')
    const v = viewer(f.trial.page)
    if (end === 'Stop') {
      const revision = c.last().revision
      c.input.write('{"action":"stop","revision":0}\n' + JSON.stringify({ action: 'launchNotSent', revision }) + '\n')
    } else c.input.end()
    assert.equal(await c.session.done, 0)
    assert.equal(await f.trial.line('launchAccepted'), false)
    assert.equal(await f.trial.line('launchNotSent'), false)
    assert.equal(await v.submit('focus'), null)
    assert.equal((await saved(dir)).reason, 'interrupted')

    const restart = await fixture(dir, { supervised: true })
    const next = connect(restart)
    for (const action of ['start', 'relaunch', 'launchNotSent']) {
      assert.equal((await next.send(action)).state, 'warning')
    }
    const writes = restart.store.saves.length
    assert.equal((await next.send('acknowledge')).state, 'acknowledged')
    assert.deepEqual(restart.store.saves.slice(writes), [{ v: 1, unresolved: null }])
    assert.equal(restart.trial.page.begin(), null)
    assert.equal((await next.send('start')).state, 'launchPending')
    await next.send('launchNotSent')
    await next.send('stop')
  })
}

it('a changed Mac session beats a pending launcher result and retains the warning', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir, { supervised: true })
  const c = connect(f)
  const pending = await c.send('start')
  const v = viewer(f.trial.page)
  f.session.generation++
  assert.equal((await c.send('launchNotSent', pending.revision)).state, 'failed')
  assert.equal(await v.submit('focus'), null)
  await c.send('stop')
  assert.equal((await saved(dir)).reason, 'interrupted')
})

for (const race of ['deadline', 'stop', 'write failure']) {
  it(race + ' during the opening write never grants launch or leaves a warning', async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: true })
    const c = connect(f)
    f.store.hold()
    const start = c.send('start')
    await settle()
    assert.equal(f.trial.page.begin(), null)
    if (race === 'deadline') c.advance(10000)
    if (race === 'stop') c.input.write('{"action":"stop","revision":0}\n')
    if (race === 'write failure') f.store.failNext()
    f.store.release()
    assert.equal((await start).state, 'ended')
    if (race !== 'stop') await c.send('stop')
    assert.equal(await c.session.done, 0)
    assert(!c.lines.some(line => line.state === 'launchPending'))
    assert.equal(await saved(dir), null)
  })
}

it('initial states: idle, saved warning, blocked Jellyfin and missing pairing', async t => {
  const dir = await scratch(t)
  const fresh = await fixture(dir)
  assert.deepEqual(fresh.trial.snapshot(), { state: 'idle' })
  assert.deepEqual(Object.keys(fresh.trial).sort(), ['close', 'line', 'page', 'snapshot', 'tick'])
  assert.deepEqual(Object.keys(fresh.trial.page).sort(), ['begin', 'comparison', 'live', 'submit'])
  assert(fresh.server.listening)
  await fresh.trial.close()
  assert(fresh.store.closed)

  // A pending record from an earlier process is an interrupted warning.
  const disk = journal(dir)
  await disk.save({ v: 1, unresolved: { attempt: 'earlier', kind: 'tile', target: 'Jellyfin', reason: 'pending' } })
  disk.close()
  const warned = await fixture(dir)
  assert.deepEqual(warned.trial.snapshot(), { state: 'warning' })
  assert.equal(await warned.trial.line('start'), false)
  assert.equal(await warned.trial.line('confirmJellyfin'), false)
  assert.equal(warned.trial.page.begin(), null)
  await warned.trial.close()

  // Quick Connect disabled: visible failure, no frontend listener, no sign-in path, nothing to start.
  const blocked = await fixture(await scratch(t), { enabled: () => false })
  assert.deepEqual(blocked.trial.snapshot(), { state: 'failed' })
  assert.equal(await blocked.trial.line('start'), false)
  assert.deepEqual(blocked.calls, ['quick connect', 'stop'])
  await blocked.trial.close()
  assert(blocked.store.closed)

  // Missing fixtures: the trial refuses and still releases the journal it was given.
  const owned = journal(await scratch(t))
  await assert.rejects(integratedTrial({ origin, store: owned, mappings, mac: {}, frontend: {} }))
  assert(owned.closed)

  const unpaired = await fixture(await scratch(t), { authenticated: false })
  assert.deepEqual(unpaired.trial.snapshot(), { state: 'failed' })
  assert.equal(await unpaired.trial.line('start'), false)
  assert(!unpaired.calls.includes('bind'))
  await unpaired.trial.close()
  assert(unpaired.store.closed)
})

it('three signed Jellyfin selections, local confirmations and relaunches over the channel', async t => {
  const logs = []
  const quiet = [console.log, console.error, console.warn]
  console.log = console.error = console.warn = (...a) => logs.push(a)
  try {
    const dir = await scratch(t)
    const f = await fixture(dir)
    const c = connect(f)
    assert.deepEqual(c.lines, [{ revision: 1, state: 'idle' }])
    let v = await open(c, f.trial.page)
    let old = null
    for (let cycle = 0; cycle < 3; cycle++) {
      // Other tiles are disabled and a second OK has no authority left.
      assert.equal(await v.submit('Netflix'), null)
      const ok = v.packet('Jellyfin')
      const accepted = f.trial.page.submit(ok)
      assert.equal(await f.trial.page.submit(ok), null)
      assert.equal((await accepted).state, 'simulated')
      c.advance(0)
      assert.equal(c.last().state, 'confirmingJellyfin')
      // Unsolicited page reports, a fresh enrollment and the previous page cannot confirm.
      assert.equal(await v.submit('pulse'), null)
      assert.equal(f.trial.page.begin(), null)
      if (old) assert.equal(await old.submit('Jellyfin'), null)
      c.advance(9999)
      assert.equal(c.last().state, 'confirmingJellyfin')
      const confirmed = await c.send('confirmJellyfin')
      assert.equal(confirmed.state, 'confirmedJellyfin')
      // A repeat at the new revision has nothing to confirm.
      assert.deepEqual(await c.send('confirmJellyfin'), confirmed)
      c.advance(20000)
      assert.deepEqual(c.last(), confirmed)
      old = v
      v = await open(c, f.trial.page, 'relaunch')
    }
    const final = c.last().revision + 1
    assert.deepEqual(await c.send('stop'), { revision: final, state: 'ended' })
    assert.equal(await c.session.done, 0)
    assert.equal(c.shut, 1)
    assert(f.store.closed && !f.server.listening)
    assert(!f.calls.includes('current'))
    assert.equal(f.trial.page.begin(), null)
    assert.equal(await f.trial.line('confirmJellyfin'), false)
    // Each confirmation cleared its record. Stop left nothing unresolved.
    assert.equal(await saved(dir), null)
    assert.equal(f.store.saves.filter(s => s.unresolved?.target === 'Jellyfin' && s.unresolved.reason !== 'pending').length, 0)
  } finally {
    [console.log, console.error, console.warn] = quiet
  }
  assert.deepEqual(logs, [])
})

it('Node owns the ten seconds after dispatch: late confirmation leaves a warning', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const v = await open(c, f.trial.page)
  await choose(c, v)
  const confirming = c.last()
  c.advance(10000)
  assert.equal(c.last().state, 'warning')
  await f.store.drain()
  assert.equal((await saved(dir)).reason, 'deadline')
  // The Mac's revision is stale. Neither confirmation nor a fresh launch can proceed.
  assert.equal((await c.send('confirmJellyfin', confirming.revision)).state, 'warning')
  assert.equal((await c.send('confirmJellyfin')).state, 'warning')
  assert.equal((await c.send('relaunch')).state, 'warning')
  assert.equal(await v.submit('Jellyfin'), null)
  const quiet = f.store.saves.length
  assert.equal((await c.send('acknowledge')).state, 'acknowledged')
  // Acknowledgment writes the cleared record only. Nothing was started or confirmed.
  assert.equal(f.store.saves.length, quiet + 1)
  assert.equal(await saved(dir), null)
  assert.equal(f.trial.page.begin(), null)
  assert.equal((await c.send('confirmJellyfin')).state, 'acknowledged')
  c.advance(60000)
  assert.equal(c.last().state, 'acknowledged')
  assert.equal((await c.send('relaunch')).state, 'waiting')
  await c.send('stop')
})

it('a deadline between ticks wins over a confirmation the Mac sent for the old screen', async t => {
  const f = await fixture(await scratch(t))
  const c = connect(f)
  await choose(c, await open(c, f.trial.page))
  f.elapse(10000)
  // No tick yet. The channel sees the changed state and republishes instead of confirming.
  assert.equal((await c.send('confirmJellyfin')).state, 'warning')
  await c.send('stop')
})

it('a confirmation revision from an earlier attempt cannot confirm the next one', async t => {
  const f = await fixture(await scratch(t))
  const c = connect(f)
  await choose(c, await open(c, f.trial.page))
  const first = c.last().revision
  c.advance(10000)
  await c.send('acknowledge')
  await choose(c, await open(c, f.trial.page, 'relaunch'))
  const second = c.last()
  assert(second.revision > first)
  assert.deepEqual(await c.send('confirmJellyfin', first), second)
  assert.deepEqual(await c.send('confirmJellyfin', second.revision - 1), second)
  assert.equal((await c.send('confirmJellyfin')).state, 'confirmedJellyfin')
  await c.send('stop')
})

it('direct line calls cannot confirm an attempt the operator has not been shown', async t => {
  const f = await fixture(await scratch(t))
  assert(await f.trial.line('start'))
  const v = viewer(f.trial.page)
  await v.submit('focus')
  assert(await f.trial.line('match'))
  assert.equal((await v.submit('Jellyfin')).state, 'simulated')
  assert.equal(await f.trial.line('confirmJellyfin'), false)
  assert.equal(f.trial.snapshot().state, 'confirmingJellyfin')
  assert(await f.trial.line('confirmJellyfin'))
  assert.equal(f.trial.snapshot().state, 'confirmedJellyfin')
  await f.trial.close()
})

it('slow journal writes: deadline counts from dispatch, a write past it never dispatches', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  let v = await open(c, f.trial.page)
  f.store.hold()
  const pending = v.submit('Jellyfin')
  await settle()
  c.advance(3000)
  // Chosen but not yet dispatched. There is nothing to confirm.
  assert.equal(c.last().state, 'active')
  assert.equal((await c.send('confirmJellyfin')).state, 'active')
  assert.equal((await c.send('relaunch')).state, 'active')
  f.store.release()
  assert.equal((await pending).state, 'simulated')
  c.advance(9999)
  assert.equal(c.last().state, 'confirmingJellyfin')
  assert.equal((await c.send('confirmJellyfin')).state, 'confirmedJellyfin')

  // A write that outlasts the attempt deadline is recorded as not sent, without a warning.
  v = await open(c, f.trial.page, 'relaunch')
  f.store.hold()
  const late = v.submit('Jellyfin')
  await settle()
  c.advance(10000)
  f.store.release()
  assert.equal(await late, null)
  c.advance(0)
  assert.equal(c.last().state, 'ended')
  await f.store.drain()
  assert.equal(await saved(dir), null)
  assert.equal((await c.send('relaunch')).state, 'waiting')
  await c.send('stop')
})

it('Stop during a slow choice write releases the journal without a warning', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const v = await open(c, f.trial.page)
  f.store.hold()
  const pending = v.submit('Jellyfin')
  await settle()
  const stopped = c.send('stop', 0)
  await settle()
  f.store.release()
  assert.equal((await stopped).state, 'ended')
  assert.equal(await pending, null)
  assert.equal(await c.session.done, 0)
  assert(f.store.closed && !f.server.listening)
  assert.equal(await saved(dir), null)
})

it('overlapping acknowledgment during a slow write is refused, not queued', async t => {
  const f = await fixture(await scratch(t))
  const c = connect(f)
  await choose(c, await open(c, f.trial.page))
  c.advance(10000)
  await f.store.drain()
  f.store.hold()
  const revision = c.last().revision
  c.input.write(JSON.stringify({ action: 'acknowledge', revision }) + '\n' +
    JSON.stringify({ action: 'relaunch', revision }) + '\n')
  await settle()
  f.store.release()
  await f.store.drain()
  c.advance(0)
  assert.equal(c.last().state, 'acknowledged')
  // The relaunch was dropped. Nothing started.
  assert.equal(f.trial.page.begin(), null)
  await c.send('stop')
})

it('a failed choice write never dispatches and needs only a fresh Relaunch', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const v = await open(c, f.trial.page)
  f.store.failNext()
  assert.equal(await v.submit('Jellyfin'), null)
  c.advance(0)
  assert.equal(c.last().state, 'failed')
  assert.equal((await c.send('confirmJellyfin')).state, 'failed')
  // Recovery records the definite non-dispatch. Its next successful write clears storage failure.
  await f.store.drain()
  c.advance(0)
  assert.equal(c.last().state, 'ended')
  assert.equal(await saved(dir), null)
  assert.equal(await v.submit('Jellyfin'), null)
  assert.equal((await c.send('relaunch')).state, 'waiting')
  await c.send('stop')
})

it('Stop while confirming keeps the warning through restart; acknowledgment sends nothing', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const v = await open(c, f.trial.page)
  await choose(c, v)
  await c.send('stop')
  assert(f.store.closed && !f.server.listening)
  assert.equal((await saved(dir)).reason, 'interrupted')
  // The closed trial and its page are inert.
  assert.equal(await f.trial.line('confirmJellyfin'), false)
  assert.equal(await f.trial.page.submit(v.packet('Jellyfin')), null)

  const next = await fixture(dir)
  const d = connect(next)
  assert.equal(d.last().state, 'warning')
  assert.equal(await v.submit('Jellyfin'), null)
  assert.equal(next.trial.page.begin(), null)
  assert.equal((await d.send('start')).state, 'warning')
  assert.equal((await d.send('confirmJellyfin')).state, 'warning')
  assert.equal((await d.send('acknowledge')).state, 'acknowledged')
  assert.equal(next.trial.page.begin(), null)
  assert.equal(await saved(dir), null)
  assert.equal((await d.send('start')).state, 'waiting')
  await d.send('stop')
})

it('restart after a verified confirmation shows no stale warning', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  await choose(c, await open(c, f.trial.page))
  await c.send('confirmJellyfin')
  await c.send('stop')
  assert.equal(await saved(dir), null)
  const next = await fixture(dir)
  assert.deepEqual(next.trial.snapshot(), { state: 'idle' })
  await next.trial.close()
})

it('a changed Mac session while confirming fails closed and records an interrupted warning', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  await choose(c, await open(c, f.trial.page))
  f.session.generation++
  c.advance(200)
  assert.equal(c.last().state, 'failed')
  assert.equal((await c.send('confirmJellyfin')).state, 'failed')
  assert.equal((await c.send('acknowledge')).state, 'failed')
  await f.store.drain()
  assert(!f.server.listening)
  assert.equal((await saved(dir)).reason, 'interrupted')
  await c.send('stop')
  assert(f.store.closed)
})

it('losing the Jellyfin listener prevents confirmation and blocks relaunch', async t => {
  const f = await fixture(await scratch(t))
  const c = connect(f)
  await choose(c, await open(c, f.trial.page))
  f.server.listening = false
  f.server.emit('close')
  c.advance(0)
  assert.equal(c.last().state, 'failed')
  assert.equal((await c.send('confirmJellyfin')).state, 'failed')
  c.advance(10000)
  assert.equal(c.last().state, 'warning')
  assert.equal((await c.send('acknowledge')).state, 'failed')
  assert.equal((await c.send('relaunch')).state, 'failed')
  await c.send('stop')
})

for (const mode of ['dispatched', 'verified', 'launchPending']) {
  it('abrupt exit at ' + mode + ': restart ' + (mode === 'verified' ? 'is clean' : 'requires acknowledgment'), async t => {
    const dir = await scratch(t)
    const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url)],
      { env: { HAFATV_ABRUPT: mode, HAFATV_DIR: dir }, encoding: 'utf8', timeout: 10000 })
    assert.equal(run.signal, 'SIGKILL', run.stderr)
    assert.equal(run.stdout + run.stderr, '')
    const supervised = mode === 'launchPending'
    const next = await fixture(dir, { supervised })
    if (mode === 'verified') {
      assert.deepEqual(next.trial.snapshot(), { state: 'idle' })
      return next.trial.close()
    }
    assert.equal((await saved(dir)).reason, 'interrupted')
    const c = connect(next)
    assert.equal(c.last().state, 'warning')
    assert.equal((await c.send('relaunch')).state, 'warning')
    const writes = next.store.saves.length
    assert.equal((await c.send('acknowledge')).state, 'acknowledged')
    assert.equal(next.trial.page.begin(), null)
    assert.deepEqual(next.store.saves.slice(writes), [{ v: 1, unresolved: null }])
    assert.equal((await c.send('start')).state, supervised ? 'launchPending' : 'waiting')
    await c.send('stop')
  })
}

// Child: leave a launcher or Jellyfin attempt on disk, then exit without shutdown.
if (abrupt) {
  const f = await fixture(process.env.HAFATV_DIR, { supervised: abrupt === 'launchPending' })
  assert(await f.trial.line('start'))
  if (abrupt === 'launchPending') {
    assert.equal(f.trial.snapshot().state, 'launchPending')
    assert(f.trial.grantLaunch())
    process.kill(process.pid, 'SIGKILL')
  }
  const v = viewer(f.trial.page)
  await v.submit('focus')
  assert(await f.trial.line('match'))
  assert.equal((await v.submit('Jellyfin')).state, 'simulated')
  if (abrupt === 'verified') {
    assert.equal(f.trial.snapshot().state, 'confirmingJellyfin')
    assert(await f.trial.line('confirmJellyfin'))
    assert.equal(f.trial.snapshot().state, "confirmedJellyfin")
  }
  process.kill(process.pid, 'SIGKILL')
}

it('holds confirmation until the journal is durable, even across the deadline', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  await choose(c, await open(c, f.trial.page))
  f.store.hold()
  const pending = c.send('confirmJellyfin')
  await settle()
  c.advance(10000)
  assert.equal(c.last().state, 'confirmingJellyfin')
  assert.equal(f.trial.snapshot().state, 'confirmingJellyfin')
  assert.equal((await saved(dir)).reason, 'pending')
  f.store.release()
  assert.equal((await pending).state, 'confirmedJellyfin')
  assert.equal(await saved(dir), null)
  await c.send('stop')
})

it('a failed confirmation clear cannot publish success and restart warns', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  await choose(c, await open(c, f.trial.page))
  f.store.failNext()
  assert.equal((await c.send('confirmJellyfin')).state, 'failed')
  assert.equal((await c.send('relaunch')).state, 'failed')
  await c.send('stop')
  assert.equal(await c.session.done, 1)
  const next = await fixture(dir)
  assert.equal(next.trial.snapshot().state, 'warning')
  await next.trial.close()
})

it('failed Match never authorizes a choice, even while the clear is pending', async t => {
  const f = await fixture(await scratch(t))
  const c = connect(f)
  await c.send('start')
  const v = viewer(f.trial.page)
  await v.submit('focus')
  c.advance(0)
  f.store.hold()
  f.store.failNext()
  const matched = c.send('match')
  await settle()
  assert.equal((await v.submit('pulse')).state, 'comparing')
  assert.equal(await v.submit('Jellyfin'), null)
  f.store.release()
  assert.equal((await matched).state, 'failed')
  assert.equal(await v.submit('Jellyfin'), null)
  assert.equal(f.trial.page.begin(), null)
  assert.equal(f.store.saves.length, 1)
  await c.send('stop')
  assert.equal(await c.session.done, 1)
})

it('a recovered opening write permits a new Relaunch but never a replay', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  f.store.failNext()
  const ended = await c.send('start')
  assert.equal(ended.state, 'ended')
  f.store.failNext()
  const retry = await c.send('relaunch')
  assert.equal(retry.state, 'ended')
  assert(retry.revision > ended.revision)
  assert.deepEqual(await c.send('relaunch', ended.revision), retry)
  assert.equal(await saved(dir), null)
  await choose(c, await open(c, f.trial.page, 'relaunch'))
  assert.equal((await c.send('confirmJellyfin')).state, 'confirmedJellyfin')
  f.store.failNext()
  assert.equal((await c.send('relaunch')).state, 'ended')
  assert.equal((await c.send('relaunch')).state, 'waiting')
  await c.send('stop')
})

// Fail the real directory sync only after rename has installed a clean record.
async function failClearSync(t, dir, action) {
  const handle = await openHandle(dir, 'r')
  const proto = Object.getPrototypeOf(handle)
  await handle.close()
  const sync = proto.sync
  let injected = false
  const fault = t.mock.method(proto, 'sync', async function () {
    if (!injected && (await this.stat()).isDirectory() && await saved(dir) === null) {
      injected = true
      throw Object.assign(new Error('Synthetic directory sync failure'), { code: 'EIO' })
    }
    return sync.call(this)
  })
  try {
    const reply = await action()
    assert(injected)
    assert.equal(await saved(dir), null)
    return reply.state
  } finally {
    fault.mock.restore()
  }
}

for (const action of ['match', 'confirmJellyfin', 'launchNotSent']) {
  it(action + ' retains a warning across post-rename sync failure and failed acknowledgment', async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: action === 'launchNotSent' })
    const c = connect(f)
    if (action === 'match') {
      await c.send('start')
      await viewer(f.trial.page).submit('focus')
      c.advance(0)
    } else if (action === 'confirmJellyfin') {
      await choose(c, await open(c, f.trial.page))
    } else assert.equal((await c.send('start')).state, 'launchPending')
    assert.equal(await failClearSync(t, dir, () => c.send(action)), 'failed')
    await c.send('stop')
    assert.equal(await c.session.done, 1)

    const retry = connect(await fixture(dir))
    assert.equal(retry.last().state, 'warning')
    assert.equal((await saved(dir)).reason, 'interrupted')
    assert.equal((await retry.send('start')).state, 'warning')
    assert.equal(await failClearSync(t, dir, () => retry.send('acknowledge')), 'warning')
    await retry.send('stop')
    await retry.session.done

    const fresh = connect(await fixture(dir))
    assert.equal((await fresh.send('start')).state, 'warning')
    assert.equal((await fresh.send('acknowledge')).state, 'acknowledged')
    await fresh.send('stop')
    await fresh.session.done
    const clean = await fixture(dir)
    assert.equal(clean.trial.snapshot().state, 'idle')
    await clean.trial.close()
  })
}

for (const stale of [null, { attempt: 'older', kind: 'start', target: 'launcher', reason: 'interrupted' }]) {
  it('failed acknowledgment protects the current warning over a stale ' + (stale ? 'warning' : 'clear'), async t => {
    const dir = await scratch(t)
    const first = connect(await fixture(dir))
    await first.send('start')
    await first.send('stop')
    await first.session.done
    const warning = await saved(dir)
    assert.equal(warning.reason, 'interrupted')
    // Model a power loss restoring a previously removed directory entry.
    await writeFile(join(dir, 'recovery.previous'), JSON.stringify({ v: 1, unresolved: stale }))
    for (let i = 0; i < 2; i++) {
      const c = connect(await fixture(dir))
      assert.equal((await c.send('start')).state, 'warning')
      assert.equal(await failClearSync(t, dir, () => c.send('acknowledge')), 'warning')
      await c.send('stop')
      await c.session.done
      const store = journal(dir)
      try { assert.deepEqual((await store.load()).unresolved, warning) } finally { store.close() }
    }
    const last = connect(await fixture(dir))
    assert.equal((await last.send('acknowledge')).state, 'acknowledged')
    await last.send('stop')
    await last.session.done
  })
}

for (const boundary of ['after opening', 'after snapshot']) {
  it('expiry before grant ' + boundary + ' never requires acknowledgment', async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: true })
    const trial = f.trial
    const opened = Promise.withResolvers()
    f.trial = {
      ...trial,
      async line(action) {
        const result = await trial.line(action)
        f.store.hold()
        opened.resolve()
        if (boundary === 'after opening') f.elapse(10000)
        return result
      },
      snapshot() {
        const snap = trial.snapshot()
        if (boundary === 'after snapshot' && snap.state === 'launchPending') f.elapse(10000)
        return snap
      }
    }
    const c = connect(f)
    const opening = c.send('start')
    await opened.promise
    await settle()
    c.advance(1)
    const beforeClear = c.lines.map(line => line.state)
    const pending = await saved(dir)
    f.store.release()
    const reply = await opening
    assert.deepEqual(beforeClear, ['idle'])
    assert.equal(pending.reason, 'pending')
    assert.equal(await saved(dir), null)
    await c.send('stop')
    assert.equal(reply.state, 'ended')
    assert(!c.lines.some(line => ['launchPending', 'warning'].includes(line.state)))
    assert.equal(await saved(dir), null)
  })
}

it('failed expiry cleanup blocks Relaunch and the pending record survives restart', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir, { supervised: true })
  const trial = f.trial
  f.trial = {
    ...trial,
    async line(action) {
      const result = await trial.line(action)
      if (action === 'start') {
        f.store.failNext()
        f.elapse(10000)
      }
      return result
    }
  }
  const c = connect(f)
  assert.equal((await c.send('start')).state, 'failed')
  assert.equal((await c.send('relaunch')).state, 'failed')
  assert.deepEqual(c.lines.map(line => line.state), ['idle', 'failed', 'failed'])
  assert.equal((await saved(dir)).reason, 'pending')
  await c.send('stop')
  await c.session.done
  const next = connect(await fixture(dir, { supervised: true }))
  assert.equal(next.last().state, 'warning')
  await next.send('stop')
})

for (const published of [false, true]) {
  it(`one current Relaunch survives Home detection (published: ${published})`, async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: true })
    const c = connect(f)
    await c.send('start')
    const v = viewer(f.trial.page)
    await v.submit('focus')
    const comparing = await c.send('launchAccepted')
    const active = await c.send('match')
    assert.equal(active.state, 'active')
    assert.deepEqual(await c.send('relaunch', comparing.revision), active)
    const writes = f.store.saves.length
    f.elapse(9000) // The page stops sending pulses, but the Mac still sees active.
    if (published) {
      c.advance(0)
      const pageEnded = { revision: active.revision + 1, state: 'pageEnded' }
      assert.deepEqual(c.last(), pageEnded)
      assert.deepEqual(await c.send('relaunch', comparing.revision), pageEnded)
      assert.deepEqual(await c.send('match', active.revision), pageEnded)
    }
    const next = await c.send('relaunch', active.revision)
    assert.deepEqual(next, { revision: active.revision + (published ? 2 : 1), state: 'launchPending' })
    assert.equal((await saved(dir)).kind, 'relaunch')
    assert.equal(await v.submit('pulse'), null)
    assert.deepEqual(await c.send('relaunch', active.revision), next)
    assert.equal(f.store.saves.length, writes + 1)
    await c.send('launchNotSent')
    await c.send('stop')
  })
}

it('a durable Match survives page loss during its clear without restoring page authority', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir, { supervised: true })
  const c = connect(f)
  await c.send('start')
  c.advance(1001)
  const v = viewer(f.trial.page)
  await v.submit('focus')
  const comparison = await c.send('launchAccepted')
  c.advance(8998)
  f.store.hold()
  const matched = c.send('match')
  await settle()
  c.advance(2)
  assert.deepEqual(c.last(), comparison)
  assert.equal(await v.submit('pulse'), null)
  f.store.release()
  const ended = await matched
  assert.deepEqual(ended, { revision: comparison.revision + 1, state: 'pageEnded' })
  assert.equal(await saved(dir), null)
  assert.equal(await v.submit('Jellyfin'), null)
  assert.deepEqual(await c.send('relaunch', comparison.revision), ended)
  assert.deepEqual(await c.send('match', comparison.revision), ended)
  assert.equal((await c.send('relaunch')).state, 'launchPending')
  await c.send('launchNotSent')
  await c.send('stop')
  const restart = await fixture(dir, { supervised: true })
  assert.equal(restart.trial.snapshot().state, 'idle')
  await restart.trial.close()
})

it('a queued grant cancelled before invocation clears durably before Stop completes', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir, { supervised: true })
  const c = connect(f)
  const { revision } = await c.send('start')
  const v = viewer(f.trial.page)
  await v.submit('focus')
  f.store.hold()
  c.input.write(['launchNotSent', 'stop'].map(action => JSON.stringify({ action, revision }) + '\n').join(''))
  await settle()
  assert.equal((await saved(dir)).reason, 'pending')
  assert.equal(await v.submit('pulse'), null)
  f.store.release()
  assert.equal(await c.session.done, 0)
  assert.equal(await saved(dir), null)
  const restart = await fixture(dir, { supervised: true })
  assert.equal(restart.trial.snapshot().state, 'idle')
  await restart.trial.close()
})

for (const scenario of ['unread', 'deadline', 'stale', 'accepted', 'failed clear']) {
  it('terminal cancellation of an uninvoked opening: ' + scenario, async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: true })
    const c = connect(f)
    const request = c.last().revision
    const grant = await c.send('start')
    assert.equal(grant.state, 'launchPending')
    if (scenario === 'deadline') {
      c.advance(10000)
      assert.equal(c.last().state, 'warning')
    }
    if (scenario === 'accepted') await c.send('launchAccepted')
    if (scenario === 'failed clear') f.store.failNext()
    const revision = scenario === 'stale' ? grant.revision : request
    const line = JSON.stringify({ action: 'stopBeforeLaunch', revision }) + '\n'
    c.input.write(line + line)
    if (scenario === 'stale' || scenario === 'accepted') {
      assert.equal(c.shut, 0)
      await c.send('stop')
    }
    assert.equal(await c.session.done, scenario === 'failed clear' ? 1 : 0)
    assert.equal(c.shut, 1)
    const restart = await fixture(dir, { supervised: true })
    assert.equal(restart.trial.snapshot().state, ['unread', 'deadline'].includes(scenario) ? 'idle' : 'warning')
    await restart.trial.close()
  })
}

for (const timing of ['during shutdown', 'after shutdown', 'failed correction']) {
  it('uninvoked grant after pairing invalidation: ' + timing, async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: true })
    const c = connect(f)
    const request = c.last().revision
    await c.send('start')
    if (timing === 'during shutdown') f.store.hold()
    f.session.generation++
    c.advance(1)
    assert.equal(c.last().state, 'failed')
    assert.equal(f.trial.page.begin(), null)
    if (timing !== 'during shutdown') {
      await f.store.drain()
      assert.equal((await saved(dir)).reason, 'interrupted')
    }
    const fault = timing === 'failed correction'
    if (fault) f.store.failNext()
    const stop = c.send('stopBeforeLaunch', request)
    f.store.release()
    await stop
    assert.equal(await c.session.done, fault ? 1 : 0)
    const next = await fixture(dir, { supervised: true })
    assert.equal(next.trial.snapshot().state, fault ? 'warning' : 'idle')
    await next.trial.close()
  })
}

for (const published of [false, true]) {
  it('Stop cannot report a clean non-dispatch after expiry, warning published: ' + published, async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: true })
    const c = connect(f)
    const { revision } = await c.send('start')
    if (published) c.advance(10000)
    else f.elapse(10000)
    c.input.write(['launchNotSent', 'stop'].map(action => JSON.stringify({ action, revision }) + '\n').join(''))
    assert.equal(await c.session.done, 1)
    assert.equal((await saved(dir)).reason, 'deadline')
  })
}

for (const current of [false, true]) {
  it('cancellation during the Relaunch reservation checks the initiating revision: ' + current, async t => {
    const dir = await scratch(t)
    const f = await fixture(dir, { supervised: true })
    const c = connect(f)
    const old = c.last().revision
    await c.send('start')
    const request = (await c.send('launchNotSent')).revision
    f.store.hold()
    const opening = c.send('relaunch')
    await settle()
    c.input.write(JSON.stringify({ action: 'stopBeforeLaunch', revision: current ? request : old }) + '\n')
    const shutdowns = c.shut
    f.store.release()
    const reply = await opening
    assert.equal(shutdowns, current ? 1 : 0)
    if (!current) {
      assert.equal(reply.state, 'launchPending')
      assert.equal((await saved(dir)).reason, 'pending')
      await c.send('stopBeforeLaunch', request)
    }
    assert.equal(await c.session.done, 0)
    assert.equal(await saved(dir), null)
  })
}

it('a refused Start leaves no reservation for a replayed cancellation', async t => {
  const f = await fixture(await scratch(t), { supervised: true })
  const c = connect(f)
  await c.send('start')
  const ended = await c.send('launchNotSent')
  assert.deepEqual(await c.send('start'), ended)
  c.input.write(JSON.stringify({ action: 'stopBeforeLaunch', revision: ended.revision }) + '\n')
  assert.equal(c.shut, 0)
  assert.equal((await c.send('relaunch')).state, 'launchPending')
  await c.send('stopBeforeLaunch', ended.revision)
  assert.equal(await c.session.done, 0)
})

it('a refused Start and cancellation in one chunk leave the active viewer alone', async t => {
  const f = await fixture(await scratch(t), { supervised: true })
  const c = connect(f)
  await c.send('start')
  const v = viewer(f.trial.page)
  await v.submit('focus')
  await c.send('launchAccepted')
  const active = await c.send('match')
  assert.equal(active.state, 'active')
  c.input.write(['start', 'stopBeforeLaunch'].map(action =>
    JSON.stringify({ action, revision: active.revision }) + '\n').join(''))
  await settle()
  assert.equal(c.shut, 0)
  assert.deepEqual(c.last(), active)
  assert.equal(f.server.listening, true)
  assert.equal((await v.submit('pulse')).state, 'active')
  await c.send('stop')
  assert.equal(await c.session.done, 0)
})

it('an interrupted invoked launch reports a failed shutdown write and warns on restart', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir, { supervised: true })
  const c = connect(f)
  await c.send('start')
  await c.send('launchAccepted')
  f.store.failNext()
  await c.send('stop')
  assert.equal(await c.session.done, 1)
  const next = await fixture(dir, { supervised: true })
  assert.equal(next.trial.snapshot().state, 'warning')
  await next.trial.close()
})
