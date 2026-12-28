// Just played on the server: which photo is in front, tried with the TV's real page and the host behind it, and who
// hears about it.
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { createPublishedFixture, syntheticPhotoId } from '../published.fixture.mjs'
import { openBrowser } from '../games/test-browser.mjs'
import { parseManifest, serializeNowStatus } from '../published-manifest.mjs'
import { startHouse } from './house.fixture.mjs'
import { ask, configuration, makeFolders, oldLibrary, person, photoId, tvService } from './photo-library.fixture.mjs'
import { playedPhotos } from './played.mjs'
import { startControl } from './server.mjs'
import { photoTv } from './tv-screen.fixture.mjs'

const SECONDS = 8

// Watches the TV and its report at the same time, as somebody on the sofa and the server do.
function evening(t, count, seed = 1) {
  let ids = Array.from({ length: count }, (_, index) => syntheticPhotoId(index + 1))
  const folder = createPublishedFixture({ photos: ids, seconds: SECONDS, withStatus: true })
  t.after(() => folder.cleanup())
  const tv = photoTv(folder, { random: () => (seed = seed * 48271 % 2147483647) / 2147483647 }) // The same evening each time.
  const played = playedPhotos({ ran: tv.ran })
  const lists = new Map([[folder.setId, 1]]) // Which list of photos a manifest is about.
  const seen = new Map() // What was really on the screen, and when it last was.
  const order = []
  let asked = null
  let wrong = 0
  let requests = 0
  let shows = false
  async function look() {
    const front = tv.front()
    if (front) {
      if (order.at(-1) !== front) order.push(front)
      seen.set(front, tv.ran())
    }
    const report = await tv.report()
    const fresh = report && tv.now() - report.updatedAt < 15_000
    played.hear(fresh ? { photos: report.photos, list: lists.get(report.setId), age: tv.now() - report.updatedAt, stays: SECONDS * 1_000,
      asked: asked && { id: asked, request: requests, heard: report.setId === folder.setId && shows } } : undefined)
    // While one photo fades into the next, the server is behind for a moment.
    wrong = played.front() === front ? 0 : wrong + 1
    assert.ok(wrong <= 3, `the TV shows ${front?.slice(-3)} and the server says ${played.front()?.slice(-3)}`)
    for (const { id, ago } of played.list()) {
      assert.ok(seen.has(id), id.slice(-3) + ' was never on the screen')
      if (id === front && wrong) continue // It has just come up.
      assert.ok(Math.abs(tv.ran() - ago - seen.get(id)) <= 4_000, `${id.slice(-3)} was on ${tv.ran() - seen.get(id)} ms ago and the server says ${ago}`)
    }
  }
  const publish = more => {
    const list = lists.get(folder.setId)
    folder.publish(ids, { seconds: SECONDS, ...more })
    lists.set(folder.setId, list)
  }
  return {
    ids, tv, played, order,
    async pass(ms) {
      await tv.pass(ms, look)
      while (wrong) await tv.pass(1_000, look) // Not in the middle of a fade.
    },
    show(id) {
      asked = id
      shows = true
      publish({ show: { photo: id, request: String(++requests).padStart(32, 'a'), at: tv.now() } })
    },
    unshow() { shows = false; publish() },
    newList(photos) {
      ids = photos
      folder.publish(ids, { seconds: SECONDS })
      lists.set(folder.setId, lists.size + 1)
    },
    list: () => played.list().map(({ id }) => id)
  }
}
const lastFirst = order => [...new Set(order.toReversed())]

test('the first photo counts at once, one that is only loaded ahead never does, and the order is what the TV really showed', async t => {
  const f = evening(t, 12)
  await f.pass(3_000)
  const report = await f.tv.report()
  assert.equal(report.photos.length, 2, 'the TV has loaded the next one')
  assert.deepEqual(f.list(), [f.tv.front()])
  assert.equal(report.photos[0], f.tv.front(), 'the first one named is in front')
  await f.pass(75_000)
  assert.ok(f.order.length >= 9)
  assert.deepEqual(f.list(), lastFirst(f.order))
})

