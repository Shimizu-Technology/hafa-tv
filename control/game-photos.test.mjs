import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs, {
  chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync
} from 'node:fs'
import { request } from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import {
  createGamePhotosReader, GAME_LIST_LIFE_MS, GAME_PHOTO_WIDTHS, gamePhotoFile, MAX_GAME_PHOTOS, parseGameList
} from '../games-photos.mjs'
import { drawing, drawnPictures, withComment } from '../games-photos.fixture.mjs'
import { syntheticPhotoId } from '../published.fixture.mjs'
import { hash, token } from './devices.mjs'
import { validGamePhotosConfig } from './game-photos.mjs'
import { startControl } from './server.mjs'

let root, tlsDirectory
let fixtureIndex = 0
before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ht-games-')))
  tlsDirectory = join(root, 'tls')
  mkdirSync(tlsDirectory, { mode: 0o750 })
  const config = join(tlsDirectory, 'openssl.cnf')
  writeFileSync(config, '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\n')
  execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1', '-out', join(tlsDirectory, 'cert.pem'), '-keyout', join(tlsDirectory, 'key.pem')],
  { stdio: 'ignore' })
  const identity = join(tlsDirectory, 'identity.pem')
  writeFileSync(identity, Buffer.concat(['cert.pem', 'key.pem'].map(name => readFileSync(join(tlsDirectory, name)))))
  chmodSync(identity, 0o640)
})
after(() => { if (root) rmSync(root, { recursive: true, force: true }) })

const uid = process.geteuid()
const gid = process.getegid()
const [stored] = drawnPictures(1, 64, 48).slice(-1)

function configuration(overrides) {
  const index = ++fixtureIndex
  const [publishedDir, statusDir, gamePhotosDir] = ['published-', 'status-', 'games-'].map(name => {
    const dir = join(root, name + index)
    mkdirSync(dir)
    chmodSync(dir, 0o750)
    return dir
  })
  return {
    state: join(root, 'state-' + index), name: 'localhost', port: 0, interface: process.platform === 'darwin' ? 'lo0' : 'lo',
    tlsDirectory, tlsUid: uid, tlsGid: gid, publishedDir, statusDir, sharedGid: gid, statusUid: uid,
    gamePhotosDir, gamePhotosGid: gid, ...overrides
  }
}

const actor = role => ({ id: randomUUID(), role, browser: '__Host-hafa=' + token() })
const database = config => new DatabaseSync(join(config.state, 'control.sqlite'))
function query(config, job) {
  const db = database(config)
  try { return job(db) } finally { db.close() }
}

async function seed(config, states, actors) {
  await (await startControl({ ...config, private: true })).close()
  return query(config, db => {
    const add = db.prepare("INSERT INTO photos VALUES (?, ?, 'fixture', ?, ?, 1, NULL, ?)")
    for (const { id, role, browser } of actors) {
      db.prepare("INSERT INTO devices VALUES (?, 'Test device', ?, ?, 'active', ?, ?)")
        .run(id, role, hash(browser.slice('__Host-hafa='.length)), Date.now(), Date.now())
    }
    return states.map((state, index) => {
      const id = syntheticPhotoId(index + 1)
      add.run(id, state, hash(id), index, index)
      for (const suffix of ['.jpg', '.thumb.jpg']) {
        writeFileSync(join(config.state, 'photos', id + suffix), stored, { mode: 0o600 })
      }
      return { id, state, version: 1 }
    })
  })
}

