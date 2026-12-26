// The whole way without a browser: the game server's private socket, the relay, the messenger and a guest's own talk.js.

import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer as createWeb } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { openHouse } from '../../test-far.mjs'
import { startMessenger } from '../../try/messenger.mjs'
import { startFarLink } from '../link.mjs'
import { createTalk } from '../page/talk.js'
import { EVENING_MS } from '../rules.mjs'
import { printOf } from './messenger.mjs'
import { MAX_THERE, addressOf, createRelay, startRelay } from './relay.mjs'

const KEY = 'c'.repeat(32)
const HOUSE_KEY = 'k'.repeat(43)
const KNOCK = { knock: { name: 'Isaura', place: 'Mangotown', zone: null, avatar: null } }

async function until(done, what) {
  for (let tries = 0; tries < 1_000; tries++) {
    if (done()) return
    await delay(10)
  }
  throw new Error(`waited too long for ${what}`)
}

async function evening(t, { houseKey = HOUSE_KEY } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'hafa-relay-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const dir = join(top, 'far')
  mkdirSync(dir)
  chmodSync(dir, 0o750)
  const house = await openHouse({ evening: false })
  const link = await startFarLink({ dir, hub: house.hub })
  t.after(() => link.close())
  const post = await startMessenger({ houseKey: HOUSE_KEY })
  t.after(() => post.close())
  const reports = []
  const relay = startRelay({ socketPath: link.socketPath, messenger: post.origin, houseKey, houseAgainMs: 50, report: event => reports.push(event) })
  t.after(() => relay.close())
  const state = () => link.evening.state()
  await until(() => reports.includes('houseJoined'), 'the relay at the socket')
  function page(address = state().link) {
    const kept = new Map()
    const page = { got: [], how: null, kept }
    page.talk = createTalk({
      link: new URL(address).hash.slice(1), hear: m => page.got.push(m), line: how => { page.how = how },
      storage: { getItem: name => kept.get(name) ?? null, setItem: (name, value) => kept.set(name, value), removeItem: name => kept.delete(name) },
      open: () => new WebSocket(`${post.origin.replace('http', 'ws')}/line`, { headers: { Origin: post.origin } }),
    })
    page.has = what => page.got.some(m => Object.hasOwn(m, what))
    t.after(() => page.talk.end())
    return page
  }
  async function guest() {
    const one = page()
    await until(() => one.has('ready'), 'the door')
    assert.ok(one.talk.say(KNOCK))
    await until(() => state().knocks.length === 1, 'a knock')
    link.evening.letIn(state().knocks[0].id)
    await until(() => one.has('me'), 'a seat')
    return one
  }
  return { house, link, post, relay, reports, state, page, guest }
}

test('nothing is called until somebody opens the evening, and closing it hangs up', async t => {
  const { link, post, relay, state, guest, page } = await evening(t)
  await delay(200)
  assert.deepEqual([relay.state().isOpen, post.messenger.counts().hasHouse, state().link], [false, false, null])
  assert.ok(link.evening.open().ok)
  await until(() => state().link, 'the link')
  assert.match(state().link, new RegExp(`^${post.origin}/#[0-9a-f]{32}$`))

  const isa = await guest()
  assert.deepEqual(await isa.talk.ask({ type: 'set-name', name: 'Isa' }), { ok: true })
  assert.equal(state().guests[0].name, 'Isa')

  const old = state().link
  link.evening.close()
  await until(() => isa.got.at(-1).out, 'goodbye')
  assert.equal(isa.got.at(-1).out, 'over')
  await until(() => !post.messenger.counts().hasHouse, 'hanging up')
  assert.equal(state().link, null)
  link.evening.open()
  await until(() => state().link, 'another link')
  assert.notEqual(state().link, old)
  const late = page(old)
  await until(() => late.has('out'), 'an old link')
  assert.ok(!late.has('ready'))
})

test('the line breaks: the guest is away and comes back to the same seat, without a knock', async t => {
  const { link, post, state, guest, reports } = await evening(t)
  link.evening.open()
  await until(() => state().link, 'the link')
  const isa = await guest()
  const [before] = state().guests
  // Only the house's line, then only the page's.
  const house = createRelay({ messenger: post.origin, houseKey: HOUSE_KEY, tell() {} })
  house.hear({ open: { ms: 1_000 } })
  await until(() => reports.includes('messengerLost'), 'the relay loses its line')
  house.houseGone()
  await until(() => reports.filter(event => event === 'messengerReady').length > 1, 'the relay is back')
  await until(() => isa.how === 'good' && state().guests[0]?.line, 'the guest is back')
  post.hangUp()
  await until(() => !state().guests[0].line, 'away')
  await until(() => state().guests[0].line, 'back again')
  assert.deepEqual(state().guests.map(({ id, playerId }) => [id, playerId]), [[before.id, before.playerId]])
  assert.equal(state().knocks.length, 0)
})

