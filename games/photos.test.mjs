// Family photos in the games: from the folder the control server writes, through the real game server, to the TV.
// The real games play with made-up names and "pictures" that are only a line of text.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { GAME_LIST_LIFE_MS, gamePhotoFile, gamePhotoSides, serializeGameList } from '../games-photos.mjs'
import { call, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { createPhotoNames } from './photo-names.mjs'
import { createRoom } from './room.mjs'
import { configFromEnv, startGames } from './server.mjs'
import { makeKidsPack, mulberry32 } from './test-helpers.mjs'

const PEOPLE = ['Captain Koa', 'Chef Nani', 'Auntie Tala', 'Uncle Bo', 'Scout Pip', 'Coach Mako']
const photoOf = (name, n) => ({ id: createHash('md5').update(name).digest('hex'), kind: 'person', name, year: 1871 + n * 7 })
const PHOTOS = PEOPLE.map(photoOf)
const { modules } = await loadModules([MODULES_DIR])
const pictureOf = (id, step) => Buffer.from(`the picture ${id} at step ${step}`)

// The folder as the control server leaves it. `write` changes the list, whole or not at all.
function makeFolder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-game-photos-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  chmodSync(dir, 0o750)
  const put = (name, bytes) => {
    writeFileSync(join(dir, `.${name}`), bytes)
    chmodSync(join(dir, `.${name}`), 0o640)
    renameSync(join(dir, `.${name}`), join(dir, name))
  }
  const write = (photos, until = Date.now() + GAME_LIST_LIFE_MS - 1_000) => put('list.json', serializeGameList({
    until,
    photos: photos.map(photo => ({
      ...photo,
      sizes: gamePhotoSides(1280).map((side, step) => {
        const bytes = pictureOf(photo.id, step)
        put(gamePhotoFile(photo.id, step), bytes)
        return { width: side, height: side, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
      }),
    })),
  }))
  return { dir, put, write, config: { photosDir: dir, photosUid: process.geteuid(), photosGid: process.getegid() } }
}

function readEvents(stream, sent, onEvent) {
  let text = ''
  stream.setEncoding('utf8').on('data', chunk => {
    sent.push(chunk)
    const parts = (text + chunk).split('\n\n')
    text = parts.pop()
    for (const part of parts) {
      const [, event, data] = part.match(/^event: (.*)\ndata: (.*)$/s)
      onEvent(event, JSON.parse(data))
    }
  }).on('error', () => {})
}

// A game server with the TV signed in and one phone, both over real connections. `sent` has every byte they got.
async function openHouse(t, { folder, photoOptions = { every: 40 }, reports = [], ...options } = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-house-')))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const controlDir = join(top, 'c')
  mkdirSync(controlDir)
  chmodSync(controlDir, 0o750)
  const server = await startTvServer({
    moduleDirs: [MODULES_DIR], report: event => reports.push(event),
    config: { controlDir, ...folder?.config }, options: { photoOptions, howToMs: 0, ...options },
  })
  const { games } = server
  t.after(() => server.close())
  await server.sign('focus')
  server.matched()
  await until(() => games.hub.getRoom(), 'the room')
  const { stream: key } = (await server.sign('pulse')).data
  const beats = setInterval(() => void server.sign('pulse').catch(() => {}), 2_000)
  t.after(() => clearInterval(beats))
  const sent = { tv: [], phone: [], control: [] }
  const screen = { view: null }
  const stream = await call(games.screenOrigin, `/stream/${key}`, { method: 'GET' })
  readEvents(stream, sent.tv, (event, data) => { if (event === 'state') screen.view = data })
  await until(() => screen.view, 'the TV')

  const phone = { view: null, connection: null }
  const post = async (path, body) => {
    const reply = await call(games.origin, path, { body, headers: phone.cookie ? { Cookie: phone.cookie } : {} })
    phone.cookie ??= String(reply.headers['set-cookie']).split(';')[0]
    return reply
  }
  await post('/api/session', {})
  assert.equal((await post('/api/join', { code: games.hub.getRoom().getState().code, avatar: DEFAULT_AVATARS[0] })).status, 200)
  const own = await call(games.origin, '/api/stream', { method: 'GET', headers: { Cookie: phone.cookie } })
  readEvents(own, sent.phone, (event, data) => {
    if (event === 'connection') phone.connection = data.connection
    if (event === 'state') phone.view = data
  })
  t.after(() => { own.destroy(); stream.destroy() })
  await until(() => phone.view && phone.connection, 'the phone')
  const here = setInterval(() => void post('/api/here', { connection: phone.connection }).catch(() => {}), 2_000)
  t.after(() => clearInterval(here))

  const control = async (path, body) => {
    const json = body && JSON.stringify(body)
    const req = request({
      socketPath: join(controlDir, 'control.sock'), path, method: json ? 'POST' : 'GET',
      headers: json ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) } : {},
    })
    req.end(json)
    const [res] = await once(req, 'response')
    let text = ''
    for await (const chunk of res) text += chunk
    sent.control.push(text)
    return { status: res.statusCode, data: JSON.parse(text) }
  }
  const state = () => games.hub.getRoom().getState()
  return {
    server, games, sent, screen, stream, phone, control, state, reports,
    command: more => post('/api/do', { connection: phone.connection, stage: phone.view.stageNumber, ...more }),
    start: async game => {
      const chosen = await control('/choose', { game })
      if (chosen.status !== 200) return chosen
      return control('/start', { game, room: state().id, stage: state().stageNumber })
    },
    card: async game => (await control('/state')).data.games.find(({ id }) => id === game),
    picture: (src, more) => call(games.screenOrigin, src, { method: 'GET', ...more }),
  }
}