function client({ origin, port }) {
  const call = (path, actor, body) => new Promise((resolve, reject) => {
    const bytes = body === undefined ? undefined : JSON.stringify(body)
    const req = request({
      host: '127.0.0.1', port, path, method: bytes ? 'POST' : 'GET', rejectUnauthorized: false,
      headers: {
        Host: new URL(origin).host, Cookie: actor.browser,
        ...(bytes && { Origin: origin, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bytes) })
      }
    }, async response => {
      try {
        const parts = []
        for await (const part of response) parts.push(part)
        resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(parts)) })
      } catch (error) { reject(error) }
    })
    req.on('error', reject)
    req.end(bytes)
  })
  return {
    list: async who => (await call('/api/photos', who)).data,
    change: (who, photo, action) => call(`/api/photos/${photo.id}/${action}`, who, { version: photo.version }),
    use: (who, photo, data) => call(`/api/photos/${photo.id}/games`, who, { version: 0, kind: 'person', year: null, ...data }),
    stop: (who, photo, version) => call(`/api/photos/${photo.id}/games-remove`, who, { version }),
    post: (who, path, body) => call(path, who, body)
  }
}

// The converter these tests use draws five pictures. `held` stops it halfway, as a slow Mac would.
function drawingConverter() {
  const state = { calls: 0, held: null, make: () => ({ ok: true, pictures: drawnPictures(state.calls) }) }
  state.convert = async (path, { signal }) => {
    assert.ok(readFileSync(path).equals(stored))
    state.calls++
    const reply = state.make()
    if (state.held) await Promise.race([state.held.promise, once(signal, 'abort')])
    return reply
  }
  return state
}

async function until(check, what) {
  for (let i = 0; i < 400; i++) {
    const value = await check()
    if (value) return value
    await delay(10)
  }
  assert.fail('Never happened: ' + what)
}

async function harness(t, states = ['shown'], { config = configuration(), settings } = {}) {
  const owner = actor('owner')
  const member = actor('member')
  const photos = await seed(config, states, [owner, member])
  let time = Date.now()
  const converter = drawingConverter()
  const reports = []
  const h = {
    config, owner, member, photos, converter, reports,
    advance: ms => { time += ms },
    async start(more) {
      h.control = await startControl(config, {
        now: () => time, report: event => reports.push(event), convertGamePhoto: converter.convert, ...settings, ...more
      })
      Object.assign(h, client(h.control))
    },
    // The server keeps its database to itself, so stop it, look or change something, and start again.
    async restart(job) {
      await h.control.close()
      const result = query(config, job)
      await h.start()
      return result
    },
    folder: () => readdirSync(config.gamePhotosDir).sort(),
    reader: createGamePhotosReader({ dir: config.gamePhotosDir, ownerUid: uid, groupGid: gid, now: () => time }),
    game: async photo => {
      const data = await h.list(owner)
      return [...data.shown, ...data.hidden].find(({ id }) => id === photo.id).game
    },
    ready: photo => until(async () => (await h.game(photo))?.state === 'ready', 'photo ready for the games'),
    async mark(photo, name, more) {
      const reply = await h.use(owner, photo, { name, ...more })
      assert.equal(reply.status, 200, JSON.stringify(reply.data))
      await h.ready(photo)
      return reply.data
    }
  }
  t.after(() => h.control?.close())
  await h.start()
  return h
}

// What the games see, and that the folder holds exactly the files for it.
async function gamesSee(h) {
  const list = await h.reader.list()
  const wanted = list.flatMap(({ id }) => GAME_PHOTO_WIDTHS.map((_, step) => gamePhotoFile(id, step)))
  assert.deepEqual(h.folder(), [...wanted, ...(list.length ? ['list.json'] : [])].sort())
  for (const { id } of list) {
    for (const step of GAME_PHOTO_WIDTHS.keys()) assert.ok(await h.reader.photo(id, step), id + ' ' + step)
  }
  return list.map(({ name }) => name).sort()
}

