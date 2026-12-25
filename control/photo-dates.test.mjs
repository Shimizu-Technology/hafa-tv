// When a photo is from: where the date comes from, how sure it is, who may change it, and what goes to the TV.
// Every date in here is made up.
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { MAX_MANIFEST_BYTES, MAX_PHOTOS, parseManifest, serializeManifest } from '../published-manifest.mjs'
import { knownDate } from './photo-dates.mjs'
import { ask, configuration, makeFolders, oldLibrary, person, photoId, plainJpeg, sha256 } from './photo-library.fixture.mjs'
import { startControl } from './server.mjs'
import { adminCommand } from './socket.mjs'

const noon = Date.UTC(2026, 11, 25, 2) // December 25, 2026, 12:00 in Guam.

async function library(t, { count = 6, stateOf = () => 'shown', settings } = {}) {
  const made = makeFolders()
  const ana = person('Ana'), ben = person('Ben'), kiko = person('Kiko', 'member')
  const photos = oldLibrary(made, { count, stateOf, people: [ana, ben, kiko], now: noon })
  let time = noon, ran = 0, control
  const f = {
    ...made, photos, ana, ben, kiko,
    get control() { return control },
    advance(ms) { time += ms; ran += ms },
    async start(more) { control = await startControl(configuration(made), { now: () => time, ran: () => ran, ...settings, ...more }) },
    async stop() { await control?.close() },
    ask: (someone, path, data, headers) => ask(control, someone, path, data, headers),
    taken: (someone, { id, version }, taken) => ask(control, someone, `/api/photos/${id}/taken`, { version, taken }),
    right: async (someone, right, on) => assert.equal((await ask(control, ana, '/api/devices/right', { id: someone.id, right, on })).status, 200),
    all: async (someone = ana) => {
      const { shown, hidden = [], waiting = [], skipped = [], deleted = [] } = (await ask(control, someone, '/api/photos')).data
      return [...shown, ...hidden, ...waiting, ...skipped, ...deleted]
    },
    async photo(id, someone) { return (await f.all(someone)).find(photo => photo.id === id) },
    raw: () => JSON.parse(readFileSync(join(made.publishedDir, 'manifest.json'), 'utf8')),
    manifest: () => parseManifest(readFileSync(join(made.publishedDir, 'manifest.json'))),
    async fill(...entries) {
      const file = join(made.root, 'dates.jsonl')
      writeFileSync(file, entries.map(entry => typeof entry === 'string' ? entry : JSON.stringify(entry)).join('\n') + '\n')
      return adminCommand(control.socket, ['photo-dates', file])
    },
    upload: (someone, number) => ask(control, someone, '/api/photos/upload/' + sha256('sent ' + number).slice(0, 32), Buffer.from('made-up original ' + number))
  }
  t.after(async () => {
    await f.stop()
    rmSync(made.root, { recursive: true, force: true })
  })
  await f.start()
  return f
}
const dateOf = photo => [photo.taken, photo.takenHow]
const source = index => sha256('source ' + index)

test('a date is kept only as exact as it is known, and one that says nothing is none', () => {
  for (const [text, how, kept] of [
    ['2019-06-14T15:42', 'camera', '2019-06-14T15:42'], ['2019-06-14', 'camera', '2019-06-14'],
    ['2019-06-14T15:42', 'saved', '2019-06'], ['2019-06', 'saved', '2019-06'], ['1994', 'saved', '1994'],
    ['2019-06-14', 'person', '2019-06-14'], ['2019-06', 'person', '2019-06'], ['1994', 'person', '1994'],
    ['2019-06-14T15:42', 'person', null],
    ['2026-12-25T23:59', 'camera', '2026-12-25T23:59'], ['2026-12-26', 'person', null], ['2027-01', 'person', null], ['2027', 'person', null],
    ['2026-12', 'person', '2026-12'], ['2026', 'person', '2026'],
    ['1899-12-31', 'person', null], ['1900', 'person', '1900'],
    ['1970-01-01T00:00', 'camera', null], ['1970-01-01T09:12', 'saved', null], ['1980-01-01T00:03', 'camera', null],
    ['2000-01-01T00:00', 'camera', null], ['2000-01-01', 'saved', null], ['2000-01-01T14:10', 'camera', '2000-01-01T14:10'],
    ['1980-01-01', 'person', '1980-01-01'],
    ['2019-02-29', 'person', null], ['2020-02-29', 'person', '2020-02-29'], ['2019-13', 'person', null], ['2019-6-1', 'person', null],
    ['2019-06-14T24:00', 'camera', null], ['2019-06T10:00', 'camera', null], ['2019-06-14T10:00T10:00', 'camera', null],
    ['0000-00-00T00:00', 'camera', null], ['', 'person', null], [undefined, 'camera', null], [2019, 'person', null],
    ['2019-06-14', 'bogus', null], ['2019-06-14', undefined, null]
  ]) assert.equal(knownDate(text, how, noon), kept, `${text} ${how}`)
  assert.equal(knownDate('2026-12-26', 'person', noon + 12 * 3_600_000), '2026-12-26', 'midnight is Guam’s')
})