// A year by itself. A clock or the middle of a random name may have the same four digits.
const saysYear = (text, year) => new RegExp(`(?<![0-9a-z.])${year}(?![0-9a-z.])`).test(text.replace(/"\w*Ms":[\d.]+/g, ''))
const playing = house => house.state().game?.state

test('the settings: a folder with its owner and group, or none, and never in party mode', async () => {
  const env = { HAFA_GAMES_SCREEN: 'tv', HAFA_GAMES_PHOTOS: '/photos', HAFA_GAMES_PHOTOS_UID: '310', HAFA_GAMES_PHOTOS_GID: '320' }
  const { photosDir, photosUid, photosGid } = configFromEnv(env)
  assert.deepEqual([photosDir, photosUid, photosGid], ['/photos', '310', '320'])
  const base = { screen: 'tv', name: 'games.example.test', interface: 'lo0', tlsDirectory: '/none', tlsUid: 1, tlsGid: 1, socketPath: '/none/s', guestPort: 0, screenPort: 0 }
  for (const wrong of [
    { photosDir: '/photos' }, { photosUid: '310', photosGid: '320' }, { photosDir: '/photos', photosUid: '310' }, { photosDir: 'photos', photosUid: '310', photosGid: '320' },
    { photosDir: '/photos', photosUid: 'someone', photosGid: '320' }, { photosDir: '/photos', photosUid: '310', photosGid: '-1' }, { photosDir: '', photosUid: '310', photosGid: '320' },
  ]) await assert.rejects(startGames({ ...base, ...wrong }), { message: 'invalid-game-photos' }, JSON.stringify(wrong))
  await assert.rejects(startGames({ ...base, screen: 'party', photosDir: '/photos', photosUid: '310', photosGid: '320' }), { message: 'family-photos-in-party-mode' })
})