test('a marked photo reaches the games in five widths with an ID of its own, and members learn nothing', async t => {
  const h = await harness(t, ['shown', 'shown'])
  const [photo, other] = h.photos
  assert.deepEqual(h.folder(), [])
  const marked = await h.mark(photo, '  Captain   Test ', { year: 1987 })
  assert.deepEqual(marked, { id: photo.id, game: { kind: 'person', name: 'Captain Test', year: 1987, version: 1, state: 'preparing' } })
  assert.deepEqual(await gamesSee(h), ['Captain Test'])

  const { photos: [entry] } = parseGameList(readFileSync(join(h.config.gamePhotosDir, 'list.json')))
  assert.deepEqual(entry.sizes.map(({ width }) => width), [16, 48, 144, 432, 1280])
  assert.notEqual(entry.id, photo.id)
  for (const name of h.folder()) {
    const bytes = readFileSync(join(h.config.gamePhotosDir, name))
    assert.ok(!name.includes(photo.id) && !bytes.includes(photo.id), 'the library’s ID stays out of the folder')
    const info = lstatSync(join(h.config.gamePhotosDir, name))
    assert.deepEqual([info.mode & 0o7777, info.uid, info.gid], [0o640, uid, gid])
  }
  assert.equal(h.converter.calls, 1)

  const seen = await h.list(h.owner)
  assert.equal(seen.shown.find(({ id }) => id === photo.id).game.state, 'ready')
  assert.equal(seen.shown.find(({ id }) => id === other.id).game, null)
  assert.doesNotMatch(JSON.stringify(await h.list(h.member)), /game|takenYear|Captain/)
  assert.doesNotMatch(JSON.stringify(h.reports), /Captain|1987/)
})

test('a 400 px photo is a blur until the last step too', async t => {
  const h = await harness(t)
  h.converter.make = () => ({ ok: true, pictures: drawnPictures(1, 400, 300) })
  await h.mark(h.photos[0], 'Small photo')
  assert.deepEqual(await gamesSee(h), ['Small photo'])
  const { photos: [{ sizes }] } = parseGameList(readFileSync(join(h.config.gamePhotosDir, 'list.json')))
  assert.deepEqual(sizes.map(({ width, height }) => [width, height]), [[5, 4], [15, 11], [45, 34], [135, 101], [400, 300]])
})

test('with nothing marked nothing is written, and without the folder there is nothing to mark', async t => {
  const h = await harness(t, ['shown', 'hidden'])
  h.advance(6_000)
  assert.equal((await h.change(h.owner, h.photos[0], 'hide')).status, 200)
  await delay(1_200)
  assert.deepEqual(h.folder(), [])
  assert.equal(h.converter.calls, 0)

  const off = await harness(t, ['shown'], { config: configuration({ gamePhotosDir: undefined, gamePhotosGid: undefined }) })
  assert.equal('game' in (await off.list(off.owner)).shown[0], false)
  const reply = await off.use(off.owner, off.photos[0], { name: 'Captain Test' })
  assert.deepEqual([reply.status, reply.data.error], [503, 'game-photos-unavailable'])
})

test('editing changes the list and not the pictures, and taking a photo out leaves nothing', async t => {
  const h = await harness(t)
  const [photo] = h.photos
  await h.mark(photo, 'Captain Test', { year: 1987 })
  const [{ id }] = await h.reader.list()
  const edited = await h.use(h.owner, photo, { version: 1, kind: 'place', name: 'Lantern Cove', year: null })
  assert.deepEqual(edited.data.game, { kind: 'place', name: 'Lantern Cove', year: null, version: 2, state: 'ready' })
  assert.deepEqual(await h.reader.list(), [{ id, kind: 'place', name: 'Lantern Cove', year: null }])
  assert.equal(h.converter.calls, 1)

  assert.deepEqual((await h.stop(h.owner, photo, 2)).data, { id: photo.id, game: null })
  assert.deepEqual(h.folder(), [])
  // Marked again, it gets a new ID, so an old address leads nowhere.
  await h.mark(photo, 'Lantern Cove')
  assert.notEqual((await h.reader.list())[0].id, id)
  assert.deepEqual(await h.restart(db => db.prepare(
    "SELECT action, actor, photo FROM events WHERE action LIKE 'game-%' ORDER BY id").all().map(row => ({ ...row }))),
  ['use', 'edit', 'remove', 'use'].map(action => ({ action: 'game-photo-' + action, actor: h.owner.id, photo: photo.id })))
})

