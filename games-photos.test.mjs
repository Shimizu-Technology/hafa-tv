import assert from 'node:assert/strict'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { inspectConverterJpeg } from './control/convert.mjs'
import { drawnPictures, writeGamePhotos } from './games-photos.fixture.mjs'
import {
  createGamePhotosReader, GAME_LIST_FILENAME, GAME_LIST_LIFE_MS, GAME_PHOTO_SIDES, gamePhotoFile, gamePhotoSides, MAX_GAME_LIST_BYTES,
  MAX_GAME_PHOTOS, normalizeGameName, parseGameList, serializeGameList
} from './games-photos.mjs'
import { readSharedFile } from './published.mjs'

const id = number => number.toString(16).padStart(32, '0')
const people = [
  { id: id(1), kind: 'person', name: 'Auntie Example', year: 1998 },
  { id: id(2), kind: 'place', name: 'Test Beach', year: null },
  { id: id(3), kind: 'event', name: 'Made-up Party', year: 2020 }
]
const text = value => Buffer.from(JSON.stringify(value))

function folder(t, photos = people, options) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-games-photos-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'games-photos')
  mkdirSync(dir)
  chmodSync(dir, 0o750)
  const entries = photos && writeGamePhotos(dir, photos, options)
  const { uid: ownerUid, gid: groupGid } = statSync(dir)
  const reader = overrides => createGamePhotosReader({ dir, ownerUid, groupGid, ...overrides })
  return { root, dir, entries, ownerUid, groupGid, reader }
}

test('a name is one line of 1 to 30 characters with something to see', () => {
  for (const [raw, name] of [
    ['  Auntie   Example ', 'Auntie Example'], ['Nåna', 'Nåna'], ['Na\u030ana', 'Nåna'], ['🌴'.repeat(30), '🌴'.repeat(30)], ['Kite 👩‍👩‍👧 🏴󠁧󠁢󠁷󠁬󠁳󠁿 ❤️', 'Kite 👩‍👩‍👧 🏴󠁧󠁢󠁷󠁬󠁳󠁿 ❤️'],
    ['Nguyễn Thị Ví Dụ', 'Nguyễn Thị Ví Dụ'], ["O'Test", "O'Test"]
  ]) assert.equal(normalizeGameName(raw), name)
  for (const raw of ['', '   ', 'x'.repeat(31), 'two\nlines', 'tab\there', 'a\u202eb', 'a\u2066b', 'a\u2028b', 'Aun\u200dtie', 'Aun\u00adtie', 'Aun\u2060tie', 'Auntie\ufe0f', '👩\u200d', 'n' + '\u0330'.repeat(29), '\u200b', '\u0301', '\ud800', null, 7, ['Name'], {}]) {
    assert.equal(normalizeGameName(raw), null, JSON.stringify(raw))
  }
})

