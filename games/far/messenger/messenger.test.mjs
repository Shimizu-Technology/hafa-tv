import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EVENING_MS, KNOCK_MS, MAX_KNOCKS, MAX_SAID_AT_ONCE } from '../rules.mjs'
import { siteHeaders } from '../site.mjs'
import { headersFile, SETTINGS } from './build.mjs'
import {
  BEHIND_MS, HELLO_MS, HOUSE_GONE_MS, HOUSE_SILENT_MS, LATE_MS, MARK_EVERY, MAX_COMES_AT_ONCE, MAX_KNOCKED_AT_ONCE, MAX_KNOCKS_OF_ONE, MAX_LINES_OF_ONE,
  MAX_OUTSIDE_LINES, SILENT_MS, UNREAD_MS, createMessenger, keyOf, printOf, visitorOf, whoComes,
} from './messenger.mjs'

const LINK = 'mangotown-mangotown-1'
const OTHER = 'mangotown-mangotown-2'
const KNOCK = { knock: { name: 'Isaura', place: 'Mangotown', zone: null, avatar: null } }
const WAVE = { wave: 'heart' }

function table() {
  let time = 1_000
  let secrets = 0
  const messenger = createMessenger({ now: () => time, secret: () => String(++secrets).padStart(32, '0'), every: () => () => {} })
  function side(join) {
    const one = { got: [], isClosed: false }
    const line = join({ send: text => { assert.ok(!one.isClosed); one.got.push(JSON.parse(text)) }, close: () => { one.isClosed = true } })
    if (line === null) return null
    one.say = m => line.hear(typeof m === 'string' ? m : JSON.stringify(m))
    one.leave = () => { one.isClosed = true; line.gone() }
    return one
  }
  const table = {
    messenger,
    wait(ms) {
      for (let left = ms; left > 0; left -= 1_000) {
        time += Math.min(1_000, left)
        messenger.look()
      }
    },
    // A house that says something every second, as the relay does, needs `alive`.
    house({ link = LINK, ms = EVENING_MS, keys = [] } = {}) {
      const house = side(ends => messenger.house(ends))
      house.open = (next, still = keys) => house.say({ evening: { print: printOf(next), ms, in: still } })
      if (link) house.open(link)
      return house
    },
    alive(house, ms) { for (let left = ms; left > 0; left -= 1_000) { house.say({ ping: 1 }); table.wait(1_000) } },
    page(visitor = 'v1', { link = LINK, seat = null, hello = true } = {}) {
      const page = side(ends => messenger.guest({ visitor, ...ends }))
      if (page && hello) page.say({ hello: { link, seat } })
      if (page) Object.defineProperty(page, 'seat', { get: () => page.got.find(m => m.seat)?.seat ?? null })
      return page
    },
    // Somebody who's been let in.
    guest(house, visitor = 'v1') {
      const page = table.page(visitor)
      page.say(KNOCK)
      page.key = keyOf(page.seat)
      house.say({ to: page.key, m: { in: true } })
      return page
    },
  }
  return table
}

test('a page with the link gets a secret of its own, can knock and do nothing else, and hears only its own things until it is in', () => {
  const { house: openHouse, page } = table()
  const house = openHouse()
  assert.deepEqual(house.got, [{ ready: true }])
  const isa = page()
  assert.deepEqual(isa.got, [{ seat: isa.seat }])
  assert.equal(house.got.length, 1, 'looking at the door is no knock')
  isa.say({ ping: 7 })
  assert.deepEqual(isa.got.at(-1), { pong: 7 })
  isa.say(KNOCK)
  const key = keyOf(isa.seat)
  assert.deepEqual(house.got.at(-1), { from: key, m: KNOCK })
  assert.ok(!JSON.stringify(house.got).includes(isa.seat), 'the secret stays between the page and the messenger')
  house.say({ all: { wave: { id: 'p1', what: 'star' } } })
  assert.equal(isa.got.length, 2)
  house.say({ to: key, m: { in: true } })
  house.say({ all: { frame: { n: 1 } } })
  assert.deepEqual(isa.got.slice(2), [{ in: true }, { frame: { n: 1 } }])
  isa.say(WAVE)
  assert.deepEqual(house.got.at(-1), { from: key, m: WAVE })

  const eager = page('v2')
  eager.say(WAVE)
  assert.deepEqual(eager.got.at(-1), { out: true })
  assert.ok(eager.isClosed)
})

