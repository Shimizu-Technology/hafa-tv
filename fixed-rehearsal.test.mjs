import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { fixedRehearsal } from './fixed-rehearsal.mjs'
import { recoveryBinding, supervisedDirectory, supervisedJournal } from './journal.mjs'
import { channel } from './operator.mjs'
import { vmGrid } from './served-grid.fixture.mjs'
import { gridHandler } from './proof.mjs'
import { journal } from './journal.mjs'

// Synthetic values only. 192.0.2.0/24 is documentation space and .invalid never resolves.
const host = 'trial.invalid:8754'
const origin = 'https://' + host
const tv = '192.0.2.2'
const stranger = '192.0.2.9'
// The fixed mode never reports a Jellyfin confirmation state.
const shape = /^\{"revision":\d+,"state":"(idle|launchPending|waiting|active|warning|acknowledged|pageEnded|ended|failed)"\}$|^\{"revision":\d+,"state":"warning","set":"(this|other|unknown)"\}$|^\{"revision":\d+,"state":"comparing","comparison":"[0-9a-f]{12}"\}$|^\{"revision":\d+,"state":"selected","tile":"Jellyfin"\}$/

const settle = () => new Promise(setImmediate)

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htv-fixed-'))
  t.after(() => rm(dir, { recursive: true }))
  return dir
}

// Real journal in a disposable directory.
function recordingStore(disk) {
  let fail = false
  const saves = [], writing = new Set()
  return {
    saves,
    async drain() {
      do {
        await settle()
        await Promise.allSettled([...writing])
      } while (writing.size)
      await settle()
    },
    failNext() { fail = true },
    load: () => disk.load(),
    save(value) {
      const write = (async () => {
        if (fail) { fail = false; throw Error('synthetic write failure') }
        await disk.save(value)
        saves.push(value)
      })()
      writing.add(write)
      write.finally(() => writing.delete(write)).catch(() => {})
      return write
    },
    close: () => disk.close(),
    get closed() { return disk.closed },
    get binding() { return disk.binding }
  }
}

async function fixture(dir) {
  let time = 0
  const store = recordingStore(journal(dir))
  const trial = await fixedRehearsal({ origin, store, now: () => time })
  return { trial, store, now: () => time, elapse(ms) { time += ms } }
}

function viewer(page) {
  const start = page.begin()
  assert(start)
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  let next = start.challenge
  return {
    tiles: start.tiles,
    start,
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
    },
    raw(action, revision) { input.write(JSON.stringify({ action, revision }) + '\n') }
  }
}

// Start, accepted launch, signed focus and a local Match.
async function activate(c, f, action = 'start') {
  assert.equal((await c.send(action)).state, 'launchPending')
  const v = viewer(f.trial.page)
  assert.equal((await v.submit('focus')).state, 'comparing')
  const comparison = await c.send('launchAccepted')
  assert.deepEqual(comparison, { revision: comparison.revision, state: 'comparing', comparison: v.comparison })
  assert.equal((await c.send('match')).state, 'active')
  return v
}

const saved = async dir => JSON.parse(await readFile(join(dir, 'recovery.json'), 'utf8')).unresolved

test('trial exposes only the supervised channel shape and one simulated Jellyfin tile', async t => {
  const f = await fixture(await scratch(t))
  assert.deepEqual(Object.keys(f.trial).sort(), ['cancelGrant', 'close', 'flushOpening', 'grantLaunch', 'line',
    'page', 'reserving', 'snapshot', 'tick'])
  assert.deepEqual(Object.keys(f.trial.page).sort(), ['begin', 'comparison', 'live', 'submit'])
  assert.deepEqual(f.trial.snapshot(), { state: 'idle' })
  assert.equal(f.trial.page.begin(), null)
  await f.trial.close()
  assert(f.store.closed)
})