test('Photo Reveal plays with the chosen photos: each blur when the round is there, the sharp one at the reveal, and only for the TV', { timeout: 120_000 }, async t => {
  const folder = makeFolder(t)
  folder.write(PHOTOS)
  const house = await openHouse(t, { folder })
  await until(() => house.state().photos.length === PHOTOS.length, 'the list')
  assert.equal((await house.start('photo')).status, 200)
  await until(() => house.screen.view.photo, 'a photo on the TV')
  const { photoId: id, name } = playing(house).roundData
  const old = []
  for (let step = 0; step <= 3; step++) {
    await until(() => house.screen.view.photo.step === step, `step ${step}`)
    const { photo, panel } = house.screen.view
    assert.deepEqual([panel.photoId, panel.photoStep], [photo.id, step])
    assert.match(photo.src, /^\/photos\/[0-9a-f]{32}$/)
    const picture = await house.picture(photo.src)
    assert.equal(picture.status, 200)
    assert.equal(String(picture.bytes), String(pictureOf(id, step)))
    assert.equal(picture.headers['content-type'], 'image/jpeg')
    assert.equal(picture.headers['cache-control'], 'no-store')
    // Asking again after a hiccup gets the same one. What was there before isn't there any more.
    assert.equal(String((await house.picture(photo.src)).bytes), String(pictureOf(id, step)))
    for (const src of old) assert.equal((await house.picture(src)).status, 404)
    old.push(photo.src)
  }
  const src = old.at(-1)
  for (const wrong of [`/photos/${id}`, `/photos/${house.screen.view.photo.id}`, `/photos/${id}-4.jpg`, `${src}/4`, `${src}?step=4`, `${src}.jpg`, '/photos/', '/photos/list.json']) {
    assert.equal((await house.picture(wrong)).status, 404, wrong)
  }
  assert.equal((await house.picture(src, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 404)
  assert.equal((await call(house.games.screenOrigin, src, { body: {} })).status, 404)
  assert.equal((await call(house.games.origin, src, { method: 'GET', headers: { Cookie: house.phone.cookie } })).status, 404)

  // Up to here nobody was told what or who it is, and the phone only the four names to choose from.
  const before = Object.fromEntries(Object.entries(house.sent).map(([who, parts]) => [who, parts.join('')]))
  for (const photo of PHOTOS) {
    for (const [who, text] of Object.entries(before)) assert.ok(!text.includes(photo.id), `${who} was sent an ID`)
    for (const who of ['tv', 'control']) assert.ok(!before[who].includes(photo.name), `${who} was sent a name`)
    for (const [who, text] of Object.entries(before)) assert.ok(!saysYear(text, photo.year), `${who} was sent a year`)
  }
  assert.ok(before.phone.includes(name))
  assert.ok(!before.phone.includes('/photos/'))

  await until(() => house.screen.view.panel.phase === 'reveal', 'the reveal')
  assert.equal(house.screen.view.photo.id, house.screen.view.panel.photoId)
  assert.equal(String((await house.picture(house.screen.view.photo.src)).bytes), String(pictureOf(id, 4)))
  assert.equal((await house.picture(src)).status, 404)
  assert.equal(house.screen.view.panel.name, name)

  const first = house.screen.view.photo
  await until(() => house.screen.view.photo?.step === 0, 'the next photo')
  assert.notEqual(house.screen.view.photo.id, first.id)
  assert.equal((await house.picture(first.src)).status, 404)
  const { src: last } = house.screen.view.photo
  assert.equal((await house.server.sign('End game')).status, 200)
  assert.equal((await house.picture(last)).status, 404)
  const all = [...Object.values(house.sent).flat(), ...house.reports].join('')
  for (const photo of PHOTOS) assert.ok(!all.includes(photo.id))
  assert.ok(!all.includes(folder.dir))
  assert.ok(!PEOPLE.some(person => house.reports.join('').includes(person)))
})

test('Guess the Year has the photos with a year, sharp from the start, and says no year before the reveal', { timeout: 60_000 }, async t => {
  const folder = makeFolder(t)
  folder.write([...PHOTOS.slice(0, 3), { ...PHOTOS[3], year: null }])
  const house = await openHouse(t, { folder })
  await until(() => house.state().photos.length === 4, 'the list')
  assert.equal((await house.start('year')).status, 200)
  await until(() => house.screen.view.photo, 'a photo on the TV')
  const { photo } = house.screen.view
  const shown = PHOTOS.slice(0, 3).find(({ id }) => id === house.games.hub.getRoom().view({ role: 'tv' }).panel.photoId)
  assert.equal(photo.step, 4)
  assert.equal(String((await house.picture(photo.src)).bytes), String(pictureOf(shown.id, 4)))
  const text = Object.values(house.sent).flat().join('')
  assert.ok(!text.includes(shown.id) && !text.includes(shown.name))
  assert.ok(!saysYear(house.sent.tv.join(''), shown.year))
  assert.ok(saysYear('{"year":1871}', 1871))
})

test('Foggy Photo, played in front of a camera: one photo for the TV alone, two names, and a hidden one is gone at once', { timeout: 60_000 }, async t => {
  const folder = makeFolder(t)
  folder.write(PHOTOS)
  const house = await openHouse(t, { folder })
  await until(() => house.state().photos.length === PHOTOS.length, 'the list')
  assert.equal((await house.start('foggy')).status, 200)
  const step = () => playing(house)?.step
  const phoneIsHere = () => until(() => house.phone.view.stageNumber === house.state().stageNumber, 'the phone')
  for (const on of ['soon', 'yes']) {
    await phoneIsHere()
    assert.equal((await house.command({ type: 'act', action: 'camera', fields: { on } })).status, 200)
  }
  await until(() => step() === 'meet', 'the hello')
  assert.equal(house.screen.view.photo, undefined, 'no photo before one is played')
  house.games.hub.dispatch({ type: 'operator-skip', stage: house.state().stageNumber })
  await until(() => house.screen.view.photo, 'a photo on the TV')
  const { photo: first } = playing(house).foggy
  const { photo, panel } = house.screen.view
  assert.deepEqual([panel.photoId, photo.step], [photo.id, 4])
  assert.equal(String((await house.picture(photo.src)).bytes), String(pictureOf(first.id, 4)))
  assert.equal(panel.choices, undefined, 'and no names yet')
  assert.ok(!/"(name|answer|right)"/.test(JSON.stringify(panel)), 'which of the two it is, the TV is not told')
  // The phone's own door has no pictures.
  assert.equal((await call(house.games.origin, photo.src, { method: 'GET', headers: { Cookie: house.phone.cookie } })).status, 404)

  folder.write(PHOTOS.filter(({ id }) => id !== first.id))
  await until(() => playing(house).foggy.photo && playing(house).foggy.photo.id !== first.id, 'another photo')
  await until(() => house.screen.view.photo && house.screen.view.photo.src !== photo.src, 'the TV to have it')
  assert.equal((await house.picture(photo.src)).status, 404)
  assert.equal(String((await house.picture(house.screen.view.photo.src)).bytes), String(pictureOf(playing(house).foggy.photo.id, 4)))

  folder.write([])
  await until(() => house.state().status === 'results', 'a kind end')
  await until(() => house.screen.view.status === 'results', 'the TV')
  assert.equal(house.screen.view.photo, undefined)
  const sent = Object.fromEntries(Object.entries(house.sent).map(([who, list]) => [who, list.join('')]))
  for (const { id, name, year } of PHOTOS) {
    for (const [who, text] of Object.entries(sent)) assert.ok(!text.includes(id) && !saysYear(text, year), `${who} was sent an ID or a year`)
    for (const who of ['phone', 'control']) assert.ok(!sent[who].includes(name), `${who} was sent a name`)
  }
  assert.ok(!sent.phone.includes('/photos/') && !sent.control.includes('/photos/'))
  assert.deepEqual(house.reports.filter(report => PHOTOS.some(({ id, name }) => JSON.stringify(report).includes(id) || JSON.stringify(report).includes(name)) || /Problem/.test(report)), [], 'and nothing of them in what is logged')
})

test('a photo taken out of the list leaves a running game within 10 seconds, and its pictures are gone', { timeout: 60_000 }, async t => {
  const folder = makeFolder(t)
  folder.write(PHOTOS)
  const house = await openHouse(t, { folder, photoOptions: {} }) // At the pace it has at home.
  await until(() => house.state().photos.length === PHOTOS.length, 'the list')
  await house.start('photo')
  await until(() => house.screen.view.photo, 'a photo on the TV')
  const { photoId: id, name } = playing(house).roundData
  const { src } = house.screen.view.photo
  assert.equal((await house.picture(src)).status, 200)
  const since = Date.now()
  folder.write(PHOTOS.filter(photo => photo.id !== id))
  await until(() => !JSON.stringify(house.state()).includes(id) || playing(house).roundData.photoId !== id, 'another photo', 10_000)
  assert.ok(Date.now() - since < 10_000)
  await until(() => house.screen.view.photo.src !== src, 'the TV to have it', 1_000)
  assert.equal((await house.picture(src)).status, 404)
  assert.ok(!JSON.stringify(house.phone.view).includes(name), 'its name is on no phone')
  assert.equal((await house.picture(house.screen.view.photo.src)).status, 200)
  assert.equal(house.state().status, 'playing')
})

test('a picture is asked for again from the list: a photo taken out a moment ago is not sent even before the game knows', { timeout: 60_000 }, async t => {
  const folder = makeFolder(t)
  folder.write(PHOTOS)
  const house = await openHouse(t, { folder, photoOptions: { every: 60_000 } })
  await until(() => house.state().photos.length === PHOTOS.length, 'the list')
  await house.start('photo')
  await until(() => house.screen.view.photo, 'a photo on the TV')
  folder.write(PHOTOS.filter(photo => photo.id !== playing(house).roundData.photoId))
  assert.equal((await house.picture(house.screen.view.photo.src)).status, 404)
})

test('when the TV stops listening, the address it had last ends with its step all the same', { timeout: 60_000 }, async t => {
  const folder = makeFolder(t)
  folder.write(PHOTOS)
  const house = await openHouse(t, { folder })
  assert.equal((await house.start('photo')).status, 200)
  await until(() => house.screen.view.photo, 'a photo')
  const { src } = house.screen.view.photo
  assert.equal((await house.picture(src)).status, 200)
  house.stream.destroy()
  await until(() => playing(house).roundData.clarity > 0, 'the next blur', 12_000)
  assert.equal((await house.picture(src)).status, 404)
})

test('a list that is missing, broken, too old or somebody else\'s means no photos, and the other games go on', { timeout: 120_000 }, async t => {
  const folder = makeFolder(t)
  const house = await openHouse(t, { folder })
  const none = { ok: false, why: 'photos', short: undefined }
  const cards = async () => [await house.card('photo'), await house.card('year')].map(({ ok, why, short }) => ({ ok, why, short }))
  assert.deepEqual(await cards(), [none, none])
  assert.deepEqual((await house.start('photo')).data, { error: 'needs-photos' })

  // Another game is on while the list comes and goes.
  assert.equal((await house.start('match')).status, 200)
  await until(() => house.state().status === 'playing', 'Picture Match-Up')
  const { game, stageNumber } = house.state()
  for (const spoil of [
    () => folder.put('list.json', '{'),
    () => folder.write(PHOTOS, Date.now() - 1),
    () => folder.write(PHOTOS, Date.now() + 2 * GAME_LIST_LIFE_MS),
    () => { folder.write(PHOTOS); chmodSync(join(folder.dir, 'list.json'), 0o644) },
    () => { folder.write(PHOTOS); rmSync(join(folder.dir, 'list.json')) },
    () => { folder.write(PHOTOS); chmodSync(folder.dir, 0o755) },
  ]) {
    chmodSync(folder.dir, 0o750)
    folder.write(PHOTOS)
    await until(() => house.state().photos.length === PHOTOS.length, 'the list')
    assert.deepEqual((await cards()).map(({ ok }) => ok), [true, true])
    spoil()
    await until(() => house.state().photos.length === 0, String(spoil))
    assert.deepEqual(await cards(), [none, none])
  }
  assert.equal(house.state().game, game, 'the game that is on felt nothing')
  assert.equal(house.state().stageNumber, stageNumber)
})

test('when all the photos go, a game that needs them ends kindly, also during its how-to, and another can start', { timeout: 60_000 }, async t => {
  const folder = makeFolder(t)
  const house = await openHouse(t, { folder, howToMs: 60_000 })
  const goOn = async () => {
    await until(() => house.phone.view.stageNumber === house.state().stageNumber, 'the phone')
    assert.equal((await house.command({ type: 'continue' })).status, 200)
  }
  for (const during of ['how-to', 'game']) {
    folder.write(PHOTOS)
    await until(() => house.state().photos.length > 0, 'the list')
    assert.equal((await house.start('photo')).status, 200)
    assert.equal(house.state().game.stage, during === 'how-to' ? 'how-to' : 'playing') // Playing it again goes past it.
    folder.write([])
    await until(() => house.state().photos.length === 0, 'the empty list')
    if (during === 'how-to') await goOn()
    await until(() => house.state().status === 'results', 'the results')
    assert.notEqual(house.state().lastResult.endReason, 'problem')
    await until(() => house.screen.view.status === 'results', 'the TV')
    assert.equal(house.screen.view.photo, undefined)
  }
  await house.start('match')
  assert.equal(house.state().status, 'playing')
  assert.deepEqual(house.reports.filter(report => /Problem/.test(report)), [])
})

test('without the setting there is no photo address and the cards say what they said', { timeout: 60_000 }, async t => {
  const house = await openHouse(t)
  assert.deepEqual(await house.card('photo'), { id: 'photo', title: 'Photo Reveal', group: 'everyone', min: 1, max: 8, ok: false, why: 'photos' })
  assert.equal((await house.picture(`/photos/${'a'.repeat(32)}`)).status, 404)
})

test('no phone can send a list of photos', { timeout: 60_000 }, async t => {
  const house = await openHouse(t, { folder: makeFolder(t) })
  assert.equal((await house.command({ type: 'photos', photos: PHOTOS })).status, 400)
  assert.deepEqual(house.state().photos, [])
})

// --- Without a server ---

function table({ photos = [], year = () => 2031, games = modules } = {}) {
  let time = 1_000
  const room = createRoom({ now: time, random: mulberry32(3), packs: [makeKidsPack()], modules: games, photos, ...(year ? { year } : {}) })
  const run = command => room.dispatch(command, time)
  run({ type: 'join', code: room.getState().code, tokenHash: 't1', avatar: DEFAULT_AVATARS[0], connectionId: 'c1' })
  return {
    room, run,
    wait: ms => { time += ms; return run({ type: 'tick' }) },
    tell: list => run({ type: 'photos', photos: list }),
    start: game => run({ type: 'start-game', tokenHash: 't1', game, stage: room.getState().stageNumber }),
    card: game => room.view({ role: 'tv' }, time).setup.games.find(({ id }) => id === game),
    setup: () => room.view({ role: 'player', tokenHash: 't1' }, time).setup,
  }
}

test('which photos have a name or a year decides which game can start, and both say what is missing', () => {
  const people = n => PHOTOS.slice(0, n).map(photo => ({ ...photo, year: null }))
  const of = (kind, n) => PHOTOS.slice(0, n).map(photo => ({ ...photo, kind, year: null }))
  const t = table()
  const says = game => { const { ok, why, short } = t.card(game); return ok ? 'ok' : `${why}: ${short ? `${short.more}, ${short.what}` : 'none'}` }
  for (const [list, photo, year] of [
    [[], 'photos: none', 'photos: none'],
    [people(1), 'photos: 3, photos of 3 more people', 'photos: 2, 2 photos with a year'],
    [people(3), 'photos: 1, photos of 1 more person', 'photos: 2, 2 photos with a year'],
    [of('place', 2), 'photos: 2, photos of 2 more places', 'photos: 2, 2 photos with a year'],
    [of('event', 3), 'photos: 1, photos of 1 more event', 'photos: 2, 2 photos with a year'],
    [people(4), 'ok', 'photos: 2, 2 photos with a year'],
    [PHOTOS.slice(0, 1), 'photos: 3, photos of 3 more people', 'photos: 1, 1 more photo with a year'],
    [PHOTOS.slice(0, 2).map(photo => ({ ...photo, year: 1990 })), 'photos: 2, photos of 2 more people', 'photos: 1, 1 photo from another time'],
    [PHOTOS.slice(0, 2), 'photos: 2, photos of 2 more people', 'ok'],
    [PHOTOS, 'ok', 'ok'],
  ]) {
    t.tell(list)
    assert.deepEqual([says('photo'), says('year')], [photo, year])
    for (const game of ['photo', 'year']) if (!t.card(game).ok) assert.equal(t.start(game).code, 'needs-photos')
  }
  // It was chosen while there were enough.
  assert.ok(t.run({ type: 'choose', game: 'photo' }).ok)
  t.tell(people(2))
  assert.deepEqual(t.setup().short, { more: 2, what: 'photos of 2 more people' })
})

test('the rules get the list and the year each time, the year from the calendar as it is then, and other games get neither', () => {
  const seen = []
  let year = 2031
  const spy = (id, needs) => {
    const note = name => (...args) => {
      seen.push([id, name, args.at(-1).photos, args.at(-1).year])
      return { state: { dueAt: args.at(-1).now + 1_000 } }
    }
    const { rules, ...sample } = modules.find(({ manifest }) => manifest.id === 'year')
    return {
      ...sample,
      manifest: { ...sample.manifest, id, needs, options: [] },
      rules: {
        ...rules, start: note('start'), advance: note('advance'), photos: note('photos'),
        checkPhotos: (list, now) => { seen.push([id, 'check', list, now]); return { ok: true, reason: null } },
        deadline: state => state.dueAt, seat: state => ({ state }), tv: () => ({}), phone: () => ({}), finished: () => null,
      },
    }
  }
  const t = table({ photos: PHOTOS, year: () => year, games: [spy('with', ['photos']), spy('without', [])] })
  seen.length = 0
  t.start('with')
  const more = [...PHOTOS].reverse()
  year = 2032 // New Year, in the middle of the game.
  t.wait(1_000)
  t.tell(more)
  t.wait(1_000)
  assert.deepEqual(seen.filter(([, name]) => name !== 'check'), [
    ['with', 'start', PHOTOS, 2031], ['with', 'advance', PHOTOS, 2032], ['with', 'photos', more, 2032], ['with', 'advance', more, 2032],
  ])
  assert.ok(seen.filter(([, name]) => name === 'check').every(([, , , when]) => when === 2031 || when === 2032))

  const other = table({ photos: PHOTOS, games: [spy('with', ['photos']), spy('without', [])] })
  seen.length = 0
  other.start('without')
  other.wait(1_000)
  other.tell(more)
  assert.deepEqual(seen.filter(([id]) => id === 'without'), [['without', 'start', undefined, undefined], ['without', 'advance', undefined, undefined]])
})

test('the real clock says the year, a whole number', () => {
  const t = table({ photos: PHOTOS, year: null })
  assert.equal(t.card('year').ok, true)
  const now = new Date().getFullYear()
  const with2 = year => PHOTOS.slice(0, 2).map((photo, i) => ({ ...photo, year: i ? year : now - 20 }))
  t.tell(with2(now))
  assert.equal(t.card('year').ok, true)
  t.tell(with2(now + 1)) // Nobody has a photo from next year, so that one doesn't count.
  assert.equal(t.card('year').ok, false)
})

test('a photo game that breaks over the list takes no other game with it', () => {
  const broken = modules.map(module => (module.manifest.id !== 'photo' ? module
    : { ...module, rules: { ...module.rules, checkPhotos: () => { throw new Error('no') } } }))
  const t = table({ photos: PHOTOS, games: broken })
  assert.deepEqual([t.card('photo').ok, t.card('photo').why], [false, 'photos'])
  assert.equal(t.card('year').ok, true)
  assert.equal(t.start('match').ok, true)
})

test('the names for the TV: new for each round, an address for each step, and nothing that says what comes next', () => {
  let n = 0
  const names = createPhotoNames(() => String(++n).padStart(32, '0'))
  const show = (photoId, photoStep) => names.rename({ panel: { photoId, photoStep, prompt: 'Who?' } }, true)
  const a0 = show('a', 0)
  assert.deepEqual(show('a', 0), a0)
  const a1 = show('a', 1)
  assert.equal(a1.photo.id, a0.photo.id)
  assert.notEqual(a1.photo.src, a0.photo.src)
  assert.equal(names.find(a0.photo.src.slice(8)), null)
  assert.deepEqual(names.find(a1.photo.src.slice(8)), { id: 'a', step: 1 })
  const again = show('a', 0) // The same photo in a later game.
  assert.notEqual(again.photo.id, a0.photo.id)
  const b = show('b', 0)
  assert.notEqual(b.photo.id, again.photo.id)
  assert.equal(JSON.stringify([a0, a1, again, b]).match(/"photoId":"[ab]"/), null)
  const file = b.photo.src.slice(8)
  assert.deepEqual(names.rename({ status: 'results' }, false), { status: 'results' })
  assert.equal(names.find(file), null)
  const real = createPhotoNames()
  assert.match(real.rename({ panel: { photoId: 'a', photoStep: 0 } }, true).photo.src, /^\/photos\/[0-9a-f]{32}$/)
})