test('somebody sets a date as exact as they know it, and it goes with the photo to the list and the TV', async t => {
  const f = await library(t, { stateOf: index => index < 5 ? 'shown' : 'waiting' })
  await f.right(f.kiko, 'photos', false)
  const [first, second] = (await f.all()).filter(photo => photo.state === 'shown')
  assert.ok(!('taken' in first) && !('takenHow' in first))
  assert.ok(!('taken' in f.raw()), 'a library without dates leaves the shared file as it was')
  const before = f.manifest()
  const mark = (await f.ask(f.ana, '/api/photos')).headers.etag

  const reply = await f.taken(f.ana, first, '2019-06-14')
  const now = { id: first.id, state: 'shown', version: first.version + 1, taken: '2019-06-14', takenHow: 'person' }
  assert.deepEqual([reply.status, reply.data], [200, now])
  assert.deepEqual(dateOf(await f.photo(first.id)), ['2019-06-14', 'person'])
  assert.deepEqual(dateOf(await f.photo(first.id, f.kiko)), ['2019-06-14', 'person'], 'everybody who sees the photo')
  assert.equal((await f.ask(f.ana, '/api/photos', undefined, { 'If-None-Match': mark })).status, 200, 'the list has another mark')
  const after = f.manifest()
  assert.equal(after.photosId, before.photosId, 'the photos on the TV go on as they are')
  assert.deepEqual([...after.taken], [[first.id, '2019-06-14']])

  const stale = await f.taken(f.ben, first, '2018')
  assert.deepEqual([stale.status, stale.data.current], [409, now])
  assert.equal((await f.taken(f.kiko, second, '2018')).status, 403)
  for (const bad of ['2026-12-26', '2019-06-14T10:00', '1899', 'June', 2019, undefined, '']) {
    const { status, data } = await f.taken(f.ana, second, bad)
    assert.deepEqual([status, data.error], [400, 'invalid-taken'], String(bad))
  }
  assert.equal((await f.taken(f.ben, second, '2018-03')).data.taken, '2018-03')
  assert.equal((await f.taken(f.ben, now, '1994')).data.taken, '1994')
  assert.deepEqual([...f.manifest().taken].sort(), [[first.id, '1994'], [second.id, '2018-03']].sort())
  const waiting = (await f.all()).find(photo => photo.state === 'waiting')
  assert.equal((await f.taken(f.ben, waiting, '2018')).data.taken, '2018')
  assert.equal(f.manifest().taken.has(waiting.id), false)

  const none = await f.taken(f.ana, { ...now, version: now.version + 1 }, null)
  assert.deepEqual(none.data, { id: first.id, state: 'shown', version: now.version + 2 })
  assert.equal(f.manifest().taken.has(first.id), false)
})