test('wrong input and old versions change nothing', async t => {
  const h = await harness(t, ['shown', 'hidden', 'waiting', 'skipped'])
  const [photo, hidden, waiting, skipped] = h.photos
  const thisYear = new Date().getUTCFullYear()
  const cases = [
    [{ kind: undefined }, 'invalid-game-kind'], [{ kind: 'pet' }, 'invalid-game-kind'], [{ kind: ['person'] }, 'invalid-game-kind'],
    [{ name: undefined }, 'invalid-game-name'], [{ name: '' }, 'invalid-game-name'], [{ name: '  \u200b ' }, 'invalid-game-name'],
    [{ name: 'x'.repeat(31) }, 'invalid-game-name'], [{ name: 'one\ntwo' }, 'invalid-game-name'], [{ name: 7 }, 'invalid-game-name'],
    [{ name: 'a\u202eb' }, 'invalid-game-name'], [{ name: { toString: 'x' } }, 'invalid-game-name'],
    [{ year: undefined }, 'invalid-game-year'], [{ year: '1987' }, 'invalid-game-year'], [{ year: 1799 }, 'invalid-game-year'],
    [{ year: 1987.5 }, 'invalid-game-year'], [{ year: thisYear + 2 }, 'invalid-game-year'],
    [{ version: undefined }, 'invalid-version'], [{ version: -1 }, 'invalid-version'], [{ version: '0' }, 'invalid-version']
  ]
  for (const [data, error] of cases) {
    const reply = await h.use(h.owner, photo, { name: 'Captain Test', ...data })
    assert.deepEqual([reply.status, reply.data.error], [400, error], JSON.stringify(data))
  }
  for (const other of [hidden, waiting, skipped]) {
    const reply = await h.use(h.owner, other, { name: 'Captain Test' })
    assert.deepEqual([reply.status, reply.data.error], [409, 'photo-not-shown'])
  }
  const early = await h.stop(h.owner, photo, 1)
  assert.deepEqual([early.status, early.data], [409, { error: 'game-photo-changed', current: null }])
  assert.equal((await h.stop(h.owner, photo, 0)).data.error, 'invalid-version')
  assert.deepEqual(h.folder(), [])

  await h.mark(photo, 'x'.repeat(30))
  for (const reply of [await h.use(h.owner, photo, { name: 'Second tap' }), await h.stop(h.owner, photo, 5)]) {
    assert.equal(reply.status, 409)
    assert.equal(reply.data.error, 'game-photo-changed')
    assert.equal(reply.data.current.name, 'x'.repeat(30))
  }
  for (const reply of [
    await h.use(h.member, photo, { version: 1, name: 'Member' }), await h.stop(h.member, photo, 1),
    await h.use({ browser: 'x=y' }, photo, { version: 1, name: 'Nobody' })
  ]) assert.deepEqual([reply.status, reply.data], [403, { error: 'access-denied' }])
  assert.deepEqual(await gamesSee(h), ['x'.repeat(30)])
})

test('the games hold 300 photos at most', async t => {
  const h = await harness(t)
  await h.restart(db => {
    const photo = db.prepare("INSERT INTO photos VALUES (?, 'hidden', 'fixture', ?, 0, 1, NULL, 0)")
    const mark = db.prepare("INSERT INTO game_photos VALUES (?, ?, 'person', 'Captain Test', NULL, 1)")
    for (let i = 0; i < MAX_GAME_PHOTOS; i++) {
      const id = hash('full' + i).slice(0, 32)
      photo.run(id, hash(id))
      mark.run(id, hash('game' + i).slice(0, 32))
    }
  })
  const reply = await h.use(h.owner, h.photos[0], { name: 'One more' })
  assert.deepEqual([reply.status, reply.data.error], [409, 'too-many-game-photos'])
})

