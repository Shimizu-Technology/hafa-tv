import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { checkPolicy, checkHead } from './jellyfin.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APPROVED_VERSION, jellyfinOperator, jellyfinSettings, parseReview } from './jellyfin-operator.mjs'
import { enabledFlag, parseVersion, publicVersion } from './jellyfin-session.mjs'
import { supervisedDirectory, supervisedJournal } from './journal.mjs'
import { vmGrid } from './served-grid.fixture.mjs'

// Synthetic values only. The settings require RFC 1918 addresses, so these are
// generic examples, not household values. .test names never resolve.
const LOCAL = '10.0.0.10', TV = '10.0.0.20', JELLYFIN = '10.0.0.30', stranger = '10.0.0.99'
const NAME = 'launcher.example.test'
const host = NAME + ':8754'
const origin = 'https://' + host
const fixed = 'http://' + LOCAL + ':8753/web/index.html'
// Synthetic opaque bindings. The signed parent derives real ones from a verified stable identity.
const TV_A = 'a'.repeat(64), TV_B = 'b'.repeat(64)
const review = { launcherHost: NAME, frontendAddress: LOCAL, serverAddress: JELLYFIN, operatorApproved: true, trustedLan: true, storageReviewed: true, provenanceVerified: true,
  licenseCompatible: true, browserCompatible: true, tvLayoutVerified: true, approvedVersion: '10.11.6' }
const shape = /^\{"revision":\d+,"state":"(idle|launchPending|waiting|matchSaved|active|confirmingJellyfin|confirmedJellyfin|warning|acknowledged|pageEnded|ended|failed)"\}$|^\{"revision":\d+,"state":"warning","set":"(this|other|unknown)"\}$|^\{"revision":\d+,"state":"comparing","comparison":"[0-9a-f]{12}"\}$/
const settle = () => new Promise(setImmediate)

async function until(predicate) {
  const end = Date.now() + 3000
  while (!predicate()) {
    assert(Date.now() < end, 'fixture condition timed out')
    await settle()
  }
}

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htv-jellyfin-operator-'))
  t.after(() => rm(dir, { recursive: true }))
  // Synthetic placeholders. The injected launcher never reads them as TLS material.
  await writeFile(join(dir, 'cert.pem'), 'synthetic certificate')
  await writeFile(join(dir, 'key.pem'), 'synthetic key')
  return dir
}

function environment(dir, overrides = {}) {
  return { LOCAL, TV, NAME, CERT: join(dir, 'cert.pem'), KEY: join(dir, 'key.pem'), HOME: dir,
    JELLYFIN, JELLYFIN_REVIEW: JSON.stringify(review), TV_BINDING: TV_A, ...overrides }
}

// Listener stand-ins. Nothing binds a socket.
function listener(calls, name, { deferListen = false } = {}) {
  const server = new EventEmitter()
  server.listening = false
  server.listen = (port, address, done) => {
    calls.push([name + ' listen', port, address])
    const bind = () => { server.listening = true; done() }
    if (deferListen) server.bind = bind
    else bind()
  }
  server.close = done => { server.listening = false; calls.push(name + ' close'); done?.() }
  server.closeAllConnections = () => {}
  return server
}

async function fixture(t, { home, env = {}, fetchVersion, quickConnect, openJournal, journal = supervisedJournal,
  deferListen = false } = {}) {
  const dir = home ?? await scratch(t)
  const calls = []
  let time = 0, tick = null, handler = null, store = null
  const frontend = listener(calls, 'frontend')
  const launcher = listener(calls, 'launcher', { deferListen })
  const input = new PassThrough(), output = new PassThrough()
  const lines = []
  let raw = ''
  output.on('data', chunk => {
    raw += chunk
    for (const text of chunk.toString().split('\n').filter(Boolean)) {
      assert.match(text, shape)
      lines.push(JSON.parse(text))
    }
  })
  const operator = jellyfinOperator({
    env: environment(dir, env), input, output, now: () => time,
    schedule(fn) { tick = fn; return 1 }, cancel() { tick = null },
    openJournal: openJournal ?? (binding => { calls.push('journal'); return store = journal(dir, binding) }),
    fetchVersion: fetchVersion ?? (({ jellyfin, signal }) => {
      assert.equal(jellyfin, JELLYFIN)
      assert(signal instanceof AbortSignal)
      calls.push('version')
      return APPROVED_VERSION
    }),
    quickConnectEnabled: quickConnect ?? (({ jellyfin }) => {
      assert.equal(jellyfin, JELLYFIN)
      calls.push('quick connect')
      return true
    }),
    createFrontend(options) {
      assert.deepEqual(options, { local: LOCAL, tv: env.TV ?? TV, jellyfin: JELLYFIN, port: 8753,
        ...(env.JELLYFIN_REVIEW && JSON.parse(env.JELLYFIN_REVIEW).signedOutCheck ? { signedOutCheck: true } : {}) })
      calls.push('frontend')
      return frontend
    },
    createLauncher(tls, serve) {
      assert.equal(tls.minVersion, 'TLSv1.2')
      calls.push('launcher')
      handler = serve
      return launcher
    }
  })
  let exit = null
  operator.done.then(code => { exit = code })
  t.after(() => { if (exit === null) input.end() })

  // The TV's request as the handler sees it, without a socket.
  async function http(path, { method = 'POST', body = null, signal, from = TV, headers = {} } = {}) {
    const res = new EventEmitter()
    let code = 200, data
    const responseHeaders = {}
    res.setHeader = (key, value) => { responseHeaders[key.toLowerCase()] = value }
    res.writeHead = value => { code = value }
    res.end = value => { data = value }
    const close = () => res.emit('close')
    signal?.addEventListener('abort', close, { once: true })
    try {
      await handler({ method, url: path, socket: { remoteAddress: from, encrypted: true },
        headers: { host, origin, 'content-type': 'application/json', ...headers },
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) }
      }, res)
    } finally {
      signal?.removeEventListener('abort', close)
    }
    return { code, data, headers: responseHeaders }
  }

  const last = () => lines.at(-1)
  return {
    dir, calls, lines, frontend, launcher, operator, input, http, origin,
    get raw() { return raw },
    get exit() { return exit },
    get store() { return store },
    now: () => time,
    elapse(ms) { time += ms },
    advance(ms) { time += ms; tick?.() },
    last,
    started: () => until(() => lines.length > 0),
    send(action, revision = last().revision) {
      const count = lines.length
      input.write(JSON.stringify({ action, revision }) + '\n')
      return until(() => lines.length > count).then(last)
    }
  }
}