test('fixed page: launch report, Match and one simulated selection, with no navigation', async t => {
  const logs = []
  const quiet = [console.log, console.error, console.warn]
  console.log = console.error = console.warn = (...a) => logs.push(a)
  try {
    const dir = await scratch(t)
    const f = await fixture(dir)
    const c = connect(f)
    assert.deepEqual(c.lines, [{ revision: 1, state: 'idle' }])
    const pending = await c.send('start')
    assert.deepEqual(pending, { revision: 2, state: 'launchPending' })
    assert.equal((await saved(dir)).reason, 'pending')

    const v = viewer(f.trial.page)
    assert.equal(v.start.jellyfinDestination, undefined)
    assert(v.tiles[0].enabled && v.tiles.slice(1).every(tile => !tile.enabled && typeof tile.reason === 'string'))
    assert.equal((await v.submit('focus')).state, 'comparing')
    // Signed focus cannot be matched or chosen until the Mac reports the launch.
    for (const action of ['match', 'start', 'relaunch', 'acknowledge', 'confirmJellyfin']) {
      assert.deepEqual(await c.send(action), pending)
    }
    assert.equal(await v.submit('Jellyfin'), null)
    assert.deepEqual(await c.send('launchAccepted', 1), pending)
    const comparison = await c.send('launchAccepted', pending.revision)
    assert.deepEqual(comparison, { revision: 3, state: 'comparing', comparison: v.comparison })
    assert.deepEqual(await c.send('launchNotSent', pending.revision), comparison)
    const active = await c.send('match')
    assert.deepEqual(active, { revision: 4, state: 'active' })
    assert.equal(await saved(dir), null)

    // A disabled tile sends nothing and leaves the page usable.
    assert.equal(await v.submit('YouTube'), null)
    assert.equal((await v.submit('move')).state, 'active')
    let released = false
    const reply = await f.trial.page.submit(v.packet('Jellyfin'), new AbortController().signal,
      () => { released = true; return true })
    assert.deepEqual(reply, { state: 'simulated' })
    assert.equal(released, false)
    c.advance(0)
    assert.deepEqual(c.last(), { revision: 5, state: 'selected', tile: 'Jellyfin' })
    await f.store.drain()
    assert.equal(await saved(dir), null)
    // A simulated choice must never leave a recoverable dispatch warning.
    assert.deepEqual(f.store.saves.filter(s => s.unresolved?.kind === 'tile'), [])
    // Duplicate OK has no authority left.
    assert.equal(await v.submit('Jellyfin'), null)
    assert.equal(f.trial.page.begin(), null)
    assert.deepEqual(await c.send('confirmJellyfin'), c.last())

    assert.deepEqual(await c.send('stop'), { revision: 6, state: 'ended' })
    assert.equal(await c.session.done, 0)
    assert.equal(c.shut, 1)
    assert(f.store.closed)
    assert.equal(await saved(dir), null)
  } finally {
    [console.log, console.error, console.warn] = quiet
  }
  assert.deepEqual(logs, [])
})

test('only timely signed focus and acceptance start one 30-second Match window', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  await c.send('start')
  c.advance(9999)
  assert.equal((await c.send('launchAccepted')).state, 'waiting')
  const v = viewer(f.trial.page)
  assert.equal((await v.submit('focus')).state, 'comparing')
  c.advance(0)
  const comparison = c.last()
  assert.equal(comparison.state, 'comparing')
  for (let i = 0; i < 5; i++) {
    c.advance(5000)
    assert.equal((await v.submit('pulse')).state, 'comparing')
    assert.deepEqual(c.last(), comparison)
    assert.equal(await v.submit('Jellyfin'), null)
  }
  f.elapse(5000) // Exactly 30 seconds, without a timer tick before input.
  assert.equal((await c.send('match', comparison.revision)).state, 'warning')
  assert.equal(await v.submit('Jellyfin'), null)
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  assert.equal((await saved(dir)).reason, 'deadline')
})