test('a photo somebody asked for counts from when it is up, its time is the last one, and the show goes on around it', async t => {
  for (const seed of [1, 2, 3]) {
    const f = evening(t, 20, seed)
    await f.pass(45_000)
    const before = f.order.at(-3)
    f.show(before)
    await f.pass(3_000)
    // The TV has just loaded it, and names the one that's gone first for another second or two.
    assert.equal(f.tv.front(), before)
    assert.equal(f.played.front(), before)
    await f.pass(60_000)
    assert.notEqual(f.tv.front(), before)
    assert.equal(f.list().filter(id => id === before).length, 1, 'one entry a photo')
    assert.deepEqual(f.list(), lastFirst(f.order))
    // Two right after each other, and one that's taken back early.
    f.show(f.order[0])
    await f.pass(5_000)
    f.show(f.order[1])
    await f.pass(6_000)
    f.unshow()
    await f.pass(40_000)
    assert.deepEqual(f.list(), lastFirst(f.order))
    // Nothing is skipped or repeated for it: every other photo had its turn once.
    const others = f.order.filter(id => ![before, f.order[0], f.order[1]].includes(id))
    assert.equal(new Set(others).size, others.length)
  }
})

test('a photo that waited when somebody asked for it is up once the TV has read that, and later waits like any other', async t => {
  const f = evening(t, 4)
  await f.pass(11_000)
  const [, waits] = (await f.tv.report()).photos
  assert.notEqual(f.tv.front(), waits)
  f.show(waits)
  await f.pass(120_000) // The request still stands in the manifest while it comes round again.
  assert.ok(f.order.filter(id => id === waits).length >= 2)
})

test('with one photo alone, and with two, the server knows the one in front', async t => {
  const one = evening(t, 1)
  await one.pass(40_000)
  assert.deepEqual(one.played.list().map(({ id }) => id), one.ids)
  assert.ok(one.played.list()[0].ago <= 3_000)
  const two = evening(t, 2)
  await two.pass(60_000)
  assert.deepEqual(two.list(), lastFirst(two.order))
})

test('under an app nothing is in front, the times stand still, and afterwards it goes on', async t => {
  const f = evening(t, 8)
  await f.pass(30_000)
  const before = f.list()
  f.tv.hide(true)
  await f.pass(600_000)
  assert.equal(f.played.front(), null)
  assert.deepEqual(f.list(), before)
  assert.ok(f.played.list()[0].ago >= 595_000)
  f.tv.hide(false)
  await f.pass(30_000)
  assert.deepEqual(f.list(), lastFirst(f.order))
})

test('a photo that never came up isn’t in the list, and the one that stayed up for it is still the one in front', async t => {
  const f = evening(t, 10)
  await f.pass(12_000)
  const loaded = (await f.tv.report()).photos
  for (const id of f.ids) if (![...f.order, ...loaded].includes(id) && f.tv.breaks.size < 3) f.tv.breaks.add(id)
  await f.pass(90_000)
  assert.ok(f.order.length >= 7)
  for (const id of f.tv.breaks) assert.equal(f.list().includes(id), false)
  assert.deepEqual(f.list(), lastFirst(f.order))
})

test('while a photo somebody asked for is up, and long after it, one that can’t be drawn isn’t taken for the one in front', async t => {
  for (const seed of [1, 2, 3, 4]) {
    const f = evening(t, 14, seed)
    await f.pass(12_000)
    const loaded = (await f.tv.report()).photos
    const [asked, ...others] = f.ids.filter(id => ![...f.order, ...loaded].includes(id))
    for (const id of others.slice(0, 7)) f.tv.breaks.add(id)
    f.show(asked)
    await f.pass(3_000)
    assert.equal(f.played.front(), asked)
    await f.pass(120_000) // It comes round again, too. What the TV shows and what the server says is compared all the time.
    for (const id of f.tv.breaks) assert.equal(f.list().includes(id), false)
  }
})

