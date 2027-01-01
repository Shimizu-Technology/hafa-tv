import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { runInNewContext } from 'node:vm'
import { webcrypto } from 'node:crypto'
import { ORDER } from './destination.mjs'
import { favoritesOperator } from './favorites-operator.mjs'
import { APPROVED_VERSION } from './jellyfin-operator.mjs'
import { gridHandler } from './proof.mjs'
import { supervisedFavoritesTrial } from './supervised-favorites.mjs'

const LOCAL = '10.0.0.10', TV = '10.0.0.20', JELLYFIN = '10.0.0.30'
const NAME = 'launcher.example.test'
const GAMES_HOST = 'games.example.test'
const GAMES_URL = `https://${GAMES_HOST}:8757/`
const host = NAME + ':8754'
const origin = 'https://' + host
const TV_A = 'a'.repeat(64)
const review = {
  launcherHost: NAME, frontendAddress: LOCAL, serverAddress: JELLYFIN, operatorApproved: true,
  trustedLan: true, storageReviewed: true, provenanceVerified: true, licenseCompatible: true,
  browserCompatible: true, tvLayoutVerified: true, approvedVersion: '10.11.6'
}
const runtime = [{ appId: '17', namespace: 4 }]
const services = {
  YouTube: [{ appId: 'synthetic-1', namespace: 5 }],
  Netflix: [{ appId: 'synthetic-2', namespace: 3 }]
}
const HOME_WAY = 'To come back to the photos, press Home on the remote.'
const settle = () => new Promise(setImmediate)

async function until(predicate, label = 'condition') {
  const end = Date.now() + 30000
  while (!predicate()) {
    assert(Date.now() < end, `timed out waiting for ${label}`)
    await settle()
  }
}

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htv-games-launcher-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'cert.pem'), 'synthetic certificate')
  await writeFile(join(dir, 'key.pem'), 'synthetic key')
  return dir
}

function listener() {
  const server = new EventEmitter()
  server.listening = false
  server.listen = (_port, _addr, done) => { server.listening = true; done() }
  server.close = done => { server.listening = false; done?.() }
  server.closeAllConnections = () => {}
  return server
}