test('early focus waits for acceptance and a timely Match works on Start and Relaunch', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  for (const action of ['start', 'relaunch']) {
    assert.equal((await c.send(action)).state, 'launchPending')
    const v = viewer(f.trial.page)
    await v.submit('focus')
    c.advance(5000)
    await v.submit('pulse')
    c.advance(4999)
    await v.submit('pulse')
    assert.equal((await c.send('launchAccepted')).state, 'comparing')
    for (let i = 0; i < 5; i++) {
      c.advance(5000)
      assert.equal((await v.submit('pulse')).state, 'comparing')
    }
    f.elapse(4999)
    assert.equal((await c.send('match')).state, 'active')
    assert.equal(await saved(dir), null)
    assert.equal((await v.submit('Jellyfin')).state, 'simulated')
    c.advance(0)
  }
  await c.send('stop')
  assert.equal(await c.session.done, 0)
})

test('acceptance alone cannot admit a first signed focus at ten seconds', async t => {
  const f = await fixture(await scratch(t))
  const c = connect(f)
  await c.send('start')
  await c.send('launchAccepted')
  const v = viewer(f.trial.page)
  f.elapse(10000)
  assert.equal(await v.submit('focus'), null)
  c.advance(0)
  assert.equal(c.last().state, 'warning')
  await c.send('stop')
  assert.equal(await c.session.done, 0)
})

test('lost contact during comparison closes Match and preserves a warning', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  await c.send('start')
  await c.send('launchAccepted')
  const v = viewer(f.trial.page)
  await v.submit('focus')
  c.advance(0)
  const revision = c.last().revision
  c.advance(9000)
  assert.equal(c.last().state, 'warning')
  assert.equal(await v.submit('pulse'), null)
  assert.equal((await c.send('match', revision)).state, 'warning')
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  assert.equal((await saved(dir)).reason, 'interrupted')
})

test('a late page cannot enroll, match or clear the warning', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const pending = await c.send('start')
  const v = viewer(f.trial.page)
  const lateFocus = v.packet('focus')
  f.elapse(10000)
  assert.equal((await c.send('launchAccepted', pending.revision)).state, 'warning')
  assert.equal(await f.trial.page.submit(lateFocus), null)
  assert.equal(f.trial.page.begin(), null)
  assert.equal(f.trial.page.comparison(), null)
  assert.equal((await c.send('match')).state, 'warning')
  assert.equal((await c.send('relaunch')).state, 'warning')
  await c.send('stop')
  assert.equal((await saved(dir)).reason, 'deadline')
})

test('definite non-dispatch retires the page without a warning and needs a separate Relaunch', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const first = await c.send('start')
  const v = viewer(f.trial.page)
  await v.submit('focus')
  const ended = await c.send('launchNotSent', first.revision)
  assert.deepEqual(ended, { revision: first.revision + 1, state: 'ended' })
  assert.equal(await saved(dir), null)
  assert.equal(await v.submit('pulse'), null)
  assert.equal(f.trial.page.begin(), null)
  // Start needs a stopped host. Nothing retries by itself.
  assert.deepEqual(await c.send('start'), ended)
  c.advance(60000)
  assert.deepEqual(c.last(), ended)
  const fresh = await c.send('relaunch')
  assert.equal(fresh.state, 'launchPending')
  // Results for the earlier opening cannot settle this one.
  assert.deepEqual(await c.send('launchAccepted', first.revision), fresh)
  assert.deepEqual(await c.send('launchNotSent', first.revision), fresh)
  // The Mac cancels the unread grant with the revision of its Relaunch press.
  c.raw('stopBeforeLaunch', ended.revision)
  assert.equal(await c.session.done, 0)
  assert.equal(await saved(dir), null)
})