test('a new list starts with the photo that was only loaded ahead a moment ago, and that one is in front', async t => {
  const f = evening(t, 4, 2)
  await f.pass(2_000)
  const [first, second] = (await f.tv.report()).photos
  assert.equal(f.tv.front(), first)
  f.newList([second, syntheticPhotoId(99)])
  await f.pass(6_000)
  assert.ok(f.order.includes(second))
  assert.ok(f.list().includes(second))
})

// Without a TV: what the server says a second later, each time.
function hears(...reports) {
  let time = 0
  const played = playedPhotos({ ran: () => time })
  return reports.map(({ photos, after = 1_000, ...more }) => {
    time += after
    played.hear({ photos, list: 1, stays: 8_000, ...more })
    return played.front()
  })
}

test('that a photo never came up is only said by who saw it being loaded: not after a start, a gap or a new list', () => {
  assert.deepEqual(hears({ photos: ['z', 'a'] }, { photos: ['a', 'b'], after: 8_000 }, { photos: ['b', 'c'] }).at(-1), 'b', 'the silence was a gap')
  const steady = [{ photos: ['z', 'a'] }, ...Array.from({ length: 7 }, () => ({ photos: ['z', 'a'] }))]
  assert.deepEqual(hears(...steady, { photos: ['a', 'b'] }, { photos: ['b', 'c'] }).at(-1), 'a', 'here it’s certain')
  assert.deepEqual(hears({ photos: ['a', 'b'] }, { photos: ['b', 'c'] }), ['a', 'b'], 'the server has just started')
  assert.deepEqual(hears(...steady, { photos: ['a', 'b'] }, {}, { photos: ['a', 'b'] }, { photos: ['b', 'c'] }).at(-1), 'b', 'the reports were gone')
  assert.deepEqual(hears(...steady, { photos: ['a', 'b'] }, { photos: ['b', 'c'], list: 2 }).at(-1), 'b', 'a new list')
})

test('when the TV says itself which photo is in front, that is believed at once', () => {
  const s = { id: 's', request: 'r1', heard: true }
  // Left, Right and Right again on the remote: the show goes on early, with a photo that was loaded a second ago.
  const back = [{ photos: ['n'], told: 'n' }, { photos: ['n', 'a'], told: 'n' }, { photos: ['a', 'b'], told: 'a' }]
  assert.deepEqual(hears(...back), ['n', 'n', 'a'])
  // Left while a photo somebody asked for is up.
  const left = [{ photos: ['p', 's'], told: 'p', asked: s }, { photos: ['p', 's'], told: 's', asked: s }, { photos: ['p'], told: 'p', asked: s }, { photos: ['p', 'c'], told: 'p', asked: s }]
  assert.deepEqual(hears(...left), ['p', 's', 'p', 'p'])
  // The one ahead can't be drawn. And the second one named may be in front.
  assert.deepEqual(hears({ photos: ['a', 'b'], told: 'a' }, { photos: ['b', 'c'], told: 'c' }, { photos: ['b', 'c'], told: 'b' }), ['a', 'c', 'b'])
})

test('when the TV service changes to one that says it, or back, the reckoning starts over', () => {
  const steady = Array.from({ length: 8 }, () => ({ photos: ['z', 'a'] }))
  assert.deepEqual(hears(...steady, { photos: ['a', 'b'] }, { photos: ['b', 'c'], told: 'b' }).at(-1), 'b')
  const told = Array.from({ length: 8 }, () => ({ photos: ['z', 'a'], told: 'z' }))
  assert.deepEqual(hears(...told, { photos: ['a', 'b'] }, { photos: ['b', 'c'] }).slice(-2), ['a', 'b'], 'nobody saw b being loaded')
  const between = hears(...steady, { photos: ['a', 'b'] }, { photos: ['a', 'b'], told: 'a' }, { photos: ['a', 'b'] }, { photos: ['b', 'c'] })
  assert.equal(between.at(-1), 'b', 'what was known before is forgotten')
})