test('the list is refused whole when anything in it is wrong, and the largest list fits', t => {
  const { entries } = folder(t)
  const until = 5
  const good = { v: 1, until, photos: entries }
  assert.deepEqual(parseGameList(serializeGameList({ until, photos: entries })), { until, photos: entries })
  const [first] = entries
  const size = first.sizes[4]
  const sizes = changed => first.sizes.map((item, step) => step === 4 ? { ...size, ...changed } : item)
  for (const bad of [
    null, [], { ...good, v: 2 }, { ...good, until: -1 }, { ...good, until: '5' }, { ...good, photos: {} },
    { ...good, photos: [first, first] },
    ...[
      { id: 'x' }, { id: '../../../../etc/passwd' }, { id: id(1).toUpperCase().replace('1', 'A') }, { kind: 'pet' }, { kind: undefined },
      { name: '' }, { name: null }, { name: ' Spaces ' }, { name: 'x'.repeat(31) }, { name: 'a\u202eb' }, { year: undefined }, { year: '1998' }, { year: 1799 },
      { year: 1998.5 }, { sizes: first.sizes.slice(1) }, { sizes: [...first.sizes].reverse() }, { sizes: sizes({ width: 1281 }) },
      { sizes: sizes({ width: 100, height: 75 }) }, { sizes: sizes({ height: 1281 }) }, { sizes: first.sizes.with(3, { ...first.sizes[3], height: 97 }) },
      { sizes: first.sizes.map((item, step) => ({ ...item, width: [16, 48, 144, 432, 1280][step], height: [12, 36, 108, 324, 960][step] })) }, // The old sizes.
      { sizes: first.sizes.with(3, size) }, { sizes: sizes({ height: 0 }) }, { sizes: sizes({ bytes: 0 }) },
      { sizes: sizes({ bytes: 5e6 }) }, { sizes: sizes({ sha256: 'x' }) }, { sizes: null }
    ].map(change => ({ ...good, photos: [{ ...first, ...change }] }))
  ]) {
    assert.equal(parseGameList(text(bad)), null, JSON.stringify(bad)?.slice(0, 120))
  }
  for (const bytes of [Buffer.alloc(0), Buffer.from('{'), Buffer.from([0xff]), Buffer.alloc(MAX_GAME_LIST_BYTES + 1, 32), 'text', null]) {
    assert.equal(parseGameList(bytes), null)
  }
  for (const name of ['', null]) assert.throws(() => serializeGameList({ until, photos: [{ ...first, name }] }), /invalid-game-list/)

  const many = count => Array.from({ length: count }, (_, i) => ({
    ...first, id: id(i + 1), name: '"'.repeat(30),
    sizes: first.sizes.map(item => ({ ...item, bytes: 4 * 1024 * 1024 }))
  }))
  assert.equal(parseGameList(serializeGameList({ until, photos: many(MAX_GAME_PHOTOS) })).photos.length, MAX_GAME_PHOTOS)
  for (const glyph of ['🌴', '"']) {
    assert.ok(serializeGameList({ until, photos: many(MAX_GAME_PHOTOS).map(photo => ({ ...photo, name: glyph.repeat(30) })) }).length < MAX_GAME_LIST_BYTES)
  }
  assert.throws(() => serializeGameList({ until, photos: many(MAX_GAME_PHOTOS + 1) }), /invalid-game-list/)
})

test('every step before the last is at most 96 pixels and a third of the sharp picture, for small photos too', () => {
  for (const [side, sides] of [
    [1920, [12, 24, 48, 96, 1280]], [1280, [12, 24, 48, 96, 1280]], [400, [12, 24, 48, 96, 400]], [288, [12, 24, 48, 96, 288]], [150, [6, 12, 25, 50, 150]]
  ]) assert.deepEqual(gamePhotoSides(side), sides)
  for (let side = 3; side <= 1920; side++) {
    const sides = gamePhotoSides(side)
    assert.equal(sides[4], Math.min(side, 1280))
    assert.ok(sides[3] <= Math.min(96, sides[4] / 3) && sides.every((value, step) => value >= (sides[step - 1] ?? 1)), String(side))
  }
})

test('the reader gives the list without file details, and each step in its own size', async t => {
  const f = folder(t)
  const reader = f.reader()
  assert.deepEqual(await reader.list(), people)
  for (const [index, photo] of people.entries()) {
    const expected = drawnPictures(index + 1)
    for (const [step, side] of GAME_PHOTO_SIDES.entries()) {
      const bytes = await reader.photo(photo.id, step)
      assert.deepEqual(bytes, expected[step])
      assert.deepEqual([inspectConverterJpeg(bytes).ok, inspectConverterJpeg(bytes).width], [true, side])
    }
  }
  for (const [wrong, step] of [
    [id(9), 0], [id(1), 5], [id(1), -1], [id(1), 0.5], [id(1), '0'], [id(1), undefined],
    ['../' + id(1), 0], [undefined, 0], [{}, 0], ['__proto__', 0]
  ]) assert.equal(await reader.photo(wrong, step), null)
})