// Start, launcher accepted and signed focus on the served page, ready for Match.
async function compare(f, { browser = f, transform } = {}) {
  assert.equal((await f.send('start')).state, 'launchPending')
  assert.equal((await f.send('launchAccepted')).state, 'waiting')
  const page = await vmGrid(browser, transform)
  await until(() => page.comparing && /^Match on Mac: /.test(page.status))
  f.advance(0)
  const comparing = f.last()
  assert.equal(comparing.state, 'comparing')
  assert.equal(page.status, 'Match on Mac: ' + comparing.comparison.match(/..../g).join(' '))
  return page
}

// One heartbeat from the page and the host's reply.
async function beat(page) {
  const count = page.replies.length
  page.advance(500)
  await until(() => page.replies.length > count)
}

// A local Match. Ready waits for the page to answer the active reply's challenge.
async function activate(f) {
  const page = await compare(f)
  assert.equal((await f.send('match')).state, 'matchSaved')
  const count = page.replies.length
  page.advance(500)
  await until(() => page.replies.length >= count + 2)
  assert.equal(page.status, 'Press OK to open Jellyfin.')
  f.advance(0)
  assert.equal(f.last().state, 'active')
  return page
}

// The private values in what the operator wrote. The code to compare is random, so it may hold any digits by chance. It's
// left out only as the whole value of its own field.
const privateIn = raw => {
  const told = raw.replace(/("state":"comparing","comparison":")[0-9a-f]{12}(?="\})/g, '$1')
  return [LOCAL, TV, JELLYFIN, NAME, 'Jellyfin Server', '8753', '8096'].filter(value => told.includes(value))
}

test('the look for private values passes over the random code, and nothing else', () => {
  const line = (code, state = 'comparing') => JSON.stringify({ revision: 4, state, comparison: code }) + '\n'
  assert.deepEqual(privateIn(line('a8753f80961b') + '{"revision":5,"state":"active"}\n'), [])
  assert.deepEqual(privateIn(line('a8753f80961b') + '{"revision":8753,"state":"active"}\n'), ['8753'])
  assert.deepEqual(privateIn(line('8096')), ['8096'])
  assert.deepEqual(privateIn(line('a8753f80961b', 'active')), ['8753', '8096'])
  assert.deepEqual(privateIn(line(LOCAL + ':8753')), [LOCAL, '8753'])
})

// Holds journal writes until released, like a slow disk during the Match clear.
function slowJournal(dir, binding) {
  const store = supervisedJournal(dir, binding)
  let gate = null, waiting = 0
  return {
    get closed() { return store.closed },
    binding,
    get waiting() { return waiting },
    close: () => store.close(),
    load: () => store.load(),
    async save(value) {
      if (gate) {
        waiting++
        await gate.promise
        waiting--
      }
      return store.save(value)
    },
    hold() {
      let release
      gate = { promise: new Promise(resolve => { release = resolve }), release }
    },
    release() {
      const held = gate
      gate = null
      held?.release()
    }
  }
}

// Writes Match without waiting for a line. A held save publishes nothing.
async function slowMatch(f) {
  f.store.hold()
  f.input.write(JSON.stringify({ action: 'match', revision: f.last().revision }) + '\n')
  await until(() => f.store.waiting === 1)
}

test('review: exact keys, literal true flags and the approved version only', () => {
  assert.deepEqual(parseReview(JSON.stringify(review)), review)
  assert(Object.isFrozen(parseReview(JSON.stringify(review))))
  const variants = [undefined, '', 'null', '[]', '{}', 'true', JSON.stringify([review]),
    JSON.stringify({ ...review, extra: true }), JSON.stringify({ ...review, observedVersion: '10.11.6' }),
    JSON.stringify({ ...review, approvedVersion: '10.11.5' }), JSON.stringify({ ...review, approvedVersion: ' 10.11.6' }),
    JSON.stringify({ ...review, approvedVersion: 10.116 }),
    '{"__proto__":{"operatorApproved":true},' + JSON.stringify(review).slice(1),
    '{"trustedLan":false,' + JSON.stringify(review).slice(1),
    '{"trustedL\\u0061n":false,' + JSON.stringify(review).slice(1),
    JSON.stringify(review) + ' '.repeat(1024)]
  for (const key of Object.keys(review).filter(key => typeof review[key] === 'boolean')) {
    const { [key]: _, ...missing } = review
    variants.push(JSON.stringify(missing), JSON.stringify({ ...review, [key]: false }),
      JSON.stringify({ ...review, [key]: 'true' }), JSON.stringify({ ...review, [key]: 1 }))
  }
  for (const text of variants) assert.equal(parseReview(text), null, String(text).slice(0, 80))
})