// --- What comes next ---

test('the photo that comes next is known from the TV’s own word, and doesn’t change until it’s up', () => {
  let time = 0
  const played = playedPhotos({ ran: () => time })
  const next = (told, photos, list = 'one') => {
    time += 1_000
    played.hear({ told, photos, list })
    return played.next()
  }
  assert.equal(played.next(), null)
  assert.equal(next('a', ['a']), null, 'nothing is loaded yet')
  assert.equal(next('a', ['a', 'b']), 'b')
  // `b` has come in and `c` is loaded, but the TV hasn't said so yet.
  assert.equal(next('a', ['a', 'c']), 'b')
  assert.equal(next('b', ['b', 'c']), 'c')
  // It couldn't draw `c` and has loaded another, while `b` stays on.
  assert.deepEqual([1, 2, 3, 4].map(() => next('b', ['b', 'd'])), ['c', 'c', 'c', 'd'])
  // Somebody asked for `s`: the one that goes is named first, and isn't the next one.
  assert.equal(next('s', ['b', 's']), null)
  assert.equal(next('s', ['s', 'd']), 'd')
  assert.equal(next('s', ['s', 'e'], 'two'), 'e', 'with another list the TV chooses again')
  time += 1_000
  played.hear({ photos: ['s', 'e'], list: 'two' })
  assert.equal(played.next(), null, 'an older TV service doesn’t say which one is on')
  next('s', ['s', 'e'])
  played.hear()
  assert.equal(played.next(), null)
})

// --- Who hears about it ---

async function library(t, { settings, ...options } = {}) {
  const made = makeFolders()
  const ana = person('Ana')
  const lei = person('Lei', 'member')
  const stranger = person('Stranger')
  oldLibrary(made, { count: 6, stateOf: () => 'shown', people: [ana, lei], ...options })
  let shift = 0
  const start = () => startControl(configuration(made), { now: () => Date.now() + shift, ran: () => performance.now() + shift, ...settings })
  let control = await start()
  t.after(async () => {
    await control.close()
    rmSync(made.root, { recursive: true, force: true })
  })
  const path = join(made.statusDir, 'now.json')
  return {
    ana, lei, stranger, statusDir: made.statusDir,
    ask: (someone, ...rest) => ask(control, someone, ...rest),
    advance(ms) { shift += ms },
    async restart() { await control.close(); control = await start() },
    // As a newer TV service does it.
    async reportFront(front, ...ids) {
      await this.report(...ids)
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path)), front }))
      await delay(1_300)
    },
    async report(...ids) {
      rmSync(path, { force: true })
      if (ids.length) {
        writeFileSync(path, serializeNowStatus({ setId: 'a'.repeat(64), photos: ids, updatedAt: Date.now() + shift }), { mode: 0o640 })
        chmodSync(path, 0o640)
      }
      await delay(1_300) // The server looks every second, with no page open.
    },
    now: async (someone = lei) => (await ask(control, someone, '/api/now')).data.played,
    all: async (someone = lei) => (await ask(control, someone, '/api/played')).data
  }
}
const idsIn = ({ photos }) => photos.map(({ id }) => id)