test('hiding, deleting, or choosing other albums takes a photo from the games before the reply', async t => {
  const h = await harness(t, ['shown', 'shown', 'shown'])
  const [first, second, third] = h.photos
  await h.mark(first, 'First')
  await h.mark(second, 'Second')
  await h.mark(third, 'Third')

  const hidden = await h.change(h.owner, first, 'hide')
  assert.equal(hidden.status, 200)
  assert.deepEqual(await gamesSee(h), ['Second', 'Third'])
  assert.equal((await h.game(first)).state, 'resting')
  assert.equal((await h.change(h.owner, second, 'delete')).status, 200)
  assert.deepEqual(await gamesSee(h), ['Third'])

  const album = (await h.post(h.owner, '/api/albums/create', { name: 'Test album' })).data.albums[0]
  await h.post(h.owner, `/api/albums/${album.id}/photos`, { add: [first.id], remove: [] })
  const choice = await h.post(h.owner, '/api/tv-choice', { version: 1, mode: 'albums', albums: [album.id], allowEmpty: true })
  assert.equal(choice.status, 200, JSON.stringify(choice.data))
  assert.deepEqual(await gamesSee(h), [])

  // Coming back needs no typing. The pictures are made again.
  assert.equal((await h.change(h.owner, hidden.data, 'restore')).status, 200)
  await h.ready(first)
  assert.deepEqual(await gamesSee(h), ['First'])
  assert.equal(await h.restart(db => db.prepare('SELECT COUNT(*) AS n FROM game_photos').get().n), 2)
})

test('a photo hidden, deleted or taken out while its pictures are being made never arrives', async t => {
  const h = await harness(t, ['shown', 'shown', 'shown'])
  const leave = [
    photo => h.change(h.owner, photo, 'hide'),
    photo => h.change(h.owner, photo, 'delete'),
    photo => h.stop(h.owner, photo, 1)
  ]
  for (const [index, photo] of h.photos.entries()) {
    const held = h.converter.held = Promise.withResolvers()
    const calls = h.converter.calls
    assert.equal((await h.use(h.owner, photo, { name: 'Captain Test' })).status, 200)
    await until(() => h.converter.calls > calls, 'conversion')
    assert.equal((await leave[index](photo)).status, 200)
    h.converter.held = null
    held.resolve()
    await delay(50)
    assert.deepEqual(h.folder(), [])
  }
})

test('a name changed while the pictures are being made is the one that arrives', async t => {
  const h = await harness(t)
  const [photo] = h.photos
  const held = h.converter.held = Promise.withResolvers()
  await h.use(h.owner, photo, { name: 'Old name' })
  await until(() => h.converter.calls === 1, 'conversion')
  await h.use(h.owner, photo, { version: 1, name: 'New name' })
  h.converter.held = null
  held.resolve()
  await h.ready(photo)
  assert.deepEqual(await gamesSee(h), ['New name'])
  assert.equal(h.converter.calls, 1)
})

test('pictures with anything hidden inside, too wide, or missing never reach the folder', async t => {
  const h = await harness(t)
  const [photo] = h.photos
  const good = drawnPictures(7)
  const bad = [
    { ok: false, reason: 'unreadable' },
    { ok: true, pictures: good.with(4, withComment(good[4], 'made-up camera')) },
    { ok: true, pictures: good.with(0, good[1]) },
    { ok: true, pictures: drawnPictures(7, 400, 300).with(3, drawing(400, 300)) }, // The answer, one step early.
    { ok: true, pictures: good.with(3, drawing(433, 325)) },
    { ok: true, pictures: good.slice(1) },
    { ok: true, pictures: good.with(2, Buffer.from('not a picture')) }
  ]
  h.converter.make = () => bad[h.converter.calls - 1] ?? { ok: true, pictures: good }
  await h.use(h.owner, photo, { name: 'Captain Test' })
  for (let i = 1; i <= bad.length; i++) {
    await until(async () => h.converter.calls === i && (await h.game(photo)).state === 'stuck', 'refusal ' + i)
    assert.deepEqual(h.folder(), [])
    h.advance(10_000) // Too early to try again.
    await delay(1_100)
    assert.equal(h.converter.calls, i)
    h.advance(600_000)
  }
  await h.ready(photo)
  assert.deepEqual(await gamesSee(h), ['Captain Test'])
})

