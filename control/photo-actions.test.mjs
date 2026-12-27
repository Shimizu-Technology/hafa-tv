import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { parseManifest, serializeNowStatus } from '../published-manifest.mjs'
import { albumId, ask, configuration, makeFolders, oldLibrary, person, photoId, plainJpeg, tvService } from './photo-library.fixture.mjs'
import { startControl } from './server.mjs'

const day = 86_400_000
const hour = 3_600_000
const looks = () => delay(2_200) // The server looks once a second.

async function library(t, { count = 6, stateOf = () => 'shown', settings, converterPath, ...options } = {}) {
  const made = makeFolders()
  const ana = person('Ana')
  const ben = person('Ben')
  const kiko = person('Kiko', 'member')
  const photos = oldLibrary(made, { count, stateOf, people: [ana, ben, kiko], ...options })
  let time = Date.now()
  let ran = 0
  let control
  const f = {
    ...made, photos, ana, ben, kiko,
    config: { ...configuration(made), ...(converterPath && { converterPath }) },
    get control() { return control },
    now: () => time,
    advance(ms) { time += ms; ran += ms },
    moveClock(ms) { time += ms }, // Somebody sets the clock. No time goes by.
    async start(more) {
      control = await startControl(f.config, { now: () => time, ran: () => ran, ...settings, ...more })
    },
    async stop() { await control?.close() },
    ask: (someone, path, data, headers) => ask(control, someone, path, data, headers),
    right: async (someone, on) => assert.equal((await ask(control, ana, '/api/devices/right', { id: someone.id, right: 'photos', on })).status, 200),
    many: (someone, action, photos, more) => ask(control, someone, '/api/photos/many/' + action,
      { photos: photos.map(({ id, version }) => ({ id, version })), ...more }),
    list: async (someone = ana) => (await ask(control, someone, '/api/photos')).data,
    onTv: () => parseManifest(readFileSync(join(made.publishedDir, 'manifest.json'))).photos,
    copies: () => readdirSync(join(made.publishedDir, 'photos')).map(name => name.slice(0, 32)).sort(),
    files: () => readdirSync(join(made.state, 'photos')).sort()
  }
  t.after(async () => {
    await f.stop()
    rmSync(made.root, { recursive: true, force: true })
  })
  await f.start()
  return f
}
const ids = photos => photos.map(photo => photo.id).sort()

async function until(check, what) {
  for (let i = 0; i < 600; i++) {
    if (await check()) return
    await delay(50)
  }
  assert.fail('never happened: ' + what)
}

test('a deleted photo leaves the TV, members and albums at once, and restoring puts it back exactly where it was', async t => {
  const f = await library(t, { count: 12, stateOf: index => ['shown', 'hidden', 'waiting', 'skipped'][index % 4] })
  const before = await f.list()
  assert.deepEqual(before.deleted, [])
  const chosen = [...before.shown.slice(0, 2), before.hidden[0], before.waiting[0], before.skipped[0]]
  const albumsBefore = before.albums.map(({ name, photos }) => [name, photos])
  const reply = await f.many(f.ana, 'delete', chosen)
  assert.equal(reply.status, 200)
  assert.deepEqual([reply.data.already, reply.data.failed], [[], []])
  assert.deepEqual(reply.data.changed, chosen.map(({ id, version }) => ({ id, state: 'deleted', version: version + 1 })))

  const during = await f.list()
  const gone = new Set(ids(chosen))
  for (const list of [during.shown, during.hidden, during.waiting, during.skipped]) assert.ok(list.every(({ id }) => !gone.has(id)))
  assert.deepEqual(ids(during.deleted), [...gone].sort())
  assert.ok(during.deleted.every(photo => photo.daysLeft === 30 && photo.albums === undefined))
  assert.ok(f.onTv().every(id => !gone.has(id)))
  assert.ok(f.copies().every(id => !gone.has(id)))
  assert.notDeepEqual(during.albums.map(({ name, photos }) => [name, photos]), albumsBefore)
  assert.deepEqual(Object.keys(await f.list(f.kiko)), ['shown', 'albums'])
  for (const id of gone) {
    for (const kind of ['thumb', 'full']) {
      assert.equal((await f.ask(f.kiko, `/api/photos/${id}/${kind}`)).status, 404, 'a member never gets the file')
      assert.equal((await f.ask(f.ana, `/api/photos/${id}/${kind}`)).status, 200)
    }
  }

  const back = await f.many(f.ben, 'undelete', reply.data.changed)
  assert.deepEqual(back.data.failed, [])
  const after = await f.list()
  const plain = photos => photos.map(({ version, ...photo }) => photo)
  for (const list of ['shown', 'hidden', 'waiting', 'skipped']) {
    assert.deepEqual(plain(after[list]).map(({ sentAgain, ...photo }) => photo), plain(before[list]).map(({ sentAgain, ...photo }) => photo), list)
  }
  assert.deepEqual(after.albums.map(({ name, photos }) => [name, photos]), albumsBefore)
  assert.deepEqual(after.deleted, [])
  assert.deepEqual([...f.onTv()].sort(), ids(before.shown))
})