test('the server remembers with no page open, says how long ago, and leaves the one in front out of the row', async t => {
  const f = await library(t)
  assert.deepEqual(await f.now(), { on: null, photos: [] })
  await f.report(photoId(0), photoId(1))
  f.advance(10_000)
  await f.report(photoId(1), photoId(2))
  f.advance(10_000)
  await f.report(photoId(2), photoId(3))
  const row = await f.now()
  assert.equal(row.on, photoId(2))
  assert.deepEqual(idsIn(row), [photoId(1), photoId(0)], 'neither the one in front nor the one that waits')
  assert.ok(row.photos[0].ago >= 10_000 && row.photos[0].ago < 20_000)
  assert.deepEqual(idsIn(await f.all()), [photoId(2), photoId(1), photoId(0)])
  assert.deepEqual(Object.keys(row.photos[0]), ['id', 'ago'], 'no more than the row needs')
  await f.report() // An app is on.
  assert.deepEqual(idsIn(await f.now()), [photoId(2), photoId(1), photoId(0)])
  assert.equal((await f.now()).on, null)
  await f.restart()
  assert.deepEqual(await f.all(), { on: null, photos: [] }, 'a restart starts from nothing')
})

test('a hidden or deleted photo is gone at once for everybody, its picture too for Family, and Undo brings it back', async t => {
  const f = await library(t)
  for (const index of [0, 1, 2]) {
    await f.report(photoId(index), photoId(index + 1))
    f.advance(10_000)
  }
  const change = async (photo, action) => {
    const { data } = await f.ask(f.ana, '/api/photos')
    const { version } = [...data.shown, ...data.hidden].find(({ id }) => id === photo)
    const reply = await f.ask(f.ana, `/api/photos/${photo}/${action}`, { version })
    assert.equal(reply.status, 200)
  }
  await change(photoId(1), 'hide')
  await change(photoId(0), 'delete')
  for (const who of [f.lei, f.ana]) {
    assert.deepEqual(idsIn(await f.all(who)), [photoId(2)], who.name)
    assert.ok(!JSON.stringify(await f.now(who)).includes(photoId(1)), who.name)
  }
  assert.equal((await f.ask(f.lei, `/api/photos/${photoId(1)}/thumb`)).status, 404)
  assert.equal((await f.ask(f.lei, `/api/photos/${photoId(1)}/full?turned=1`)).status, 404)
  assert.equal((await f.ask(f.lei, `/api/photos/${photoId(0)}/thumb`)).status, 404)
  await change(photoId(1), 'restore')
  assert.deepEqual(idsIn(await f.all()), [photoId(2), photoId(1)])
  // The one in front, hidden: nobody hears which one that is.
  await f.report(photoId(3), photoId(4))
  await change(photoId(3), 'hide')
  assert.equal((await f.now()).on, null)
  assert.equal((await f.now(f.ana)).on, null)
  assert.equal((await f.ask(f.stranger, '/api/played')).status, 403)
})

test('when the TV itself says that something else is on, nothing is in front and the photo that was just up comes first', async t => {
  const f = await library(t)
  const tv = await tvService(t, f.statusDir)
  await f.report(photoId(0), photoId(1))
  f.advance(10_000)
  await f.report(photoId(1), photoId(2))
  assert.deepEqual([(await f.now()).on, idsIn(await f.now()), (await f.all()).on], [photoId(1), [photoId(0)], photoId(1)])
  // The report is still new.
  for (const reading of [{ on: 'app', app: 'YouTube', live: false }, { on: 'off', app: null, live: false }]) {
    Object.assign(tv.reading, reading)
    f.advance(1_500)
    assert.deepEqual([(await f.now()).on, idsIn(await f.now())], [null, [photoId(1), photoId(0)]], reading.on)
    assert.deepEqual([(await f.all()).on, idsIn(await f.all())], [null, [photoId(1), photoId(0)]], reading.on)
  }
})

test('a report that says what is in front reaches the page and the row', async t => {
  const f = await library(t)
  await tvService(t, f.statusDir)
  await f.reportFront(photoId(1), photoId(0), photoId(1))
  const live = async () => (await f.ask(f.ana, '/api/now')).data
  assert.deepEqual([(await live()).photos.map(({ id }) => id), (await f.now()).on], [[photoId(1)], photoId(1)])
  f.advance(20_000)
  await f.restart()
  assert.deepEqual((await live()).photos.map(({ id }) => id), [photoId(1)], 'also when the report is old')
})