test('a wrong link, an old one and one to an evening that is over get the same answer', () => {
  const { house: openHouse, page, guest, wait, alive } = table()
  const early = page()
  assert.deepEqual(early.got, [])
  wait(HELLO_MS)
  assert.deepEqual([early.got, early.isClosed], [[{ out: true }], true])

  const house = openHouse()
  const isa = guest(house)
  const waiting = page('v2')
  waiting.say(KNOCK)
  const wrong = page('v3', { link: OTHER })
  alive(house, HELLO_MS - 1_000)
  assert.deepEqual([wrong.got, wrong.isClosed], [[], false], 'not a moment earlier than when nothing is open')
  alive(house, 1_000)
  assert.deepEqual([wrong.got, wrong.isClosed], [[{ out: true }], true])
  house.open(OTHER, [isa.key])
  assert.deepEqual(waiting.got.at(-1), { out: true })
  assert.deepEqual(house.got.filter(({ pong }) => !pong).at(-1), { from: keyOf(waiting.seat), line: false }, 'nobody stays at the door with the old link')
  const old = page('v3')
  alive(house, HELLO_MS)
  assert.deepEqual(old.got, [{ out: true }])
  assert.equal(isa.isClosed, false)
  isa.leave()
  assert.deepEqual(page('v1', { seat: isa.seat }).got, [{ seat: isa.seat }, { in: true }], 'who is in comes back with the link they have')

  house.say({ closed: true })
  assert.ok(house.isClosed)
  const late = page('v4', { link: OTHER })
  wait(HELLO_MS)
  assert.deepEqual(late.got, [{ out: true }])
  alive(house, 1_000)
})

test('whoever has a wrong link does not learn when the evening ends, and a page that was at the door does', () => {
  for (const over of ['closed', 'its time is up', 'the house is gone']) {
    const { house: openHouse, page, guest, wait, alive } = table()
    const house = openHouse({ ms: over === 'its time is up' ? 20_000 : EVENING_MS })
    const isa = guest(house)
    const door = page('v2')
    if (over === 'its time is up') alive(house, 23_000)
    if (over === 'the house is gone') {
      house.leave()
      wait(HOUSE_GONE_MS - 2_000)
    }
    const wrong = page('v3', { link: OTHER })
    const silent = page('v4', { hello: false })
    if (over === 'closed') house.say({ closed: true })
    else wait(3_000)
    if (over !== 'the house is gone') assert.deepEqual([isa.got.at(-1), door.got.at(-1)], [{ out: true }, { out: true }], over)
    assert.deepEqual([wrong.got, wrong.isClosed, silent.isClosed], [[], false, false], over)
    wait(over === 'closed' ? HELLO_MS - 1_000 : HELLO_MS - 4_000)
    assert.deepEqual([wrong.got, wrong.isClosed], [[], false], `${over}: as long as always`)
    wait(1_000)
    assert.deepEqual([wrong.got, wrong.isClosed, silent.isClosed], [[{ out: true }], true, true], over)
  }
})

test('whatever is no hello, and nothing at all, ends the line', () => {
  const { house: openHouse, page, wait } = table()
  openHouse()
  for (const said of ['', 'hello', '{}', 'null', KNOCK, { ping: 1 }, { hello: LINK }, { hello: { link: LINK } }, { hello: { link: LINK, seat: 'mine' } },
    { hello: { link: [LINK], seat: null } }, { hello: { link: LINK, seat: null }, more: 1 }]) {
    const one = page('v1', { hello: false })
    one.say(said)
    assert.deepEqual([one.got, one.isClosed], [[{ out: true }], true], JSON.stringify(said))
    wait(1_000)
  }
  const silent = page('v1', { hello: false })
  wait(HELLO_MS)
  assert.deepEqual([silent.got, silent.isClosed], [[], true], 'its hello may be on its way: it tries again, and is not sent away')
})

test('a new page in the place of an old one: false, then true, and the old one stops', () => {
  const { house: openHouse, page, guest } = table()
  const house = openHouse()
  const isa = guest(house)
  const before = house.got.length
  const again = page('v9', { seat: isa.seat })
  assert.deepEqual(house.got.slice(before), [{ from: isa.key, line: false }, { from: isa.key, line: true }])
  assert.deepEqual([isa.got.at(-1), isa.isClosed], [{ out: 'elsewhere' }, true])
  assert.deepEqual(again.got, [{ seat: isa.seat }, { in: true }])
  isa.say(WAVE)
  isa.leave()
  assert.equal(house.got.length, before + 2, 'the old page is nobody any more')
  again.leave()
  assert.deepEqual(house.got.at(-1), { from: isa.key, line: false })
  // Somebody else's secret can't be made up, and a made-up one is nobody.
  const stranger = page('v2', { seat: 'f'.repeat(32) })
  stranger.say(WAVE)
  assert.ok(stranger.isClosed)
})