test('the files go after 30 days, and the time the server was off comes on top', async t => {
  const f = await library(t)
  const [first, second, ...rest] = (await f.list()).shown
  assert.equal((await f.many(f.ana, 'delete', [first])).status, 200)
  f.advance(10 * day)
  assert.equal((await f.many(f.ana, 'delete', [second])).status, 200)
  f.advance(20 * day - hour)
  assert.deepEqual((await f.list()).deleted.map(photo => [photo.id, photo.daysLeft]), [[second.id, 11], [first.id, 1]])
  await looks()
  assert.equal(f.files().length, 12)
  f.advance(2 * hour)
  await until(() => f.files().length === 10, 'the first photo goes')
  assert.ok(f.files().every(name => !name.startsWith(first.id)))
  assert.deepEqual((await f.list()).deleted.map(photo => [photo.id, photo.daysLeft]), [[second.id, 10]])

  await f.stop()
  f.advance(40 * day)
  await f.start()
  await looks()
  assert.deepEqual((await f.list()).deleted.map(photo => [photo.id, photo.daysLeft]), [[second.id, 10]])
  assert.equal(f.files().length, 10)
  f.advance(9 * day)
  await looks()
  assert.equal(f.files().length, 10)
  f.advance(day)
  await until(() => f.files().length === 8, 'the second photo goes')
  assert.deepEqual(f.files(), rest.flatMap(({ id }) => [id + '.jpg', id + '.thumb.jpg']).sort())
  assert.deepEqual((await f.list()).deleted, [])
  assert.deepEqual([...f.onTv()].sort(), ids(rest))
  await f.stop()
  const db = new DatabaseSync(join(f.state, 'control.sqlite'))
  try {
    // Only the fingerprints stay, so the photo isn't offered again.
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM photos').get().count, 4)
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM digests WHERE deleted = 1').get().count, 5)
  } finally { db.close() }
})

test('a wrong clock never removes a deleted photo early', async t => {
  const f = await library(t)
  const [photo, other] = (await f.list()).shown
  await f.many(f.ana, 'delete', [photo])
  async function allThere(when) {
    await looks()
    f.advance(hour) // Long enough for the server to count.
    await looks()
    const { deleted } = await f.list()
    assert.ok(deleted.length > 0 && deleted.every(({ daysLeft }) => daysLeft === 30), when)
    assert.equal(f.files().length, 12, when)
  }
  f.moveClock(400 * day)
  await allThere('a year ahead while it runs')
  f.moveClock(-400 * day)
  await allThere('and put right')

  await f.stop()
  f.moveClock(400 * day)
  await f.start()
  await allThere('a year ahead at the start')
  f.moveClock(-400 * day)
  await allThere('and put right after it')

  f.moveClock(-400 * day)
  await f.many(f.ana, 'delete', [other])
  await allThere('behind when the photo was deleted')
  f.moveClock(400 * day)
  await allThere('and put right while it runs')
  f.moveClock(-400 * day)
  await f.stop()
  f.moveClock(400 * day)
  await f.start()
  await allThere('and put right while it was off')
})

test('"Delete now" is for owners, only takes recently deleted photos, and leaves nothing behind', async t => {
  const f = await library(t)
  const [first, second, third] = (await f.list()).shown
  const refused = await f.many(f.ana, 'remove', [first])
  assert.deepEqual([refused.data.changed, refused.data.failed.map(({ id, state }) => [id, state])], [[], [[first.id, 'shown']]])
  const { changed } = (await f.many(f.ana, 'delete', [first, second, third])).data
  for (const action of ['hide', 'restore', 'delete', 'undelete', 'remove']) {
    assert.equal((await f.many(f.kiko, action, changed)).status, 403, action)
  }
  // Someone restores one just before the other empties the list they were looking at.
  const [restored] = (await f.many(f.ben, 'undelete', [changed[2]])).data.changed
  const emptied = (await f.many(f.ana, 'remove', changed)).data
  assert.deepEqual(ids(emptied.changed), ids([first, second]))
  assert.deepEqual(emptied.failed, [restored])
  assert.ok(f.files().every(name => !name.startsWith(first.id) && !name.startsWith(second.id)))
  assert.equal(f.files().filter(name => name.startsWith(third.id)).length, 2)
  assert.equal((await f.ask(f.ana, `/api/photos/${first.id}/full`)).status, 404)
  assert.deepEqual((await f.many(f.ana, 'undelete', [changed[0]])).data.failed, [{ id: first.id }])
  assert.deepEqual((await f.many(f.ana, 'remove', [changed[0]])).data.already, [{ id: first.id }])
})

test('a member who may edit photos deletes and restores like an owner, but removes nothing for good', async t => {
  const f = await library(t)
  const { shown } = await f.list()
  await f.right(f.kiko, true)
  const { changed } = (await f.many(f.kiko, 'delete', shown.slice(0, 3))).data
  assert.equal(changed.length, 3)
  assert.deepEqual(ids((await f.list(f.kiko)).deleted), ids(changed))
  assert.equal((await f.ask(f.kiko, `/api/photos/${changed[0].id}/full`)).status, 200)
  assert.equal((await f.many(f.kiko, 'remove', changed)).status, 403)
  assert.equal((await f.list()).deleted.length, 3)
  assert.equal((await f.many(f.kiko, 'undelete', changed.slice(0, 1))).data.changed.length, 1)
  assert.equal((await f.ask(f.kiko, `/api/photos/${changed[1].id}/undelete`, { version: changed[1].version })).status, 200)

  await f.right(f.kiko, false)
  assert.deepEqual(Object.keys(await f.list(f.kiko)), ['shown', 'albums'])
  assert.equal((await f.ask(f.kiko, `/api/photos/${changed[2].id}/full`)).status, 404)
  assert.equal((await f.many(f.kiko, 'undelete', changed.slice(2))).status, 403)
})

test('every way a photo is hidden, deleted or removed goes through photoLeaves', () => {
  const code = readdirSync(import.meta.dirname).filter(name => /^[^.]+\.mjs$/.test(name))
    .map(name => [name, readFileSync(join(import.meta.dirname, name), 'utf8')])
  const photos = code.find(([name]) => name === 'photos.mjs')[1]
  const leaves = /\n  function photoLeaves\([^]*?\n  }\n/.exec(photos)[0]
  for (const step of ['remove.run(', 'tombstone.run(', 'noteDeleted.run(']) {
    assert.equal(leaves.split(step).length, 2, step)
    assert.equal(photos.split(step).length, 2, step + ' belongs in photoLeaves')
  }
  for (const [name, text] of code) {
    const found = text.match(/(?:UPDATE|DELETE FROM) photos\b/g) ?? []
    assert.equal(found.length, name === 'photos.mjs' ? 2 : 0, name)
  }
})