test('everybody who may see the photos hears which one comes next, and never a hidden one', async t => {
  const f = await library(t)
  const next = async someone => (await f.ask(someone, '/api/now')).data.next
  await f.report(photoId(0), photoId(1))
  assert.equal(await next(f.lei), undefined, 'the TV didn’t say itself which one is on')
  await f.reportFront(photoId(0), photoId(0), photoId(1))
  const { version } = (await f.ask(f.ana, '/api/photos')).data.shown.find(({ id }) => id === photoId(1))
  for (const who of [f.ana, f.lei]) assert.deepEqual(await next(who), { id: photoId(1), state: 'shown', version }, who.name)
  assert.equal((await f.ask(f.ana, `/api/photos/${photoId(1)}/hide`, { version })).status, 200)
  for (const who of [f.ana, f.lei]) assert.equal(await next(who), undefined, who.name)
})

test('a photo whose removal for good didn’t go through is still in what played when it comes back', async t => {
  let fail = false
  const f = await library(t, { settings: { photoCheckpoint(step) { if (fail && step === 1) throw Error('test failure') } } })
  await f.report(photoId(0), photoId(1))
  f.advance(10_000)
  await f.report(photoId(1), photoId(2))
  assert.equal((await f.now()).on, photoId(1))
  const many = async (action, version) => f.ask(f.ana, '/api/photos/many/' + action, { photos: [{ id: photoId(0), version }] })
  const { version } = (await f.ask(f.ana, '/api/photos')).data.shown.find(({ id }) => id === photoId(0))
  const [deleted] = (await many('delete', version)).data.changed
  fail = true
  assert.equal((await many('remove', deleted.version)).status, 503)
  fail = false
  assert.equal((await many('undelete', deleted.version)).status, 200)
  assert.ok(idsIn(await f.all()).includes(photoId(0)))
})

test('what goes along every few seconds stays small, however much has played', async t => {
  const f = await library(t, { count: 32 })
  // As often as the server looks. Each is the only one named, so each is in front.
  for (let index = 0; index < 30; index++) {
    await f.report(photoId(index))
    f.advance(8_000)
  }
  assert.equal((await f.all()).photos.length, 30)
  const row = await f.now()
  assert.equal(row.photos.length, 24)
  assert.ok(JSON.stringify(row).length < 2_000)
})

test('the picture of the TV and the library are about the one photo in front, with any TV service', async t => {
  const f = await library(t)
  const now = async () => (await f.ask(f.lei, '/api/now')).data
  const live = async () => (await now()).photos.map(({ id }) => id)
  // The report has to be about the manifest that plays, for the library.
  await f.report(photoId(0), photoId(1))
  assert.deepEqual(await live(), [photoId(0)], 'not the one the TV has loaded for next')
  f.advance(8_000)
  await f.report(photoId(1), photoId(2))
  assert.deepEqual(await live(), [photoId(1)])
  f.advance(20_000) // Nothing heard since: the last one, and its age says so.
  assert.deepEqual(await live(), [photoId(1)])
  assert.ok((await now()).age >= 20_000)
  await f.report(photoId(4)) // A TV that names only one.
  assert.deepEqual(await live(), [photoId(4)])
  await f.report()
  assert.deepEqual(await live(), [])
})

// A made-up TV that writes what it shows, as the real one does: the photo in front first, then the next one.
function madeUpTv({ publishedDir, statusDir }, startsWith) {
  const path = join(statusDir, 'now.json')
  const tv = { front: null, next: null, shown: [] }
  let request = null
  let turn = startsWith
  const timer = setInterval(() => {
    const manifest = parseManifest(readFileSync(join(publishedDir, 'manifest.json')))
    if (manifest.show && manifest.show.request !== request) {
      request = manifest.show.request
      tv.front = manifest.show.photo
      tv.shown.push(tv.front)
    } else if (!tv.front) tv.front = manifest.photos[turn++]
    tv.next = manifest.photos.find((id, index) => index >= turn && id !== tv.front)
    writeFileSync(path + '.new', serializeNowStatus({ setId: manifest.setId, photos: [tv.front, tv.next], updatedAt: Date.now() }), { mode: 0o640 })
    chmodSync(path + '.new', 0o640)
    renameSync(path + '.new', path)
  }, 250)
  return Object.assign(tv, { goOn() { tv.front = null }, stop: () => clearInterval(timer) })
}

