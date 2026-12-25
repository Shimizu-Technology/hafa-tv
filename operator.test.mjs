import { readFileSync } from 'node:fs'
import { launcherName } from './proof.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { channel, parse, LINE, trackConnections } from './operator.mjs'
import { rehearsal } from './rehearsal.mjs'
import { ORDER } from './destination.mjs'

const origin = 'https://trial.invalid:8754'
const shape = /^\{"revision":\d+,"state":"(idle|waiting|active|warning|acknowledged|ended|failed)"\}$|^\{"revision":\d+,"state":"comparing","comparison":"[0-9a-f]{12}"\}$|^\{"revision":\d+,"state":"selected","tile":"(Jellyfin|YouTube|Disney\+|Netflix|Hulu|Spotify|Peacock|Paramount\+|Starz)"\}$/

// No sockets. Pipes stand in for the Mac app, a memory store for the journal.
async function setup({ record = null, save } = {}) {
  let clock = 0, closed = false, shut = 0, tick
  const store = { load: async () => record, save: save ?? (async v => { record = v }),
    close() { closed = true } }
  const trial = await rehearsal({ origin, store, now: () => clock, report: () => {} })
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
  const session = channel({ trial, input, output, shutdown() { shut++ },
    schedule(fn) { tick = fn; return 1 }, cancel() { tick = null } })
  const last = () => lines.at(-1)
  return {
    trial, input, output, lines, session, last,
    get record() { return record }, get closed() { return closed }, get shut() { return shut },
    get ticking() { return tick !== null },
    elapse(ms) { clock += ms },
    advance(ms) { clock += ms; tick?.() },
    send(action, revision = last().revision) {
      const count = lines.length
      // Register first. A refusal can be echoed synchronously inside write.
      const reply = new Promise(resolve => waiters.push(() => lines.length > count && (resolve(last()), true)))
      input.write(JSON.stringify({ action, revision }) + '\n')
      return reply
    },
    raw(text) { input.write(text) }
  }
}

function viewer(trial) {
  const { id, challenge } = trial.page.begin()
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  let next = challenge
  return {
    comparison: createHash('sha256').update(JSON.stringify([origin, id, pub])).digest('hex').slice(0, 12),
    packet(event, nonce = next) {
      const data = Buffer.from(JSON.stringify([origin, id, nonce, event]))
      const sig = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')
      return [event, event === 'focus' ? pub : null, sig]
    },
    async submit(event) {
      const reply = await trial.page.submit(this.packet(event))
      if (reply?.challenge) next = reply.challenge
      return reply
    }
  }
}

test('parse accepts only the fixed action shape', () => {
  assert.deepEqual(parse('{"action":"start","revision":1}'), { action: 'start', revision: 1 })
  assert.deepEqual(parse('{"action":"confirmJellyfin","revision":7}'), { action: 'confirmJellyfin', revision: 7 })
  assert.deepEqual(parse('{"action":"launchAccepted","revision":8}'), { action: 'launchAccepted', revision: 8 })
  assert.deepEqual(parse('{"action":"launchNotSent","revision":8}'), { action: 'launchNotSent', revision: 8 })
  for (const text of ['', 'start', 'null', '[]', '{"action":"start"}', '{"action":"start","revision":1.5}',
    '{"action":"start","revision":-1}', '{"action":"start","revision":"1"}', '{"action":"launch","revision":1}',
    '{"action":"forget","revision":1}', '{"action":"start","revision":1,"tile":"Netflix"}',
    '{"action":"start","revision":1,"__proto__":{}}', '{"action":"stärt","revision":1}',
    '{"action":"start","revision":9007199254740993}', '{"action":"confirmJellyfin"}',
    '{"action":"confirmJellyfin","revision":1,"attempt":"a"}', '{"action":"confirmjellyfin","revision":1}',
    '{"action":"launchAccepted","revision":8,"result":true}', '{"action":"launchNotSent"}',
    '{"action":"launchUncertain","revision":8}']) {
    assert.equal(parse(text), null, text)
  }
})