test('two people at once: what is already done counts as done, what changed meanwhile is left alone and named', async t => {
  const f = await library(t)
  const { shown } = await f.list()
  const [a, b, c] = shown
  const [first, second] = await Promise.all([f.many(f.ana, 'hide', [a, b]), f.many(f.ben, 'hide', [a, b, c])])
  const together = [first.data, second.data]
  assert.equal(together.flatMap(reply => reply.changed).length, 3)
  assert.equal(together.flatMap(reply => reply.already).length, 2)
  assert.deepEqual(together.flatMap(reply => reply.failed), [])

  const hidden = (await f.list()).hidden
  const [shownAgain] = (await f.many(f.ben, 'restore', [hidden[0]])).data.changed
  const late = (await f.many(f.ana, 'delete', hidden)).data
  assert.equal(late.changed.length, 2)
  assert.deepEqual(late.failed, [shownAgain])
  assert.ok(f.onTv().includes(shownAgain.id))
})

test('restoring a photo that somebody sent again and that waits for a check doesn’t count as restored', async t => {
  const f = await library(t, { stateOf: index => index ? 'shown' : 'waiting' })
  const { shown, waiting } = await f.list()
  const { changed } = (await f.many(f.ana, 'delete', [shown[0], waiting[0]])).data
  assert.equal((await f.many(f.ben, 'undelete', changed)).data.changed.length, 2)
  const late = (await f.many(f.ana, 'undelete', changed)).data
  assert.deepEqual([late.already, late.failed].map(list => list.map(({ state }) => state)), [['shown'], ['waiting']])
})

test('the last photo on the TV asks first, and one on the TV right now goes at once', async t => {
  const f = await library(t, { count: 2 })
  await tvService(t, f.statusDir)
  const { shown } = await f.list()
  const manifest = parseManifest(readFileSync(join(f.publishedDir, 'manifest.json')))
  writeFileSync(join(f.statusDir, 'now.json'), serializeNowStatus({ setId: manifest.setId, photos: [shown[0].id], updatedAt: f.now() }), { mode: 0o640 })
  assert.equal((await f.list()).shown[0].onTV, true)
  assert.equal((await f.many(f.ana, 'delete', [shown[0]])).status, 200)
  assert.deepEqual([f.onTv(), f.copies()], [[shown[1].id], [shown[1].id]])
  for (const action of ['hide', 'delete']) {
    const reply = await f.many(f.ana, action, [shown[1]])
    assert.deepEqual([reply.status, reply.data], [409, { error: 'nothing-to-show' }])
    assert.deepEqual(f.onTv(), [shown[1].id])
  }
  assert.equal((await f.many(f.ana, 'hide', [shown[1]], { allowEmpty: true })).status, 200)
  assert.deepEqual([f.onTv(), f.copies()], [[], []])
})

test('what is on the TV now is a small answer, with only the photos somebody may see', async t => {
  const f = await library(t, { count: 4, albums: 0 })
  const { shown } = await f.list()
  const { setId } = parseManifest(readFileSync(join(f.publishedDir, 'manifest.json')))
  const report = (photos, updatedAt = f.now(), set = setId) =>
    writeFileSync(join(f.statusDir, 'now.json'), serializeNowStatus({ setId: set, photos: photos.map(photo => photo.id), updatedAt }), { mode: 0o640 })
  const now = async (someone = f.ana) => {
    const { showing, tv, played, ...answer } = (await f.ask(someone, '/api/now')).data
    assert.equal(showing, null, 'nobody can ask the TV here')
    assert.deepEqual(tv, { available: false, state: null })
    // What just played has its own tests (played.test.mjs). Here: a hidden photo is in it for nobody.
    const hidden = answer.photos.filter(({ state }) => state === 'hidden').map(photo => photo.id)
    assert.deepEqual([Object.keys(played), hidden.includes(played.on), played.photos.some(photo => hidden.includes(photo.id))], [['on', 'photos'], false, false])
    return answer
  }
  const plays = { mode: 'all', count: 4, albums: [] }
  assert.deepEqual(await now(), { photos: [], age: null, plays, seconds: 8 }, 'the TV has said nothing yet')

  report([shown[0], shown[1]])
  const { id, version } = shown[0]
  assert.deepEqual((await now()).photos, [{ id, state: 'shown', version }], 'the one in front, not the one the TV has loaded for next')
  // A member sees the same photo, and not which albums there are.
  assert.deepEqual(await now(f.kiko), { photos: (await now()).photos, age: 0, plays: { mode: 'all', count: 4 }, seconds: 8 })
  f.advance(20_000)
  assert.deepEqual([(await now()).photos.length, (await now()).age], [1, 20_000], 'old news comes with its age')

  // It was hidden a moment ago, and the TV still shows it. Its report is about the list before.
  assert.equal((await f.many(f.ana, 'hide', [shown[0]])).status, 200)
  report([shown[0], shown[1]])
  assert.deepEqual((await now()).photos.map(photo => photo.state), ['hidden'])
  assert.deepEqual((await now(f.kiko)).photos, [], 'nor the next one, which isn’t up yet')

  report([{ id: photoId(999) }])
  assert.deepEqual((await now()).photos, [], 'a photo nobody knows')
  report([shown[1]], f.now() + 5000)
  assert.equal((await now()).age, null, 'a report from later than now')
  writeFileSync(join(f.statusDir, 'now.json'), '{', { mode: 0o640 })
  assert.deepEqual(await now(), { photos: [], age: null, plays: { ...plays, count: 3 }, seconds: 8 })

  const made = (await f.ask(f.ana, '/api/albums/create', { name: 'Beach days' })).data
  assert.equal((await f.ask(f.ana, '/api/albums/' + made.created + '/photos', { add: [shown[1].id] })).status, 200)
  assert.equal((await f.ask(f.ana, '/api/tv-choice', { version: made.choice.version, mode: 'albums', albums: [made.created] })).status, 200)
  assert.deepEqual((await now()).plays, { mode: 'albums', count: 1, albums: ['Beach days'] })
  assert.deepEqual((await now(f.kiko)).plays, { mode: 'albums', count: 1 })
})