test('hiding works on a full disk or with a broken folder, and the games lose the photo', async t => {
  const h = await harness(t, ['shown', 'shown', 'shown'])
  const [first, second, third] = h.photos
  for (const [index, photo] of h.photos.entries()) await h.mark(photo, 'Name ' + index)
  let full = true
  const original = fs.openSync
  const mock = t.mock.method(fs, 'openSync', (path, flags, ...rest) => {
    if (full && String(path).startsWith(h.config.gamePhotosDir) && String(path).endsWith('.tmp')) {
      throw Object.assign(Error('full'), { code: 'ENOSPC' })
    }
    return original(path, flags, ...rest)
  })
  syncBuiltinESMExports()
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports() })

  assert.equal((await h.change(h.owner, first, 'hide')).status, 200)
  assert.deepEqual(await h.reader.list(), [], 'no list is better than an old one')
  assert.ok(h.reports.includes('controlGamePhotosFailed'))
  full = false
  h.advance(6_000)
  await until(async () => (await h.reader.list()).length === 2, 'the list is back')
  assert.deepEqual(await gamesSee(h), ['Name 1', 'Name 2'])

  chmodSync(h.config.gamePhotosDir, 0o777)
  assert.deepEqual(await h.reader.list(), [])
  assert.equal((await h.change(h.owner, second, 'hide')).status, 200)
  chmodSync(h.config.gamePhotosDir, 0o750)
  assert.ok((await h.reader.list()).every(({ name }) => name === 'Name 2'))
  h.advance(6_000)
  await until(() => h.folder().length === 6, 'the folder is good again')
  assert.deepEqual(await gamesSee(h), ['Name 2'])
  assert.equal((await h.change(h.owner, third, 'hide')).status, 200)
  assert.deepEqual(await gamesSee(h), [])
})

test('the list is renewed while the control server runs, and runs out after it stops', async t => {
  const h = await harness(t)
  await h.mark(h.photos[0], 'Captain Test')
  const list = () => parseGameList(readFileSync(join(h.config.gamePhotosDir, 'list.json')))
  const { until: before } = list()
  h.advance(GAME_LIST_LIFE_MS * 0.6)
  await until(() => list().until > before, 'renewal')
  assert.equal((await h.reader.list()).length, 1)
  await h.control.close()
  h.advance(GAME_LIST_LIFE_MS + 1)
  assert.deepEqual(await h.reader.list(), [])
})

test('a start checks every file again, and removes what doesn’t belong', async t => {
  const h = await harness(t, ['shown', 'shown'])
  await h.mark(h.photos[0], 'First')
  await h.mark(h.photos[1], 'Second')
  await h.control.close()
  const { photos: [damaged, incomplete] } = parseGameList(readFileSync(join(h.config.gamePhotosDir, 'list.json')))
  const path = name => join(h.config.gamePhotosDir, name)
  const bytes = readFileSync(path(gamePhotoFile(damaged.id, 3)))
  bytes[bytes.length - 20] ^= 1
  writeFileSync(path(gamePhotoFile(damaged.id, 3)), bytes)
  rmSync(path(gamePhotoFile(incomplete.id, 0)))
  const strays = [gamePhotoFile('f'.repeat(32), 2), '.list.json.' + '0'.repeat(16) + '.tmp']
  for (const name of strays) writeFileSync(path(name), 'x')
  const { calls } = h.converter
  await h.start()
  for (const photo of h.photos) await h.ready(photo)
  await until(async () => h.converter.calls === calls + 2, 'both made again')
  for (const photo of h.photos) await h.ready(photo)
  assert.deepEqual(await gamesSee(h), ['First', 'Second'])

  // With good files, a start makes nothing again.
  await h.control.close()
  await h.start()
  await delay(50)
  assert.equal(h.converter.calls, calls + 2)
  assert.deepEqual(await gamesSee(h), ['First', 'Second'])
})