async function fixture(t, { unattended = true, gamesHost = GAMES_HOST, env = {} } = {}) {
  const dir = await scratch(t)
  const lines = [], native = []
  let time = 0, clock = () => time, tick = null, handler = null, exit = null
  const input = new PassThrough(), output = new PassThrough()
  const frontend = listener(), launcher = listener()
  const replyN = message => input.write('N' + JSON.stringify(message) + '\n')
  let pending = ''
  output.on('data', chunk => {
    pending += chunk.toString()
    let end
    while ((end = pending.indexOf('\n')) !== -1) {
      const frame = pending.slice(0, end)
      pending = pending.slice(end + 1)
      const body = JSON.parse(frame.slice(1))
      if (frame[0] === 'O') {
        lines.push(body)
        continue
      }
      assert.equal(frame[0], 'N')
      native.push(body)
      if (body.op === 'current') {
        replyN({ op: 'currentResult', seq: body.seq, generation: body.generation, status: 'app',
          appId: runtime[0].appId, namespace: runtime[0].namespace, ended: false })
      } else if (body.op === 'launch') {
        replyN({ op: 'launchResult', seq: body.seq, generation: body.generation, status: 'accepted', ended: false })
      } else if (body.op === 'stop') {
        replyN({ op: 'stopped', seq: body.seq, generation: body.generation })
      }
    }
  })
  input.write('N' + JSON.stringify({
    op: 'ready', generation: 1, binding: TV_A, firmware: 'synthetic-fw', runtime, services
  }) + '\n')

  const fullEnv = {
    LOCAL, TV, NAME, CERT: join(dir, 'cert.pem'), KEY: join(dir, 'key.pem'), HOME: dir,
    JELLYFIN, JELLYFIN_REVIEW: JSON.stringify(review), TV_BINDING: TV_A,
    ...(gamesHost ? { GAMES_HOST: gamesHost } : {}),
    ...env
  }
  const op = favoritesOperator({
    env: fullEnv, input, output, unattended,
    readTLS: () => ({}),
    now: () => clock(),
    handshakeTimeoutMs: 1000,
    schedule(fn) { tick = fn; return 1 },
    cancel() { tick = null },
    fetchVersion: () => APPROVED_VERSION,
    quickConnectEnabled: () => true,
    createFrontend: () => frontend,
    createLauncher: (_tls, fn) => { handler = fn; return launcher }
  })
  op.done.then(code => { exit = code })
  t.after(async () => {
    if (exit === null) {
      input.write('O{"action":"stop","revision":0}\n')
      await op.done
    }
  })
  await until(() => lines.some(l => typeof l.revision === 'number'), 'initial operator state')

  const sendO = obj => input.write('O' + JSON.stringify(obj) + '\n')
  const sendAction = (action, revision = lines.filter(l => typeof l.revision === 'number').at(-1).revision) =>
    sendO({ action, revision })
  const sendGames = value => sendO({ games: value })
  const lastState = () => lines.filter(l => typeof l.revision === 'number').at(-1)
  const notices = () => lines.filter(l => typeof l.notice === 'string').map(l => l.notice)

  async function http(url, { method = 'POST', body = null, signal, photoKey } = {}) {
    const req = new EventEmitter()
    req.method = method
    req.url = url
    req.socket = { encrypted: true, remoteAddress: TV }
    req.headers = { host }
    if (method === 'POST') {
      req.headers.origin = origin
      req.headers['content-type'] = 'application/json'
      if (photoKey) req.headers['x-hafa-photos'] = photoKey
    }
    const payload = method === 'POST' ? Buffer.from(JSON.stringify(body)) : null
    req[Symbol.asyncIterator] = async function* () { if (payload) yield payload }
    const headers = {}
    const res = new EventEmitter()
    res.statusCode = 200
    res.writable = true
    res.writableEnded = false
    res.destroyed = false
    res.socket = { destroyed: false, writable: true, writableEnded: false }
    res.setHeader = (k, v) => { headers[k.toLowerCase()] = v }
    res.writeHead = (code, h = {}) => {
      res.statusCode = code
      for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v
    }
    let data = ''
    let doneResolve
    const done = new Promise(resolve => { doneResolve = resolve })
    res.end = (chunk = '') => {
      data += chunk.toString()
      res.writableEnded = true
      doneResolve({ code: res.statusCode, headers, data })
    }
    if (signal) {
      const onAbort = () => {
        res.destroyed = true
        res.writable = false
        res.emit('close')
        doneResolve({ code: 0, headers, data: '', aborted: true })
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    await Promise.all([handler(req, res), done])
    return done
  }

  return {
    origin, lines, native, notices, lastState, sendO, sendAction, sendGames, http,
    now: () => time,
    // `ms` pass right after the operator next looks at its clock.
    stallAfterNextReading(ms) {
      clock = () => {
        const seen = time
        time += ms
        clock = () => time
        return seen
      }
    },
    elapse(ms) { time += ms; tick?.() },
    get exit() { return exit },
    op,
    async activate(pageOrOptions) {
      sendAction('start')
      await until(() => lastState().state === 'launchPending', 'launchPending')
      sendAction('launchAccepted')
      await until(() => lastState().state === 'waiting', 'waiting')
      const view = pageOrOptions && typeof pageOrOptions.advance === 'function'
        ? pageOrOptions
        : await vmGamesGrid(this, pageOrOptions)
      await until(() => lastState().state === 'comparing', 'comparing')
      sendAction('match')
      await until(() => lastState().state === 'matchSaved', 'matchSaved')
      view.advance(100)
      await until(() => lastState().state === 'active', 'active')
      return view
    }
  }
}

async function vmGamesGrid(f, { transform = (_, reply) => reply } = {}) {
  const page = await f.http('/', { method: 'GET' })
  assert.equal(page.code, 200)
  const html = page.data.replace(/<!--[\s\S]*?-->/g, '')
  const main = html.match(/<main id="proof-trial"([^>]*)>([\s\S]*?)<\/main>/)
  assert(main)
  const [, attributes, content] = main
  const nav = content.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)
  assert(nav)
  const labels = [...nav[1].matchAll(/<button\b[^>]*>([^<]*)<span class="art"[^>]*>.*?<\/span><\/button>/g)].map(m => m[1])
  assert.deepEqual(labels, ORDER)

  const hasGamesBtn = /<button id="games"/.test(content)
  const elements = {
    'proof-trial': {
      getAttribute: name => attributes.match(new RegExp('(?:^|\\s)' + name + '="([^"]*)"'))?.[1] ?? null
    }
  }
  for (const [tag, id] of [['p', 'status'], ['span', 'check'], ['time', 'clock'], ['strong', 'focused']]) {
    const matches = [...content.matchAll(new RegExp(`<${tag} id="${id}"[^>]*>([^<]*)</${tag}>`, 'g'))]
    assert.equal(matches.length, 1)
    elements[id] = { textContent: matches[0][1] }
  }

  const handlers = {}, timers = new Map(), navigation = [], packets = [], replies = []
  let nextTimer = 0
  const listen = (name, fn, capture) => {
    const list = handlers[name] ??= []
    capture ? list.unshift(fn) : list.push(fn)
  }
  const document = {
    hidden: false,
    addEventListener: listen,
    getElementById: name => elements[name] ?? null,
    querySelectorAll: selector => selector === 'nav button' ? buttons : []
  }
  function makeButton(textContent) {
    return {
      textContent,
      attrs: {},
      querySelector(selector) {
        assert.equal(selector, '.art')
        return { appendChild: image => { this.icon = image } }
      },
      setAttribute(name, value) { this.attrs[name] = value },
      getAttribute(name) { return this.attrs[name] ?? null },
      addEventListener(name, fn) { this[name + 'Listener'] = fn },
      focus() {
        document.activeElement = this
        this.onfocus?.()
        this.focusListener?.()
      }
    }
  }
  const buttons = labels.map(makeButton)
  const gamesBtn = hasGamesBtn ? makeButton('Games') : null
  if (gamesBtn) {
    gamesBtn.attrs['aria-disabled'] = 'true'
    gamesBtn.attrs['data-unavailable'] = 'true'
    elements.games = gamesBtn
  }

  function emit(name, data = {}) {
    let stopped = false
    const event = {
      ...data, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true },
      stopImmediatePropagation() { stopped = true }
    }
    for (const fn of handlers[name] ?? []) {
      fn(event)
      if (stopped) break
    }
    return event.defaultPrevented
  }

  let fetchDelay = null
  const connection = new AbortController()
  const context = {
    Image: class { removeAttribute() {} },
    document,
    window: { isSecureContext: true, crypto: webcrypto, addEventListener: listen },
    location: { origin: f.origin, replace: url => navigation.push(url) },
    AbortController, URL, btoa, TextEncoder,
    performance: { now: f.now },
    setTimeout(fn, ms) { timers.set(++nextTimer, { fn, at: f.now() + ms, ms }); return nextTimer },
    clearTimeout(id) { timers.delete(id) },
    setInterval() {},
    async fetch(path, options) {
      const body = JSON.parse(options.body)
      if (body) packets.push(body)
      if (fetchDelay) {
        const wait = fetchDelay
        fetchDelay = null
        await wait
      }
      const reply = await f.http(path, {
        method: options.method, body,
        signal: AbortSignal.any([connection.signal, ...(options.signal ? [options.signal] : [])]),
        photoKey: options.headers['X-Hafa-Photos']
      })
      replies.push(reply)
      if (options.signal?.aborted) throw Error('Synthetic page close')
      return {
        ok: reply.code === 200,
        headers: { get: name => reply.headers[name.toLowerCase()] ?? null },
        json: () => transform(body?.[0] ?? 'begin', JSON.parse(reply.data))
      }
    }
  }
  const scripts = [...html.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(m => m[1])
  for (const script of scripts) {
    const asset = await f.http('/' + script, { method: 'GET' })
    assert.equal(asset.code, 200)
    runInNewContext(asset.data, context)
  }
  return {
    html, navigation, packets, replies, buttons, gamesBtn, elements, timers,
    get focused() { return document.activeElement?.textContent },
    get status() { return elements.status.textContent },
    get label() { return elements.focused.textContent },
    setFetchDelay(promise) { fetchDelay = promise },
    // The browser cuts a page's open requests when the page goes away.
    close() { emit('pagehide'); connection.abort() },
    press(key = 'Enter') {
      const data = typeof key === 'number' ? { keyCode: key } : { key }
      const prevented = emit('keydown', data)
      emit('keyup', data)
      return prevented
    },
    advance(ms) {
      f.elapse(ms)
      for (const [id, timer] of [...timers]) {
        if (timer.at <= f.now() && timers.delete(id)) timer.fn()
      }
    }
  }
}

async function servedPage(options = {}) {
  const serve = gridHandler(host, TV, { begin: () => null, submit: () => null }, () => {}, {
    jellyfinLocal: LOCAL, combinedTrial: true, ...options
  })
  let body = ''
  await serve({ method: 'GET', url: '/', headers: { host }, socket: { encrypted: true, remoteAddress: TV } },
    { setHeader() {}, writeHead() {}, end(chunk = '') { body += chunk } })
  return body
}

// The recording is the page as it was served before games existed. If the home screen is
// changed on purpose, make the same change in games-off-page.fixture.html.
test('with games off the page is the recorded one, apart from style rules for a button that is not there', async () => {
  const recorded = readFileSync(new URL('./games-off-page.fixture.html', import.meta.url), 'utf8')
  const unusedRule = /^ *(@media[^{]*\{)?(\.(ended|resting|reconnecting|opening) )?#games[^\n]*\n/gm
  assert.doesNotMatch(recorded, /games/i)
  assert.equal((await servedPage()).replace(unusedRule, ''), recorded)
  assert.notEqual((await servedPage({ gamesHost: GAMES_HOST })).replace(unusedRule, ''), recorded)
})

test('without GAMES_HOST there is no Games button or games field, and a games line ends the session', async t => {
  const f = await fixture(t, { unattended: true, gamesHost: null })
  const view = await f.activate()
  assert.equal(view.gamesBtn, null)
  assert.doesNotMatch(view.html, /id="games"|data-games-host/)

  // Heartbeat reply has no games key.
  const prevReplies = view.replies.length
  view.advance(2000)
  await until(() => view.replies.length > prevReplies, 'heartbeat reply')
  const hb = JSON.parse(view.replies.at(-1).data)
  assert.equal(hb.state, 'active')
  assert.equal('games' in hb, false)

  // Up arrow on home screen stays on tile (no Games button).
  view.press('ArrowRight')
  assert.equal(view.focused, 'YouTube')
  view.press('ArrowUp')
  assert.equal(view.focused, 'YouTube')

  // Pipe rejects {"games":"ready"} when games are not configured (fails closed).
  f.sendGames('ready')
  await until(() => f.exit !== null, 'exit on unexpected games line')
  assert.equal(f.exit, 1)
})

test('the supervised Mac app never offers games, and a games host equal to the launcher fails', async t => {
  const f = await fixture(t, { unattended: false, gamesHost: GAMES_HOST })
  const page = await f.http('/', { method: 'GET' })
  assert.equal(page.code, 200)
  assert.doesNotMatch(page.data, /id="games"|data-games-host/)

  let closed = false
  await assert.rejects(() => supervisedFavoritesTrial({
    origin,
    store: { binding: TV_A, close() { closed = true } },
    mac: {},
    frontend: {},
    unattended: false,
    games: { destination: GAMES_URL }
  }), /unattended/)
  assert.equal(closed, true)

  // Invalid or colliding GAMES_HOST fails closed in unattended mode.
  const bad = await fixture(t, { unattended: true, gamesHost: NAME })
  await until(() => bad.lastState().state === 'failed', 'failed on colliding gamesHost')
})

test('Games button: arrows, the texts for down, opening and failed, and a beat every 500 ms while opening', async t => {
  const f = await fixture(t, { unattended: true, gamesHost: GAMES_HOST })
  const view = await f.activate()
  assert.ok(view.gamesBtn, 'Games button present')
  assert.equal(view.gamesBtn.attrs['data-unavailable'], 'true')

  // Up from any of the tiles moves to Games; Left/Right on Games do nothing; Down returns to that exact tile.
  for (let i = 0; i < ORDER.length; i++) {
    assert.equal(view.focused, ORDER[i])
    view.press('ArrowUp')
    assert.equal(view.focused, 'Games')
    view.press('ArrowLeft')
    assert.equal(view.focused, 'Games')
    view.press('ArrowRight')
    assert.equal(view.focused, 'Games')
    view.press('ArrowDown')
    assert.equal(view.focused, ORDER[i])
    view.press('ArrowRight')
  }

  // On down: button is dimmed and OK shows exact text without signing Games.
  view.press('ArrowUp')
  assert.equal(view.focused, 'Games')
  const packetsBeforeDownOK = view.packets.length
  view.press('Enter')
  assert.equal(view.status, 'Games are starting. This turns green when you can play.')
  assert.equal(view.packets.length, packetsBeforeDownOK)
  assert.deepEqual(f.notices(), [])

  // Daemon sends ready -> next heartbeat reports games: "ready" and enables button.
  f.sendGames('ready')
  const countBeforeReady = view.replies.length
  view.advance(2000)
  await until(() => view.replies.length > countBeforeReady, 'ready heartbeat')
  assert.equal(JSON.parse(view.replies.at(-1).data).games, 'ready')
  assert.equal(view.gamesBtn.attrs['data-unavailable'], 'false')

  // OK on ready sends signed Games (without ending session), shows exact "Opening games…",
  // ignores other keys, and beats every 500 ms.
  view.press('Enter')
  assert.equal(view.status, 'Opening Games… ' + HOME_WAY)
  await until(() => f.notices().includes('gameAsked'), 'gameAsked notice')
  assert.equal(f.lastState().state, 'active')
  // Keys are ignored while opening.
  view.press('ArrowDown')
  assert.equal(view.focused, 'Games')
  // Beats at 500 ms cadence while opening.
  assert.ok([...view.timers.values()].some(tm => tm.ms === 500), '500ms opening heartbeat armed')

  // Daemon sends ready to end opening without offer -> exact failure text, session still active.
  f.sendGames('ready')
  const repliesBeforeEnd = view.replies.length
  view.advance(500)
  await until(() => view.replies.length > repliesBeforeEnd, 'opening ended heartbeat')
  assert.equal(view.status, 'Games didn’t open. Press OK to try again.')
  assert.equal(f.lastState().state, 'active')

  // Also check 10 s local fallback when daemon sends no ready/down/offer
  // while the page beats every 500 ms.
  view.press('Enter')
  assert.equal(view.status, 'Opening Games… ' + HOME_WAY)
  await until(() => f.notices().filter(n => n === 'gameAsked').length === 2, 'second gameAsked')
  for (let i = 0; i < 20; i++) {
    const before = view.replies.length
    view.advance(500)
    await until(() => view.replies.length > before, `opening beat ${i}`)
  }
  assert.equal(view.status, 'Games didn’t open. Press OK to try again.')
  assert.equal(f.lastState().state, 'active')
})

test('a heartbeat, an arrow or a tile takes the offer and moves the page without a native current request', async t => {
  for (const trigger of ['pulse', 'move', 'tile']) {
    const f = await fixture(t, { unattended: true, gamesHost: GAMES_HOST })
    const view = await f.activate()
    f.sendGames('ready')
    const before = view.replies.length
    view.advance(2000)
    await until(() => view.replies.length > before, 'ready beat')

    f.sendGames('offer')
    if (trigger === 'pulse') {
      view.advance(2000)
    } else if (trigger === 'move') {
      view.press('ArrowRight')
      view.advance(2000)
    } else if (trigger === 'tile') {
      // YouTube tile during offer takes the offer instead of calling mac.current!
      view.press('ArrowRight')
      assert.equal(view.focused, 'YouTube')
      view.press('Enter')
    }

    await until(() => f.notices().includes('gameReading'), `${trigger}: gameReading notice`)
    // Zero native bridge `current` requests!
    assert.equal(f.native.filter(n => n.op === 'current').length, 0, `${trigger}: no native current request`)

    f.sendGames('readingOk')
    await until(() => view.navigation.length === 1, `${trigger}: location.replace called`)
    assert.equal(view.navigation[0], GAMES_URL)
    assert.equal(f.notices().includes('gameNotTaken'), false)
    assert.equal(f.lastState().state, 'pageEnded')
  }
})

// Takes a live page to the point where the daemon is reading the TV.
async function askedForReading(t, page) {
  const f = await fixture(t)
  const view = await f.activate(page)
  f.sendGames('ready')
  f.sendGames('offer')
  view.advance(2000)
  await until(() => f.notices().includes('gameReading'), 'gameReading')
  return { f, view }
}
const count = (f, notice) => f.notices().filter(n => n === notice).length

async function stays(f, view) {
  await until(() => count(f, 'gameNotTaken') === 1, 'gameNotTaken')
  assert.deepEqual(view.navigation, [])
  assert.equal(f.lastState().state, 'active')
}

test('readingNo keeps the launcher on', async t => {
  const { f, view } = await askedForReading(t)
  f.sendGames('readingNo')
  await stays(f, view)
})

test('readingOk moves the page only within 3 s of asking', async t => {
  for (const [ms, moves] of [[2999, true], [3000, false]]) {
    const { f, view } = await askedForReading(t)
    f.elapse(ms)
    f.sendGames('readingOk')
    if (!moves) { await stays(f, view); continue }
    await until(() => view.navigation.length === 1, 'the move')
    assert.equal(count(f, 'gameNotTaken'), 0)
  }
})

test('the page moves only within 1 s of the operator getting readingOk', async t => {
  for (const [ms, moves] of [[999, true], [1000, false]]) {
    const { f, view } = await askedForReading(t)
    f.stallAfterNextReading(ms)
    f.sendGames('readingOk')
    if (!moves) { await stays(f, view); continue }
    await until(() => view.navigation.length === 1, 'the move')
    assert.equal(count(f, 'gameNotTaken'), 0)
  }
})

test('ready before the next beat takes the offer back', async t => {
  const f = await fixture(t)
  const view = await f.activate()
  f.sendGames('ready')
  f.sendGames('offer')
  f.sendGames('ready')
  const before = view.replies.length
  view.advance(2000)
  await until(() => view.replies.length > before, 'the next beat')
  assert.deepEqual(f.notices(), [])
  assert.deepEqual(view.navigation, [])
  assert.equal(f.lastState().state, 'active')
})

test('down during the reading keeps the launcher on, and a late readingOk changes nothing', async t => {
  const { f, view } = await askedForReading(t)
  f.sendGames('down')
  await stays(f, view)
  f.sendGames('readingOk')
  for (let i = 0; i < 20; i++) await settle()
  await stays(f, view)
})

test('a page that closes during the reading gives the offer up at once and is never moved', async t => {
  const { f, view } = await askedForReading(t)
  view.close()
  // Before any answer from the daemon, and well before the 3 s limit.
  for (let i = 0; i < 100 && !count(f, 'gameNotTaken'); i++) await settle()
  assert.equal(count(f, 'gameNotTaken'), 1)
  f.sendGames('readingOk')
  for (let i = 0; i < 20; i++) await settle()
  assert.equal(count(f, 'gameNotTaken'), 1)
  assert.equal(view.replies.filter(reply => reply.data.includes('gameHandoff')).length, 0)
  assert.deepEqual(view.navigation, [])
})

// OK on YouTube takes an open offer, and the daemon is reading the TV for it.
async function tileTakesTheOffer(t) {
  const f = await fixture(t)
  const view = await f.activate()
  f.sendGames('ready')
  const before = view.replies.length
  view.advance(2000)
  await until(() => view.replies.length > before, 'ready beat')
  f.sendGames('offer')
  view.press('ArrowRight')
  view.press('Enter')
  await until(() => count(f, 'gameReading') === 1, 'gameReading')
  return { f, view }
}

test('a tile that took an offer opens its own app when the game does not come', async t => {
  for (const end of ['readingNo', 'ready', 'too late']) {
    const { f, view } = await tileTakesTheOffer(t)
    assert.equal(f.native.filter(n => n.op === 'current').length, 0)
    if (end === 'too late') {
      f.elapse(3000)
      f.sendGames('readingOk')
    } else {
      f.sendGames(end)
    }
    await until(() => f.native.some(n => n.op === 'current'), `${end}: the tile's own check of the TV`)
    assert.equal(count(f, 'gameNotTaken'), 1, end)
    await until(() => view.status === 'Opening YouTube… ' + HOME_WAY, `${end}: YouTube opens`)
    assert.deepEqual(view.navigation, [])
  }
})

test('a tile whose page closes while its offer is being decided opens nothing', async t => {
  const { f, view } = await tileTakesTheOffer(t)
  view.close()
  await until(() => count(f, 'gameNotTaken') === 1, 'gameNotTaken')
  for (let i = 0; i < 50; i++) await settle()
  assert.equal(f.native.filter(n => n.op === 'current').length, 0)
  assert.deepEqual(view.navigation, [])
})

test('the page refuses a move to any address but the one it was served with', async t => {
  const { f, view } = await askedForReading(t, {
    transform: (_, reply) => reply.state === 'gameHandoff'
      ? { state: 'gameHandoff', destination: 'https://other.example.test:8757/' } : reply
  })
  f.sendGames('readingOk')
  await until(() => view.label === 'Reconnecting…', 'the page to stop')
  assert.deepEqual(view.navigation, [])
})

function findBrowser() {
  const direct = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
  ].filter(Boolean)
  for (const p of direct) if (existsSync(p)) return p
  for (const cache of [join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')]) {
    if (!existsSync(cache)) continue
    for (const dir of readdirSync(cache).sort().reverse()) {
      for (const rel of [
        ['chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
        ['chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
        ['chrome-linux', 'chrome'],
        ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
        ['chrome-headless-shell-linux64', 'chrome-headless-shell']
      ]) {
        const p = join(cache, dir, ...rel)
        if (existsSync(p)) return p
      }
    }
  }
  return null
}

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

test('1920x1080 layout: Games button sits in #63 reserved space and moves nothing on today home screen', async t => {
  const browser = findBrowser()
  assert.ok(browser, 'Chromium executable must be available for 1920x1080 layout test')

  const htmlWithoutGames = await servedPage()
  const htmlWithGames = await servedPage({ gamesHost: GAMES_HOST })
  const homeJs = readFileSync(new URL('./home.cjs', import.meta.url), 'utf8')

  const server = createServer((req, res) => {
    if (req.url === '/without') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(htmlWithoutGames.replace('<script src="proof.cjs" defer></script>', ''))
    } else if (req.url === '/with') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(htmlWithGames.replace('<script src="proof.cjs" defer></script>', ''))
    } else if (req.url === '/home.cjs') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      res.end(homeJs)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const profile = mkdtempSync(join(tmpdir(), 'hafa-games-layout-'))
  const headlessArgs = browser.includes('chrome-headless-shell') ? [] : ['--headless=new']
  const proc = spawn(browser, [
    ...(process.env.HAFA_SOUND === 'on' ? [] : ['--mute-audio']),
    ...headlessArgs, '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  let ws = null
  t.after(async () => {
    try { ws?.close() } catch {}
    if (proc.exitCode === null) {
      const exited = new Promise(resolve => proc.once('exit', resolve))
      proc.kill('SIGTERM')
      const killed = setTimeout(() => { if (proc.exitCode === null) proc.kill('SIGKILL') }, 1000)
      await exited
      clearTimeout(killed)
    }
    server.close()
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch {}
  })

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(() => reject(new Error('Chromium startup timed out: ' + stderr)), 60000)
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString()
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) { clearTimeout(timer); resolve(m[1]) }
    })
    proc.once('exit', code => { clearTimeout(timer); reject(new Error(`Chromium exited ${code}: ${stderr}`)) })
  })
  const targets = await (await fetch(wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*/, '/json/list'))).json()
  const target = targets.find(entry => entry.type === 'page')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })

  let nextId = 0
  const pending = new Map()
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    }
  }
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evalPage = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'Page evaluation failed')
    return r.result.value
  }
  const navigate = async url => {
    const loaded = new Promise(resolve => {
      const prev = ws.onmessage
      ws.onmessage = ev => {
        prev(ev)
        const m = JSON.parse(ev.data)
        if (m.method === 'Page.loadEventFired') { ws.onmessage = prev; resolve() }
      }
    })
    await cdp('Page.navigate', { url })
    await loaded
  }

  await cdp('Page.enable')
  await cdp('Runtime.enable')
  // Without it a headless page has no focus, and :focus styles never apply.
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })

  // The page gives its first tile the focus when it loads, and that tile takes a moment to grow. Measured during
  // that, it's somewhere on the way. So wait until it has its full size and nothing is moving any more.
  const settled = async () => {
    for (const end = Date.now() + 30000; ;) {
      const { size, moving } = await evalPage(`({ moving: document.getAnimations().length,
        size: new DOMMatrix(getComputedStyle(document.querySelector('nav button')).transform).a })`)
      if (size === 1.16 && !moving) return
      assert.ok(Date.now() < end, `the first tile never came to rest: size ${size}, ${moving} moving`)
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }
  const measure = () => evalPage(`(() => {
    document.getElementById('clock').textContent = '10:30 AM';
    document.getElementById('date').textContent = 'Wednesday, December 24';
    document.getElementById('greeting').textContent = 'Buenas dias';
    document.getElementById('check').textContent = 'Favorites · Choose an app';
    document.getElementById('focused').textContent = 'Jellyfin';
    document.getElementById('status').textContent = 'OK to open';
    document.getElementById('message').textContent = 'W'.repeat(120);
    const rect = node => {
      const r = node.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const games = document.getElementById('games');
    const gamesRect = games ? rect(games) : null;
    const gamesFont = games ? parseFloat(getComputedStyle(games).fontSize) : null;
    let gamesFocused = null;
    if (games) {
      // Measured at its final size, not at the start of the way there.
      games.style.transition = 'none';
      games.focus();
      gamesFocused = rect(games);
      document.querySelectorAll('nav button')[0].focus();
    }
    return {
      header: rect(document.querySelector('header')),
      message: rect(document.getElementById('message')),
      clock: rect(document.querySelector('.clock')),
      nav: rect(document.querySelector('nav')),
      tiles: [...document.querySelectorAll('nav button')].map(rect),
      caption: rect(document.querySelector('.caption')),
      games: gamesRect,
      gamesFocused,
      gamesFont
    };
  })()`)

  await navigate(`http://127.0.0.1:${port}/without`)
  await settled()
  const without = await measure()
  assert.equal(without.games, null)

  await navigate(`http://127.0.0.1:${port}/with`)
  await settled()
  const withGames = await measure()
  assert.ok(withGames.games && withGames.games.width > 0 && withGames.games.height > 0)
  assert.ok(withGames.gamesFont >= 24, `Games font size ${withGames.gamesFont}px should be >= 24px`)

  // Nothing on today's home screen moves by even 0.5 px.
  for (const key of ['header', 'message', 'clock', 'nav', 'caption']) {
    for (const side of ['left', 'top', 'right', 'bottom']) {
      assert.ok(Math.abs(without[key][side] - withGames[key][side]) < 0.5,
        `${key}.${side} moved: ${without[key][side]} vs ${withGames[key][side]}`)
    }
  }
  assert.equal(without.tiles.length, withGames.tiles.length)
  for (let i = 0; i < without.tiles.length; i++) {
    for (const side of ['left', 'top', 'right', 'bottom']) {
      assert.ok(Math.abs(without.tiles[i][side] - withGames.tiles[i][side]) < 0.5,
        `tile[${i}].${side} moved`)
    }
  }

  // Games button sits strictly inside the #63 reserved rectangle and overlaps nothing (normal or focused).
  const reserved = {
    left: Math.max(withGames.clock.right, 1920 * 0.65),
    right: 1920 * 0.95,
    top: withGames.clock.top,
    bottom: withGames.nav.top
  }
  assert.ok(withGames.games.left >= reserved.left - 1, `games left ${withGames.games.left} >= ${reserved.left}`)
  assert.ok(withGames.games.right <= reserved.right + 1, `games right ${withGames.games.right} <= ${reserved.right}`)
  assert.ok(withGames.games.top >= reserved.top - 1, `games top ${withGames.games.top} >= ${reserved.top}`)
  assert.ok(withGames.games.bottom <= reserved.bottom + 1, `games bottom ${withGames.games.bottom} <= ${reserved.bottom}`)

  assert.ok(withGames.gamesFocused.width > withGames.games.width * 1.05, 'the focused button is measured grown')
  // It fades and comes back with the tiles, and an ended page has none.
  const { states, moving } = await evalPage(`(() => {
    const games = document.getElementById('games'), main = document.querySelector('main');
    const seen = () => Number(getComputedStyle(games).opacity);
    games.setAttribute('data-unavailable', 'false');
    const endless = () => document.getAnimations().filter(a => a.effect.getTiming().iterations === Infinity).length;
    const states = { awake: seen() };
    main.className = 'resting'; states.resting = seen();
    document.body.className = 'reconnecting'; states.reconnecting = seen();
    main.className = document.body.className = '';
    window.hafaBackdrop.theme('christmas');
    const moving = { before: endless() };
    document.body.className = 'ended';
    moving.after = endless();
    states.ended = games.getClientRects().length;
    return { states, moving };
  })()`)
  assert.equal(states.resting, 0)
  assert.ok(states.reconnecting > 0 && states.reconnecting < states.awake)
  assert.equal(states.ended, 0)
  // The snow and the lights stop with the page, so they cost the game nothing while it loads.
  assert.ok(moving.before > 10)
  assert.equal(moving.after, 0)
  for (const box of [withGames.games, withGames.gamesFocused]) {
    assert.ok(box.left >= 0 && box.top >= 0 && box.right <= 1920 && box.bottom <= 1080)
    assert.equal(rectsOverlap(box, withGames.header), false)
    assert.equal(rectsOverlap(box, withGames.message), false)
    assert.equal(rectsOverlap(box, withGames.clock), false)
    assert.equal(rectsOverlap(box, withGames.nav), false)
    assert.equal(rectsOverlap(box, withGames.caption), false)
  }
})