test('a missing launch result leaves a warning across restart; acknowledgment sends nothing', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  await c.send('start')
  c.advance(10000)
  assert.equal(c.last().state, 'warning')
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  assert.equal((await saved(dir)).reason, 'deadline')

  const restart = await fixture(dir)
  const next = connect(restart)
  assert.deepEqual(next.lines, [{ revision: 1, state: 'warning' }])
  for (const action of ['start', 'relaunch', 'launchAccepted', 'launchNotSent', 'match']) {
    assert.deepEqual(await next.send(action), { revision: 1, state: 'warning' })
  }
  const writes = restart.store.saves.length
  assert.deepEqual(await next.send('acknowledge'), { revision: 2, state: 'acknowledged' })
  await restart.store.drain()
  assert.deepEqual(restart.store.saves.slice(writes), [{ v: 1, unresolved: null }])
  assert.equal(restart.trial.page.begin(), null)
  next.advance(60000)
  assert(!next.lines.some(line => line.state === 'launchPending'))
  assert.equal((await next.send('start')).state, 'launchPending')
  await next.send('launchNotSent')
  await next.send('stop')
  assert.equal(await next.session.done, 0)
})

for (const end of ['Stop', 'EOF']) {
  test(end + ' after the grant and before a result keeps the interrupted warning', async t => {
    const dir = await scratch(t)
    const f = await fixture(dir)
    const c = connect(f)
    await c.send('start')
    const v = viewer(f.trial.page)
    if (end === 'Stop') await c.send('stop')
    else c.input.end()
    assert.equal(await c.session.done, 0)
    assert.equal(await v.submit('focus'), null)
    assert.equal(await f.trial.line('launchNotSent'), false)
    assert.equal((await saved(dir)).reason, 'interrupted')
    const restart = await fixture(dir)
    assert.deepEqual(restart.trial.snapshot(), { state: 'warning' })
    assert.equal(await restart.trial.line('start'), false)
    await restart.trial.close()
  })
}

test('an abrupt exit after the opening write is a warning on restart', async t => {
  const dir = await scratch(t)
  const disk = journal(dir)
  await disk.save({ v: 1, unresolved: { attempt: 'earlier', kind: 'relaunch', target: 'launcher', reason: 'pending' } })
  disk.close()
  const f = await fixture(dir)
  assert.deepEqual(f.trial.snapshot(), { state: 'warning' })
  assert.equal((await saved(dir)).reason, 'interrupted')
  assert.equal(await f.trial.line('start'), false)
  assert.equal(await f.trial.line('acknowledge'), true)
  assert.deepEqual(f.trial.snapshot(), { state: 'acknowledged' })
  assert.equal(f.trial.page.begin(), null)
  await f.trial.close()
  assert.equal(await saved(dir), null)
})

test('a stale cancellation cannot clear another opening', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const grant = await c.send('start')
  // The Mac must cite its initiating press, not the grant revision.
  c.raw('stopBeforeLaunch', grant.revision)
  await settle()
  assert.equal(c.shut, 0)
  assert.deepEqual(c.last(), grant)
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  assert.equal((await saved(dir)).reason, 'interrupted')
})

test('a cancellation after an accepted launch is ignored and cannot prove non-dispatch', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const request = c.last().revision
  await c.send('start')
  await c.send('launchAccepted')
  c.raw('stopBeforeLaunch', request)
  await settle()
  assert.equal(c.shut, 0)
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  assert.equal((await saved(dir)).reason, 'interrupted')
})

test('a failed opening write never grants a launch or leaves a warning', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  f.store.failNext()
  assert.equal((await c.send('start')).state, 'ended')
  assert(!c.lines.some(line => line.state === 'launchPending'))
  assert.equal(f.trial.page.begin(), null)
  // After correcting the cause, the operator can try again explicitly.
  assert.equal((await c.send('relaunch')).state, 'launchPending')
  await c.send('launchNotSent')
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  assert.equal(await saved(dir), null)
})

test('Home detection publishes pageEnded and one Relaunch can cross it; the old page stays closed', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const v = await activate(c, f)
  const active = c.last()
  f.elapse(9000) // No pulse within the nine-second contact window.
  c.advance(0)
  const pageEnded = { revision: active.revision + 1, state: 'pageEnded' }
  assert.deepEqual(c.last(), pageEnded)
  assert.equal(await v.submit('pulse'), null)
  assert.equal(await v.submit('Jellyfin'), null)
  assert.deepEqual(await c.send('match', active.revision), pageEnded)
  const next = await c.send('relaunch', active.revision)
  assert.deepEqual(next, { revision: active.revision + 2, state: 'launchPending' })
  assert.equal((await saved(dir)).kind, 'relaunch')
  // The crossing works once.
  assert.deepEqual(await c.send('relaunch', active.revision), next)
  await c.send('launchNotSent')
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  assert.equal(await saved(dir), null)
})