test('one visitor cannot fill the door, have too many lines, or keep coming', () => {
  const { house: openHouse, page, wait, alive, messenger } = table()
  const house = openHouse()
  const knocks = () => house.got.filter(({ m }) => m?.knock).length
  assert.ok(MAX_KNOCKS_OF_ONE < MAX_KNOCKS)
  const pages = Array.from({ length: MAX_KNOCKS_OF_ONE + 1 }, () => page('bad'))
  for (const one of pages) one.say(KNOCK)
  assert.equal(knocks(), MAX_KNOCKS_OF_ONE)
  assert.deepEqual(pages.at(-1).got.at(-1), { wait: 'busy' })
  const friend = page('good')
  friend.say(KNOCK)
  assert.equal(knocks(), MAX_KNOCKS_OF_ONE + 1, 'a place is left for somebody else')

  // Leaving and coming back as somebody new doesn't help.
  for (const one of pages) one.leave()
  for (let i = 0; i < MAX_COMES_AT_ONCE * 3; i++) {
    const one = page('bad')
    one?.say(KNOCK)
    one?.leave()
  }
  assert.ok(knocks() <= MAX_KNOCKED_AT_ONCE + 1, `${knocks()}`)
  assert.equal(page('bad'), null)
  assert.ok(page('good2'))
  alive(house, 60_000)
  const open = Array.from({ length: MAX_LINES_OF_ONE + 1 }, () => page('bad'))
  assert.equal(open.filter(Boolean).length, MAX_LINES_OF_ONE)
  assert.equal(open.at(-1), null)
  for (const one of open) one?.leave()
  alive(house, 120_000)
  assert.equal(messenger.counts().visitors, 0, 'who has gone is forgotten')
  wait(0)
})

test('many visitors who only stand around never keep anybody out, and whoever is in stays', () => {
  const { house: openHouse, page, guest, messenger } = table()
  const house = openHouse()
  const isa = guest(house, 'in')
  const knocking = page('knocking')
  knocking.say(KNOCK)
  for (let i = 0; i < MAX_OUTSIDE_LINES * 2; i++) assert.ok(page(`v${i}`))
  assert.equal(messenger.counts().lines, MAX_OUTSIDE_LINES + 1)
  assert.deepEqual([isa.isClosed, knocking.isClosed], [false, false])
  assert.ok(page('friend').seat)
})

test('too much, too long or nothing we know: that guest gives up the seat, and nobody else notices', () => {
  const wrong = [
    ['not a word', 'hello?'], ['a number', '5'], ['two things', { ...WAVE, ...KNOCK }], ['another wave', { wave: 'fist' }],
    ['a command that is not theirs', { do: { n: 1, type: 'choose', game: 'fake' } }], ['a field too many', { do: { n: 1, type: 'leave', who: 'p1' } }],
    ['an odd thumb', { thumb: { round: 1, n: 1, x: 900, y: 0, button: 0 } }], ['too long', { do: { n: 1, type: 'set-name', name: 'a'.repeat(1_100) } }],
    ['a drawing too long', { do: { n: 1, type: 'draw-batch', stage: 1, seq: 1, ops: 'a'.repeat(4_200) } }], ['an endless text', 'x'.repeat(100_000)],
    ['a house line', { to: 'a'.repeat(32), m: { in: true } }],
  ]
  for (const [what, said] of wrong) {
    const { house: openHouse, guest } = table()
    const house = openHouse()
    const [isa, ben] = [guest(house), guest(house, 'v2')]
    const before = house.got.length
    isa.say(said)
    assert.deepEqual(house.got.slice(before), [{ from: isa.key, m: { do: { n: 0, type: 'leave' } } }], what)
    assert.deepEqual([isa.got.at(-1), isa.isClosed, ben.isClosed], [{ out: true }, true, false], what)
  }
  const { house: openHouse, guest } = table()
  const house = openHouse()
  const isa = guest(house)
  for (let i = 0; i < MAX_SAID_AT_ONCE * 2 && !isa.isClosed; i++) isa.say(WAVE)
  assert.ok(isa.isClosed)
  assert.ok(house.got.filter(({ m }) => m?.wave).length <= MAX_SAID_AT_ONCE)
  const ben = guest(house, 'v2')
  for (let i = 0; i < 50; i++) if (!ben.isClosed) ben.say({ ping: i })
  assert.ok(ben.isClosed, 'pings are counted too')
})