// The list with a mark somebody has, the way the page asks.
const askList = (f, someone, mark, more) => f.ask(someone, '/api/photos', undefined, { ...(mark && { 'If-None-Match': mark }), ...more })
const markOf = async (f, someone) => (await askList(f, someone)).headers.etag

test('who has the list of photos hears that nothing changed, and what is on the TV comes along without a new list', async t => {
  const f = await library(t, { count: 8, stateOf: index => index < 6 ? 'shown' : 'hidden' })
  const tv = await tvService(t, f.statusDir)
  const whole = await askList(f, f.ana)
  const mark = whole.headers.etag
  assert.match(mark, /^W\/"[\w-]{43}"$/)
  const same = await askList(f, f.ana, mark)
  assert.deepEqual([same.status, same.bytes.length], [304, 0])
  for (const name of ['etag', 'cache-control', 'vary', 'hafa-access', 'hafa-on-tv', 'content-security-policy']) {
    assert.equal(same.headers[name], whole.headers[name], name)
  }
  assert.deepEqual([whole.headers['cache-control'], whole.headers.vary, whole.headers['hafa-on-tv']], ['no-store', 'Accept-Encoding', ''])
  assert.equal((await askList(f, f.ana, 'W/"something-else"')).status, 200)

  const { setId } = parseManifest(readFileSync(join(f.publishedDir, 'manifest.json')))
  const { shown } = whole.data
  for (const photos of [[shown[0]], [shown[1], shown[2]]]) {
    writeFileSync(join(f.statusDir, 'now.json'), serializeNowStatus({ setId, photos: photos.map(photo => photo.id), updatedAt: f.now() }), { mode: 0o640 })
    const reply = await askList(f, f.ana, mark)
    assert.deepEqual([reply.status, reply.headers['hafa-on-tv']], [304, photos[0].id], 'only the one in front')
    assert.deepEqual(ids((await f.list()).shown.filter(photo => photo.onTV)), [photos[0].id], 'a whole answer says it too')
  }
  // The report is still new when the TV shows something else, goes off, or can't be asked.
  const report = () => writeFileSync(join(f.statusDir, 'now.json'), serializeNowStatus({ setId, photos: [shown[0].id], updatedAt: f.now() }), { mode: 0o640 })
  const onTV = async () => {
    f.advance(1500)
    report()
    const reply = await askList(f, f.kiko, mark)
    return [reply.headers['hafa-on-tv'], ids((await f.list(f.kiko)).shown.filter(photo => photo.onTV))]
  }
  for (const reading of [{ on: 'app', app: 'Netflix', live: false }, { on: 'off', app: null, live: false }, { on: 'hafaTV', app: null, live: true, game: 'on' }]) {
    Object.assign(tv.reading, reading)
    assert.deepEqual(await onTV(), ['', []], reading.on)
  }
  Object.assign(tv.reading, { on: 'hafaTV', app: null, live: true, game: undefined })
  assert.deepEqual(await onTV(), [shown[0].id, [shown[0].id]])
  tv.down = true
  await onTV()
  assert.deepEqual(await onTV(), ['', []], 'nobody can ask the TV')
  tv.down = false
  tv.waits = () => new Promise(resolve => setTimeout(resolve, 1800))
  f.advance(1500)
  const asked = performance.now()
  assert.equal((await askList(f, f.kiko)).headers['hafa-on-tv'], '')
  assert.ok(performance.now() - asked < 1700, 'the photos don’t wait for a TV service that hangs')
  tv.waits = null
  f.advance(20_000)
  const old = await askList(f, f.ana, mark)
  assert.deepEqual([old.status, old.headers['hafa-on-tv']], [304, ''], 'the TV hasn’t said anything for a while')
})

test('every change to a photo, an album or who added it gives a new list', async t => {
  const f = await library(t, { count: 12, stateOf: index => index < 8 ? 'shown' : ['hidden', 'waiting', 'skipped'][index % 3] })
  let mark = await markOf(f, f.ana)
  const changed = async what => {
    const reply = await askList(f, f.ana, mark)
    assert.equal(reply.status, 200, what)
    assert.notEqual(reply.headers.etag, mark, what)
    mark = reply.headers.etag
    assert.equal((await askList(f, f.ana, mark)).status, 304, 'settled after: ' + what)
    return reply.data
  }
  const act = async (what, path, data) => {
    const reply = await f.ask(f.ana, path, data)
    assert.equal(reply.status, 200, what)
    return changed(what)
  }
  const some = (await f.list()).shown.slice(0, 2)
  const refs = photos => ({ photos: photos.map(({ id, version }) => ({ id, version })) })
  let list = await act('hide', '/api/photos/many/hide', refs(some))
  list = await act('bring back', '/api/photos/many/restore', refs(list.hidden.filter(({ id }) => ids(some).includes(id))))
  list = await act('delete', '/api/photos/many/delete', refs([list.shown[0]]))
  assert.equal(list.deleted.length, 1)
  await act('check', '/api/photos/' + list.waiting[0].id + '/show', { version: list.waiting[0].version })
  const album = `/api/albums/${albumId(0)}/photos`
  const without = list.shown.filter(photo => !photo.albums.includes(albumId(0)))
  await act('into an album', album, { add: [without[0].id] })
  await act('out of an album', album, { remove: [without[0].id] })
  const { albums } = await f.list()
  await act('another name for an album', `/api/albums/${albumId(0)}/rename`, { version: albums.find(({ id }) => id === albumId(0)).version, name: 'Lanterns' })
  await act('another name for who added it', '/api/devices/rename', { id: f.ben.id, name: 'Benny' })
  // The days left are in the mark: once a day the page hears of it.
  f.advance(day + hour)
  await until(async () => (await f.list()).deleted.every(photo => photo.daysLeft < 30), 'a day less')
  assert.equal((await changed('a day less')).deleted[0].daysLeft, 29)
})