test('settings: private distinct Jellyfin server, valid review and the six inherited values', async t => {
  const dir = await scratch(t)
  const ok = jellyfinSettings(environment(dir))
  assert.equal(ok.jellyfin, JELLYFIN)
  assert.equal(ok.origin, origin)
  assert.deepEqual(ok.review, review)
  assert.equal(ok.binding, TV_A)
  for (const overrides of [{ JELLYFIN: undefined }, { JELLYFIN: '' }, { JELLYFIN: '192.0.2.30' },
    { JELLYFIN: TV }, { JELLYFIN: JELLYFIN + ':8096' }, { JELLYFIN: 'jellyfin.example.test' },
    { JELLYFIN_REVIEW: undefined }, { JELLYFIN_REVIEW: JSON.stringify({ ...review, trustedLan: false }) },
    { NAME: 'localhost' }, { NAME: 'other.example.test' }, { LOCAL: stranger }, { JELLYFIN: stranger }, { TV: LOCAL }, { CERT: join(dir, 'missing.pem') },
    { TV_BINDING: undefined }, { TV_BINDING: '' }, { TV_BINDING: TV_A.toUpperCase() }, { TV_BINDING: 'synthetic-identity' }]) {
    assert.throws(() => jellyfinSettings(environment(dir, overrides)), Error, JSON.stringify(overrides))
  }
})

// Upstream stand-in for node:http get. Nothing leaves the process.
function upstream({ status = 200, body = '', partial = false } = {}) {
  const seen = []
  function request(options, respond) {
    seen.push(options)
    const outgoing = new EventEmitter()
    options.signal?.addEventListener('abort', () => outgoing.emit('error', Error('aborted')), { once: true })
    if (status !== null) {
      setImmediate(() => {
        const response = new PassThrough()
        response.statusCode = status
        respond(response)
        if (response.destroyed) return
        response.write(body)
        if (partial) response.destroy()
        else response.end()
      })
    }
    return outgoing
  }
  return { request, seen }
}

test('public reads: one bounded GET, no credentials or redirects, null on any doubt', async () => {
  const good = upstream({ body: JSON.stringify({ Version: '10.11.6', ProductName: 'Jellyfin Server' }) })
  assert.equal(await publicVersion({ jellyfin: JELLYFIN, request: good.request }), '10.11.6')
  assert.deepEqual(Object.keys(good.seen[0]).sort(), ['agent', 'headers', 'hostname', 'path', 'port', 'signal'])
  assert.equal(good.seen[0].hostname, JELLYFIN)
  assert.equal(good.seen[0].port, 8096)
  assert.equal(good.seen[0].path, '/System/Info/Public')
  assert.equal(good.seen[0].agent, false)
  assert.deepEqual(good.seen[0].headers, { Accept: 'application/json' })

  const flag = upstream({ body: 'true' })
  assert.equal(await enabledFlag({ jellyfin: JELLYFIN, request: flag.request }), true)
  assert.equal(flag.seen[0].path, '/QuickConnect/Enabled')
  assert.equal(await enabledFlag({ jellyfin: JELLYFIN, request: upstream({ body: '"true"' }).request }), null)

  for (const fixture of [{ status: 302, body: '{"Version":"10.11.6"}' }, { status: 401 }, { status: 500 },
    { body: JSON.stringify({ Version: '10.11.6', padding: 'x'.repeat(4096) }) },
    { body: '{"Version":"10.11.6"', partial: true }, { body: '{"Version":"10.11.6-rc1"}' },
    { body: '{"Version":10.11}' }, { body: '["10.11.6"]' }, { body: 'not json' }]) {
    assert.equal(await publicVersion({ jellyfin: JELLYFIN, request: upstream(fixture).request }), null)
  }
  const hung = upstream({ status: null })
  const controller = new AbortController()
  const pending = publicVersion({ jellyfin: JELLYFIN,
    signal: controller.signal, request: hung.request })
  controller.abort()
  assert.equal(await pending, null)
  assert.equal(await publicVersion({ jellyfin: JELLYFIN, request() { throw Error('synthetic') } }), null)
  for (const text of ['{"Version":"10.11.6"}', '{"Version":"1.2.3"}']) assert.match(parseVersion(text), /^\d/)
  for (const text of ['', 'null', '{"version":"10.11.6"}', '{"Version":"v10.11.6"}']) assert.equal(parseVersion(text), null)
})