test('the house goes away for a moment: every page tries again and has its seat when the house is back', () => {
  const { house: openHouse, page, guest, wait, messenger } = table()
  const first = openHouse()
  const isa = guest(first)
  wait(HOUSE_SILENT_MS - 1_000)
  assert.equal(first.isClosed, false)
  wait(1_000)
  assert.ok(first.isClosed, 'a house that says nothing is gone')
  assert.ok(isa.isClosed)
  assert.ok(!isa.got.some(({ out }) => out), 'nobody was sent away')

  const back = page('v1', { seat: isa.seat })
  const wrong = page('v2', { link: OTHER })
  assert.deepEqual([back.got, wrong.got], [[], []])
  wait(HELLO_MS)
  assert.deepEqual(wrong.got, [{ out: true }])
  assert.deepEqual([back.got, back.isClosed], [[], true], 'it only tries again')
  const later = page('v1', { seat: isa.seat })
  const second = openHouse({ keys: [isa.key] })
  assert.deepEqual(later.got, [{ seat: isa.seat }, { in: true }])
  assert.deepEqual(second.got, [{ ready: true }, { from: isa.key, line: true }])

  // The messenger itself starts anew: the relay tells it everything it needs.
  const anew = table()
  const early = anew.page('v1', { seat: isa.seat })
  anew.house({ keys: [isa.key] })
  assert.deepEqual(early.got, [{ seat: isa.seat }, { in: true }])

  second.leave()
  wait(HOUSE_GONE_MS)
  assert.equal(messenger.counts().isOpen, false)
})

test('a second house line takes the place of the first, and one that says something odd is closed', () => {
  const { house: openHouse, guest } = table()
  const first = openHouse()
  const isa = guest(first)
  const second = openHouse({ keys: [isa.key] })
  assert.ok(first.isClosed)
  first.say({ to: isa.key, m: { out: true } })
  assert.equal(second.isClosed, false)
  for (const said of ['no', {}, { all: 1 }, { open: {} }, { evening: { print: LINK, ms: 1, in: [] } }, { evening: { print: printOf(LINK), ms: EVENING_MS + 1, in: [] } }]) {
    const house = openHouse()
    house.say(said)
    assert.ok(house.isClosed, JSON.stringify(said))
  }
  const nobody = openHouse({ link: null })
  nobody.say({ all: { frame: 1 } })
  assert.ok(nobody.isClosed, 'first the evening, then anything else')
})

test('it is over after its time even when the house never says so, and nothing is left', () => {
  const { house: openHouse, guest, alive, messenger } = table()
  const house = openHouse({ ms: 10_000 })
  const isa = guest(house)
  alive(house, 10_000)
  assert.equal(isa.isClosed, false)
  alive(house, LATE_MS)
  assert.deepEqual([isa.got.at(-1), isa.isClosed, house.isClosed], [{ out: true }, true, true])
  house.leave()
  alive(house, KNOCK_MS)
  assert.deepEqual(messenger.counts(), { lines: 0, seats: 0, visitors: 0, isOpen: false, hasHouse: false })
})

test('no more knock than the house has places for, and a knock it never heard does not keep the door', () => {
  const { house: openHouse, page, alive } = table()
  const house = openHouse()
  const pages = Array.from({ length: MAX_KNOCKS + 2 }, (_, n) => page(`v${n}`))
  for (const one of pages) one.say(KNOCK)
  assert.equal(house.got.filter(({ m }) => m?.knock).length, MAX_KNOCKS)
  assert.deepEqual(pages.at(-1).got.at(-1), { wait: 'busy' })
  for (let i = 0; i <= (KNOCK_MS + LATE_MS) / 1_000; i++) {
    alive(house, 1_000)
    for (const one of pages) if (!one.isClosed) one.say({ ping: i })
  }
  assert.deepEqual(pages.map(({ isClosed }) => isClosed), [true, true, true, false, false])
  pages.at(-1).say(KNOCK)
  assert.equal(house.got.filter(({ m }) => m?.knock).length, MAX_KNOCKS + 1)
})