test('a mark is only good for the person it was given to, with the rights they had', async t => {
  const f = await library(t, { count: 10, stateOf: index => index < 7 ? 'shown' : 'hidden' })
  const lu = person('Lu', 'member')
  const db = new DatabaseSync(join(f.state, 'control.sqlite'))
  await f.stop()
  db.prepare("INSERT INTO devices (id, name, role, token_hash, state, created, last_seen, rights) VALUES (?, ?, 'member', ?, 'active', ?, ?, 'uploads')")
    .run(lu.id, lu.name, lu.tokenHash, f.now(), f.now())
  db.close()
  await f.start()
  const people = [f.ana, f.ben, f.kiko, lu]
  const replies = await Promise.all(people.map(someone => askList(f, someone)))
  // Everybody hears which photos they sent themselves. The rest is the same.
  const others = ({ data }) => JSON.parse(JSON.stringify(data, (key, value) => key === 'mine' ? undefined : value))
  assert.deepEqual(others(replies[0]), others(replies[1]), 'two owners have the same list')
  assert.deepEqual(others(replies[2]), others(replies[3]), 'and so do two members')
  assert.equal(new Set(replies.map(reply => reply.headers.etag)).size, people.length, 'but never the same mark')
  for (const [asking, someone] of people.entries()) {
    for (const [given, { headers }] of replies.entries()) {
      const reply = await askList(f, someone, headers.etag)
      assert.equal(reply.status, asking === given ? 304 : 200, someone.name + ' with the mark of ' + people[given].name)
      if (asking !== given) assert.deepEqual(reply.data, replies[asking].data)
    }
  }

  // More rights and fewer: each time a whole list, for what they may do now.
  const asMember = replies[2].headers.etag
  await f.right(f.kiko, true)
  const more = await askList(f, f.kiko, asMember)
  assert.equal(more.status, 200)
  assert.ok(more.data.hidden.length)
  await f.right(f.kiko, false)
  const fewer = await askList(f, f.kiko, more.headers.etag)
  assert.equal(fewer.status, 200)
  assert.deepEqual(Object.keys(fewer.data), ['shown', 'albums'])
  // Another right changes nothing in the list, and still gives a new mark.
  assert.equal((await f.ask(f.ana, '/api/devices/right', { id: f.kiko.id, right: 'games', on: true })).status, 200)
  assert.equal((await askList(f, f.kiko, fewer.headers.etag)).status, 200)

  // Nobody gets an answer about the list without access, whatever mark they have.
  const last = await markOf(f, f.kiko)
  assert.equal((await f.ask(f.ana, '/api/devices/remove', { id: f.kiko.id })).status, 200)
  for (const someone of [f.kiko, person('Stranger')]) {
    const reply = await askList(f, someone, last)
    assert.equal(reply.status, 403)
    assert.deepEqual(['etag', 'hafa-on-tv', 'vary'].map(name => reply.headers[name]), [undefined, undefined, undefined])
  }
})

test('the list of photos travels packed for a browser that takes gzip, and no other answer about the family does', async t => {
  const f = await library(t, { count: 40 })
  const plain = await askList(f, f.ana)
  assert.equal(plain.headers['content-encoding'], undefined)
  for (const [accepted, packed] of [['gzip, deflate, br', true], ['br;q=1, GZIP;q=0.5', true], ['br', false], ['gzip;q=0', false], ['identity', false]]) {
    const reply = await askList(f, f.ana, null, { 'Accept-Encoding': accepted })
    assert.equal(reply.headers['content-encoding'], packed ? 'gzip' : undefined, accepted)
    assert.equal(Number(reply.headers['content-length']), reply.bytes.length)
    assert.deepEqual([reply.headers.vary, reply.headers['cache-control'], reply.headers['content-type'], reply.headers.etag],
      ['Accept-Encoding', 'no-store', 'application/json', plain.headers.etag], accepted)
    assert.ok((packed ? gunzipSync(reply.bytes) : reply.bytes).equals(plain.bytes), accepted)
    if (packed) assert.ok(reply.bytes.length < plain.bytes.length / 2)
    assert.equal((await askList(f, f.ana, plain.headers.etag, { 'Accept-Encoding': accepted })).status, 304)
  }
  for (const path of ['/api/now', '/api/albums', '/api/devices', '/api/session']) {
    const reply = await f.ask(f.ana, path, undefined, { 'Accept-Encoding': 'gzip, br' })
    assert.equal(reply.status, 200, path)
    assert.deepEqual(['content-encoding', 'vary', 'etag'].map(name => reply.headers[name]), [undefined, undefined, undefined], path)
  }
})

test('a list that makes no sense is refused whole', async t => {
  const f = await library(t)
  const [photo] = (await f.list()).shown
  for (const photos of [undefined, [], {}, 'all', [null], [{ id: photo.id }], [{ id: 'x', version: 1 }], [{ id: photo.id, version: 0 }],
    [photo, photo], Array.from({ length: 5001 }, (_, index) => ({ id: photoId(index), version: 1 }))]) {
    const reply = await f.ask(f.ana, '/api/photos/many/delete', { photos })
    assert.deepEqual([reply.status, reply.data], [400, { error: 'invalid-photo-list' }])
  }
  assert.equal((await f.list()).shown.length, 6)
})