test('invalid settings or review fail before any read, journal or listener', async t => {
  for (const env of [{ JELLYFIN_REVIEW: undefined }, { JELLYFIN_REVIEW: JSON.stringify({ ...review, tvLayoutVerified: false }) },
    { JELLYFIN_REVIEW: JSON.stringify({ ...review, approvedVersion: '10.11.7' }) }, { JELLYFIN: undefined },
    { JELLYFIN: '192.0.2.30' }, { NAME: undefined }]) {
    const f = await fixture(t, { env })
    await f.started()
    assert.deepEqual(f.lines, [{ revision: 1, state: 'failed' }])
    // Refused actions repeat the line and reach nothing.
    assert.deepEqual(await f.send('start'), { revision: 1, state: 'failed' })
    assert.deepEqual(await f.send('confirmJellyfin'), { revision: 1, state: 'failed' })
    assert.deepEqual(f.calls, [])
    f.input.end()
    assert.equal(await f.operator.done, 0)
    assert.deepEqual(f.last(), { revision: 2, state: 'ended' })
  }
})

test('the observed server version must equal the approval; unreadable counts as different', async t => {
  for (const fetchVersion of [() => '10.11.5', () => null, () => { throw Error('synthetic') },
    () => Promise.reject(Error('synthetic')), () => ({ Version: '10.11.6' }), () => '10.11.6 ']) {
    const f = await fixture(t, { fetchVersion })
    await f.started()
    assert.deepEqual(f.lines, [{ revision: 1, state: 'failed' }])
    assert.deepEqual(f.calls, [])
    f.input.end()
    assert.equal(await f.operator.done, 0)
  }
})

test('the version read is bounded in time even when the fetcher ignores its signal', async t => {
  const dir = await scratch(t)
  const input = new PassThrough(), output = new PassThrough()
  const lines = []
  output.on('data', chunk => lines.push(...chunk.toString().split('\n').filter(Boolean).map(JSON.parse)))
  const calls = []
  const operator = jellyfinOperator({ env: environment(dir), input, output, limit: 20,
    schedule: () => 1, cancel() {}, fetchVersion: () => new Promise(() => {}),
    openJournal() { calls.push('journal') }, createFrontend() { calls.push('frontend') },
    createLauncher() { calls.push('launcher') } })
  await until(() => lines.length > 0)
  assert.deepEqual(lines, [{ revision: 1, state: 'failed' }])
  assert.deepEqual(calls, [])
  input.end()
  assert.equal(await operator.done, 0)
})

test('EOF, Stop or stray input during startup ends without a journal or listener left open', async t => {
  // During the version read.
  let f = await fixture(t, { fetchVersion: () => new Promise(() => {}) })
  await settle()
  f.input.end()
  assert.equal(await f.operator.done, 0)
  assert.deepEqual(f.lines, [{ revision: 1, state: 'ended' }])
  assert.deepEqual(f.calls, [])

  // Any line other than Stop is a protocol error.
  f = await fixture(t, { fetchVersion: () => new Promise(() => {}) })
  await settle()
  f.input.write('{"action":"start","revision":0}\n')
  assert.equal(await f.operator.done, 1)
  f = await fixture(t, { fetchVersion: () => new Promise(() => {}) })
  await settle()
  f.input.write('{"action":"stop","revision":0}\n')
  assert.equal(await f.operator.done, 0)

  // A Stop split across the change from startup to the live channel.
  f = await fixture(t, { deferListen: true })
  await until(() => f.launcher.bind)
  f.input.write('{"action":"st')
  f.launcher.bind()
  await f.started()
  f.input.write('op","revision":0}\n')
  assert.equal(await f.operator.done, 0)
  assert.equal(f.store.closed, true)
  assert(!f.frontend.listening && !f.launcher.listening)

  // During the Quick Connect check, after the journal and frontend exist.
  f = await fixture(t, { quickConnect: () => new Promise(() => {}) })
  await until(() => f.calls.includes('frontend'))
  await settle()
  f.input.end()
  assert.equal(await f.operator.done, 0)
  assert.equal(f.store.closed, true)
  assert.equal(f.frontend.listening, false)
  assert(!f.calls.includes('launcher'))
  assert.deepEqual(f.lines, [{ revision: 1, state: 'ended' }])

  // During the launcher bind. Wait for its result, then close both listeners and the journal.
  f = await fixture(t, { deferListen: true })
  await until(() => f.calls.some(call => call[0] === 'launcher listen'))
  assert.equal(f.frontend.listening, true)
  f.input.end()
  await settle()
  assert.equal(f.exit, null)
  f.launcher.bind()
  assert.equal(await f.operator.done, 0)
  assert.equal(f.launcher.listening, false)
  assert.equal(f.frontend.listening, false)
  assert.equal(f.store.closed, true)
  assert.deepEqual(f.lines, [{ revision: 1, state: 'ended' }])
})

test('Quick Connect disabled or unknown blocks before the launcher binds', async t => {
  for (const quickConnect of [() => false, () => null, () => 'true', () => { throw Error('synthetic') }]) {
    const f = await fixture(t, { quickConnect })
    await f.started()
    assert.deepEqual(f.lines, [{ revision: 1, state: 'failed' }])
    assert.equal(f.store.closed, true)
    assert.equal(f.frontend.listening, false)
    assert(!f.calls.some(call => call[0] === 'frontend listen'))
    assert(!f.calls.includes('launcher'))
    f.input.end()
    assert.equal(await f.operator.done, 0)
  }
})