test('a list or picture with a wrong owner, group, mode, link, size or hash is never used', async t => {
  const other = { ownerUid: 4_000_000, groupGid: 4_000_001 }
  const cases = {
    'another owner': { reader: { ownerUid: other.ownerUid } },
    'another group': { reader: { groupGid: other.groupGid } },
    'folder others can read': { break: f => chmodSync(f.dir, 0o755) },
    'folder the group can write': { break: f => chmodSync(f.dir, 0o770) },
    'list others can read': { break: f => chmodSync(join(f.dir, GAME_LIST_FILENAME), 0o644) },
    'list the group can write': { break: f => chmodSync(join(f.dir, GAME_LIST_FILENAME), 0o660) },
    'folder that is a link': { break: f => { renameSync(f.dir, f.dir + '-real'); symlinkSync(f.dir + '-real', f.dir) } },
    'list that is a link': {
      break: f => {
        const path = join(f.dir, GAME_LIST_FILENAME)
        renameSync(path, join(f.root, 'elsewhere.json'))
        symlinkSync(join(f.root, 'elsewhere.json'), path)
      }
    },
    'list with a second name': { break: f => linkSync(join(f.dir, GAME_LIST_FILENAME), join(f.root, 'second')) },
    'no folder': { break: f => rmSync(f.dir, { recursive: true }) }
  }
  for (const [name, setup] of Object.entries(cases)) {
    await t.test(name, async t => {
      const f = folder(t)
      const reader = f.reader(setup.reader)
      setup.break?.(f)
      assert.deepEqual(await reader.list(), [])
      assert.equal(await reader.photo(id(1), 0), null)
    })
  }

  const path = f => join(f.dir, gamePhotoFile(id(1), 4))
  const pictures = {
    'picture that is a link': f => {
      renameSync(path(f), join(f.root, 'elsewhere.jpg'))
      symlinkSync(join(f.root, 'elsewhere.jpg'), path(f))
    },
    'picture others can read': f => chmodSync(path(f), 0o644),
    'picture with a second name': f => linkSync(path(f), join(f.root, 'second')),
    'picture that changed': f => {
      const bytes = readFileSync(path(f))
      bytes[bytes.length - 3] ^= 1
      writeFileSync(path(f), bytes)
    },
    'picture that grew': f => writeFileSync(path(f), Buffer.concat([readFileSync(path(f)), Buffer.from([0])])),
    'picture of another photo': f => writeFileSync(path(f), readFileSync(join(f.dir, gamePhotoFile(id(2), 4)))),
    'picture that is gone': f => rmSync(path(f))
  }
  for (const [name, breakIt] of Object.entries(pictures)) {
    await t.test(name, async t => {
      const f = folder(t)
      breakIt(f)
      assert.equal(await f.reader().photo(id(1), 4), null)
      assert.ok(await f.reader().photo(id(1), 3), 'the other sizes still work')
    })
  }
})

test('a list the control server stopped renewing runs out, and one from the future is refused', async t => {
  const start = Date.now()
  const f = folder(t, people, { until: start + GAME_LIST_LIFE_MS })
  let time = start
  const reader = f.reader({ now: () => time })
  assert.equal((await reader.list()).length, 3)
  time = start + GAME_LIST_LIFE_MS - 1
  assert.ok(await reader.photo(id(1), 0))
  time++
  assert.deepEqual(await reader.list(), [])
  assert.equal(await reader.photo(id(1), 0), null)
  time = start - 1
  assert.deepEqual(await reader.list(), [])
})

test('a picture that was being read when its photo left the list, or the list ran out, is not given', async t => {
  const start = Date.now()
  for (const change of ['taken out', 'other picture', 'ran out', 'nothing']) {
    const f = folder(t, people, { until: start + GAME_LIST_LIFE_MS })
    let time = start
    const reader = f.reader({ now: () => time, read: async (dirs, name, ...rest) => {
      const bytes = await readSharedFile(dirs, name, ...rest)
      if (name !== GAME_LIST_FILENAME) {
        if (change === 'taken out') writeGamePhotos(f.dir, people.slice(1), { until: start + GAME_LIST_LIFE_MS })
        if (change === 'other picture') writeGamePhotos(f.dir, [people[1], people[0]], { until: start + GAME_LIST_LIFE_MS })
        if (change === 'ran out') time += GAME_LIST_LIFE_MS
      }
      return bytes
    } })
    assert.equal(Boolean(await reader.photo(id(1), 4)), change === 'nothing', change)
  }
})

test('a look at the list that began before the photo left it does not count as the look after reading', { timeout: 20_000 }, async t => {
  const f = folder(t)
  const [pictureRead, oldLook, goOn] = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()]
  let holding = false
  const reader = f.reader({ read: async (dirs, name, ...rest) => {
    const bytes = await readSharedFile(dirs, name, ...rest)
    if (name !== GAME_LIST_FILENAME) {
      pictureRead.resolve()
      await goOn.promise
    } else if (holding) {
      holding = false
      oldLook.resolve() // It has the list with the photo, and takes its time.
      await delay(200)
    }
    return bytes
  } })
  const picture = reader.photo(id(1), 4)
  await pictureRead.promise
  holding = true
  const old = reader.list() // As the game server does every two seconds.
  await oldLook.promise
  writeGamePhotos(f.dir, people.slice(1))
  goOn.resolve()
  assert.equal(await picture, null)
  assert.deepEqual(await old, people)
})