test('1,000 photos in one request: hide, undo, delete, restore and albums, and the page can still talk meanwhile', { timeout: 300_000 }, async t => {
  const f = await library(t, { count: 1000 })
  const { shown } = await f.list()
  assert.equal(shown.length, 1000)
  const hidden = await f.many(f.ana, 'hide', shown, { allowEmpty: true })
  assert.equal(hidden.data.changed.length, 1000)
  assert.deepEqual([f.onTv(), f.copies()], [[], []])
  const undone = await f.many(f.ana, 'restore', hidden.data.changed)
  assert.equal(undone.data.changed.length, 1000)
  assert.ok(f.onTv().length > 0, 'the TV starts with the photos that are ready')
  assert.equal((await f.list()).shown.length, 1000)
  // A photo hidden while the rest is still on its way never gets there.
  const [first] = (await f.list()).shown
  assert.equal((await f.many(f.ben, 'hide', [first])).data.changed.length, 1)
  assert.ok(!f.onTv().includes(first.id))
  await until(() => f.onTv().length === 999, 'every photo is back on the TV')
  assert.deepEqual(f.copies(), [...f.onTv()].sort())

  const current = (await f.list()).shown
  const added = await f.ask(f.ana, `/api/albums/${albumId(1)}/photos`, { add: ids(current) })
  assert.equal(added.data.albums.find(album => album.id === albumId(1)).photos, 1000)
  const deleted = (await f.many(f.ana, 'delete', current, { allowEmpty: true })).data.changed
  assert.equal((await f.list()).deleted.length, 999)
  assert.equal((await f.many(f.ana, 'undelete', deleted)).data.changed.length, 999)
  assert.equal((await f.list()).albums.find(album => album.id === albumId(1)).photos, 1000)
})

test('an album answer says which photos it changed, so an undo touches only those', async t => {
  const f = await library(t)
  const path = `/api/albums/${albumId(0)}/photos`
  const { shown } = await f.list()
  const without = shown.filter(photo => !photo.albums.includes(albumId(0)))
  assert.ok(without.length && without.length < shown.length)
  assert.deepEqual((await f.ask(f.ana, path, { add: ids(shown) })).data.changed, ids(without))
  assert.deepEqual((await f.ask(f.ana, path, { remove: ids(without) })).data.changed, ids(without))
  assert.deepEqual((await f.list()).shown.map(photo => photo.albums), shown.map(photo => photo.albums))
})

test('owners see who added a photo and which came from the photo library; members do not', async t => {
  const f = await library(t)
  const seen = new Map((await f.list()).shown.map(photo => [photo.id, photo]))
  const names = { [f.ana.id]: 'Ana', [f.ben.id]: 'Ben', [f.kiko.id]: 'Kiko' }
  for (const { id, actor, source } of f.photos) {
    assert.equal(seen.get(id).addedBy, names[actor])
    assert.equal(seen.get(id).fromLibrary, source === 'immich' ? true : undefined)
  }
  for (const photo of (await f.list(f.kiko)).shown) {
    assert.deepEqual(Object.keys(photo).sort(), ['added', 'albums', 'id', 'inRotation', 'onTV', 'state', 'version'])
  }
})

test('turning a photo changes it on the TV too, always from the picture as it was added', async t => {
  const asked = []
  const turned = quarters => plainJpeg(5000 + quarters)
  const settings = {
    async convertPhoto(input) {
      const bytes = Buffer.alloc(4096)
      const { bytesRead } = await input.read(bytes, 0, bytes.length, 0)
      const quarters = { 1: 0, 6: 1, 3: 2, 8: 3 }[bytes.readUInt16BE(2 + 28)]
      asked.push([quarters, Buffer.concat([bytes.subarray(0, 2), bytes.subarray(2 + 36, bytesRead)])])
      return { ok: true, photo: turned(quarters), thumbnail: turned(quarters) }
    }
  }
  const f = await library(t, { settings })
  const [photo] = (await f.list()).shown
  const original = plainJpeg(f.photos.findIndex(({ id }) => id === photo.id))
  const turn = (someone, version, to) => f.ask(someone, `/api/photos/${photo.id}/turn`, { version, to })
  const picture = async () => (await f.ask(f.kiko, `/api/photos/${photo.id}/full`)).bytes
  const onTv = () => f.onTv().map(file => readFileSync(join(f.publishedDir, 'photos', file + '.jpg')))
  assert.equal((await turn(f.kiko, photo.version, 'right')).status, 403)
  assert.equal((await turn(f.ana, photo.version, 'up')).status, 400)

  const right = await turn(f.ana, photo.version, 'right')
  assert.deepEqual([right.status, right.data], [200, { id: photo.id, state: 'shown', version: photo.version + 1 }])
  assert.deepEqual(await picture(), turned(1))
  assert.equal((await f.list(f.kiko)).shown.find(({ id }) => id === photo.id).turned, 1)
  assert.deepEqual((await f.ask(f.kiko, `/api/photos/${photo.id}/thumb?turned=1`)).bytes, turned(1))
  assert.equal((await f.ask(f.kiko, `/api/photos/${photo.id}/thumb?turned=9`)).status, 404)
  assert.ok(onTv().some(bytes => bytes.equals(turned(1))))
  assert.ok(!f.onTv().includes(photo.id), 'under a new name, so the TV loads it')
  assert.equal((await f.list()).shown.find(({ id }) => id === photo.id).inRotation, true)
  const stale = await turn(f.ben, photo.version, 'right')
  assert.deepEqual([stale.status, stale.data.current], [409, right.data])
  assert.equal((await turn(f.ben, right.data.version, 'right')).status, 200)
  assert.deepEqual(asked, [[1, original], [2, original]])
  assert.equal(f.files().length, 14, 'the first turn is gone')

  // It stays turned after a restart, and while deleted nobody else can reach it.
  await f.stop()
  await f.start()
  assert.deepEqual(await picture(), turned(2))
  const file = f.files().map(name => name.slice(0, 32)).find(id => !f.photos.some(photo => photo.id === id))
  const now = (await f.list()).shown.find(({ id }) => id === photo.id)
  const [deleted] = (await f.many(f.ana, 'delete', [now])).data.changed
  assert.ok(!f.copies().includes(file))
  for (const id of [photo.id, file]) assert.equal((await f.ask(f.kiko, `/api/photos/${id}/full`)).status, 404)
  assert.equal((await turn(f.ana, deleted.version, 'left')).status, 409)
  const [back] = (await f.many(f.ana, 'undelete', [deleted])).data.changed
  assert.deepEqual(await picture(), turned(2))

  // Turned files that got lost: the photo shows as it was added, not as missing.
  rmSync(join(f.state, 'photos', file + '.jpg'))
  await until(() => f.onTv().includes(photo.id), 'the original plays')
  assert.deepEqual(await picture(), original)
  assert.equal((await f.list()).shown.find(({ id }) => id === photo.id).turned, undefined)
  assert.equal((await turn(f.ana, back.version, 'left')).status, 200)
  assert.deepEqual(await picture(), turned(3), 'one turn from what everybody sees')
  const last = await turn(f.ana, back.version + 1, 'right')
  assert.equal(asked.length, 3, 'all the way back needs no new file')
  assert.deepEqual(await picture(), original)
  assert.equal(f.files().length, 12)
  await f.many(f.ana, 'remove', (await f.many(f.ana, 'delete', [last.data])).data.changed)
  assert.equal(f.files().length, 10)
})