test('a busy journal or a launcher bind failure reports failed and closes everything', async t => {
  let f = await fixture(t, { openJournal() { throw Error('Cannot acquire exclusive journal ownership') } })
  await f.started()
  assert.deepEqual(f.lines, [{ revision: 1, state: 'failed' }])
  assert(!f.calls.includes('frontend'))
  f.input.end()
  assert.equal(await f.operator.done, 0)

  f = await fixture(t, { deferListen: true })
  await until(() => f.calls.some(call => call[0] === 'launcher listen'))
  f.launcher.emit('error', Error('synthetic EADDRINUSE'))
  await f.started()
  assert.deepEqual(f.lines, [{ revision: 1, state: 'failed' }])
  assert.equal(f.frontend.listening, false)
  assert.equal(f.store.closed, true)
  f.input.end()
  assert.equal(await f.operator.done, 0)
})

test('journey: Start, Match, one OK hands off to the fixed page, local confirmation, playback outlives the launcher', async t => {
  const f = await fixture(t)
  await f.started()
  assert.deepEqual(f.lines, [{ revision: 1, state: 'idle' }])
  assert.deepEqual(f.calls.filter(call => typeof call === 'string'),
    ['version', 'journal', 'frontend', 'quick connect', 'launcher'])
  assert(f.calls.some(call => call[0] === 'frontend listen' && call[1] === 8753 && call[2] === LOCAL))
  assert(f.calls.some(call => call[0] === 'launcher listen' && call[1] === 8754 && call[2] === LOCAL))
  assert.equal(f.store.closed, false)
  assert(supervisedDirectory(f.dir).endsWith(join('Hafa TV', 'Supervised')))

  const page = await activate(f)
  // Only Jellyfin is enabled. Another favorite explains itself and sends nothing.
  page.press('ArrowRight')
  assert.equal(page.focused, 'YouTube')
  page.press()
  assert.match(page.status, /unavailable/)
  page.press('ArrowLeft')
  assert.equal(page.focused, 'Jellyfin')
  assert.equal(page.choices().length, 0)
  page.press()
  page.press()
  await until(() => page.navigation.length > 0)
  page.press()
  assert.deepEqual(page.navigation, [fixed])
  assert.equal(page.choices().length, 1)
  f.advance(0)
  assert.equal(f.last().state, 'confirmingJellyfin')
  // The page cannot enroll again or replay its choice.
  assert.equal((await f.http('/begin')).code, 404)
  assert.equal((await f.http('/event', { body: page.choices()[0] })).code, 404)

  f.advance(9000)
  assert.equal((await f.send('confirmJellyfin')).state, 'confirmedJellyfin')
  assert.equal(f.frontend.listening, true)
  // Past both launcher limits the Jellyfin page stays served.
  for (let minute = 0; minute < 16; minute++) f.advance(60_000)
  assert.equal(f.last().state, 'confirmedJellyfin')
  assert.equal(f.frontend.listening, true)
  assert.equal(f.launcher.listening, true)

  // Stdout carries only the fixed vocabulary.
  assert.deepEqual(privateIn(f.raw), [], 'stdout leaked a private value')

  f.input.end()
  assert.equal(await f.operator.done, 0)
  assert.equal(f.last().state, 'ended')
  assert.equal(f.frontend.listening, false)
  assert.equal(f.launcher.listening, false)
  assert.equal(f.store.closed, true)
})

test('slow Match save: a page that expires on the TV meanwhile is never reported ready', async t => {
  const f = await fixture(t, { journal: slowJournal })
  await f.started()
  const opened = f.now()
  const page = await compare(f)
  const comparing = f.last()
  await slowMatch(f)
  // Heartbeats during the save still read comparing, so the page keeps its opening deadline.
  while (f.now() < opened + 9500) await beat(page)
  assert.match(page.status, /^Match on Mac: /)
  page.advance(600)
  assert.match(page.status, /expired/)
  assert.deepEqual(f.last(), comparing)
  f.store.release()
  await until(() => f.lines.length > 0 && f.last().revision > comparing.revision)
  // The host still had recent contact. Only the page's answer to active could make it ready.
  assert.deepEqual(f.last(), { revision: comparing.revision + 1, state: 'matchSaved' })
  f.advance(0)
  assert.equal(f.last().state, 'matchSaved')
  page.press()
  await settle()
  assert.equal(page.choices().length, 0)
  f.advance(9000)
  assert.deepEqual(f.last(), { revision: comparing.revision + 2, state: 'pageEnded' })
  assert(!f.lines.some(line => ['active', 'confirmingJellyfin', 'warning'].includes(line.state)))
  // The timely Match left no warning. One deliberate Relaunch opens a fresh launcher.
  assert.equal((await f.send('relaunch')).state, 'launchPending')
  f.input.end()
  assert.equal(await f.operator.done, 0)
})

test('slow Match save: contact lost before the save ends is pageEnded and leaves the journal clear', async t => {
  const f = await fixture(t, { journal: slowJournal })
  await f.started()
  const page = await compare(f)
  const comparing = f.last()
  await slowMatch(f)
  // The TV page stops at its own deadline and the host's nine-second contact limit passes.
  page.advance(10000)
  assert.match(page.status, /expired/)
  f.elapse(9000)
  f.store.release()
  await until(() => f.last().revision > comparing.revision)
  assert.deepEqual(f.last(), { revision: comparing.revision + 1, state: 'pageEnded' })
  f.advance(0)
  assert.equal(f.last().state, 'pageEnded')
  assert.equal((await f.send('confirmJellyfin')).state, 'pageEnded')
  assert.equal((await f.send('stop')).state, 'ended')
  assert.equal(await f.operator.done, 0)
  assert(!f.lines.some(line => ['matchSaved', 'active', 'warning'].includes(line.state)))
  // Nothing unresolved survives for the next process.
  const journal = supervisedJournal(f.dir)
  try { assert.equal((await journal.load())?.unresolved, null) } finally { journal.close() }
})