test('a removed photo is noticed within ten seconds, and new facts are told too', { timeout: 30_000 }, async t => {
  const f = folder(t)
  const seen = []
  let told
  const next = () => new Promise(resolve => { told = resolve })
  let wait = next()
  const stop = f.reader().watch(change => { seen.push(change); told() })
  t.after(stop)
  await wait
  assert.deepEqual(seen, [{ photos: people, removed: [] }])

  wait = next()
  const removedAt = performance.now()
  writeGamePhotos(f.dir, people.slice(1))
  // The file is still there. It's the list that counts.
  assert.equal(await f.reader().photo(id(1), 0), null)
  await wait
  assert.ok(performance.now() - removedAt < 10_000)
  assert.deepEqual(seen[1], { photos: people.slice(1), removed: [id(1)] })

  wait = next()
  const renamed = [{ ...people[1], name: 'Other Beach' }, people[2]]
  writeGamePhotos(f.dir, renamed)
  await wait
  assert.deepEqual(seen[2], { photos: renamed, removed: [] })

  stop()
  rmSync(join(f.dir, GAME_LIST_FILENAME))
  await delay(2_500)
  assert.equal(seen.length, 3)
})

test('an error in the game doesn’t lose a removal: it is told again until it arrives', { timeout: 20_000 }, async t => {
  const f = folder(t)
  const seen = []
  let failures = 2
  t.after(f.reader({ every: 20 }).watch(change => {
    if (change.removed.length && failures > 0) {
      failures--
      throw Error('test game failure')
    }
    seen.push(change)
  }))
  while (!seen.length) await delay(5)
  writeGamePhotos(f.dir, people.slice(1))
  while (seen.length < 2) await delay(5)
  assert.equal(failures, 0)
  assert.deepEqual(seen, [{ photos: people, removed: [] }, { photos: people.slice(1), removed: [id(1)] }])
})

test('a stuck picture ends as null in time, and more requests never pile up', { timeout: 20_000 }, async t => {
  const f = folder(t)
  const release = Promise.withResolvers()
  let pictures = 0
  const reader = f.reader({ timeout: 100, read: async (dirs, name, ...rest) => {
    if (name !== GAME_LIST_FILENAME) {
      pictures++
      await release.promise
    }
    return readSharedFile(dirs, name, ...rest)
  } })
  const awake = setInterval(() => {}, 1_000) // The reader's own time limit doesn't keep a process running.
  t.after(() => clearInterval(awake))
  const started = performance.now()
  const replies = await Promise.all(Array.from({ length: 50 }, () => reader.photo(id(1), 4)))
  assert.ok(replies.every(bytes => bytes === null))
  assert.ok(performance.now() - started < 5_000)
  assert.equal(await reader.photo(id(1), 4), null)
  assert.ok(pictures <= 2, String(pictures))
  release.resolve()
  await delay(50)
  assert.ok(await reader.photo(id(1), 4), 'and it works again')
})

test('a stuck disk counts as no photos and never piles up reads', { timeout: 20_000 }, async t => {
  const f = folder(t)
  let stuck = false
  let reads = 0
  const read = (...args) => {
    reads++
    return stuck ? new Promise(() => {}) : readSharedFile(...args)
  }
  const reader = f.reader({ read, every: 20, timeout: 500 })
  const seen = []
  const gone = Promise.withResolvers()
  t.after(reader.watch(change => {
    seen.push(change)
    if (change.removed.length) gone.resolve()
  }))
  const awake = setInterval(() => {}, 1_000)
  t.after(() => clearInterval(awake))
  while (!seen.at(-1)?.photos.length) await delay(5) // A busy computer can miss the first look.
  stuck = true
  await gone.promise
  assert.deepEqual(seen.at(-1), { photos: [], removed: people.map(photo => photo.id) })
  const before = reads
  await Promise.all([reader.list(), reader.list(), reader.photo(id(1), 0)])
  assert.ok(reads <= before + 1)
})

test('a list replaced in the middle of a read is read again instead of losing every photo', async t => {
  const f = folder(t)
  let failures = 2
  const reader = f.reader({ read: (...args) => failures-- > 0 ? Promise.resolve(null) : readSharedFile(...args) })
  assert.deepEqual(await reader.list(), people)
})