test('a simulated selection consumes the page immediately without any journal write', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const v = await activate(c, f)
  const active = c.last()
  const writes = f.store.saves.length
  const first = f.trial.page.submit(v.packet('Jellyfin'))
  assert.equal(await f.trial.page.submit(v.packet('Jellyfin')), null)
  assert.equal(await f.trial.page.submit(v.packet('move')), null)
  assert.deepEqual(await first, { state: 'simulated' })
  c.advance(0)
  assert.deepEqual(c.last(), { revision: active.revision + 1, state: 'selected', tile: 'Jellyfin' })
  await f.store.drain()
  assert.equal(f.store.saves.length, writes)
  assert.equal((await c.send('relaunch')).state, 'launchPending')
  await c.send('launchNotSent')
  await c.send('stop')
  assert.equal(await c.session.done, 0)
})

test('after Stop and a new process, the previous page and its captured choice do nothing', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const old = await activate(c, f)
  const captured = old.packet('Jellyfin')
  await c.send('stop')
  assert.equal(await c.session.done, 0)

  const restart = await fixture(dir)
  const next = connect(restart)
  assert.equal(await restart.trial.page.submit(captured), null)
  assert.equal((await next.send('start')).state, 'launchPending')
  assert.equal(await restart.trial.page.submit(captured), null)
  const v = viewer(restart.trial.page)
  await v.submit('focus')
  await next.send('launchAccepted')
  await next.send('match')
  assert.equal(await restart.trial.page.submit(captured), null)
  assert.equal((await v.submit('Jellyfin')).state, 'simulated')
  next.advance(0)
  assert.equal(next.last().tile, 'Jellyfin')
  await restart.store.drain()
  assert.equal(restart.store.saves.filter(s => s.unresolved?.kind === 'tile').length, 0)
  await next.send('stop')
  assert.equal(await next.session.done, 0)
})

// Minimal in-memory request and response for the HTTPS handler. No sockets.
function request({ method = 'GET', url = '/', remote = tv, encrypted = true, hostHeader = host, from, body }) {
  const chunks = body === undefined ? [] : [Buffer.from(body)]
  const headers = { host: hostHeader }
  if (from) headers.origin = from
  if (method === 'POST') headers['content-type'] = 'application/json'
  return { method, url, headers, socket: { encrypted, remoteAddress: remote },
    async *[Symbol.asyncIterator]() { yield* chunks } }
}

function response() {
  return { status: 200, body: '', writable: true, writableEnded: false, destroyed: false,
    socket: { destroyed: false, writable: true, writableEnded: false },
    setHeader() {}, writeHead(code) { this.status = code },
    end(text = '') { this.body += text; this.writableEnded = true },
    once() {}, off() {} }
}