test('ready needs the answer to active; replays, the first pulse and an early OK cannot stand in', async t => {
  const f = await fixture(t, { journal: slowJournal })
  await f.started()
  let pulses = 0, holdPulse = 0, holdChoice = false, release = null
  const pause = () => new Promise(resolve => { release = resolve })
  // The served page's requests, with chosen ones held in flight.
  const browser = { origin: f.origin, now: f.now, elapse: ms => f.elapse(ms),
    async http(path, options) {
      const event = options.body?.[0]
      if (event === 'pulse' && ++pulses === holdPulse) await pause()
      if (event === 'Jellyfin' && holdChoice) await pause()
      return f.http(path, options)
    } }
  const page = await compare(f, { browser })
  const comparing = f.last()
  await slowMatch(f)
  await beat(page)
  assert.match(page.status, /^Match on Mac: /)
  f.store.release()
  await until(() => f.last().revision > comparing.revision)
  assert.equal(f.last().state, 'matchSaved')

  // The first pulse after the save delivers active. The page's immediate answer is held.
  holdPulse = pulses + 2
  await beat(page)
  await until(() => release)
  assert.equal(page.status, 'Press OK to open Jellyfin.')
  const [first, answer] = page.packets.slice(-2)
  assert.deepEqual([first[0], answer[0]], ['pulse', 'pulse'])
  f.advance(0)
  assert.equal(f.last().state, 'matchSaved')
  // A replayed first pulse is refused and proves nothing.
  assert.equal((await f.http('/event', { body: first })).code, 404)
  f.advance(0)
  assert.equal(f.last().state, 'matchSaved')

  // OK while the answer is in flight waits behind it.
  holdChoice = true
  page.press()
  await settle()
  assert.equal(page.choices().length, 0)
  const answered = release
  release = null
  answered()
  await until(() => release)
  assert.equal(page.choices().length, 1)
  f.advance(0)
  assert.equal(f.last().state, 'active')
  assert.equal((await f.http('/event', { body: answer })).code, 404)
  release()
  await until(() => page.navigation.length > 0)
  assert.deepEqual(page.navigation, [fixed])
  f.advance(0)
  assert.equal(f.last().state, 'confirmingJellyfin')
  assert.deepEqual(f.lines.filter(line => line.revision > comparing.revision).map(line => line.state),
    ['matchSaved', 'active', 'confirmingJellyfin'])
  f.advance(1000)
  assert.equal((await f.send('confirmJellyfin')).state, 'confirmedJellyfin')
  f.input.end()
  assert.equal(await f.operator.done, 0)
})

test('a choice before the page answers active is refused, sends nothing and needs only Relaunch', async t => {
  const f = await fixture(t)
  await f.started()
  // A page that ignores the opt-in enables OK without answering first.
  const page = await compare(f, { transform(kind, reply) {
    if (kind !== 'begin') return reply
    const { activationPulse, ...rest } = reply
    assert.equal(activationPulse, true)
    return rest
  } })
  assert.equal((await f.send('match')).state, 'matchSaved')
  await beat(page)
  assert.equal(page.status, 'Press OK to open Jellyfin.')
  page.press()
  await until(() => /unconfirmed/.test(page.status))
  assert.equal(page.choices().length, 1)
  assert.deepEqual(page.navigation, [])
  f.advance(0)
  assert.equal(f.last().state, 'matchSaved')
  f.advance(9000)
  assert.equal(f.last().state, 'pageEnded')
  assert(!f.lines.some(line => ['active', 'confirmingJellyfin', 'warning'].includes(line.state)))
  assert.equal((await f.send('relaunch')).state, 'launchPending')
  f.input.end()
  assert.equal(await f.operator.done, 0)
})

test('launcher expiry ends page authority only; the Jellyfin listener keeps running until Stop', async t => {
  const f = await fixture(t)
  await f.started()
  const page = await activate(f)
  f.advance(5 * 60_000 + 1)
  assert(['pageEnded', 'ended'].includes(f.last().state))
  assert.equal(f.frontend.listening, true)
  page.press()
  await settle()
  assert.deepEqual(page.navigation, [])
  assert.equal((await f.http('/event', { body: page.choices()[0] ?? ['Jellyfin', null, 'AA=='] })).code, 404)
  assert.equal((await f.send('stop')).state, 'ended')
  assert.equal(await f.operator.done, 0)
  assert.equal(f.frontend.listening, false)
  assert.equal(f.launcher.listening, false)
  assert.equal(f.store.closed, true)
})