test('approval: start, comparison, match and one simulated selection, then relaunch and stop', async () => {
  const logs = []
  const saved = [console.log, console.error, console.warn]
  console.log = console.error = console.warn = (...a) => logs.push(a)
  try {
    const t = await setup()
    assert.deepEqual(t.lines, [{ revision: 1, state: 'idle' }])
    assert.deepEqual(await t.send('start'), { revision: 2, state: 'waiting' })
    const v = viewer(t.trial)
    assert.equal((await v.submit('focus')).state, 'comparing')
    t.advance(200)
    assert.deepEqual(t.last(), { revision: 3, state: 'comparing', comparison: v.comparison })
    assert.deepEqual(await t.send('match'), { revision: 4, state: 'active' })
    assert.equal((await v.submit('Netflix')).state, 'simulated')
    t.advance(200)
    assert.deepEqual(t.last(), { revision: 5, state: 'selected', tile: 'Netflix' })
    // The page lost authority with the selection. Duplicate OK does nothing.
    assert.equal(await v.submit('Netflix'), null)
    assert.equal(t.trial.page.begin(), null)
    assert.deepEqual(await t.send('relaunch'), { revision: 6, state: 'waiting' })
    assert.deepEqual(await t.send('stop'), { revision: 7, state: 'ended' })
    assert.equal(await t.session.done, 0)
    assert(t.closed && t.shut === 1 && !t.ticking)
    assert(t.output.writableEnded && t.input.destroyed)
    // Stop during an unverified relaunch keeps a warning for the next process.
    assert.equal(t.record.unresolved.reason, 'interrupted')
  } finally {
    [console.log, console.error, console.warn] = saved
  }
  assert.deepEqual(logs, [])
})

test('timeout: Node expiry raises a warning, acknowledgment sends nothing and never restarts', async () => {
  const t = await setup()
  await t.send('start')
  const v = viewer(t.trial)
  await v.submit('focus')
  t.advance(9800)
  assert.equal(t.last().state, 'comparing')
  t.advance(200)
  assert.deepEqual(t.last(), { revision: 4, state: 'warning' })
  await new Promise(setImmediate)
  assert.equal(t.record.unresolved.reason, 'deadline')
  // The Mac countdown is display only. A late match or a new launch cannot proceed.
  assert.deepEqual(await t.send('match'), { revision: 4, state: 'warning' })
  assert.deepEqual(await t.send('relaunch'), { revision: 4, state: 'warning' })
  assert.equal(await v.submit('Jellyfin'), null)
  assert.deepEqual(await t.send('acknowledge'), { revision: 5, state: 'acknowledged' })
  assert.equal(t.record.unresolved, null)
  assert.equal(t.trial.page.begin(), null)
  const quiet = t.lines.length
  t.advance(60000)
  assert.equal(t.lines.length, quiet)
  assert.deepEqual(await t.send('relaunch'), { revision: 6, state: 'waiting' })
  await t.send('stop')
})

test('a warning saved by an earlier process blocks Start until acknowledged', async () => {
  const t = await setup({ record: { v: 1, unresolved: { attempt: 'a', kind: 'tile', target: 'Netflix',
    reason: 'pending' } } })
  assert.deepEqual(t.lines, [{ revision: 1, state: 'warning' }])
  assert.deepEqual(await t.send('start'), { revision: 1, state: 'warning' })
  assert.deepEqual(await t.send('acknowledge'), { revision: 2, state: 'acknowledged' })
  assert.deepEqual(await t.send('start'), { revision: 3, state: 'waiting' })
  await t.send('stop')
})

test('stale input: only the latest revision acts, and a stale match cannot approve a new screen', async () => {
  const t = await setup()
  assert.deepEqual(await t.send('start', 0), { revision: 1, state: 'idle' })
  assert.deepEqual(await t.send('start', 2), { revision: 1, state: 'idle' })
  await t.send('start')
  const old = viewer(t.trial)
  await old.submit('focus')
  t.advance(200)
  const comparing = t.last().revision
  // Match against the earlier waiting revision is refused without stopping the comparison.
  assert.deepEqual(await t.send('match', comparing - 1), t.last())
  assert.equal(t.last().state, 'comparing')
  assert.equal((await t.send('match')).state, 'active')
  // Relaunch replaces the session. Neither the old match revision nor the old page counts.
  assert.equal((await t.send('relaunch')).state, 'waiting')
  assert.equal((await t.send('match', comparing)).state, 'waiting')
  assert.equal(await old.submit('Jellyfin'), null)
  const fresh = viewer(t.trial)
  await fresh.submit('focus')
  t.advance(200)
  assert.equal(t.last().comparison, fresh.comparison)
  assert.notEqual(fresh.comparison, old.comparison)
  assert.equal((await t.send('match', comparing)).state, 'comparing')
  assert.equal((await t.send('match')).state, 'active')
  await t.send('stop')
})