test('the served grid signs one simulated OK and never navigates', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const serve = gridHandler(host, tv, f.trial.page, () => {})
  async function http(url, { method, body }) {
    const res = response()
    const headers = {}
    res.setHeader = (key, value) => { headers[key.toLowerCase()] = value }
    await serve(request({ method, url, from: origin, body: JSON.stringify(body) }), res)
    return { code: res.status, data: res.body, headers }
  }
  async function until(condition) {
    const end = performance.now() + 3000
    while (!condition()) {
      assert(performance.now() < end, 'served grid timed out')
      await settle()
    }
  }
  assert.equal((await c.send('start')).state, 'launchPending')
  assert.equal((await c.send('launchAccepted')).state, 'waiting')
  const page = await vmGrid({ http, origin, now: f.now, elapse: f.elapse })
  await until(() => page.comparing)
  c.advance(0)
  for (let i = 0; i < 5; i++) {
    page.advance(5000)
    await until(() => page.comparing)
  }
  assert.equal(page.focused, 'Jellyfin')
  assert.equal(page.status, 'Match on Mac: ' + c.last().comparison.match(/..../g).join(' '))
  assert.equal((await c.send('match')).state, 'active')
  page.advance(500)
  await until(() => page.status === 'Press OK to test Jellyfin.')
  page.press()
  page.press()
  await until(() => page.status.startsWith('Jellyfin choice verified. No app opened.'))
  c.advance(0)
  assert.equal(c.last().state, 'selected')
  assert.equal(page.choices().length, 1)
  assert.deepEqual(page.navigation, [])
  assert.equal(await saved(dir), null)
  await c.send('stop')
  assert.equal(await c.session.done, 0)
})

test('HTTPS: unrelated callers, wrong origins, replays and operator words get no route', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const v = await activate(c, f)
  const serve = gridHandler(host, tv, f.trial.page, () => {})
  async function call(options) {
    const res = response()
    await serve(request(options), res)
    return res
  }
  const page = await call({})
  assert.equal(page.status, 200)
  assert.match(page.body, /proof-trial/)
  assert.doesNotMatch(page.body, /data-jellyfin-local/)
  for (const options of [{ remote: stranger }, { encrypted: false }, { hostHeader: 'other.invalid:8754' }]) {
    assert.equal((await call(options)).status, 404)
  }

  const writes = f.store.saves.length
  const lines = c.lines.length
  for (const url of ['/start', '/relaunch', '/match', '/acknowledge', '/stop', '/forget', '/launchAccepted',
    '/launchNotSent', '/stopBeforeLaunch', '/confirmJellyfin', '/pair']) {
    const body = JSON.stringify({ action: url.slice(1), revision: c.last().revision })
    assert.equal((await call({ method: 'POST', url, from: origin, body })).status, 404, url)
  }
  const move = JSON.stringify(v.packet('move'))
  assert.equal((await call({ method: 'POST', url: '/event', from: 'https://other.invalid:8754', body: move })).status, 404)
  assert.equal((await call({ method: 'POST', url: '/event', from: origin, remote: stranger, body: move })).status, 404)
  assert.equal((await call({ method: 'POST', url: '/begin', from: origin, body: 'null' })).status, 404)
  const accepted = await call({ method: 'POST', url: '/event', from: origin, body: move })
  assert.equal(accepted.status, 200)
  assert.equal(JSON.parse(accepted.body).state, 'active')
  // Reused traffic from the TV's own address fails the single-use challenge.
  assert.equal((await call({ method: 'POST', url: '/event', from: origin, body: move })).status, 404)
  c.advance(0)
  assert.equal(c.lines.length, lines)
  assert.equal(c.last().state, 'active')
  await f.store.drain()
  assert.equal(f.store.saves.length, writes)
  await c.send('stop')
  assert.equal(await c.session.done, 0)
})

