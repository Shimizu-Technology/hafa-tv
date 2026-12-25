// "Show on the TV now" on the control server: who may ask, which photos, when the TV takes it,
// what the page is told, and how the request leaves the manifest again.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import {
  parseManifest, serializeManifest, serializeNowStatus, SHOW_LIFE_MS, SHOW_MISSED_MS
} from '../published-manifest.mjs'
import { albumId, ask, configuration, makeFolders, oldLibrary, person, photoId } from './photo-library.fixture.mjs'
import { startControl } from './server.mjs'

const hafaTv = { on: 'hafaTV', app: null, live: true, busy: false }

// The TV service's socket, answering what's on. `tv.reading` can change at any time, and
// `tv.down` makes it refuse to answer.
async function tvService(t, statusDir) {
  const tv = { reading: { ...hafaTv }, down: false, asked: 0 }
  const server = createServer(socket => {
    socket.on('error', () => {}).setEncoding('utf8').once('data', async line => {
      const { command } = JSON.parse(line)
      tv.asked++
      await tv.waits?.()
      if (tv.down || command !== 'state') return socket.destroy()
      const { on, app, live, busy, age = 0, game } = tv.reading
      socket.end(JSON.stringify({
        state: {
          reading: { on, app, age }, live, busy, actions: ['return'], pause: null, last: null,
          ...(game ? { game } : {})
        }
      }) + '\n')
    })
  })
  await new Promise(resolve => server.listen(join(statusDir, 'tv.sock'), resolve))
  chmodSync(join(statusDir, 'tv.sock'), 0o660)
  t.after(() => new Promise(resolve => server.close(resolve)))
  return tv
}

async function library(t, { count = 6, stateOf = () => 'shown', socket = true } = {}) {
  const made = makeFolders()
  const ana = person('Ana')
  const ben = person('Ben')
  const kiko = person('Kiko', 'member')
  const lei = person('Lei', 'member')
  const photos = oldLibrary(made, { count, stateOf, people: [ana, ben, kiko, lei] })
  let time = Date.now()
  let ran = 0
  let control
  const tv = socket ? await tvService(t, made.statusDir) : null
  const manifest = () => parseManifest(readFileSync(join(made.publishedDir, 'manifest.json')))
  const f = {
    ...made, photos, ana, ben, kiko, lei, tv, manifest,
    get control() { return control },
    now: () => time,
    advance(ms) { time += ms; ran += ms },
    moveClock(ms) { time += ms }, // Somebody sets the clock. No time goes by.
    async start() {
      control = await startControl(configuration(made), { now: () => time, ran: () => ran })
    },
    async stop() { await control?.close() },
    ask: (someone, path, data, headers) => ask(control, someone, path, data, headers),
    show: (someone, photo, headers) => ask(control, someone, '/api/tv/show', { photo }, headers),
    showing: async (someone = ana) => (await ask(control, someone, '/api/tv/showing')).data.show,
    copies: () => readdirSync(join(made.publishedDir, 'photos')).map(name => name.slice(0, 32)).sort(),
    // What the TV says it shows, about the manifest as it is now.
    report(ids, { setId = manifest().setId, updatedAt = time } = {}) {
      const path = join(made.statusDir, 'now.json')
      writeFileSync(path, serializeNowStatus({ setId, photos: ids, updatedAt }), { mode: 0o640 })
      chmodSync(path, 0o640)
    },
    unreport() { rmSync(join(made.statusDir, 'now.json'), { force: true }) },
    // A new reading of the TV, as the page would get it a second later.
    async tvNow(reading) {
      Object.assign(tv.reading, reading)
      f.advance(1_100)
    }
  }
  t.after(async () => {
    await f.stop()
    rmSync(made.root, { recursive: true, force: true })
  })
  await f.start()
  for (const member of [kiko, lei]) {
    assert.equal((await f.ask(ana, '/api/devices/right', { id: member.id, right: 'tv', on: member === kiko })).status, 200)
  }
  return f
}

async function until(check, what) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await delay(50)
  }
  assert.fail('never happened: ' + what)
}