test('the camera’s date comes with a new photo, and turning, sending again, deleting and a restart keep what is there', async t => {
  let found = '2019-06-14T15:42'
  const converted = number => ({ ok: true, photo: plainJpeg(number), thumbnail: plainJpeg(number), ...(found && { taken: found }) })
  let next = 700
  const f = await library(t, { settings: { convertPhoto: async () => converted(next) } })
  const sent = await f.upload(f.ana, 1)
  assert.equal(sent.status, 200)
  const { id } = sent.data.photo
  assert.deepEqual(dateOf(await f.photo(id)), ['2019-06-14T15:42', 'camera'])
  assert.equal(f.manifest().taken.get(id), '2019-06-14', 'the TV never gets the time')
  assert.ok(!readFileSync(join(f.publishedDir, 'manifest.json'), 'utf8').includes('15:42'))

  // The same photo sent again, now with another date in it.
  found = '2017-01-02T03:04'
  assert.equal((await f.ask(f.ben, '/api/photos/upload/' + sha256('again').slice(0, 32), Buffer.from('made-up original 1'))).status, 200)
  assert.deepEqual(dateOf(await f.photo(id)), ['2019-06-14T15:42', 'camera'])

  next = 701
  let photo = await f.photo(id)
  assert.equal((await f.ask(f.ana, `/api/photos/${id}/turn`, { version: photo.version, to: 'right' })).status, 200)
  assert.deepEqual(dateOf(photo = await f.photo(id)), ['2019-06-14T15:42', 'camera'])
  const { photos, taken } = f.manifest()
  const file = photos.find(name => taken.has(name))
  assert.ok(file !== id && taken.get(file) === '2019-06-14', 'under the name of the turned file')

  const change = async action => {
    const reply = await f.ask(f.ana, `/api/photos/${id}/${action}`, { version: photo.version })
    assert.equal(reply.status, 200)
    photo = await f.photo(id)
  }
  await change('delete')
  assert.equal(photo.taken, '2019-06-14T15:42')
  assert.equal((await f.taken(f.ana, photo, '2018')).status, 409, 'a deleted photo stays as it is')
  await change('undelete')
  assert.equal(photo.taken, '2019-06-14T15:42')

  // What a person says wins over anything that comes later, and so does "no date".
  for (const said of ['2018-05', null]) {
    assert.equal((await f.taken(f.ana, photo, said)).status, 200)
    next = 700
    assert.equal((await f.ask(f.ben, '/api/photos/upload/' + sha256('again ' + said).slice(0, 32), Buffer.from('made-up original 1'))).status, 200)
    assert.deepEqual((await f.fill({ hash: sha256('made-up original 1'), taken: '2016-01-01T10:00', how: 'camera' })).data, { set: 0, already: 1, unknown: 0, invalid: 0 })
    photo = await f.photo(id)
    assert.deepEqual(dateOf(photo), said ? [said, 'person'] : [undefined, undefined])
  }
  await f.stop()
  await f.start()
  assert.equal((await f.photo(id)).taken, undefined)

  // A photo without a camera date, one with a clock nobody set, and a converter from before all this.
  for (const [number, date] of [[2, undefined], [3, '1980-01-01T00:00'], [4, '2031-01-01T00:00'], [5, 'nonsense'], [6, 7]]) {
    found = date
    next = 710 + number
    const { data } = await f.upload(number % 2 ? f.ana : f.ben, number)
    assert.deepEqual(dateOf(await f.photo(data.photo.id)), [undefined, undefined], String(date))
  }
})

test('a photo that was here already and only now gets a date has it on the TV at once', async t => {
  let found
  const f = await library(t, { settings: { convertPhoto: async () => ({ ok: true, photo: plainJpeg(700), thumbnail: plainJpeg(700), ...(found && { taken: found }) }) } })
  const { id } = (await f.upload(f.ana, 1)).data.photo
  const before = f.manifest()
  assert.equal(before.taken, null)
  found = '2019-06-14T15:42'
  assert.equal((await f.ask(f.ben, '/api/photos/upload/' + sha256('again').slice(0, 32), Buffer.from('made-up original 1'))).status, 200)
  assert.deepEqual(dateOf(await f.photo(id)), ['2019-06-14T15:42', 'camera'])
  assert.deepEqual([...f.manifest().taken ?? []], [[id, '2019-06-14']])
  assert.equal(f.manifest().photosId, before.photosId)
  assert.equal((await f.ask(f.ana, '/api/settings')).data.published, true)
})

test('a photo changed while the answer is on its way comes back with its date', async t => {
  let hold = null
  const f = await library(t, { settings: { beforeReply: async () => { const act = hold; hold = null; await act?.() } } })
  const photo = await f.photo(photoId(0))
  let latest
  hold = async () => { latest = (await f.taken(f.ben, { id: photo.id, version: photo.version + 1 }, '1994')).data }
  const reply = await f.taken(f.ana, photo, '2018')
  assert.deepEqual([reply.status, reply.data], [409, { error: 'photo-changed', current: latest }])
  assert.deepEqual(dateOf(latest), ['1994', 'person'])
})