test('HTTPS exposes no operator action, Jellyfin asset or other caller', async t => {
  const f = await fixture(t)
  await f.started()
  const page = await activate(f)
  const before = f.last()
  for (const path of ['/start', '/relaunch', '/match', '/confirmJellyfin', '/acknowledge', '/stop', '/launchAccepted']) {
    assert.equal((await f.http(path, { body: { action: 'confirmJellyfin', revision: before.revision } })).code, 404)
  }
  assert.equal((await f.http('/web/index.html', { method: 'GET' })).code, 404)
  assert.equal((await f.http('/', { method: 'GET', from: stranger })).code, 404)
  assert.equal((await f.http('/begin', { from: stranger })).code, 404)
  assert.equal((await f.http('/begin', { headers: { origin: 'http://' + LOCAL + ':8753' } })).code, 404)
  assert.equal((await f.http('/begin', { headers: { host: LOCAL + ':8754' } })).code, 404)
  f.advance(0)
  assert.deepEqual(f.last(), before)
  assert.deepEqual(page.navigation, [])
  f.input.end()
  assert.equal(await f.operator.done, 0)
})

test('a runtime launcher error stops the session, closes both listeners and exits nonzero', async t => {
  const f = await fixture(t)
  await f.started()
  f.launcher.emit('error', Error('synthetic'))
  assert.equal(await f.operator.done, 1)
  assert.equal(f.last().state, 'ended')
  assert.equal(f.frontend.listening, false)
  assert.equal(f.launcher.listening, false)
  assert.equal(f.store.closed, true)
})

test('the CLI refuses missing settings with failed, sends nothing and exits cleanly on EOF', () => {
  const file = fileURLToPath(new URL('./jellyfin-operator.mjs', import.meta.url))
  const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', file],
    { env: {}, input: '', encoding: 'utf8', timeout: 10000 })
  assert.equal(run.status, 0)
  assert.equal(run.stdout, '{"revision":1,"state":"failed"}\n{"revision":2,"state":"ended"}\n')
  assert.equal(run.stderr, '')
})

for (const timeout of [false, true]) {
  test('a ' + (timeout ? 'late confirmation' : 'Stop before confirmation') +
    ' survives rejected preflights until a separate acknowledgment and Start', async t => {
    const f = await fixture(t)
    await f.started()
    const page = await activate(f)
    page.press()
    await until(() => page.navigation.length === 1)
    f.advance(0)
    assert.equal(f.last().state, 'confirmingJellyfin')
    if (timeout) {
      f.elapse(10_001)
      assert.equal((await f.send('confirmJellyfin')).state, 'warning')
    }
    await f.send('stop')
    assert.equal(await f.operator.done, 0)
    for (const blocked of [{ fetchVersion: () => '10.11.7' }, { quickConnect: () => false }]) {
      const bad = await fixture(t, { home: f.dir, ...blocked })
      await bad.started()
      assert.equal(bad.last().state, 'failed')
      bad.input.end()
      await bad.operator.done
    }
    const next = await fixture(t, { home: f.dir })
    await next.started()
    assert.equal(next.last().state, 'warning')
    assert.equal((await next.send('start')).state, 'warning')
    assert.equal((await next.send('acknowledge')).state, 'acknowledged')
    assert(!next.lines.some(line => line.state === 'launchPending'))
    assert.equal((await next.send('start')).state, 'launchPending')
    next.input.end()
    await next.operator.done
  })
}

test('signed-out check requires separate consent, never claims browser or layout approval', async t => {
  const check = { ...review, signedOutCheck: true, browserCompatible: false, tvLayoutVerified: false }
  for (const patch of [{ signedOutCheck: false }, { signedOutCheck: undefined }, { trustedLan: false },
    { browserCompatible: true }, { tvLayoutVerified: true }, { operatorApproved: false }]) {
    assert.equal(parseReview(JSON.stringify({ ...check, ...patch })), null)
  }
  assert.equal(parseReview('{"signedOutCheck":false,' + JSON.stringify(check).slice(1)), null)
  const f = await fixture(t, { env: { JELLYFIN_REVIEW: JSON.stringify(check) } })
  await f.started()
  const page = await activate(f)
  page.press()
  await until(() => page.navigation.length > 0)
  assert.deepEqual(page.navigation, [fixed])
  f.input.end()
  assert.equal(await f.operator.done, 0)
})

test('signed-out view blocks commands and checks only the public version without credentials', async () => {
  const origin = 'http://' + JELLYFIN + ':8096'
  const policy = checkPolicy(JELLYFIN).split('; ')
  assert(policy.includes("default-src 'none'") && policy.includes("form-action 'none'"))
  assert(policy.includes("connect-src 'self' " + origin + '/System/Info/Public ' + origin + '/QuickConnect/Enabled'))
  for (const version of [APPROVED_VERSION, '10.11.7']) {
    const label = { style: {} }, handlers = new Map(), reads = []
    runInNewContext(checkHead(JELLYFIN).slice(8, -9), {
      window: { addEventListener: (type, fn) => handlers.set(type, fn) },
      document: { createElement: () => label, body: { appendChild() {} } },
      fetch: async (url, options) => {
        reads.push([url, { ...options }])
        return { ok: true, json: async () => ({ Version: version }) }
      }
    })
    handlers.get('DOMContentLoaded')()
    await settle()
    assert.deepEqual(reads, [[origin + '/System/Info/Public', {
      credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer'
    }]])
    assert.match(label.textContent, version === APPROVED_VERSION ? /Verify signed-out TV layout/ : /failed/)
    for (const type of ['submit', 'click', 'keydown']) {
      let blocked = 0
      handlers.get(type)({ preventDefault() { blocked++ }, stopImmediatePropagation() { blocked++ } })
      assert.equal(blocked, 2)
    }
  }
})