test('overlapping actions are refused without queuing, and Stop preempts a pending write', async () => {
  let release
  const writes = []
  const t = await setup({ save: v => new Promise(resolve => { writes.push(v); release = resolve }) })
  const revision = t.last().revision
  t.raw(JSON.stringify({ action: 'start', revision }) + '\n' + JSON.stringify({ action: 'start', revision }) + '\n')
  await new Promise(setImmediate)
  t.advance(200)
  assert.equal(t.trial.page.begin(), null)
  assert.deepEqual(t.lines, [{ revision: 1, state: 'idle' }])
  assert.equal(writes.length, 1)
  t.raw(JSON.stringify({ action: 'stop', revision: 0 }) + '\n')
  await new Promise(setImmediate)
  release()
  await new Promise(setImmediate)
  // Stop's own write and the trailing pending record settle before the journal closes.
  while (!t.closed) { release(); await new Promise(setImmediate) }
  assert.equal(await t.session.done, 0)
  assert.deepEqual(t.lines.slice(1), [{ revision: 2, state: 'ended' }])
  // The launcher never dispatched, so no warning remains.
  assert.equal(writes.at(-1).unresolved, null)
})

test('malformed, oversized and unknown lines fail closed', async () => {
  const cases = ['nope\n', '{"action":"start","revision":1,"url":"x"}\n', '{"action":"forget","revision":1}\n',
    'x'.repeat(LINE + 1), 'x'.repeat(LINE + 1) + '\n', '{"action":"start","revision":1}\r\n']
  for (const text of cases) {
    const t = await setup()
    t.raw(text)
    assert.equal(await t.session.done, 1, JSON.stringify(text))
    assert.deepEqual(t.lines, [{ revision: 1, state: 'idle' }, { revision: 2, state: 'ended' }])
    assert(t.closed && t.shut === 1)
    assert.equal(t.record, null)
  }
})

test('EOF, input error and output error each stop the session and release the journal', async () => {
  for (const end of ['eof', 'input', 'output']) {
    const t = await setup()
    await t.send('start')
    const v = viewer(t.trial)
    await v.submit('focus')
    if (end === 'eof') t.input.end()
    if (end === 'input') t.input.destroy(new Error('synthetic'))
    if (end === 'output') t.output.destroy(new Error('synthetic'))
    assert.equal(await t.session.done, end === 'eof' ? 0 : 1)
    assert(t.closed && t.shut === 1 && !t.ticking)
    assert.equal(t.trial.page.begin(), null)
    assert.equal(await v.submit('Jellyfin'), null)
    // Stop during an unverified launcher attempt keeps the warning for the next process.
    assert.equal(t.record.unresolved.reason, 'interrupted')
  }
})

test('every tile name the grid can select fits the wire format', async () => {
  for (const tile of ORDER) {
    const t = await setup()
    await t.send('start')
    const v = viewer(t.trial)
    await v.submit('focus')
    t.advance(200)
    await t.send('match')
    await v.submit(tile)
    t.advance(200)
    assert.deepEqual(t.last().tile, tile)
    await t.send('stop')
  }
})

test('the real CLI refuses missing settings without output or a listener', () => {
  const file = fileURLToPath(new URL('./operator.mjs', import.meta.url))
  const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', file], { env: {}, input: '', encoding: 'utf8', timeout: 10000 })
  assert.equal(run.status, 1)
  assert.equal(run.stdout, '')
  assert.equal(run.stderr.trim(), 'Check simulation settings and journal ownership.')
})