test('a photo goes on the TV only while Hafa TV is on the screen and showing photos, and nothing waits for later', async t => {
  const f = await library(t)
  const [first] = f.photos
  const before = f.manifest()
  for (const [reading, word] of [
    [{ on: 'off', live: false }, 'off'],
    [{ on: 'otherInput', live: false }, 'otherInput'],
    [{ on: 'unreachable', live: false }, 'unreachable'],
    [{ on: 'needsPairing', live: false }, 'needsPairing'],
    [{ on: 'app', app: 'YouTube', live: false }, 'notLive'],
    [{ on: 'hafaTV', app: null, live: false }, 'notLive'],
    [{ on: 'hafaTV', live: true, game: 'on' }, 'notLive'],
    [{ on: 'hafaTV', live: true, game: undefined, busy: true }, 'busy'],
    [{ busy: false, age: 9_000 }, 'unreachable']
  ]) {
    await f.tvNow(reading)
    f.report([first.id])
    const reply = await f.show(f.ben, first.id)
    assert.deepEqual([reply.status, reply.data], [200, { refused: word }], JSON.stringify(reading))
  }
  f.advance(61_000) // Ten TV actions a minute.
  await f.tvNow({ ...hafaTv, age: 0 })
  f.unreport()
  assert.deepEqual((await f.show(f.ben, first.id)).data, { refused: 'notShowing' }, 'Hafa TV is on but shows no photos')
  f.report([first.id], { updatedAt: f.now() - 16_000 })
  assert.deepEqual((await f.show(f.ben, first.id)).data, { refused: 'notShowing' }, 'an old report counts for nothing')
  f.tv.down = true
  f.advance(6_000)
  assert.deepEqual((await f.show(f.ben, first.id)).status, 503)
  assert.equal(f.manifest().setId, before.setId, 'nothing was written for any of them')
  assert.equal(f.manifest().show, null)
  assert.equal(await f.showing(), null)
})

test('the request goes into the manifest beside the same photos, and the page follows it until the TV says it is over', async t => {
  const f = await library(t)
  const [, second, third] = f.photos
  f.report([second.id])
  const before = f.manifest()
  const reply = await f.show(f.kiko, third.id)
  assert.equal(reply.status, 200)
  const { request } = reply.data.sent
  assert.deepEqual(reply.data, { sent: { request, photo: third.id, state: 'sent', age: 0 } })
  const after = f.manifest()
  assert.deepEqual(after.show, { photo: third.id, request, at: f.now() })
  assert.deepEqual(after.photos, before.photos)
  assert.equal(after.photosId, before.photosId, 'the photos on the TV stay as they are')
  assert.notEqual(after.setId, before.setId)

  // The TV's report about the manifest from before doesn't count, either way.
  f.report([third.id], { setId: before.setId })
  assert.equal((await f.showing()).state, 'sent')
  f.report([second.id, third.id])
  assert.deepEqual(await f.showing(), { request, photo: third.id, state: 'on', age: 0 })
  assert.equal((await f.ask(f.ana, '/api/photos')).data.shown.find(photo => photo.id === third.id).onTV, true)
  f.advance(31_000)
  f.report([third.id, second.id])
  assert.equal((await f.showing()).state, 'on')
  f.report([second.id, f.photos[0].id])
  assert.equal((await f.showing()).state, 'over')
  f.report([third.id])
  assert.equal((await f.showing()).state, 'on', 'the same photo coming round in the show is on the TV again')
  f.advance(SHOW_LIFE_MS)
  await until(() => f.manifest().show === null, 'the request leaves the manifest')
  assert.equal(f.manifest().photosId, before.photosId)
  assert.equal((await f.showing()).state, 'over')
  assert.equal((await f.ask(f.lei, '/api/tv/showing')).status, 403, 'only who may control the TV')
})

test('a TV that never shows it (an older one, or one that restarted) is told apart, and the request is taken back', async t => {
  const f = await library(t)
  f.report([f.photos[0].id])
  const { request } = (await f.show(f.ana, f.photos[1].id)).data.sent
  f.advance(SHOW_MISSED_MS - 1)
  f.report([f.photos[0].id])
  assert.equal((await f.showing()).state, 'sent')
  f.advance(1)
  assert.deepEqual(await f.showing(), { request, photo: f.photos[1].id, state: 'missed', age: SHOW_MISSED_MS })
  await until(() => f.manifest().show === null, 'a missed request leaves the manifest')
  f.report([f.photos[1].id])
  assert.equal((await f.showing()).state, 'missed', 'once missed, a late report changes nothing')
})