test('journal: a stable private Supervised directory, separate from Simulation and exclusively owned', async t => {
  const home = await scratch(t)
  const directory = supervisedDirectory(home)
  // The packaged entry uses the account directory regardless of the launch environment.
  const check = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { supervisedDirectory } from '${new URL('./journal.mjs', import.meta.url).href}'
    import { userInfo } from 'node:os'
    if (supervisedDirectory() !== supervisedDirectory(userInfo().homedir) ||
        supervisedDirectory() === supervisedDirectory(process.env.HOME)) process.exit(1)
  `], { env: { HOME: home }, timeout: 10000 })
  assert.equal(check.status, 0)
  assert.equal(directory, join(home, 'Library', 'Application Support', 'Hafa TV', 'Supervised'))
  assert.notEqual(directory, join(home, 'Library', 'Application Support', 'Hafa TV', 'Simulation'))
  const owner = supervisedJournal(home)
  assert.equal((await stat(directory)).mode & 0o777, 0o700)
  assert.throws(() => supervisedJournal(home), /exclusive journal ownership/)
  owner.close()
  supervisedJournal(home).close()
})

test('the CLI refuses missing settings without output or a listener', () => {
  const file = fileURLToPath(new URL('./fixed-rehearsal.mjs', import.meta.url))
  const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', file],
    { env: {}, input: '', encoding: 'utf8', timeout: 10000 })
  assert.equal(run.status, 1)
  assert.equal(run.stdout, '')
  assert.equal(run.stderr.trim(), 'Check supervised rehearsal settings and journal ownership.')
})

// Synthetic opaque bindings. The signed parent derives real ones from a verified stable identity.
const TV_A = 'a'.repeat(64), TV_B = 'b'.repeat(64)

// The production composition: the single account journal and lock, bound to one TV.
async function bound(home, binding) {
  let time = 0
  const store = recordingStore(supervisedJournal(home, binding))
  const trial = await fixedRehearsal({ origin, store, now: () => time })
  return { trial, store, now: () => time, elapse(ms) { time += ms } }
}
const savedIn = async home => JSON.parse(await readFile(join(supervisedDirectory(home), 'recovery.json'), 'utf8')).unresolved

test('the account journal takes only an opaque lowercase binding and keeps one lock for every TV', async t => {
  const home = await scratch(t)
  for (const bad of ['', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'synthetic-identity', null, 7]) {
    assert.throws(() => supervisedJournal(home, bad), /Invalid TV binding/)
    assert.throws(() => recoveryBinding({ TV_BINDING: bad }))
  }
  assert.throws(() => recoveryBinding({}))
  assert.equal(recoveryBinding({ TV_BINDING: TV_A }), TV_A)
  const owner = supervisedJournal(home, TV_A)
  assert.equal(owner.binding, TV_A)
  assert.throws(() => supervisedJournal(home, TV_B), /exclusive journal ownership/)
  owner.close()
})

test('Stage A: a warning for TV A survives TV B, Stop, EOF and restart, and only TV A clears it', async t => {
  const home = await scratch(t)
  const a = await bound(home, TV_A)
  const c = connect(a)
  await c.send('start')
  c.advance(10000)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'warning', set: 'this' })
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  const original = await savedIn(home)
  assert.equal(original.reason, 'deadline')
  assert.equal(original.tv, TV_A)

  // Stop, Forget and reselection all end the child. TV B can never clear or pass A's warning.
  for (const end of ['stop', 'EOF']) {
    const b = await bound(home, TV_B)
    const next = connect(b)
    assert.deepEqual(next.lines, [{ revision: 1, state: 'warning', set: 'other' }])
    for (const action of ['acknowledge', 'start', 'relaunch', 'launchAccepted', 'launchNotSent', 'match']) {
      assert.deepEqual(await next.send(action), { revision: 1, state: 'warning', set: 'other' })
    }
    assert.equal(b.trial.page.begin(), null)
    if (end === 'stop') await next.send('stop')
    else next.input.end()
    assert.equal(await next.session.done, 0)
    assert.deepEqual(b.store.saves, [])
    assert.deepEqual(await savedIn(home), original)
  }

  // TV A again. Its explicit acknowledgment sends nothing; only a separate Start opens.
  const back = await bound(home, TV_A)
  const again = connect(back)
  assert.deepEqual(again.lines, [{ revision: 1, state: 'warning', set: 'this' }])
  assert.deepEqual(await again.send('acknowledge'), { revision: 2, state: 'acknowledged' })
  await back.store.drain()
  assert.deepEqual(back.store.saves, [{ v: 1, unresolved: null }])
  assert.equal(back.trial.page.begin(), null)
  assert.equal((await again.send('start')).state, 'launchPending')
  await again.send('launchNotSent')
  await again.send('stop')
  assert.equal(await again.session.done, 0)
})

test('Stage A: an abrupt exit on TV A is still A\'s warning when TV B restarts first', async t => {
  const home = await scratch(t)
  const disk = supervisedJournal(home, TV_A)
  await disk.save({ v: 1, unresolved: { attempt: 'earlier', kind: 'relaunch', target: 'launcher', reason: 'pending', tv: TV_A } })
  disk.close()
  const b = await bound(home, TV_B)
  assert.deepEqual(b.trial.snapshot(), { state: 'warning', set: 'other' })
  assert.deepEqual(await savedIn(home), { attempt: 'earlier', kind: 'relaunch', target: 'launcher', reason: 'interrupted', tv: TV_A })
  assert.equal(await b.trial.line('acknowledge'), false)
  assert.equal(await b.trial.line('start'), false)
  await b.trial.close()
  const a = await bound(home, TV_A)
  assert.deepEqual(a.trial.snapshot(), { state: 'warning', set: 'this' })
  assert.equal(await a.trial.line('acknowledge'), true)
  await a.trial.close()
  assert.equal(await savedIn(home), null)
})

test('Stage A: legacy and corrupt records stay an unknown TV until the original TV is acknowledged', async t => {
  const legacy = { attempt: 'earlier', kind: 'start', target: 'launcher', reason: 'deadline' }
  for (const content of [JSON.stringify({ v: 1, unresolved: legacy }),
    JSON.stringify({ v: 1, unresolved: { ...legacy, reason: 'pending', tv: TV_A.toUpperCase() } }),
    JSON.stringify({ v: 1, unresolved: { ...legacy, tv: 'synthetic-identity' } }),
    '{"v":1,"unresolved":', JSON.stringify({ v: 2, unresolved: null })]) {
    const home = await scratch(t)
    const directory = supervisedDirectory(home)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(join(directory, 'recovery.json'), content)
    const f = await bound(home, TV_B)
    assert.deepEqual(f.trial.snapshot(), { state: 'warning', set: 'unknown' }, content)
    assert.equal(await f.trial.line('start'), false)
    // Never stamped with the TV that happens to be selected.
    assert.equal((await savedIn(home)).tv, null)
    await f.trial.close()
    const again = await bound(home, TV_B)
    const c = connect(again)
    assert.deepEqual(c.lines, [{ revision: 1, state: 'warning', set: 'unknown' }])
    for (const action of ['start', 'relaunch']) {
      assert.deepEqual(await c.send(action), { revision: 1, state: 'warning', set: 'unknown' })
    }
    // The Mac's explicit original-TV acknowledgment clears it and sends nothing.
    assert.deepEqual(await c.send('acknowledge'), { revision: 2, state: 'acknowledged' })
    assert.equal(again.trial.page.begin(), null)
    await c.send('stop')
    assert.equal(await c.session.done, 0)
    assert.equal(await savedIn(home), null)
  }
})

test('a deadline crossed while publishing the first comparison keeps the same TV warning', async t => {
  const home = await scratch(t)
  // Sweep the clock reads inside snapshot, including between proof and comparison arming.
  let crossed = false
  for (let boundary = 0; boundary < 24; boundary++) {
    let remaining = Infinity
    const trial = await fixedRehearsal({ origin, store: supervisedJournal(home, TV_A),
      now: () => remaining-- > 0 ? 0 : 10000 })
    try {
      await trial.line('start')
      assert.equal(trial.snapshot().state, 'launchPending')
      assert(trial.grantLaunch())
      await trial.line('launchAccepted')
      await viewer(trial.page).submit('focus')
      remaining = boundary
      const first = trial.snapshot()
      if (first.state === 'warning') {
        crossed = true
        assert.deepEqual(first, { state: 'warning', set: 'this' })
        assert.deepEqual(trial.snapshot(), first)
      }
      remaining = 0
      if (trial.snapshot().state === 'comparing') break
    } finally {
      await trial.close()
    }
    const clear = await fixedRehearsal({ origin, store: supervisedJournal(home, TV_A) })
    try { assert(await clear.line('acknowledge')) } finally { await clear.close() }
  }
  assert(crossed)
})