test('taking somebody out makes a new link: the old one opens nothing, and the others stay', async t => {
  const { link, state, guest, page } = await evening(t)
  link.evening.open()
  await until(() => state().link, 'the link')
  const isa = await guest()
  const ben = await guest()
  const old = state().link
  const waiting = page()
  await until(() => waiting.has('ready'), 'the door')
  link.evening.remove(state().guests[0].id)
  await until(() => isa.has('out'), 'out')
  assert.equal(isa.got.at(-1).out, 'removed')
  await until(() => state().link && state().link !== old, 'a new link')
  await until(() => waiting.has('out'), 'nobody waits with the old one')
  const again = page(old)
  await until(() => again.has('out'), 'the old link')
  assert.ok(!again.has('ready'))
  assert.equal(state().guests.length, 1)
  assert.equal(ben.has('out'), false)
})

test('without the right key there is no house, and the evening has no link', async t => {
  const { link, post, state } = await evening(t, { houseKey: 'x'.repeat(43) })
  link.evening.open()
  await delay(700)
  assert.deepEqual([state().link, post.messenger.counts().hasHouse], [null, false])
})

test('the game server stops, or its socket closes: the relay hangs up at once', async t => {
  const { link, post, state } = await evening(t)
  link.evening.open()
  await until(() => state().link, 'the link')
  await link.close()
  await until(() => !post.messenger.counts().hasHouse, 'hanging up')
})

// ---- The relay alone, with a messenger that isn't ours

function alone() {
  let time = 0
  const waiting = new Set()
  const sockets = []
  const told = []
  const reports = []
  let gaveUp = 0
  const relay = createRelay({
    messenger: 'https://post.example.test', houseKey: HOUSE_KEY, tell: line => told.push(line), giveUp: () => { gaveUp += 1 }, report: event => reports.push(event),
    now: () => time, random: () => 0.5,
    later: (run, ms) => { const one = { run, at: time + ms }; waiting.add(one); return () => waiting.delete(one) },
    open(url, headers) {
      const socket = { url, headers, sent: [], bufferedAmount: 0, isClosed: false, send: text => socket.sent.push(JSON.parse(text)), close: () => { socket.isClosed = true } }
      sockets.push(socket)
      return socket
    },
  })
  return {
    relay, sockets, told, reports, gaveUp: () => gaveUp,
    say: line => sockets.at(-1).onmessage({ data: typeof line === 'string' ? line : JSON.stringify(line) }),
    wait(ms) {
      const end = time + ms
      for (let next; (next = [...waiting].sort((a, b) => a.at - b.at)[0])?.at <= end;) {
        waiting.delete(next)
        time = next.at
        next.run()
      }
      time = end
    },
    begin() {
      relay.hear({ open: { ms: EVENING_MS, names: false } })
      sockets.at(-1).onopen()
      this.say({ ready: true })
    },
  }
}

test('only the fingerprint of the link leaves the house, and the key goes in a header', () => {
  const one = alone()
  one.begin()
  const [{ url, headers, sent }] = one.sockets
  assert.equal(url, 'wss://post.example.test/house')
  assert.deepEqual(headers, { Authorization: `Bearer ${HOUSE_KEY}`, 'User-Agent': 'hafa-far-relay/1.0' })
  const [{ link }] = one.told
  const secret = link.split('#')[1]
  assert.deepEqual(sent, [{ evening: { print: printOf(secret), ms: EVENING_MS, in: [] } }])
  one.relay.hear({ newLink: true })
  assert.notEqual(sent[1].evening.print, sent[0].evening.print)
  assert.ok(!JSON.stringify(sent).includes(secret))
})

test('on the wire it gives its own name, once, and not the library’s', async t => {
  const web = createWeb().listen(0, '127.0.0.1')
  t.after(() => web.close())
  await once(web, 'listening')
  const relay = createRelay({ messenger: `http://127.0.0.1:${web.address().port}`, houseKey: HOUSE_KEY, tell() {} })
  t.after(() => relay.houseGone())
  const called = once(web, 'upgrade', { signal: AbortSignal.timeout(5_000) })
  relay.hear({ open: { ms: EVENING_MS, names: false } })
  const [request, socket] = await called
  socket.destroy()
  assert.equal(request.url, '/house')
  assert.deepEqual(request.headersDistinct['user-agent'], ['hafa-far-relay/1.0'])
})

test('one thing from the messenger that is not in the list ends the evening', () => {
  for (const said of ['no', '5', {}, { open: { ms: 1 } }, { link: 'https://other.example.test/#1' }, { from: 'me', line: true }, { from: KEY, line: 'yes' },
    { from: KEY, m: { do: { n: 1, type: 'operator-start' } } }, { from: KEY, m: { ...KNOCK, wave: 'heart' } }, { from: KEY, m: KNOCK, more: 1 },
    { from: KEY, m: { do: { n: 1, type: 'set-name', name: 'a'.repeat(2_000) } } }, `"${'x'.repeat(10_000)}"`]) {
    const one = alone()
    one.begin()
    const before = one.told.length
    one.say(said)
    assert.deepEqual([one.gaveUp(), one.told.length, one.sockets[0].isClosed, one.relay.state().isOpen], [1, before, true, false], JSON.stringify(said).slice(0, 80))
  }
  const early = alone()
  early.relay.hear({ open: { ms: EVENING_MS, names: false } })
  early.say({ from: KEY, m: KNOCK })
  assert.deepEqual([early.told, early.gaveUp()], [[], 1], 'nor before it is ready')
})