test('the year comes from the photo’s own date when there is one', async t => {
  const h = await harness(t, ['shown', 'shown', 'shown'])
  await h.restart(db => {
    const add = db.prepare("INSERT INTO review_items (id, taken, state, version, photo) VALUES (?, ?, 'approved', 1, ?)")
    add.run(randomUUID(), Date.UTC(1998, 11, 31, 23, 59), h.photos[0].id) // The camera's own clock, not Guam's.
    add.run(randomUUID(), Date.UTC(2150, 0, 1), h.photos[1].id)
  })
  const { shown } = await h.list(h.owner)
  const years = h.photos.map(({ id }) => shown.find(photo => photo.id === id).takenYear)
  assert.deepEqual(years, [1998, null, null])
})

test('the folder must be its own, and both settings are needed', async t => {
  const base = { publishedDir: '/a/published', statusDir: '/a/status', state: '/a/state' }
  assert.equal(validGamePhotosConfig(base), true)
  assert.equal(validGamePhotosConfig({ ...base, gamePhotosDir: '/a/games-photos', gamePhotosGid: 20 }), true)
  for (const wrong of [
    { gamePhotosDir: '/a/games-photos' }, { gamePhotosGid: 20 }, { gamePhotosDir: 'games-photos', gamePhotosGid: 20 },
    { gamePhotosDir: '/a/games-photos', gamePhotosGid: -1 }, { gamePhotosDir: '/a/games-photos', gamePhotosGid: NaN },
    { gamePhotosDir: '/a', gamePhotosGid: 20 }, { gamePhotosDir: '/a/published', gamePhotosGid: 20 },
    { gamePhotosDir: '/a/published/photos', gamePhotosGid: 20 }, { gamePhotosDir: '/a/state/../status', gamePhotosGid: 20 },
    { gamePhotosDir: '/a/games-photos', gamePhotosGid: 20, publishedDir: undefined }
  ]) assert.equal(validGamePhotosConfig({ ...base, ...wrong }), false, JSON.stringify(wrong))
  await assert.rejects(startControl(configuration({ gamePhotosGid: undefined })), { message: 'invalid-game-photos' })
})

test('an older server opens the new database, and what it deletes or hides is gone from the games', async t => {
  const h = await harness(t, ['shown', 'shown', 'shown'])
  for (const [index, photo] of h.photos.entries()) await h.mark(photo, 'Name ' + index)
  // What the version before this one runs when it opens the database, hides a photo and deletes one.
  await h.restart(db => {
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS photos (
        id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('shown', 'hidden', 'waiting', 'skipped')),
        source TEXT NOT NULL, source_hash TEXT NOT NULL, added INTEGER NOT NULL, version INTEGER NOT NULL,
        changed_by TEXT REFERENCES devices(id), changed_at INTEGER NOT NULL
      ) STRICT;
    `)
    db.prepare("UPDATE photos SET state = 'hidden', version = version + 1 WHERE id = ?").run(h.photos[0].id)
    db.prepare('DELETE FROM photos WHERE id = ?').run(h.photos[1].id)
    assert.deepEqual(db.prepare('PRAGMA integrity_check').get(), Object.assign(Object.create(null), { integrity_check: 'ok' }))
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  })
  assert.deepEqual(await gamesSee(h), ['Name 2'])
  assert.equal((await h.game(h.photos[0])).state, 'resting')
})

async function crashingServer(t, config, at) {
  const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
    import { drawnPictures } from './games-photos.fixture.mjs'
    import { startControl } from './control/server.mjs'
    const [config, at] = process.argv.slice(1).map(text => JSON.parse(text))
    let armed = false
    let count = 0
    const reach = (kind, step) => {
      if (!armed || kind !== at.kind || (kind === 'photo' && step !== at.step)) return
      if (kind === 'photo' || ++count === at.step) process.kill(process.pid, 'SIGKILL')
    }
    const control = await startControl(config, {
      convertGamePhoto: async () => ({ ok: true, pictures: drawnPictures(9) }),
      gamePhotoCheckpoint: () => reach('game'),
      photoCheckpoint: step => reach('photo', step)
    })
    armed = true
    process.stdout.write(JSON.stringify({ origin: control.origin, port: control.port }) + '\\n')
  `, JSON.stringify(config), JSON.stringify(at)], { stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })
  const ready = await Promise.race([
    once(child.stdout, 'data').then(([data]) => JSON.parse(data)),
    exited.then(result => { throw Error('Test server exited early: ' + result) })
  ])
  return { ...client(ready), exited }
}