test('asking again for the same photo is the same request, another photo replaces it, and Hafa-Change makes a resend one', async t => {
  const f = await library(t)
  f.report([f.photos[0].id])
  const number = { 'Hafa-Change': 'c'.repeat(32) }
  const first = await f.show(f.ana, f.photos[1].id, number)
  const again = await f.show(f.ana, f.photos[1].id, number)
  assert.deepEqual(again.data, first.data, 'a resend gets the answer it would have had')
  const tapped = await f.show(f.ben, f.photos[1].id)
  assert.equal(tapped.data.sent.request, first.data.sent.request, 'a second tap while it is on its way changes nothing')
  const at = f.manifest().show.at
  f.advance(2_000)
  const other = await f.show(f.ben, f.photos[2].id)
  assert.notEqual(other.data.sent.request, first.data.sent.request)
  assert.deepEqual(f.manifest().show, { photo: f.photos[2].id, request: other.data.sent.request, at: at + 2_000 })
  assert.equal((await f.showing()).request, other.data.sent.request)
})

test('only a photo that may be on the TV now, and only for whoever may control the TV', async t => {
  const f = await library(t, { count: 8, stateOf: index => ['shown', 'hidden', 'waiting', 'skipped', 'shown', 'shown', 'shown', 'shown'][index] })
  const [shown, hidden, waiting, skipped, gone, , deleted] = f.photos
  assert.equal((await f.ask(f.ana, `/api/photos/${deleted.id}/delete`, { version: deleted.version })).status, 200)
  f.report([shown.id])
  unlinkSync(join(f.state, 'photos', gone.id + '.jpg'))
  for (const [photo, word] of [[hidden, 'photoHidden'], [waiting, 'photoWaiting'], [skipped, 'photoWaiting'], [gone, 'photoMissing']]) {
    assert.deepEqual((await f.show(f.ana, photo.id)).data, { refused: word }, word)
  }
  assert.deepEqual((await f.show(f.ben, deleted.id)).data, { refused: 'photoDeleted' })
  assert.equal((await f.show(f.ben, photoId(99))).status, 404)
  assert.equal((await f.ask(f.ben, '/api/tv/show', { photo: 'x' })).status, 400)
  assert.equal((await f.ask(f.ben, '/api/tv/show', { photo: shown.id, more: 1 })).status, 400)
  // A member who can't see hidden photos isn't told that this one is.
  assert.deepEqual([(await f.show(f.kiko, hidden.id)).status, (await f.show(f.kiko, deleted.id)).status], [404, 404])
  assert.deepEqual((await f.show(f.lei, shown.id)).data, { error: 'access-denied' })
  assert.equal(f.manifest().show, null)
  assert.equal((await f.show(f.kiko, shown.id)).data.sent.photo, shown.id)
})

test('the photo on the TV stays marked while a request goes in and out, but not once the photos change', async t => {
  const f = await library(t)
  const [first, second, third] = f.photos
  const onTV = async () => (await f.ask(f.ana, '/api/photos')).data.shown.filter(photo => photo.onTV).map(photo => photo.id)
  f.report([first.id])
  const { setId } = f.manifest()
  assert.equal((await f.show(f.ana, second.id)).status, 200)
  assert.deepEqual(await onTV(), [first.id], 'the TV has not read the request yet')
  f.advance(1_000)
  assert.equal((await f.show(f.ana, third.id)).status, 200)
  assert.deepEqual(await onTV(), [first.id], 'nor the second one')
  assert.equal((await f.showing()).state, 'sent')
  f.report([third.id])
  assert.equal((await f.showing()).state, 'on')
  f.advance(SHOW_LIFE_MS)
  f.report([second.id])
  await until(() => f.manifest().show === null, 'the request leaves the manifest')
  f.report([second.id], { setId })
  assert.deepEqual(await onTV(), [second.id], 'the same photos, so still true once the request is gone')
  assert.equal((await f.showing()).state, 'over')
  assert.equal((await f.ask(f.ana, `/api/photos/${first.id}/hide`, { version: first.version })).status, 200)
  assert.deepEqual(await onTV(), [], 'other photos now: a report from before counts for nothing')
})

