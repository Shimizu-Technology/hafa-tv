import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs, {
  chmodSync, chownSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { request } from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import {
  createGamePhotosReader, GAME_LIST_LIFE_MS, GAME_PHOTO_SIDES, gamePhotoFile, MAX_GAME_PHOTOS, parseGameList
} from '../games-photos.mjs'
import { drawing, drawnPictures, withComment } from '../games-photos.fixture.mjs'
import { syntheticPhotoId } from '../published.fixture.mjs'
import { checkJpegOutput } from './convert.mjs'
import { hash, token } from './devices.mjs'
import { gamePhotoStore, validGamePhotosConfig } from './game-photos.mjs'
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
// The games' folder needs a group other than the library's. Any other group of this account will do.
const gamesGid = process.getgroups().find(id => id > 0 && id !== gid)
const [stored] = drawnPictures(1, 64, 48).slice(-1)
// The sizes before 12, 24, 48 and 96. They were too easy to name.
const oldPictures = () => [16, 48, 144, 432, 1280].map(width => drawing(width, width * 3 / 4))

function configuration(overrides) {
  const index = ++fixtureIndex
  const [publishedDir, statusDir, gamePhotosDir] = ['published-', 'status-', 'games-'].map(name => {
    const dir = join(root, name + index)
    mkdirSync(dir)
    chmodSync(dir, 0o750)
    return dir
  })
  assert.ok(gamesGid, 'these tests need an account with a second group')
  chownSync(gamePhotosDir, uid, gamesGid)
  return {
    state: join(root, 'state-' + index), name: 'localhost', port: 0, interface: process.platform === 'darwin' ? 'lo0' : 'lo',
    tlsDirectory, tlsUid: uid, tlsGid: gid, publishedDir, statusDir, sharedGid: gid, statusUid: uid,
    gamePhotosDir, gamePhotosGid: gamesGid, ...overrides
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
      db.prepare("INSERT INTO devices (id, name, role, token_hash, state, created, last_seen) VALUES (?, 'Test device', ?, ?, 'active', ?, ?)")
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
    many: (who, action, photos) => call('/api/photos/many/' + action, who,
      { photos: photos.map(({ id, version }) => ({ id, version })), allowEmpty: true }),
    turn: (who, photo, to) => call(`/api/photos/${photo.id}/turn`, who, { version: photo.version, to }),
    use: (who, photo, data) => call(`/api/photos/${photo.id}/games`, who, { version: 0, kind: 'person', year: null, ...data }),
    stop: (who, photo, version) => call(`/api/photos/${photo.id}/games-remove`, who, { version }),
    post: (who, path, body) => call(path, who, body)
  }
}

// The converter these tests use draws five pictures. `held` stops it halfway, as a slow Mac would.
function drawingConverter() {
  const state = { calls: 0, held: null, make: () => ({ ok: true, pictures: drawnPictures(state.calls) }) }
  state.convert = async (path, { signal }) => {
    const bytes = readFileSync(path)
    assert.ok([stored, state.turned].some(known => known?.equals(bytes)))
    state.source = bytes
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
    reader: createGamePhotosReader({ dir: config.gamePhotosDir, ownerUid: uid, groupGid: gamesGid, now: () => time }),
    game: async photo => {
      const data = await h.list(owner)
      return [...data.shown, ...data.hidden].find(({ id }) => id === photo.id).game
    },
    photo: async ({ id }) => Object.values(await h.list(owner)).flat().find(item => item.id === id),
    right: async on => assert.equal((await h.post(owner, '/api/devices/right', { id: member.id, right: 'photos', on })).status, 200),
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

function readPhotoList(dir) {
  try { return parseGameList(readFileSync(join(dir, 'list.json'))).photos } catch { return [] }
}

// What the games see, and that the folder holds exactly the files for it.
async function gamesSee(h) {
  const list = await h.reader.list()
  const wanted = list.flatMap(({ id }) => GAME_PHOTO_SIDES.map((_, step) => gamePhotoFile(id, step)))
  assert.deepEqual(h.folder(), [...wanted, ...(list.length ? ['list.json'] : [])].sort())
  for (const { id } of list) {
    for (const step of GAME_PHOTO_SIDES.keys()) assert.ok(await h.reader.photo(id, step), id + ' ' + step)
  }
  return list.map(({ name }) => name).sort()
}

test('a marked photo reaches the games in five sizes with an ID of its own, and members learn nothing', async t => {
  const h = await harness(t, ['shown', 'shown'])
  const [photo, other] = h.photos
  assert.deepEqual(h.folder(), [])
  const marked = await h.mark(photo, '  Captain   Test ', { year: 1987 })
  const { version, ...rest } = marked.game
  assert.deepEqual([marked.id, rest], [photo.id, { kind: 'person', name: 'Captain Test', year: 1987, state: 'preparing' }])
  assert.ok(Number.isSafeInteger(version) && version >= 1)
  assert.deepEqual(await gamesSee(h), ['Captain Test'])

  const { photos: [entry] } = parseGameList(readFileSync(join(h.config.gamePhotosDir, 'list.json')))
  assert.deepEqual(entry.sizes.map(({ width }) => width), [12, 24, 48, 96, 1280])
  assert.notEqual(entry.id, photo.id)
  for (const name of h.folder()) {
    const bytes = readFileSync(join(h.config.gamePhotosDir, name))
    assert.ok(!name.includes(photo.id) && !bytes.includes(photo.id), 'the library’s ID stays out of the folder')
    const info = lstatSync(join(h.config.gamePhotosDir, name))
    assert.deepEqual([info.mode & 0o7777, info.uid, info.gid], [0o640, uid, gamesGid])
  }
  assert.equal(h.converter.calls, 1)

  const seen = await h.list(h.owner)
  assert.equal(seen.shown.find(({ id }) => id === photo.id).game.state, 'ready')
  assert.equal(seen.shown.find(({ id }) => id === other.id).game, null)
  assert.equal((await h.list(h.member)).shown.length, 2)
  assert.doesNotMatch(JSON.stringify(await h.list(h.member)), /game|takenYear|Captain/)
  assert.doesNotMatch(JSON.stringify(h.reports), /Captain|1987/)
})

test('a 400 px photo is a blur until the last step too', async t => {
  const h = await harness(t)
  h.converter.make = () => ({ ok: true, pictures: drawnPictures(1, 400, 300) })
  await h.mark(h.photos[0], 'Small photo')
  assert.deepEqual(await gamesSee(h), ['Small photo'])
  const { photos: [{ sizes }] } = parseGameList(readFileSync(join(h.config.gamePhotosDir, 'list.json')))
  assert.deepEqual(sizes.map(({ width, height }) => [width, height]), [[12, 9], [24, 18], [48, 36], [96, 72], [400, 300]])
})

test('a tall photo is as blurred as a wide one', async t => {
  const h = await harness(t)
  h.converter.make = () => ({ ok: true, pictures: drawnPictures(1, 900, 1600) })
  await h.mark(h.photos[0], 'Tall photo')
  assert.deepEqual(await gamesSee(h), ['Tall photo'])
  const { photos: [{ sizes }] } = parseGameList(readFileSync(join(h.config.gamePhotosDir, 'list.json')))
  assert.deepEqual(sizes.map(({ width, height }) => [width, height]), [[7, 12], [14, 24], [27, 48], [54, 96], [720, 1280]])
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
  const { game: { version } } = await h.mark(photo, 'Captain Test', { year: 1987 })
  const [{ id }] = await h.reader.list()
  const edited = await h.use(h.owner, photo, { version, kind: 'place', name: 'Lantern Cove', year: null })
  assert.equal(edited.status, 200)
  assert.deepEqual(await h.game(photo), { kind: 'place', name: 'Lantern Cove', year: null, version: version + 1, state: 'ready' })
  assert.deepEqual(await h.reader.list(), [{ id, kind: 'place', name: 'Lantern Cove', year: null }])
  assert.equal(h.converter.calls, 1)

  assert.deepEqual((await h.stop(h.owner, photo, version + 1)).data, { id: photo.id, game: null })
  assert.deepEqual(h.folder(), [])
  // Marked again, it gets a new ID, so an old address leads nowhere, and a page that still shows the
  // photo from before can neither rename it nor take it out.
  await h.mark(photo, 'Lantern Cove')
  assert.notEqual((await h.reader.list())[0].id, id)
  for (const old of [version, version + 1]) {
    for (const reply of [await h.use(h.owner, photo, { version: old, name: 'Stale name' }), await h.stop(h.owner, photo, old)]) {
      assert.deepEqual([reply.status, reply.data.error, reply.data.current.name], [409, 'game-photo-changed', 'Lantern Cove'])
    }
  }
  assert.deepEqual(await h.restart(db => db.prepare(
    "SELECT action, actor, photo FROM events WHERE action LIKE 'game-%' ORDER BY id").all().map(row => ({ ...row }))),
  ['use', 'edit', 'remove', 'use'].map(action => ({ action: 'game-photo-' + action, actor: h.owner.id, photo: photo.id })))
})

test('names that differ only in capitals, spaces or punctuation get one spelling, and it can be corrected', async t => {
  const h = await harness(t, Array(5).fill('shown'))
  const [first, second, third, place, other] = h.photos
  const names = async () => (await h.reader.list()).map(({ kind, name }) => `${kind} ${name}`).sort()
  await h.mark(first, 'uncle bo')
  assert.equal((await h.use(h.owner, second, { name: 'Uncle  Bo.' })).data.game.name, 'uncle bo')
  await h.mark(place, 'Uncle Bo', { kind: 'place' })
  const marked = await h.mark(other, 'Uncle Bob')
  // Another photo's name is changed to it.
  await h.mark(third, 'Chef Nani')
  const { version } = await h.game(third)
  assert.equal((await h.use(h.owner, third, { version, name: 'UNCLE BO' })).data.game.name, 'uncle bo')
  // Written anew on a photo that has it, it changes on all of them, and an old page can't undo that.
  const before = await h.game(second)
  assert.equal((await h.use(h.owner, first, { version: (await h.game(first)).version, name: 'Uncle Bo' })).data.game.name, 'Uncle Bo')
  assert.deepEqual(await h.game(second), { ...before, name: 'Uncle Bo', version: before.version + 1 })
  assert.equal((await h.use(h.owner, second, { version: before.version, name: 'uncle bo' })).status, 409)
  assert.deepEqual((await h.game(other)).version, marked.game.version)
  assert.deepEqual(await names(), ['person Uncle Bo', 'person Uncle Bo', 'person Uncle Bo', 'person Uncle Bob', 'place Uncle Bo'])
})

test('wrong input and old versions change nothing', async t => {
  const h = await harness(t, ['shown', 'hidden', 'waiting', 'skipped'])
  const [photo, hidden, waiting, skipped] = h.photos
  const thisYear = new Date().getUTCFullYear()
  const cases = [
    [{ kind: undefined }, 'invalid-game-kind'], [{ kind: 'pet' }, 'invalid-game-kind'], [{ kind: ['person'] }, 'invalid-game-kind'],
    [{ name: undefined }, 'invalid-game-name'], [{ name: '' }, 'invalid-game-name'], [{ name: '  \u200b ' }, 'invalid-game-name'],
    [{ name: 'x'.repeat(31) }, 'invalid-game-name'], [{ name: 'one\ntwo' }, 'invalid-game-name'], [{ name: 7 }, 'invalid-game-name'],
    [{ name: 'a\u202eb' }, 'invalid-game-name'], [{ name: { toString: 'x' } }, 'invalid-game-name'], [{ name: 'Aun\u200dtie' }, 'invalid-game-name'],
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
    const mark = db.prepare("INSERT INTO game_photos VALUES (?, ?, 'person', 'Captain Test', NULL, 1, NULL)")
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
  const steps = []
  const h = await harness(t, ['shown', 'shown', 'shown'], { settings: { gamePhotoCheckpoint: step => steps.push(step) } })
  const leave = [
    photo => h.change(h.owner, photo, 'hide'),
    photo => h.change(h.owner, photo, 'delete'),
    async photo => h.stop(h.owner, photo, (await h.game(photo)).version)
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
    assert.ok(!steps.includes('file-written'), 'not even for a moment')
  }
})

test('a name changed while the pictures are being made is the one that arrives', async t => {
  const h = await harness(t)
  const [photo] = h.photos
  const held = h.converter.held = Promise.withResolvers()
  const { data: { game: { version } } } = await h.use(h.owner, photo, { name: 'Old name' })
  await until(() => h.converter.calls === 1, 'conversion')
  await h.use(h.owner, photo, { version, name: 'New name' })
  h.converter.held = null
  held.resolve()
  await h.ready(photo)
  assert.deepEqual(await gamesSee(h), ['New name'])
  assert.equal(h.converter.calls, 1)
})

test('pictures with anything hidden inside, too large, or missing never reach the folder', async t => {
  const h = await harness(t)
  const [photo] = h.photos
  const good = drawnPictures(7)
  const bad = [
    { ok: false, reason: 'unreadable' },
    { ok: true, pictures: good.with(4, withComment(good[4], 'made-up camera')) },
    { ok: true, pictures: good.with(0, good[1]) },
    { ok: true, pictures: drawnPictures(7, 400, 300).with(3, drawing(400, 300)) }, // The answer, one step early.
    { ok: true, pictures: good.with(3, drawing(97, 73)) },
    { ok: true, pictures: good.with(3, drawing(96, 97)) }, // Too tall.
    { ok: true, pictures: oldPictures() },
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

// Makes writes in the games' folder fail while `broken.writes`, and changes to the list file while `broken.list`.
function breakDisk(t, dir) {
  const broken = { writes: false, list: false }
  const fail = code => { throw Object.assign(Error('test disk failure'), { code }) }
  const { openSync, unlinkSync } = fs
  const mocks = [
    t.mock.method(fs, 'openSync', (path, flags, ...rest) => {
      const inside = String(path).startsWith(dir)
      if (inside && broken.writes && String(path).endsWith('.tmp')) fail('ENOSPC')
      if (inside && broken.list === 'all' && String(path).endsWith('/list.json') && flags & fs.constants.O_WRONLY) fail('EROFS')
      return openSync(path, flags, ...rest)
    }),
    t.mock.method(fs, 'unlinkSync', path => {
      if (broken.list && path === join(dir, 'list.json')) fail('EROFS')
      return unlinkSync(path)
    })
  ]
  syncBuiltinESMExports()
  t.after(() => { for (const { mock } of mocks) mock.restore(); syncBuiltinESMExports() })
  return broken
}

test('hiding works on a full disk or with a broken folder, and the games lose the photo and its files', async t => {
  const h = await harness(t, ['shown', 'shown', 'shown', 'shown'])
  const [first, second, third, fourth] = h.photos
  for (const [index, photo] of h.photos.entries()) await h.mark(photo, 'Name ' + index)
  const broken = breakDisk(t, h.config.gamePhotosDir)
  broken.writes = true
  assert.equal((await h.change(h.owner, first, 'hide')).status, 200)
  assert.deepEqual(await h.reader.list(), [], 'no list is better than an old one')
  assert.equal(h.folder().length, 15, 'the hidden photo’s files are gone too')
  assert.equal((await h.list(h.owner)).gamesBehind, undefined, 'so there’s nothing to warn about')
  assert.equal((await h.change(h.owner, fourth, 'delete')).status, 200)
  assert.equal(h.folder().length, 10)
  assert.ok(h.reports.includes('controlGamePhotosFailed'))
  assert.equal((await h.list(h.owner)).gamesBehind, undefined)
  broken.writes = false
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

test('a list that can’t be replaced or removed is emptied, and if that fails too the owner is told', async t => {
  const h = await harness(t, ['shown', 'shown'])
  const [first, second] = h.photos
  await h.mark(first, 'First')
  await h.mark(second, 'Second')
  const [{ id }] = (await h.reader.list()).filter(({ name }) => name === 'First')
  const broken = breakDisk(t, h.config.gamePhotosDir)
  Object.assign(broken, { writes: true, list: 'all' })
  assert.equal((await h.change(h.owner, first, 'hide')).status, 200)
  assert.equal((await h.list(h.owner)).gamesBehind, true)
  // So does the reply to the change itself, and to the same change again after a lost reply.
  const { version } = await h.game(second)
  const taken = await h.stop(h.owner, second, version)
  assert.deepEqual([taken.status, taken.data], [200, { id: second.id, game: null, gamesBehind: true }])
  const again = await h.stop(h.owner, second, version)
  assert.deepEqual([again.status, again.data], [409, { error: 'game-photo-changed', current: null, gamesBehind: true }])
  assert.equal('gamesBehind' in await h.list(h.member), false)
  assert.equal((await h.reader.list()).length, 2)
  assert.equal(await h.reader.photo(id, 4), null, 'its pictures went, as far as the disk allows')

  broken.list = 'can be written'
  h.advance(6_000)
  await until(async () => !(await h.reader.list()).length, 'an emptied list')
  assert.equal((await h.list(h.owner)).gamesBehind, undefined)
  Object.assign(broken, { writes: false, list: false })
  h.advance(6_000)
  await h.mark(second, 'Second again')
  assert.deepEqual(await gamesSee(h), ['Second again'])
})

test('a corrected name that can’t be written takes the wrong one away, and isn’t called ready', async t => {
  const h = await harness(t)
  const [photo] = h.photos
  const { game: { version } } = await h.mark(photo, 'Wrong name')
  const broken = breakDisk(t, h.config.gamePhotosDir)
  broken.writes = true
  const reply = await h.use(h.owner, photo, { version, name: 'Right name' })
  assert.equal(reply.status, 200)
  assert.notEqual(reply.data.game.state, 'ready')
  assert.deepEqual(await h.reader.list(), [])
  assert.equal((await h.game(photo)).state, 'stuck')
  broken.writes = false
  h.advance(6_000)
  await h.ready(photo)
  assert.deepEqual(await gamesSee(h), ['Right name'])
})

test('when a full disk stops the list from being renewed, photos are ready until it runs out', async t => {
  const h = await harness(t)
  const [photo] = h.photos
  await h.mark(photo, 'Captain Test')
  const broken = breakDisk(t, h.config.gamePhotosDir)
  broken.writes = true
  h.advance(GAME_LIST_LIFE_MS - 1_000)
  assert.equal((await h.reader.list()).length, 1)
  assert.equal((await h.game(photo)).state, 'ready')
  h.advance(1_000)
  assert.deepEqual(await h.reader.list(), [])
  assert.notEqual((await h.game(photo)).state, 'ready')
  await until(async () => (await h.game(photo)).state === 'stuck', 'the owner sees it')
  const old = await h.use(h.owner, photo, { version: 99, name: 'Other' })
  assert.deepEqual([old.status, old.data.current.state], [409, 'stuck'])
  broken.writes = false
  h.advance(6_000)
  await h.ready(photo)
  assert.deepEqual(await gamesSee(h), ['Captain Test'])
})

test('a photo whose own file is lost leaves the games, also on a full disk', async t => {
  const h = await harness(t, ['shown', 'shown'])
  await h.mark(h.photos[0], 'Lost')
  await h.mark(h.photos[1], 'Stays')
  const broken = breakDisk(t, h.config.gamePhotosDir)
  broken.writes = true
  rmSync(join(h.config.state, 'photos', h.photos[0].id + '.jpg'))
  h.advance(6_000)
  await until(async () => !(await h.reader.list()).some(({ name }) => name === 'Lost'), 'gone without anyone changing it')
})

test('a clock set back delays nothing: the list, missing files, and another try', async t => {
  const h = await harness(t, ['shown', 'shown'])
  await h.mark(h.photos[0], 'First')
  h.advance(-86_400_000)
  assert.deepEqual(await h.reader.list(), [], 'a list from the future is refused')
  await until(async () => (await h.reader.list()).length === 1, 'a list with the new time')

  h.advance(-86_400_000)
  rmSync(join(h.config.gamePhotosDir, gamePhotoFile((parseGameList(readFileSync(join(h.config.gamePhotosDir, 'list.json')))).photos[0].id, 4)))
  await until(() => h.converter.calls === 2, 'the missing file is noticed')
  await h.ready(h.photos[0])

  h.converter.make = () => ({ ok: false, reason: 'unreadable' })
  await h.use(h.owner, h.photos[1], { name: 'Second' })
  await until(async () => (await h.game(h.photos[1])).state === 'stuck', 'a failure')
  h.converter.make = () => ({ ok: true, pictures: drawnPictures(5) })
  h.advance(-86_400_000)
  await h.ready(h.photos[1])
  assert.deepEqual(await gamesSee(h), ['First', 'Second'])
})

test('nothing is made while the disk is nearly full', async t => {
  let free = 1
  const h = await harness(t, ['shown'], { settings: { availableBytes: () => free } })
  await h.use(h.owner, h.photos[0], { name: 'Captain Test' })
  await until(async () => (await h.game(h.photos[0])).state === 'stuck', 'waiting for space')
  assert.equal(h.converter.calls, 0)
  free = 20 * 1024 ** 3
  h.advance(31_000)
  await h.ready(h.photos[0])
})

test('a change that couldn’t be saved leaves the games as they were at once', async t => {
  const h = await harness(t)
  const [photo] = h.photos
  await h.mark(photo, 'Captain Test')
  const { exec } = DatabaseSync.prototype
  let fail = true
  const mock = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (fail && sql === 'COMMIT') {
      fail = false
      throw Error('test commit failure')
    }
    return exec.call(this, sql)
  })
  t.after(() => mock.mock.restore())
  assert.equal((await h.change(h.owner, photo, 'hide')).status, 503)
  assert.equal(fail, false)
  // Its files were never removed, so nothing has to be made again.
  assert.deepEqual(await gamesSee(h), ['Captain Test'])
  assert.equal(h.converter.calls, 1)
})

test('taking a photo out doesn’t wait for the TV, and adding one does', async t => {
  let fail = false
  const h = await harness(t, ['shown', 'shown', 'shown'], { settings: { photoCheckpoint(step) { if (fail && step === 'manifest-renamed') throw Error('test publish failure') } } })
  const [marked, other, hidden] = h.photos
  const { game: { version } } = await h.mark(marked, 'Captain Test')
  fail = true
  const pending = h.change(h.owner, hidden, 'hide').catch(() => {})
  await until(async () => (await h.list(h.owner)).error === 'photo-checking', 'the TV is still being updated')
  assert.deepEqual((await h.use(h.owner, other, { name: 'Too early' })).data, { error: 'photo-checking' })
  const reply = await h.stop(h.owner, marked, version)
  assert.deepEqual([reply.status, reply.data], [200, { id: marked.id, game: null }])
  assert.deepEqual(await h.reader.list(), [])
  fail = false
  await pending
})

test('a deleted photo loses its place in the games, however long the photo itself is kept', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  // A deleted photo is kept for 30 days. Its place in the games doesn't wait there.
  db.exec("CREATE TABLE photos (id TEXT PRIMARY KEY, state TEXT) STRICT; CREATE TABLE review_items (photo TEXT, taken INTEGER) STRICT; CREATE TABLE events (id INTEGER PRIMARY KEY, actor, action, photo, created); INSERT INTO photos VALUES ('a', 'shown'), ('b', 'shown')")
  const store = gamePhotoStore(db, configuration(), { now: Date.now, photoStatus: () => ({ state: 'shown', plays: true }), photoFile: id => id })
  for (const photo of ['a', 'b']) store.use(photo, { version: 0, kind: 'person', name: 'Captain Test', year: null }, 'owner')
  store.begin()
  store.forget('unknown')
  assert.equal(store.changed, false)
  store.forget('a')
  assert.equal(store.changed, true, 'so the games are updated before the change is saved')
  assert.deepEqual([...store.marks().keys()], ['b'])
})

// What a game that's running right now is told. `every` makes it look often enough for a test.
async function runningGame(t, h) {
  const reader = createGamePhotosReader({ dir: h.config.gamePhotosDir, ownerUid: uid, groupGid: gamesGid, every: 20 })
  const game = { names: null, removed: [] }
  t.after(reader.watch(({ photos, removed }) => {
    game.names = photos.map(({ name }) => name).sort()
    game.removed.push(...removed)
  }))
  game.shows = names => until(() => JSON.stringify(game.names) === JSON.stringify(names), 'the running game has ' + (names.join(', ') || 'none'))
  await until(() => game.names, 'the game has started')
  return game
}

test('hiding or deleting one photo or many takes them out of a running game at once', async t => {
  const h = await harness(t, Array(6).fill('shown'))
  const names = ['A', 'B', 'C', 'D', 'E', 'F']
  for (const [index, photo] of h.photos.entries()) await h.mark(photo, names[index])
  const game = await runningGame(t, h)
  await game.shows(names)
  const ids = new Map((await h.reader.list()).map(({ id, name }) => [name, id]))
  const [a, b, c, d, e, f] = h.photos
  const steps = [
    [() => h.change(h.owner, a, 'hide'), ['B', 'C', 'D', 'E', 'F']],
    [() => h.many(h.owner, 'hide', [b, c]), ['D', 'E', 'F']],
    [() => h.change(h.owner, d, 'delete'), ['E', 'F']],
    [() => h.many(h.owner, 'delete', [e, f]), []]
  ]
  for (const [act, left] of steps) {
    assert.equal((await act()).status, 200)
    assert.deepEqual(await gamesSee(h), left, 'with the reply, files too')
    await game.shows(left)
  }
  assert.deepEqual(game.removed.sort(), [...ids.values()].sort())
})

test('a restored photo is in the games only if somebody chose it and it was never deleted', async t => {
  const h = await harness(t, ['shown', 'shown', 'shown', 'shown', 'shown'])
  const [hidden, deleted, both, never, stays] = h.photos
  await h.mark(hidden, 'Was hidden')
  await h.mark(deleted, 'Was deleted')
  await h.mark(both, 'Was hidden, then deleted')
  await h.mark(stays, 'Stays')
  const game = await runningGame(t, h)
  const away = (await h.many(h.owner, 'hide', [hidden, both, never])).data.changed
  const gone = (await h.many(h.owner, 'delete', [deleted, ...away.filter(({ id }) => id === both.id)])).data.changed
  await game.shows(['Stays'])

  const back = await h.many(h.owner, 'undelete', gone)
  assert.equal(back.data.changed.length, 2)
  await h.many(h.owner, 'restore', [...back.data.changed.filter(({ state }) => state === 'hidden'), ...away.filter(({ id }) => id !== both.id)])
  assert.equal((await h.list(h.owner)).shown.length, 5)
  // Only the one that was hidden keeps the choice an owner made. For the others somebody has to choose again.
  await h.ready(hidden)
  await game.shows(['Stays', 'Was hidden'])
  for (const photo of [deleted, both, never]) assert.equal(await h.game(photo), null)
  h.advance(6_000)
  await delay(1_200) // A look by itself brings nothing back either.
  await h.restart(() => {})
  assert.deepEqual(await gamesSee(h), ['Stays', 'Was hidden'])
})

test('deleted for good by hand or after 30 days, nothing of a photo is left for the games', async t => {
  let ran = 0
  const h = await harness(t, ['shown', 'shown', 'shown'], { settings: { ran: () => ran } })
  for (const [index, photo] of h.photos.entries()) await h.mark(photo, 'Name ' + index)
  const { changed } = (await h.many(h.owner, 'delete', h.photos.slice(0, 2))).data
  assert.equal((await h.many(h.owner, 'remove', changed.slice(0, 1))).status, 200)
  assert.deepEqual(await gamesSee(h), ['Name 2'])
  ran += 31 * 86_400_000
  await until(async () => !(await h.list(h.owner)).deleted.length, '30 days are over')
  assert.deepEqual(await gamesSee(h), ['Name 2'])
  assert.equal(await h.restart(db => db.prepare('SELECT COUNT(*) AS n FROM game_photos').get().n), 1)
})

test('a photo an older server deleted has lost its place in the games when it’s restored here', async t => {
  const h = await harness(t, ['shown', 'shown'])
  await h.mark(h.photos[0], 'First')
  await h.mark(h.photos[1], 'Second')
  await h.restart(db => {
    db.prepare("UPDATE photos SET state = 'deleted', version = 2 WHERE id = ?").run(h.photos[0].id)
    db.prepare("INSERT INTO deleted_photos (photo, was, deleted_at, kept) VALUES (?, 'shown', ?, 0)").run(h.photos[0].id, Date.now())
  })
  assert.deepEqual(await gamesSee(h), ['Second'])
  assert.equal((await h.change(h.owner, { ...h.photos[0], version: 2 }, 'undelete')).status, 200)
  assert.equal(await h.game(h.photos[0]), null)
  assert.deepEqual(await gamesSee(h), ['Second'])
})

test('a photo an older server deleted and restored has to be chosen for the games again', async t => {
  const h = await harness(t, ['shown', 'shown', 'shown'])
  const [photo, stays, chosen] = h.photos
  await h.mark(photo, 'First')
  await h.mark(stays, 'Stays')
  const event = (db, action, { id }) => db.prepare('INSERT INTO events(actor, action, photo, created) VALUES (?, ?, ?, ?)')
    .run(h.owner.id, action, id, Date.now())
  // Its events are all an older version leaves behind: it doesn't know the games' table.
  await h.restart(db => {
    for (const action of ['delete', 'undelete']) event(db, action, photo)
    for (const action of ['hide', 'restore']) event(db, action, stays)
    for (const action of ['delete', 'undelete']) event(db, action, chosen)
    db.prepare('UPDATE photos SET version = version + 2').run()
  })
  assert.equal(await h.game(photo), null)
  await h.ready(stays)
  assert.deepEqual(await gamesSee(h), ['Stays'])
  // Chosen again, or for the first time after that, it stays.
  await h.mark(photo, 'First again')
  await h.mark(chosen, 'Chosen later')
  await h.restart(() => {})
  assert.deepEqual(await gamesSee(h), ['Chosen later', 'First again', 'Stays'])
})

test('a photo turned while the games’ part wasn’t running gets new pictures, and so does one nobody can vouch for', async t => {
  const turned = drawing(48, 64)
  const convertPhoto = async () => ({ ok: true, photo: turned, thumbnail: turned })
  const h = await harness(t, ['shown', 'shown', 'shown'], { settings: { convertPhoto } })
  h.converter.turned = turned
  const [photo, other, unknown] = h.photos
  await h.mark(photo, 'Turned')
  await h.mark(other, 'Other')
  await h.mark(unknown, 'Unknown')
  const ids = async () => Object.fromEntries((await h.reader.list()).map(({ id, name }) => [name, id]))
  const before = await ids()
  await h.control.close()
  // An older version turns it, and leaves the folder and the games' table as they are.
  const older = await startControl({ ...h.config, gamePhotosDir: undefined, gamePhotosGid: undefined }, { convertPhoto })
  assert.equal((await client(older).turn(h.owner, photo, 'right')).status, 200)
  await older.close()
  assert.deepEqual(await ids(), before)
  query(h.config, db => db.prepare('UPDATE game_photos SET source = NULL WHERE photo = ?').run(unknown.id))

  const held = h.converter.held = Promise.withResolvers()
  await h.start()
  assert.deepEqual(await gamesSee(h), ['Other'], 'the old pictures are gone from the first moment')
  h.converter.held = null
  held.resolve()
  await h.ready(photo)
  await h.ready(unknown)
  const after = await ids()
  assert.equal(after.Other, before.Other)
  assert.notEqual(after.Turned, before.Turned)
  assert.notEqual(after.Unknown, before.Unknown)
  assert.deepEqual(await gamesSee(h), ['Other', 'Turned', 'Unknown'])
  const { calls } = h.converter
  assert.equal(calls, 5)
  await h.restart(() => {})
  assert.deepEqual([await ids(), h.converter.calls], [after, calls])
})

test('when a photo’s turned file is lost, the games get the one that’s shown instead', async t => {
  const turned = drawing(48, 64)
  const h = await harness(t, ['shown'], { settings: { convertPhoto: async () => ({ ok: true, photo: turned, thumbnail: turned }) } })
  h.converter.turned = turned
  const [photo] = h.photos
  assert.equal((await h.turn(h.owner, photo, 'right')).status, 200)
  await h.mark(photo, 'Captain Test')
  assert.ok(h.converter.source.equals(turned))
  const [{ id }] = await h.reader.list()
  const stored = join(h.config.state, 'photos')
  for (const name of readdirSync(stored)) if (!name.startsWith(photo.id)) rmSync(join(stored, name))
  h.advance(6_000)
  await until(async () => { const [now] = await h.reader.list(); return now && now.id !== id }, 'a new entry')
  assert.ok(!h.converter.source.equals(turned))
  assert.deepEqual(await gamesSee(h), ['Captain Test'])
})

test('while pictures that should be gone can’t be removed, the owner is told', async t => {
  const h = await harness(t, ['shown', 'shown', 'shown'])
  const [first, second, stays] = h.photos
  await h.mark(first, 'First')
  const { game: { version } } = await h.mark(second, 'Second')
  await h.mark(stays, 'Stays')
  const dir = h.config.gamePhotosDir
  t.after(() => chmodSync(dir, 0o750))
  chmodSync(dir, 0o550)
  assert.equal((await h.change(h.owner, first, 'hide')).status, 200)
  assert.deepEqual(await h.reader.list(), [])
  assert.equal((await h.list(h.owner)).gamesBehind, true)
  const taken = await h.stop(h.owner, second, version)
  assert.deepEqual([taken.status, taken.data], [200, { id: second.id, game: null, gamesBehind: true }])
  assert.equal(h.folder().filter(name => name.endsWith('.jpg')).length, 15)
  h.advance(6_000)
  await delay(1_200)
  assert.equal((await h.list(h.owner)).gamesBehind, true, 'for as long as they are there')
  await h.restart(() => {})
  assert.equal((await h.list(h.owner)).gamesBehind, true, 'also after a restart')

  chmodSync(dir, 0o750)
  h.advance(6_000)
  await until(async () => !(await h.list(h.owner)).gamesBehind, 'the warning ends')
  await h.ready(stays)
  assert.deepEqual(await gamesSee(h), ['Stays'])
})

test('a turned photo leaves the games at once and comes back turned', async t => {
  const turned = drawing(48, 64)
  const h = await harness(t, ['shown', 'shown'], { settings: { convertPhoto: async () => ({ ok: true, photo: turned, thumbnail: turned }) } })
  h.converter.turned = turned
  const [photo, other] = h.photos
  await h.mark(photo, 'Turned', { year: 1987 })
  await h.mark(other, 'Other')
  const idOf = async name => (await h.reader.list()).find(entry => entry.name === name)?.id
  const first = await idOf('Turned')
  const { version } = await h.game(photo)
  const files = name => h.folder().filter(file => file.startsWith(name))

  // While the turned pictures are being drawn, the old ones are gone, from the list and the folder.
  let held = h.converter.held = Promise.withResolvers()
  const right = await h.turn(h.owner, photo, 'right')
  assert.equal(right.status, 200, JSON.stringify(right.data))
  assert.deepEqual(await gamesSee(h), ['Other'])
  assert.deepEqual(files(first), [])
  assert.equal((await h.game(photo)).state, 'preparing')
  await until(() => h.converter.source.equals(turned), 'the turned photo is drawn')

  // Turned back while that's going on: what was being drawn never arrives.
  const { calls } = h.converter
  const left = await h.turn(h.owner, right.data, 'left')
  assert.equal(left.status, 200)
  const middle = held
  held = h.converter.held = Promise.withResolvers()
  middle.resolve()
  await until(() => h.converter.calls > calls, 'drawn again')
  assert.ok(h.converter.source.equals(stored))
  assert.deepEqual(await gamesSee(h), ['Other'])
  h.converter.held = null
  held.resolve()
  await h.ready(photo)
  const second = await idOf('Turned')
  assert.notEqual(second, first)

  const again = await h.turn(h.owner, left.data, 'right')
  assert.equal(again.status, 200)
  await h.ready(photo)
  assert.ok(h.converter.source.equals(turned))
  const third = await idOf('Turned')
  assert.ok(![first, second].includes(third))
  assert.deepEqual(await gamesSee(h), ['Other', 'Turned'])
  // The name, the year and the open form's version are as before, and a restart keeps the pictures.
  assert.deepEqual(await h.game(photo), { kind: 'person', name: 'Turned', year: 1987, version, state: 'ready' })
  const total = h.converter.calls
  await h.restart(() => {})
  assert.deepEqual(await gamesSee(h), ['Other', 'Turned'])
  assert.deepEqual([await idOf('Turned'), h.converter.calls], [third, total])

  // Turned while it's hidden, it comes back turned too.
  const hidden = await h.change(h.owner, again.data, 'hide')
  const upside = await h.turn(h.owner, hidden.data, 'left')
  assert.equal(upside.status, 200)
  assert.deepEqual(await gamesSee(h), ['Other'])
  await h.change(h.owner, upside.data, 'restore')
  await h.ready(photo)
  assert.ok(h.converter.source.equals(stored))
})

test('the turn is saved only after the old pictures left the list', async t => {
  const turned = drawing(48, 64)
  const saved = []
  const h = await harness(t, ['shown', 'shown'], { settings: {
    convertPhoto: async () => ({ ok: true, photo: turned, thumbnail: turned }),
    gamePhotoCheckpoint(step) {
      if (step !== 'committed') return
      const list = readPhotoList(h.config.gamePhotosDir)
      saved.push(list.map(({ name }) => name))
    }
  } })
  h.converter.turned = turned
  await h.mark(h.photos[0], 'Turned')
  await h.mark(h.photos[1], 'Other')
  saved.length = 0
  assert.equal((await h.turn(h.owner, h.photos[0], 'right')).status, 200)
  assert.deepEqual(saved, [['Other']])
})

test('a turn that couldn’t be saved leaves the games as they were', async t => {
  const turned = drawing(48, 64)
  let fail = false
  const h = await harness(t, ['shown'], { settings: {
    convertPhoto: async () => ({ ok: true, photo: turned, thumbnail: turned }),
    photoCheckpoint(step) { if (fail && step === 1) throw Error('test failure') }
  } })
  await h.mark(h.photos[0], 'Captain Test')
  const [before] = await h.reader.list()
  fail = true
  assert.equal((await h.turn(h.owner, h.photos[0], 'right')).status, 503)
  fail = false
  assert.deepEqual(await h.reader.list(), [before])
  assert.deepEqual(await gamesSee(h), ['Captain Test'])
  assert.equal(h.converter.calls, 1)
})

test('photos in games belong to “Edit photos and albums”, and what somebody chose stays without it', async t => {
  const h = await harness(t, ['shown', 'shown'])
  const [photo, other] = h.photos
  const refused = async () => {
    for (const reply of [await h.use(h.member, photo, { name: 'Refused' }), await h.use(h.member, photo, { version: 5, name: 'Refused' }),
      await h.stop(h.member, photo, 5)]) assert.deepEqual([reply.status, reply.data], [403, { error: 'access-denied' }])
    const seen = await h.list(h.member)
    assert.deepEqual([Object.keys(seen), seen.shown.length], [['shown', 'albums'], 2])
    assert.doesNotMatch(JSON.stringify(seen), /game|takenYear|Auntie/)
  }
  await refused()
  await h.right(true)
  const chosen = await h.use(h.member, photo, { name: 'Auntie Test', year: 1987 })
  assert.equal(chosen.status, 200)
  await h.ready(photo)
  assert.equal((await h.list(h.member)).shown.find(({ id }) => id === photo.id).game.name, 'Auntie Test')
  const conflict = await h.use(h.member, photo, { name: 'Second tap' })
  assert.deepEqual([conflict.status, conflict.data.current.name], [409, 'Auntie Test'])
  const extra = (await h.use(h.member, other, { name: 'Taken out' })).data.game.version
  assert.equal((await h.stop(h.member, other, extra)).status, 200)

  await h.right(false)
  await refused()
  assert.deepEqual(await gamesSee(h), ['Auntie Test'])
  assert.equal((await h.game(photo)).state, 'ready')
})

test('the warning that a game may still show a photo is only for who may edit photos', async t => {
  const h = await harness(t, ['shown', 'shown'])
  await h.mark(h.photos[0], 'Captain Test')
  const broken = breakDisk(t, h.config.gamePhotosDir)
  Object.assign(broken, { writes: true, list: 'all' })
  await h.change(h.owner, h.photos[0], 'hide')
  assert.equal((await h.list(h.owner)).gamesBehind, true)
  assert.deepEqual(Object.keys(await h.list(h.member)), ['shown', 'albums'])
  await h.right(true)
  assert.equal((await h.list(h.member)).gamesBehind, true)
})

test('a folder with a wrong mode or group gets no new files, and files still leave it', async t => {
  for (const [what, spoil] of [['others can read', dir => chmodSync(dir, 0o755)], ['another group', dir => { chownSync(dir, uid, gid); chmodSync(dir, 0o750) }]]) {
    const h = await harness(t, ['shown', 'shown', 'shown'])
    const [first, second, third] = h.photos
    const dir = h.config.gamePhotosDir
    await h.mark(first, 'First')
    await h.mark(second, 'Second')

    // It goes wrong while pictures are being made.
    const held = h.converter.held = Promise.withResolvers()
    const before = h.folder()
    const { calls } = h.converter
    assert.equal((await h.use(h.owner, third, { name: 'Third' })).status, 200)
    await until(() => h.converter.calls === calls + 1, 'pictures being made')
    spoil(dir)
    held.resolve()
    await until(async () => (await h.game(third)).state === 'stuck', what)
    assert.deepEqual(h.folder(), before, what)

    // Hidden: its files go, although nothing may be written.
    assert.equal((await h.change(h.owner, first, 'hide')).status, 200)
    assert.equal(h.folder().filter(name => name.endsWith('.jpg')).length, 5, what)
    assert.deepEqual(await h.reader.list(), [], what)

    // Nothing is even made while it's wrong.
    h.advance(700_000)
    await delay(1_100)
    assert.equal(h.converter.calls, calls + 1, what)
    assert.equal(h.folder().filter(name => name.endsWith('.jpg')).length, 5, what)

    chownSync(dir, uid, gamesGid)
    chmodSync(dir, 0o750)
    h.advance(6_000)
    await h.ready(third)
    assert.deepEqual(await gamesSee(h), ['Second', 'Third'], what)
    await h.control.close()
  }
})

test('files behind a link in place of the folder are left alone', async t => {
  const h = await harness(t)
  await h.mark(h.photos[0], 'Captain Test')
  const dir = h.config.gamePhotosDir
  const elsewhere = dir + '-elsewhere'
  mkdirSync(elsewhere)
  const name = gamePhotoFile('f'.repeat(32), 2)
  writeFileSync(join(elsewhere, name), 'x')
  renameSync(dir, dir + '-real')
  symlinkSync(elsewhere, dir)
  assert.equal((await h.change(h.owner, h.photos[0], 'hide')).status, 200)
  assert.deepEqual(readdirSync(elsewhere), [name])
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

test('pictures in the old, easier sizes are never given to the games, and a start makes them again', async t => {
  const h = await harness(t)
  await h.mark(h.photos[0], 'Captain Test')
  await h.control.close()
  const path = name => join(h.config.gamePhotosDir, name)
  const list = JSON.parse(readFileSync(path('list.json')))
  const [entry] = list.photos
  entry.sizes = oldPictures().map((bytes, step) => {
    writeFileSync(path(gamePhotoFile(entry.id, step)), bytes)
    const { width, height } = checkJpegOutput(bytes)
    return { width, height, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  })
  writeFileSync(path('list.json'), JSON.stringify(list))
  assert.deepEqual(await h.reader.list(), [])
  assert.equal(await h.reader.photo(entry.id, 3), null)

  const { calls } = h.converter
  h.converter.held = Promise.withResolvers()
  await h.start()
  assert.deepEqual(h.folder(), [], 'the old ones go first')
  h.converter.held.resolve()
  await h.ready(h.photos[0])
  assert.equal(h.converter.calls, calls + 1)
  assert.deepEqual(await gamesSee(h), ['Captain Test'])
  assert.deepEqual(parseGameList(readFileSync(path('list.json'))).photos[0].sizes.map(({ width }) => width), [12, 24, 48, 96, 1280])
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
  const base = { publishedDir: '/a/published', statusDir: '/a/status', state: '/a/state', sharedGid: 30 }
  assert.equal(validGamePhotosConfig(base), true)
  assert.equal(validGamePhotosConfig({ ...base, gamePhotosDir: '/a/games-photos', gamePhotosGid: 20 }), true)
  for (const wrong of [
    { gamePhotosDir: '/a/games-photos' }, { gamePhotosGid: 20 }, { gamePhotosDir: 'games-photos', gamePhotosGid: 20 },
    { gamePhotosDir: '/a/games-photos', gamePhotosGid: 30 }, // The library's own group.
    { gamePhotosDir: '/a/games-photos', gamePhotosGid: -1 }, { gamePhotosDir: '/a/games-photos', gamePhotosGid: NaN },
    { gamePhotosDir: '/a', gamePhotosGid: 20 }, { gamePhotosDir: '/a/published', gamePhotosGid: 20 },
    { gamePhotosDir: '/a/published/photos', gamePhotosGid: 20 }, { gamePhotosDir: '/a/state/../status', gamePhotosGid: 20 },
    { gamePhotosDir: '/a/games-photos', gamePhotosGid: 20, publishedDir: undefined }
  ]) assert.equal(validGamePhotosConfig({ ...base, ...wrong }), false, JSON.stringify(wrong))
  for (const gamePhotosGid of [undefined, gid]) {
    await assert.rejects(startControl(configuration({ gamePhotosGid })), { message: 'invalid-game-photos' })
  }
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
      if (!armed || kind !== at.kind || (kind !== 'game' && step !== at.step)) return
      if (kind !== 'game' || ++count === at.step) process.kill(process.pid, 'SIGKILL')
    }
    const control = await startControl(config, {
      convertGamePhoto: async () => ({ ok: true, pictures: drawnPictures(9) }),
      gamePhotoCheckpoint: step => reach(step === 'committed' ? 'saved' : 'game', 1),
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
    const { game: { version } } = await baseline.mark(leaves, 'Leaves')
    await baseline.control.close()

    // The list, then five files. For a photo that arrives, five files and then the list.
    const everyStep = [1, 2, 3, 4, 5, 6].map(step => ({ kind: 'game', step }))
    const publishSteps = [1, 2, 3, 4, 5].map(step => ({ kind: 'photo', step }))
    const runs = [
      ...everyStep.map(at => ['arrive', at]),
      ...[...everyStep, ...publishSteps].flatMap(at => [['hide', at], ['delete', at]]),
      ...everyStep.map(at => ['take out', at]),
      // Right after COMMIT, before anything else runs.
      ...['hide', 'delete', 'take out'].map(action => [action, { kind: 'saved', step: 1 }])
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
          : action === 'take out' ? crashed.stop(baseline.owner, leaves, version) : crashed.change(baseline.owner, leaves, action)
        await reply.catch(() => {}) // Most often the reply is lost with the server.
        assert.deepEqual(await crashed.exited, [null, 'SIGKILL'])
        const lost = at.kind === 'saved'

        // Right after the crash, before anything repairs it. No list at all would be safe too.
        const gone = query(config, db => !db.prepare(
          "SELECT 1 FROM game_photos JOIN photos ON photos.id = photo WHERE photo = ? AND state = 'shown'").get(leaves.id))
        const reader = createGamePhotosReader({ dir: config.gamePhotosDir, ownerUid: uid, groupGid: gamesGid })
        const listed = await reader.list()
        if (lost) assert.ok(gone, 'saved')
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