test('Stage B refuses an unbound or differently bound journal before any listener', async t => {
  const other = await scratch(t)
  for (const binding of [undefined, TV_B]) {
    let opened = null
    const f = await fixture(t, { openJournal: () => opened = supervisedJournal(other, binding) })
    await f.started()
    assert.deepEqual(f.lines, [{ revision: 1, state: 'failed' }])
    assert(opened.closed)
    assert(!f.calls.includes('frontend') && !f.calls.includes('launcher'))
    f.input.end()
    assert.equal(await f.operator.done, 0)
  }
})

test('Stage B: a warning for TV A survives TV B, Stop, EOF and restart, and only TV A clears it', async t => {
  const dir = await scratch(t)
  const saved = async () => JSON.parse(await readFile(join(supervisedDirectory(dir), 'recovery.json'), 'utf8')).unresolved
  const a = await fixture(t, { home: dir })
  await a.started()
  assert.equal((await a.send('start')).state, 'launchPending')
  a.advance(10000)
  await until(() => a.last().state === 'warning')
  assert.deepEqual(a.last(), { revision: a.last().revision, state: 'warning', set: 'this' })
  await a.send('stop')
  assert.equal(await a.operator.done, 0)
  const original = await saved()
  assert.equal(original.tv, TV_A)
  // Neither the address nor the binding reaches the journal record's other fields or the Mac.
  assert(!JSON.stringify(original).includes(TV))
  assert(!a.raw.includes(TV_A))

  for (const end of ['stop', 'EOF']) {
    const b = await fixture(t, { home: dir, env: { TV: '10.0.0.21', TV_BINDING: TV_B } })
    await b.started()
    assert.deepEqual(b.lines, [{ revision: 1, state: 'warning', set: 'other' }])
    for (const action of ['acknowledge', 'start', 'relaunch', 'confirmJellyfin', 'match']) {
      assert.deepEqual(await b.send(action), { revision: 1, state: 'warning', set: 'other' })
    }
    if (end === 'stop') await b.send('stop')
    else b.input.end()
    assert.equal(await b.operator.done, 0)
    assert(!b.raw.includes(TV_A) && !b.raw.includes(TV_B))
    assert.deepEqual(await saved(), original)
  }

  // TV A at a changed address: the binding follows the identity, not the address.
  const back = await fixture(t, { home: dir, env: { TV: '10.0.0.22' } })
  await back.started()
  assert.deepEqual(back.lines, [{ revision: 1, state: 'warning', set: 'this' }])
  assert.equal((await back.send('start')).state, 'warning')
  assert.deepEqual(await back.send('acknowledge'), { revision: 2, state: 'acknowledged' })
  assert.equal(await saved(), null)
  assert.equal((await back.send('start')).state, 'launchPending')
  await back.send('launchNotSent')
  await back.send('stop')
  assert.equal(await back.operator.done, 0)
})

test('Stage B: a legacy record is an unknown TV for every selection until explicitly acknowledged', async t => {
  const dir = await scratch(t)
  const disk = supervisedJournal(dir)
  await disk.save({ v: 1, unresolved: { attempt: 'earlier', kind: 'tile', target: 'Jellyfin', reason: 'deadline' } })
  disk.close()
  for (const binding of [TV_A, TV_B]) {
    const f = await fixture(t, { home: dir, env: { TV_BINDING: binding } })
    await f.started()
    assert.deepEqual(f.lines, [{ revision: 1, state: 'warning', set: 'unknown' }])
    assert.deepEqual(await f.send('start'), { revision: 1, state: 'warning', set: 'unknown' })
    f.input.end()
    assert.equal(await f.operator.done, 0)
  }
  const f = await fixture(t, { home: dir, env: { TV_BINDING: TV_B } })
  await f.started()
  assert.deepEqual(await f.send('acknowledge'), { revision: 2, state: 'acknowledged' })
  f.input.end()
  assert.equal(await f.operator.done, 0)
})

test('the two signed modes share the same original-TV warning gate', async t => {
  const { fixedRehearsal } = await import('./fixed-rehearsal.mjs')
  const home = await scratch(t)
  const first = await fixedRehearsal({ origin, store: supervisedJournal(home, TV_A) })
  try {
    await first.line('start')
    assert.equal(first.snapshot().state, 'launchPending')
    assert(first.grantLaunch())
  } finally { await first.close() }
  const other = await fixture(t, { home, env: { TV_BINDING: TV_B, TV: '10.0.0.21' } })
  await other.started()
  assert.equal(other.last().set, 'other')
  assert.equal((await other.send('acknowledge')).state, 'warning')
  other.input.end()
  await other.operator.done
  const original = await fixture(t, { home })
  await original.started()
  assert.equal(original.last().set, 'this')
  assert.equal((await original.send('acknowledge')).state, 'acknowledged')
  assert.equal((await original.send('start')).state, 'launchPending')
  original.input.end()
  await original.operator.done
  const back = await fixedRehearsal({ origin, store: supervisedJournal(home, TV_B) })
  try {
    assert.deepEqual(back.snapshot(), { state: 'warning', set: 'other' })
    assert.equal(await back.line('acknowledge'), false)
  } finally { await back.close() }
})