test('a messenger that floods or falls silent is hung up on. The house hears who is away, and the relay tries again, slower each time', () => {
  const one = alone()
  one.begin()
  one.say({ from: KEY, m: KNOCK })
  one.relay.hear({ to: KEY, m: { in: true } })
  one.wait(9_000)
  assert.ok(one.sockets[0].isClosed)
  assert.deepEqual(one.told.slice(-2), [{ link: null }, { from: KEY, line: false }])
  one.relay.hear({ all: { frame: 1 } }) // Goes nowhere, and does no harm.
  const from = one.sockets.length
  one.wait(120_000)
  assert.ok(one.sockets.length - from >= 3 && one.sockets.length - from <= 12, `${one.sockets.length - from}`)
  one.sockets.at(-1).onopen()
  assert.deepEqual(one.sockets.at(-1).sent[0].evening.in, [KEY], 'it says again who was let in')
  assert.ok(one.sockets.at(-1).sent[0].evening.ms < EVENING_MS - 120_000)
  one.say({ ready: true })
  const socket = one.sockets.at(-1)
  for (let i = 0; i < 5_000 && !socket.isClosed; i++) one.say({ from: KEY, m: { wave: 'heart' } })
  assert.ok(socket.isClosed)
  assert.equal(one.gaveUp(), 0)
  one.relay.hear({ closed: true })
  const { length } = one.sockets
  one.wait(600_000)
  assert.equal(one.sockets.length, length, 'after closing it never calls again')
})

test('a messenger that names more people than there can be ends the evening, and the honest one can go on for ever', () => {
  const keyOf = n => n.toString(16).padStart(32, '0')
  const flood = alone()
  flood.begin()
  for (let n = 0; n <= MAX_THERE && flood.gaveUp() === 0; n++) flood.say({ from: keyOf(n), m: KNOCK })
  assert.deepEqual([flood.gaveUp(), flood.relay.state().isOpen], [1, false])
  assert.ok(flood.told.length <= MAX_THERE + 1)

  const one = alone()
  one.begin()
  for (let n = 0; n < 300; n++) {
    one.say({ from: keyOf(n), m: KNOCK })
    if (n % 3 === 0) one.relay.hear({ to: keyOf(n), m: { wait: 'busy' } })
    else if (n % 3 === 1) one.say({ from: keyOf(n), line: false })
    else {
      one.relay.hear({ to: keyOf(n), m: { in: true } })
      one.relay.hear({ to: keyOf(n), m: { out: true } })
      one.say({ from: keyOf(n), m: { wave: 'heart' } }) // On its way when they were taken out.
      one.say({ from: keyOf(n), line: true })
    }
    one.wait(1_000)
    one.say({ pong: 1 })
    assert.equal(one.relay.state().there, 0, `${n}`)
  }
  assert.equal(one.gaveUp(), 0)
})

test('a game server that has stopped listening ends the evening, and nothing piles up', async t => {
  const top = mkdtempSync(join(tmpdir(), 'hafa-relay-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const socketPath = join(top, 'far.sock')
  let house = null
  const server = createServer(socket => { house = socket.on('error', () => {}).pause() }).listen(socketPath)
  t.after(() => { house?.destroy(); server.close() })
  await once(server, 'listening')
  const sockets = []
  const reports = []
  const relay = startRelay({
    socketPath, messenger: 'https://post.example.test', houseKey: HOUSE_KEY, houseAgainMs: 60_000, report: event => reports.push(event),
    open() { sockets.push({ send() {}, close() {}, bufferedAmount: 0 }); return sockets.at(-1) },
    now: (() => { let time = 0; return () => { time += 10; return time } })(),
  })
  t.after(() => relay.close())
  await until(() => house, 'the relay')
  house.write(`${JSON.stringify({ open: { ms: EVENING_MS, names: false } })}\n`)
  await until(() => sockets.length, 'the call')
  const say = line => sockets[0].onmessage({ data: JSON.stringify(line) })
  say({ ready: true })
  const long = { from: KEY, m: { do: { n: 1, type: 'set-name', name: 'a'.repeat(900) } } }
  for (let n = 0; n < 5_000 && !reports.includes('houseBehind'); n++) say(long)
  assert.ok(reports.includes('houseBehind'))
  await until(() => !relay.state().isOpen, 'the end')
})

test('it only calls an encrypted address, or this computer', () => {
  assert.equal(addressOf('https://post.example.test'), 'https://post.example.test')
  assert.equal(addressOf('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080')
  for (const wrong of ['http://post.example.test', 'http://localhost', 'ws://127.0.0.1', 'https://a@post.example.test', 'https://post.example.test/there', 'https://post.example.test/?a', 'post']) {
    assert.throws(() => addressOf(wrong), wrong)
  }
})