test('a request that cannot be taken out of the manifest does no harm and goes later', async t => {
  const f = await library(t)
  const chosen = await f.ask(f.ana, '/api/tv-choice', { version: 1, mode: 'albums', albums: [albumId(0)] })
  assert.equal(chosen.status, 200)
  const odd = f.photos[1]
  f.report([f.manifest().photos[0]])
  assert.equal((await f.show(f.ana, odd.id)).status, 200)
  f.report([odd.id])
  assert.equal((await f.showing()).state, 'on')
  if (process.getuid() === 0) return t.skip('root can write anywhere')
  chmodSync(f.publishedDir, 0o550) // Nothing can be written there.
  f.advance(SHOW_LIFE_MS)
  f.report([f.manifest().photos[0]])
  await delay(1_500)
  assert.equal((await f.showing()).state, 'over', 'the page knows it is over')
  assert.notEqual(f.manifest().show, null)
  // The server stops there too, and the next one cleans up.
  await f.stop()
  chmodSync(f.publishedDir, 0o750)
  await f.start()
  assert.equal(f.manifest().show, null)
  assert.ok(!f.copies().includes(odd.id))
})

test('a photo the TV had loaded ahead is on only once the TV has read the request', async t => {
  const f = await library(t)
  const [first, second] = f.photos
  f.report([first.id, second.id])
  const reply = await f.show(f.ana, second.id)
  assert.equal(reply.data.sent.state, 'sent')
  assert.equal((await f.showing()).state, 'sent')
  f.advance(SHOW_MISSED_MS)
  assert.equal((await f.showing()).state, 'missed', 'a TV that went quiet never showed it')
})

test('a photo hidden while the TV is being asked stays a secret from a member who may not see hidden ones', async t => {
  const f = await library(t)
  const [first, second] = f.photos
  f.report([first.id])
  f.tv.waits = async () => {
    f.tv.waits = null
    assert.equal((await f.ask(f.ana, `/api/photos/${second.id}/hide`, { version: second.version })).status, 200)
  }
  assert.equal((await f.show(f.kiko, second.id)).status, 404)
  assert.equal(f.manifest().show, null)
})

test('with nothing left that plays, nothing can be put on the TV', async t => {
  const f = await library(t, { count: 2 })
  f.report([f.photos[0].id])
  const chosen = await f.ask(f.ana, '/api/tv-choice', { version: 1, mode: 'albums', albums: [], allowEmpty: true })
  assert.equal(chosen.status, 200)
  assert.deepEqual(f.manifest().photos, [])
  assert.deepEqual((await f.show(f.ana, f.photos[1].id)).data, { refused: 'notShowing' })
})

test('a photo outside the chosen albums gets its file for the show, and the clean-up takes it away afterwards', async t => {
  const f = await library(t, { count: 6 })
  // Album 0 has the even photos, so the odd ones don't play.
  const chosen = await f.ask(f.ana, '/api/tv-choice', { version: 1, mode: 'albums', albums: [albumId(0)] })
  assert.equal(chosen.status, 200)
  const [, odd] = f.photos
  assert.ok(!f.manifest().photos.includes(odd.id))
  assert.ok(!f.copies().includes(odd.id))
  f.report([f.manifest().photos[0]])
  assert.equal((await f.show(f.ana, odd.id)).status, 200)
  assert.equal(f.manifest().show.photo, odd.id)
  assert.ok(f.copies().includes(odd.id), 'the TV can read it')
  assert.ok(!f.manifest().photos.includes(odd.id), 'and it still does not play')
  // Another change cleans the folder meanwhile and keeps it.
  assert.equal((await f.ask(f.ana, `/api/photos/${f.photos[4].id}/hide`, { version: f.photos[4].version })).status, 200)
  assert.ok(f.copies().includes(odd.id))
  f.report([odd.id])
  assert.equal((await f.showing()).state, 'on')
  assert.equal((await f.ask(f.ana, '/api/photos')).data.shown.find(photo => photo.id === odd.id).onTV, true)
  f.advance(SHOW_LIFE_MS)
  await until(() => f.manifest().show === null && !f.copies().includes(odd.id), 'its file leaves with the request')
  assert.deepEqual(f.copies(), [...f.manifest().photos].sort())
})

test('hiding or deleting the photo while it is on takes it off the TV in the same change', async t => {
  const f = await library(t, { count: 6 })
  const list = async () => (await f.ask(f.ana, '/api/photos')).data.shown
  for (const action of ['hide', 'delete']) {
    const photo = (await list()).find(item => f.manifest().photos.includes(item.id))
    f.report([photo.id])
    assert.equal((await f.show(f.ana, photo.id)).status, 200)
    f.report([photo.id])
    assert.equal((await f.showing()).state, 'on')
    const reply = await f.ask(f.ana, `/api/photos/${photo.id}/${action}`, { version: photo.version })
    assert.equal(reply.status, 200, action)
    assert.equal(f.manifest().show, null, action + ' takes the request out before it answers')
    assert.ok(!f.manifest().photos.includes(photo.id))
    f.unreport()
  }
})