test('a TV that says itself what is in front names a turned photo by its file, and the page and the library know which one it is', async t => {
  const f = await library(t, { count: 3, settings: { convertPhoto: () => ({ ok: true, photo: plainJpeg(5000), thumbnail: plainJpeg(5000) }) } })
  await tvService(t, f.statusDir)
  const [photo] = (await f.list()).shown
  assert.equal((await f.ask(f.ana, `/api/photos/${photo.id}/turn`, { version: photo.version, to: 'right' })).status, 200)
  const { setId, photos } = parseManifest(readFileSync(join(f.publishedDir, 'manifest.json')))
  const file = photos.find(id => !f.photos.some(photo => photo.id === id))
  const other = photos.find(id => id !== file)
  writeFileSync(join(f.statusDir, 'now.json'), JSON.stringify({ v: 1, setId, photos: [other, file], updatedAt: f.now(), front: file }), { mode: 0o640 })
  const now = (await f.ask(f.ana, '/api/now')).data
  assert.deepEqual([ids(now.photos), now.played.on], [[photo.id], photo.id])
  assert.deepEqual(ids((await f.list()).shown.filter(photo => photo.onTV)), [photo.id])
})

test('turning the only photo on the TV never leaves the TV without a photo, and hiding it still takes it off', async t => {
  const lists = []
  let saved = 0
  let listAtSave
  const f = await library(t, { count: 1, settings: {
    convertPhoto: () => ({ ok: true, photo: plainJpeg(5000), thumbnail: plainJpeg(5000) }),
    photoCheckpoint(stage) {
      if (stage === 'manifest-renamed') lists.push(f.onTv())
      if (stage === 2) listAtSave = f.onTv()
      if (stage === 3) saved++
    }
  } })
  let [photo] = (await f.list()).shown
  const turn = to => f.ask(f.ana, `/api/photos/${photo.id}/turn`, { version: photo.version, to })
  lists.length = 0
  for (const to of ['right', 'right', 'left', 'left']) photo = (await turn(to)).data
  assert.equal(lists.length, 4)
  assert.ok(lists.every(list => list.length === 1), JSON.stringify(lists))
  assert.deepEqual(f.onTv(), [photo.id])

  // The new file can't get to the TV yet, so the TV still has the one from before the turn.
  photo = (await turn('right')).data
  const [before] = f.onTv()
  const copies = join(f.publishedDir, 'photos')
  const { mode } = statSync(copies)
  chmodSync(copies, 0o500)
  const waiting = []
  saved = 0
  try {
    waiting.push(turn('right'))
    await until(() => saved === 1, 'the turn is saved')
    assert.deepEqual(f.onTv(), [before])
    waiting.push(f.many(f.ana, 'hide', [{ ...photo, version: photo.version + 1 }], { allowEmpty: true }))
    await until(() => f.onTv().length === 0, 'the hidden photo leaves the TV')
  } finally { chmodSync(copies, mode) }
  assert.deepEqual(listAtSave, [], 'gone before the change is saved')
  assert.equal((await Promise.all(waiting))[1].status, 200)
  assert.deepEqual([f.onTv(), f.copies()], [[], []])
})

test('a turn sent again turns once, and one by somebody who may not any more does nothing', async t => {
  let converting = 0
  let during = () => {}
  const f = await library(t, { settings: { async convertPhoto() {
    converting++
    await during()
    return { ok: true, photo: plainJpeg(5000), thumbnail: plainJpeg(5000) }
  } } })
  const [photo, other] = (await f.list()).shown
  const turn = ({ id, version }, number) => f.ask(f.kiko, `/api/photos/${id}/turn`, { version, to: 'right' }, { 'Hafa-Change': number.repeat(32) })
  await f.right(f.kiko, true)
  const replies = await Promise.all([turn(photo, 'a'), turn(photo, 'a')])
  replies.push(await turn(photo, 'a'))
  assert.deepEqual(replies.map(({ status, data }) => [status, data.version]), Array(3).fill([200, photo.version + 1]))
  assert.equal(converting, 1)

  during = () => f.right(f.kiko, false)
  assert.equal((await turn(other, 'b')).status, 403)
  assert.equal(converting, 2)
  assert.equal((await f.list()).shown.find(({ id }) => id === other.id).turned, undefined)
  assert.equal(f.files().length, 14, 'only the first turn left files')
})

test('a turn that fails leaves the photo and its files as they were', async t => {
  const f = await library(t, { settings: { convertPhoto: () => ({ ok: false, reason: 'damaged' }) } })
  const [photo] = (await f.list()).shown
  assert.equal((await f.ask(f.ana, `/api/photos/${photo.id}/turn`, { version: photo.version, to: 'left' })).status, 422)
  assert.deepEqual((await f.list()).shown[0].version, photo.version)
  assert.equal(f.files().length, 12)
})