test('dates from a file go only to photos without one, and the answer has only counts', async t => {
  const f = await library(t, { stateOf: index => index === 5 ? 'hidden' : 'shown' })
  const second = await f.photo(photoId(1))
  await f.taken(f.ana, second, '1994')
  const lines = [
    { hash: source(0), taken: '2019-06-14T15:42', how: 'camera' }, { hash: source(1), taken: '2020-01-01T10:00', how: 'camera' },
    { hash: source(2), taken: '2018-03-09T10:00', how: 'saved' }, { hash: source(5), taken: '2017-07', how: 'saved' },
    { hash: sha256('nobody has it'), taken: '2018-03-09', how: 'camera' }, { hash: sha256('deleted long ago'), taken: '2018-03-09', how: 'camera' },
    { hash: source(3), taken: '1970-01-01T00:00', how: 'camera' }, { hash: source(3), taken: '2018-03-09', how: 'person' },
    { hash: 'x', taken: '2018', how: 'saved' }, { hash: [source(3)], taken: '2018-03-09', how: 'camera' }, 'not a line', 'null', ''
  ]
  const version = (await f.photo(photoId(0))).version
  const answer = await f.fill(...lines)
  assert.deepEqual(answer, { data: { set: 3, already: 1, unknown: 2, invalid: 6 } })
  const seen = async () => Object.fromEntries(await Promise.all([0, 1, 2, 3, 5].map(async index => [index, dateOf(await f.photo(photoId(index)))])))
  const expected = { 0: ['2019-06-14T15:42', 'camera'], 1: ['1994', 'person'], 2: ['2018-03', 'saved'], 3: [undefined, undefined], 5: ['2017-07', 'saved'] }
  assert.deepEqual(await seen(), expected)
  assert.equal((await f.photo(photoId(0))).version, version, 'an open page can go on with its photo')
  assert.deepEqual([...f.manifest().taken].sort(), [[photoId(0), '2019-06-14'], [photoId(1), '1994'], [photoId(2), '2018-03']].sort())
  const { setId } = f.manifest()
  assert.deepEqual((await f.fill(...lines)).data, { set: 0, already: 4, unknown: 2, invalid: 6 })
  assert.deepEqual(await seen(), expected)
  assert.equal(f.manifest().setId, setId, 'the same file again changes nothing')
  const strangers = Array.from({ length: 3_600 }, (_, index) => ({ hash: sha256('stranger ' + index), taken: '2018-03-09T10:00', how: 'camera' }))
  assert.deepEqual((await f.fill(...strangers, lines[0])).data, { set: 0, already: 1, unknown: 3_600, invalid: 0 })
  for (const path of ['dates.jsonl', join(f.root, 'missing'), f.root]) {
    assert.deepEqual(await adminCommand(f.control.socket, ['photo-dates', path]), { error: 'invalid-date-list' })
  }
})

test('Undo puts back exactly what a person’s last change replaced, once', async t => {
  const f = await library(t)
  await f.fill({ hash: source(0), taken: '2019-06-14T15:42', how: 'camera' }, { hash: source(1), taken: '2018-03-09T10:00', how: 'saved' })
  const undo = (someone, { id, version }, more) => f.ask(someone, `/api/photos/${id}/taken`, { version, undo: true, ...more })
  const before = [['2019-06-14T15:42', 'camera'], ['2018-03', 'saved'], [undefined, undefined]]
  for (const [index, was] of before.entries()) {
    let photo = await f.photo(photoId(index))
    assert.equal((await undo(f.ana, photo)).status, 409, 'no person changed it yet')
    for (const said of ['1994', null]) {
      const set = (await f.taken(f.ana, photo, said)).data
      assert.equal((await undo(f.ben, photo)).status, 409, 'an old version')
      const reply = await undo(f.ben, set)
      const expected = { id: photo.id, state: 'shown', version: set.version + 1, ...(was[0] && { taken: was[0], takenHow: was[1] }) }
      assert.deepEqual([reply.status, reply.data], [200, expected])
      assert.deepEqual(dateOf(photo = await f.photo(photo.id)), was)
      const twice = await undo(f.ana, photo)
      assert.deepEqual([twice.status, twice.data], [409, { error: 'photo-changed', current: expected }])
    }
  }
  const [id, version] = [photoId(3), (await f.photo(photoId(3))).version]
  await f.taken(f.ana, { id, version }, null)
  await f.taken(f.ana, { id, version: version + 1 }, '2001')
  assert.equal((await undo(f.ana, { id, version: version + 2 })).data.taken, undefined)
  assert.deepEqual((await f.fill({ hash: source(3), taken: '2018', how: 'saved' })).data, { set: 0, already: 1, unknown: 0, invalid: 0 }, '“no date” is back too')
  for (const body of [{ taken: '2018' }, { taken: null }, { undo: false }, { undo: 1 }]) {
    const reply = await undo(f.ana, { id, version: version + 3 }, body)
    assert.deepEqual([reply.status, reply.data.error], [400, 'invalid-taken'])
  }
  assert.equal((await undo(f.kiko, { id, version: version + 3 })).status, 403)
})