test('from opening the page to the photo back on the TV it is two taps, in a real browser', { timeout: 120_000 }, async t => {
  const lei = person('Lei')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const house = await startHouse({ people: [lei], photos: 5 })
  t.after(() => house.close())
  const tv = madeUpTv(house.folders, 0)
  t.after(tv.stop)
  await delay(5_500)
  const passed = tv.front
  tv.goOn()
  await delay(5_500)

  const page = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
  const [name, value] = lei.cookie.split('=')
  await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
  await page.send('Page.navigate', { url: house.control.origin + '/' })
  let taps = 0
  async function tap(selector) {
    const at = `(() => { const item = [...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.offsetParent); if (!item) return null
      const { left, top, width, height } = item.getBoundingClientRect()
      const [x, y] = [left + width / 2, top + height / 2]
      return item.contains(document.elementFromPoint(x, y)) ? { x, y, width, height } : null })()`
    await page.until(at, selector)
    await delay(700) // A screen that has just come takes no tap yet.
    const { x, y, width, height } = await page.run(at)
    assert.ok(width >= 44 && height >= 44, `${selector} is ${width} by ${height}`)
    for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    taps++
  }
  await tap(`[data-control="played:${passed}"]`)
  await tap(`.viewer [data-control^="show-now"]`)
  await page.until(`document.querySelector('.viewer').innerText.includes('On the TV now')`)
  assert.deepEqual([tv.shown, tv.front], [[passed], passed])
  assert.equal(taps, 2)
})

test('a tap while the row slides opens the photo that stood under the finger, early and late in the slide', { timeout: 120_000 }, async t => {
  const lei = person('Lei')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const house = await startHouse({ people: [lei], photos: 8 })
  t.after(() => house.close())
  const tv = madeUpTv(house.folders, 0)
  t.after(tv.stop)
  for (let turn = 0; turn < 2; turn++) {
    await delay(5_500)
    tv.goOn()
  }
  await delay(5_500)
  const [name, value] = lei.cookie.split('=')
  for (const moment of [5, 200]) {
    const page = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
    await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
    await page.send('Page.navigate', { url: house.control.origin + '/' })
    await page.until(`document.querySelectorAll('.tv-played-photo').length >= 2`)
    await page.run(`{
      const list = document.querySelector('.tv-played-list')
      const { left, top, width, height } = list.children[0].getBoundingClientRect()
      const [x, y] = [left + width / 2, top + height / 2]
      window.stood = list.children[0].dataset.control.slice(7)
      new MutationObserver((_changes, observer) => {
        const slides = [...list.children].flatMap(item => item.getAnimations())
        if (!slides.length) return
        observer.disconnect()
        for (const slide of slides) { slide.pause(); slide.currentTime = ${moment} }
        const hit = document.elementFromPoint(x, y).closest('button')
        window.hit = hit.dataset.control.slice(7)
        hit.dispatchEvent(new MouseEvent('click', { detail: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }))
      }).observe(list, { childList: true })
    }`)
    tv.goOn()
    await page.until(`location.pathname === '/played'`)
    const { stood, hit, hash } = await page.run(`({ stood, hit, hash: location.hash })`)
    assert.equal(hit === stood, moment === 5, 'early the old photo is still under the finger, late the new one is')
    assert.equal(hash, '#photo=' + stood, moment + ' ms into the slide')
    await delay(5_500)
  }
})