test('a restart of the control server never asks again, and a clock that jumps ends the request', async t => {
  const f = await library(t)
  f.report([f.photos[0].id])
  assert.equal((await f.show(f.ana, f.photos[1].id)).status, 200)
  await f.stop()
  assert.notEqual(f.manifest().show, null)
  await f.start()
  assert.equal(f.manifest().show, null, 'the request is gone from the manifest at start')
  assert.equal(await f.showing(), null)

  for (const jump of [SHOW_LIFE_MS + 1_000, -10_000]) {
    f.report([f.photos[0].id])
    await f.tvNow({})
    assert.equal((await f.show(f.ana, f.photos[2].id)).status, 200)
    f.moveClock(jump)
    await until(() => f.manifest().show === null, 'a clock jump of ' + jump + ' ms ends it')
    assert.equal((await f.showing()).state, 'missed')
  }
})

test('a request left in the manifest by a version that was rolled back is taken out by this one at start', async t => {
  const f = await library(t)
  await f.stop()
  const old = f.manifest()
  const path = join(f.publishedDir, 'manifest.json')
  writeFileSync(path, serializeManifest({
    revision: old.revision + 1, photos: [...old.photos], seconds: old.seconds,
    show: { photo: old.photos[0], request: 'a'.repeat(32), at: f.now() }
  }))
  chmodSync(path, 0o640)
  assert.notEqual(f.manifest().show, null)
  await f.start()
  assert.equal(f.manifest().show, null)
  assert.deepEqual(f.manifest().photos, old.photos)
  assert.ok(existsSync(path))
})

test('a replacement that cannot be saved leaves the request before it alone, and no file behind', async t => {
  const f = await library(t)
  assert.equal((await f.ask(f.ana, '/api/tv-choice', { version: 1, mode: 'albums', albums: [albumId(0)] })).status, 200)
  const [first, odd, second] = f.photos
  f.report([first.id])
  const { request } = (await f.show(f.ana, second.id)).data.sent
  f.report([second.id])
  assert.equal((await f.showing()).state, 'on')
  if (process.getuid() === 0) return t.skip('root can write anywhere')
  chmodSync(f.publishedDir, 0o550) // Nothing can be written there.
  f.advance(2_000)
  assert.equal((await f.show(f.ana, odd.id)).status, 503)
  assert.ok(f.copies().includes(odd.id), 'its file was already copied')
  chmodSync(f.publishedDir, 0o750)
  f.report([second.id])
  assert.deepEqual([(await f.showing()).request, (await f.showing()).state], [request, 'on'])
  await until(() => !f.copies().includes(odd.id), 'the file of the request that failed leaves')
  assert.equal(f.manifest().show.request, request, 'the one on the TV is still asked for')
})

test('what is on now goes with whether the TV itself says so, for everybody and in one word', async t => {
  const f = await library(t)
  f.report([f.photos[0].id]) // The photo page's own report stays behind when the TV goes to something else.
  const showing = async someone => (await f.ask(someone, '/api/now')).data.showing
  for (const [reading, answer] of [
    [{ on: 'hafaTV', app: null, live: true }, true],
    [{ on: 'hafaTV', live: false }, false],
    [{ on: 'app', app: 'Netflix' }, false],
    [{ on: 'off', app: null }, false],
    [{ on: 'hafaTV', live: true, game: 'on' }, false],
    [{ game: undefined, age: 60_000 }, null]
  ]) {
    await f.tvNow(reading)
    for (const someone of [f.ana, f.kiko, f.lei]) assert.equal(await showing(someone), answer, JSON.stringify(reading))
  }
  await f.tvNow({ age: 0 })
  assert.equal(await showing(f.lei), true)
  f.tv.down = true
  f.advance(1_000)
  assert.equal(await showing(f.lei), true, 'one hiccup')
  f.advance(1_000)
  assert.equal(await showing(f.lei), null, 'nobody answers')
  assert.deepEqual((await f.ask(f.ana, '/api/tv')).data, { available: false, state: null })
  f.tv.down = false
  f.advance(1_000)
  assert.equal(await showing(f.lei), true)
})