test('SIGKILL at every step: a hidden or deleted photo is never in the list, and a start tidies up',
  { timeout: 300_000 }, async t => {
    const baseline = await harness(t, ['shown', 'shown', 'shown'])
    const [stays, leaves, arrives] = baseline.photos
    await baseline.mark(stays, 'Stays')
    await baseline.mark(leaves, 'Leaves')
    await baseline.control.close()

    // The list, then five files. For a photo that arrives, five files and then the list.
    const everyStep = [1, 2, 3, 4, 5, 6].map(step => ({ kind: 'game', step }))
    const publishSteps = [1, 2, 3, 4, 5].map(step => ({ kind: 'photo', step }))
    const runs = [
      ...everyStep.map(at => ['arrive', at]),
      ...[...everyStep, ...publishSteps].flatMap(at => [['hide', at], ['delete', at]]),
      ...everyStep.map(at => ['take out', at])
    ]
    for (const [action, at] of runs) {
      await t.test(`${action}, ${at.kind} step ${at.step}`, async t => {
        const config = configuration()
        for (const key of ['state', 'publishedDir', 'gamePhotosDir']) {
          cpSync(baseline.config[key], config[key], { recursive: true, preserveTimestamps: true })
        }
        for (const dir of ['.', 'photos', 'work']) chmodSync(join(config.state, dir), 0o700)
        for (const dir of [config.publishedDir, join(config.publishedDir, 'photos'), config.gamePhotosDir]) chmodSync(dir, 0o750)
        const crashed = await crashingServer(t, config, at)
        const reply = action === 'arrive' ? crashed.use(baseline.owner, arrives, { name: 'Arrives' })
          : action === 'take out' ? crashed.stop(baseline.owner, leaves, 1) : crashed.change(baseline.owner, leaves, action)
        await reply.catch(() => {}) // Most often the reply is lost with the server.
        assert.deepEqual(await crashed.exited, [null, 'SIGKILL'])

        // Right after the crash, before anything repairs it. No list at all would be safe too.
        const gone = query(config, db => !db.prepare(
          "SELECT 1 FROM game_photos JOIN photos ON photos.id = photo WHERE photo = ? AND state = 'shown'").get(leaves.id))
        const reader = createGamePhotosReader({ dir: config.gamePhotosDir, ownerUid: uid, groupGid: gid })
        const listed = await reader.list()
        if (gone) assert.ok(!listed.some(({ name }) => name === 'Leaves'), 'gone from the list with the change')
        for (const { id } of listed) assert.ok(await reader.photo(id, 4), 'every listed photo is whole')

        const control = await startControl(config, { convertGamePhoto: async () => ({ ok: true, pictures: drawnPictures(9) }) })
        try {
          const wanted = ['Stays', ...(gone ? [] : ['Leaves']), ...(action === 'arrive' ? ['Arrives'] : [])].sort()
          const h = { reader, folder: () => readdirSync(config.gamePhotosDir).sort() }
          await until(async () => (await reader.list()).length === wanted.length, 'the right photos after a start')
          await delay(20)
          assert.deepEqual(await gamesSee(h), wanted)
        } finally { await control.close() }
      })
    }
  })