test('a revision cannot approve a comparison or warning the Mac has not seen', async () => {
  const t = await setup()
  await t.send('start')
  const v = viewer(t.trial)
  await v.submit('focus')
  // The signed page advanced between the 200 ms publications.
  assert.equal((await t.send('match')).state, 'comparing')
  assert.equal((await t.send('match')).state, 'active')
  await t.send('relaunch')
  t.elapse(10000)
  assert.equal((await t.send('acknowledge')).state, 'warning')
  await t.send('stop')
})

test('waiting is published only after the journal makes enrollment possible', async () => {
  const gate = Promise.withResolvers()
  const t = await setup({ save: () => gate.promise })
  const opened = t.send('start')
  t.advance(3500)
  assert.equal(t.last().state, 'idle')
  assert.equal(t.trial.page.begin(), null)
  gate.resolve()
  assert.equal((await opened).state, 'waiting')
  assert(t.trial.page.begin())
  await t.send('stop')
})

test('a failed relaunch supersedes the old selection and cannot be repeated', async () => {
  let fail = false
  const t = await setup({ save: async () => {
    if (fail) { fail = false; throw Error('write failed') }
  } })
  await t.send('start')
  const v = viewer(t.trial)
  await v.submit('focus')
  t.advance(200)
  await t.send('match')
  await v.submit('Netflix')
  await new Promise(setImmediate)
  t.advance(200)
  const prior = t.last()
  assert.equal(prior.state, 'selected')
  fail = true
  const failed = await t.send('relaunch')
  assert.equal(failed.state, 'failed')
  assert(failed.revision > prior.revision)
  assert.deepEqual(await t.send('relaunch', prior.revision), failed)
  assert.deepEqual(await t.send('relaunch'), failed)
  assert.equal(t.trial.page.begin(), null)
  await t.send('stop')
})

test('shutdown destroys unfinished TLS connections and refuses late arrivals', () => {
  const server = new EventEmitter()
  const calls = []
  server.close = () => calls.push('stop')
  const shutdown = trackConnections(server)
  function connect(name) {
    const socket = new EventEmitter()
    socket.destroy = () => { calls.push(name); socket.emit('close') }
    server.emit('connection', socket)
    return socket
  }
  connect('already closed').emit('close')
  connect('handshake')
  connect('established')
  shutdown()
  shutdown()
  connect('late')
  assert.deepEqual(calls, ['stop', 'handshake', 'established', 'late'])
})

test('opening at the ten-second journal deadline never invites enrollment', async () => {
  const gate = Promise.withResolvers()
  const t = await setup({ save: () => gate.promise })
  const opened = t.send('start')
  t.advance(10000)
  gate.resolve()
  assert.equal((await opened).state, 'failed')
  assert.equal(t.trial.page.begin(), null)
  await t.send('stop')
})

test('the default rehearsal refuses injected trial actions without a new state or journal write', async () => {
  let writes = 0
  const t = await setup({ save: async () => { writes++ } })
  const injected = ['confirmJellyfin', 'launchAccepted', 'launchNotSent']
  for (const action of injected) assert.deepEqual(await t.send(action), { revision: 1, state: 'idle' })
  await t.send('start')
  const v = viewer(t.trial)
  await v.submit('focus')
  t.advance(200)
  await t.send('match')
  assert.equal((await v.submit('Jellyfin')).state, 'simulated')
  t.advance(200)
  const selected = t.last()
  assert.equal(selected.tile, 'Jellyfin')
  const before = writes
  for (const action of injected) assert.deepEqual(await t.send(action), selected)
  assert.equal(writes, before)
  assert.equal((await t.send('stop')).state, 'ended')
  assert.equal(await t.session.done, 0)
})

test('launcher names follow the same contract as the Mac', () => {
  const cases = JSON.parse(readFileSync(new URL('./MacPairing/Tests/Fixtures/launcher-hosts.json', import.meta.url)))
  for (const name of cases.valid) assert(launcherName(name))
  for (const name of cases.invalid) assert(!launcherName(name))
  assert(!launcherName('a'.repeat(64) + '.test'))
  assert(!launcherName(Array(4).fill('a'.repeat(63)).join('.')))
})