test('a power cut around a delete never leaves the photo on the TV, and never loses a file that is still wanted', async t => {
  const f = await library(t)
  const { shown } = await f.list()
  await f.stop()
  let armed = false
  const cuts = []
  const settings = {
    photoCheckpoint(stage) {
      if (!armed) return
      const root = join(f.root, 'cut-' + cuts.length)
      for (const folder of ['state', 'published']) cpSync(join(f.root, folder), join(root, folder), { recursive: true, filter: path => !path.endsWith('.sock') })
      cuts.push({ stage, root })
    }
  }
  await f.start(settings)
  armed = true
  const { changed } = (await f.many(f.ana, 'delete', shown.slice(0, 2))).data
  const deletes = cuts.length
  await f.many(f.ana, 'remove', changed)
  armed = false
  assert.ok(deletes >= 5 && cuts.length > deletes)
  for (const [index, { stage, root }] of cuts.entries()) {
    const config = { ...f.config, state: join(root, 'state'), publishedDir: join(root, 'published') }
    const playing = parseManifest(readFileSync(join(config.publishedDir, 'manifest.json'))).photos
    const control = await startControl(config)
    try {
      const list = (await ask(control, f.ana, '/api/photos')).data
      const wanted = [...list.shown, ...list.deleted]
      assert.ok(wanted.every(photo => !photo.fileMissing), `${index} ${stage}`)
      if (index < deletes) assert.equal(wanted.length, 6)
      // The TV plays on while the server is down, so a deleted photo was gone from there first.
      assert.ok(list.deleted.every(({ id }) => !playing.includes(id)), `${index} ${stage}`)
      assert.deepEqual([...parseManifest(readFileSync(join(config.publishedDir, 'manifest.json'))).photos].sort(), ids(list.shown))
      assert.equal(readdirSync(join(config.state, 'photos')).length, wanted.length * 2)
    } finally { await control.close() }
  }
})

// Which colour each corner of a picture has, read from the pixels themselves.
function corners(made, jpeg) {
  const from = join(made.root, 'corners.jpg')
  const to = join(made.root, 'corners.bmp')
  writeFileSync(from, jpeg)
  execFileSync('sips', ['-s', 'format', 'bmp', from, '--out', to], { stdio: 'ignore' })
  const bmp = readFileSync(to)
  const start = bmp.readUInt32LE(10)
  const width = bmp.readInt32LE(18)
  const height = bmp.readInt32LE(22)
  const bytes = bmp.readUInt16LE(28) / 8
  const row = Math.ceil(width * bytes / 4) * 4
  const colour = (x, y) => {
    const at = start + (height > 0 ? height - 1 - y : y) * row + x * bytes
    const [blue, green, red] = bmp.subarray(at, at + 3).map(value => value > 128 ? 1 : 0)
    return { '1,0,0': 'red', '0,1,0': 'green', '0,0,1': 'blue', '1,1,1': 'white' }[[red, green, blue]]
  }
  const tall = Math.abs(height)
  return { size: [width, tall], corners: [[8, 8], [width - 9, 8], [8, tall - 9], [width - 9, tall - 9]].map(([x, y]) => colour(x, y)) }
}

test('the real converter turns a photo the way the button says, and back to exactly the first picture', {
  skip: process.platform !== 'darwin' && !process.env.HAFATV_PHOTO_CONVERT
}, async t => {
  const converterPath = process.env.HAFATV_PHOTO_CONVERT ?? realpathSync('MacPairing/.build/debug/hafa-photo-convert')
  // 128 across, 64 down: red and green on top, blue and white below.
  const [width, height] = [128, 64]
  const bmp = Buffer.alloc(54 + width * height * 3)
  bmp.write('BM')
  for (const [at, value] of [[2, bmp.length], [10, 54], [14, 40], [18, width], [22, height]]) bmp.writeUInt32LE(value, at)
  bmp.writeUInt16LE(1, 26)
  bmp.writeUInt16LE(24, 28)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [left, top] = [x < width / 2, y < height / 2]
      const [red, green, blue] = top ? (left ? [255, 0, 0] : [0, 255, 0]) : (left ? [0, 0, 255] : [255, 255, 255])
      bmp.set([blue, green, red], 54 + ((height - 1 - y) * width + x) * 3)
    }
  }
  const f = await library(t, { count: 1, converterPath })
  const source = join(f.root, 'source.bmp')
  const picture = join(f.root, 'source.jpg')
  writeFileSync(source, bmp)
  execFileSync('sips', ['-s', 'format', 'jpeg', source, '--out', picture], { stdio: 'ignore' })
  const sent = await f.ask(f.ana, '/api/photos/upload/' + 'ab'.repeat(16), readFileSync(picture))
  assert.equal(sent.status, 200, JSON.stringify(sent.data))
  const { id } = sent.data.photo
  const now = async () => {
    const list = await f.list()
    const photo = list.shown.find(photo => photo.id === id)
    const full = await f.ask(f.ana, `/api/photos/${id}/full`)
    const thumb = await f.ask(f.ana, `/api/photos/${id}/thumb`)
    assert.deepEqual([full.status, thumb.status], [200, 200])
    assert.deepEqual(corners(f, thumb.bytes).corners, corners(f, full.bytes).corners)
    return { photo, bytes: full.bytes, ...corners(f, full.bytes) }
  }
  const first = await now()
  assert.deepEqual([first.size, first.corners], [[128, 64], ['red', 'green', 'blue', 'white']])
  const turn = async (version, to) => assert.equal((await f.ask(f.ana, `/api/photos/${id}/turn`, { version, to })).status, 200)

  await turn(first.photo.version, 'right')
  const right = await now()
  assert.deepEqual([right.size, right.corners], [[64, 128], ['blue', 'red', 'white', 'green']])
  await turn(right.photo.version, 'right')
  const over = await now()
  assert.deepEqual([over.size, over.corners], [[128, 64], ['white', 'blue', 'green', 'red']])
  await turn(over.photo.version, 'right')
  const left = await now()
  assert.deepEqual([left.size, left.corners], [[64, 128], ['green', 'white', 'red', 'blue']])
  await turn(left.photo.version, 'right')
  assert.ok((await now()).bytes.equals(first.bytes))
})