test('Photo dates off takes them off the TV and leaves the list alone, and only the TV switch may', async t => {
  const f = await library(t)
  await f.right(f.kiko, 'tv', true)
  await f.fill({ hash: source(0), taken: '2019-06-14T15:42', how: 'camera' })
  const settings = async someone => (await f.ask(someone, '/api/settings')).data
  const first = await settings(f.kiko)
  assert.deepEqual([first.dates, first.datesVersion, first.published], [true, 1, true])
  for (const bad of [0, 'off', null, undefined]) {
    const { status, data } = await f.ask(f.ana, '/api/settings/dates', { dates: bad, version: 1 })
    assert.deepEqual([status, data.error], [400, 'invalid-dates'])
  }
  const { photosId } = f.manifest()
  const off = await f.ask(f.kiko, '/api/settings/dates', { dates: false, version: 1 })
  assert.deepEqual([off.status, off.data.dates, off.data.datesVersion, off.data.published], [200, false, 2, true])
  assert.ok(!('taken' in f.raw()))
  assert.equal(f.manifest().photosId, photosId)
  assert.equal((await f.photo(photoId(0))).taken, '2019-06-14T15:42')
  const late = await f.ask(f.ana, '/api/settings/dates', { dates: true, version: 1 })
  assert.deepEqual([late.status, late.data.current.dates], [409, false])
  assert.equal((await f.ask(f.kiko, '/api/settings/theme', { theme: 'none', version: 1 })).data.dates, false, 'a change of its own')
  await f.stop()
  await f.start()
  assert.deepEqual([(await settings(f.ana)).dates, (await settings(f.ana)).published, f.raw().taken], [false, true, undefined])
  assert.equal((await f.ask(f.ana, '/api/settings/dates', { dates: true, version: 2 })).status, 200)
  assert.equal(f.manifest().taken.get(photoId(0)), '2019-06-14')
  await f.right(f.kiko, 'tv', false)
  await f.right(f.kiko, 'tv-apps', true)
  assert.ok(!('dates' in await settings(f.kiko)))
  assert.equal((await f.ask(f.kiko, '/api/settings/dates', { dates: false, version: 3 })).status, 403)
})

test('an older version of the server goes on with the new database, and a photo removed for good takes its date along', async t => {
  const f = await library(t)
  await f.fill({ hash: source(0), taken: '2019-06-14T15:42', how: 'camera' })
  let photo = await f.photo(photoId(0))
  photo = (await f.ask(f.ana, `/api/photos/${photo.id}/delete`, { version: photo.version })).data
  assert.equal((await f.ask(f.ana, '/api/photos/many/remove', { photos: [{ id: photo.id, version: photo.version }] })).status, 200)
  await f.stop()
  const db = new DatabaseSync(join(f.state, 'control.sqlite'))
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM photo_dates').get().count, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM events WHERE action = ?').get('taken').count, 0)
  // Tables of their own only, so the ones an older version knows are as it left them.
  assert.ok(!/taken|dates/.test(db.prepare("SELECT group_concat(sql) AS sql FROM sqlite_schema WHERE name IN ('photos', 'settings', 'home_theme', 'photo_turns')").get().sql))
  db.close()
  await f.start()
  assert.equal((await f.all()).length, 5)
})

test('the manifest holds a date for each of 5,000 photos, an older TV still reads its photos, and a bad field costs only dates', () => {
  const photos = Array.from({ length: MAX_PHOTOS }, (_, index) => photoId(index))
  const show = { photo: photoId(9_999), request: photoId(10_000), at: noon }
  const taken = new Map([...photos, show.photo].map(id => [id, '2019-06-14']))
  const bytes = serializeManifest({
    revision: Number.MAX_SAFE_INTEGER, photos, seconds: 60, theme: 'christmas', show, taken, message: { text: '🎄'.repeat(120), until: noon }
  })
  assert.ok(bytes.length <= MAX_MANIFEST_BYTES, `${bytes.length} bytes`)
  const whole = parseManifest(bytes)
  assert.equal(whole.taken.size, MAX_PHOTOS + 1)
  assert.equal(whole.taken.get(show.photo), '2019-06-14', 'also of a photo that isn’t in the set')

  const few = photos.slice(0, 3)
  const read = value => parseManifest(Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: few, ...value })))
  assert.equal(read({}).taken, null, 'from an older control server')
  for (const bad of [null, 'x', {}, ['2019'], ['2019', '2019', '2019', '2019'], [1, null, {}], ['2019-06-14T15:42', '2019-13', '']]) {
    const manifest = read({ taken: bad })
    assert.deepEqual([manifest.photos.length, manifest.taken], [3, null], JSON.stringify(bad))
  }
  assert.deepEqual([...read({ taken: ['2019', 'nonsense', '2019-06'] }).taken], [[few[0], '2019'], [few[2], '2019-06']])
  assert.throws(() => serializeManifest({ revision: 1, photos: few, taken: new Map([[few[0], '2019-06-14T15:42']]) }), TypeError)
})