test('a page that says it is there and never reads is let go, and comes back. Only the newest picture waits for it', () => {
  const { house: openHouse, guest, alive, page } = table()
  const house = openHouse()
  const [slow, good] = [guest(house), guest(house, 'v2')]
  let n = 0
  const frame = () => house.say({ all: { frame: { n: ++n, f: 'x'.repeat(500) } } })
  const read = one => { for (const { mark } of one.got.splice(0)) if (mark) one.say({ read: mark }) }
  while (!slow.got.some(({ mark }) => mark)) frame()
  read(good)
  assert.ok(n <= MARK_EVERY / 500 + 1)
  alive(house, BEHIND_MS)
  const before = slow.got.length
  for (let i = 0; i < 500; i++) frame()
  house.say({ all: { wave: { id: 'p1', what: 'star' } } })
  house.say({ all: { frame: { n: ++n } } })
  assert.deepEqual(slow.got.slice(before).map(m => Object.keys(m)[0]), ['wave'], 'what isn’t a picture still comes')
  slow.say({ read: slow.got.find(({ mark }) => mark).mark })
  assert.deepEqual(slow.got.at(-1), { frame: { n } }, 'the newest one')

  for (let i = 0; i < 100; i++) house.say({ all: { screen: { n: ++n, f: 'x'.repeat(500) } } })
  for (let i = 0; i < UNREAD_MS / 1_000; i++) {
    read(good)
    alive(house, 1_000)
    if (!slow.isClosed) slow.say({ ping: i })
  }
  assert.deepEqual([slow.isClosed, slow.got.some(({ out }) => out), good.isClosed], [true, false, false])
  assert.deepEqual(page('v1', { seat: slow.seat }).got, [{ seat: slow.seat }, { in: true }])

  // A made-up answer is none.
  const liar = guest(house, 'v3')
  liar.say({ read: '1' })
  assert.ok(liar.isClosed)
  const other = guest(house, 'v4')
  while (!other.got.some(({ mark }) => mark)) frame()
  other.say({ read: '1' })
  assert.ok(other.isClosed, 'also while one is waited for')
})

test('a page that has gone silent counts as gone', () => {
  const { house: openHouse, guest, alive } = table()
  const house = openHouse()
  const isa = guest(house)
  alive(house, SILENT_MS)
  assert.ok(isa.isClosed)
  assert.deepEqual(house.got.filter(({ pong }) => !pong).at(-1), { from: isa.key, line: false })
})

test('who comes: our own page, the house with its key, and nobody else', () => {
  const own = 'https://post.example.test'
  const houseKey = 'k'.repeat(43)
  const come = given => whoComes({ path: '/line', isUpgrade: true, origin: null, own, authorization: null, houseKey, ...given })
  assert.equal(come({ origin: own }), 'guest')
  for (const origin of [null, 'null', 'https://other.example.test', `${own}.example.test`]) assert.equal(come({ origin }), null)
  assert.equal(come({ origin: own, isUpgrade: false }), null)
  assert.equal(come({ origin: own, path: '/else' }), null)
  const house = { path: '/house', authorization: `Bearer ${houseKey}` }
  assert.equal(come(house), 'house')
  assert.equal(come({ ...house, origin: own }), null, 'never a page')
  for (const authorization of [null, '', 'Bearer', 'Bearer ', `Bearer ${houseKey}k`, houseKey]) assert.equal(come({ ...house, authorization }), null)
  for (const none of [undefined, '', 'short']) assert.equal(come({ path: '/house', authorization: `Bearer ${none ?? 'undefined'}`, houseKey: none }), null)
})

test('one visitor is one address, and of the long ones the part that a home has', () => {
  assert.equal(visitorOf('192.0.2.7'), '192.0.2.7')
  assert.equal(visitorOf('::ffff:192.0.2.7'), '192.0.2.7')
  assert.equal(visitorOf('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2')
  assert.equal(visitorOf('2001:DB8:1:2::9'), '2001:db8:1:2')
  assert.equal(visitorOf('2001:0db8::1'), visitorOf('2001:db8:0:0:9:9:9:9'))
  assert.notEqual(visitorOf('2001:db8:1:3::9'), visitorOf('2001:db8:1:2::9'))
  assert.equal(visitorOf(null), 'null')
})

test('what goes to Cloudflare says the same headers, keeps no logs, and has no account or key in it', () => {
  const [all, picture] = headersFile().split('\n\n')
  for (const [name, value] of Object.entries(siteHeaders('/'))) assert.ok(all.includes(`  ${name}: ${value}`), name)
  assert.ok(picture.startsWith('/far/picture.html\n  ! Content-Security-Policy\n'))
  assert.ok(picture.includes(siteHeaders('/far/picture.html')['Content-Security-Policy']))
  assert.equal(SETTINGS.observability.enabled, false)
  assert.equal(SETTINGS.preview_urls, false)
  assert.doesNotMatch(JSON.stringify(SETTINGS), /account|HOUSE_KEY|route|vars/)
})
