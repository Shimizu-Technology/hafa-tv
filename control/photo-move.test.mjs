import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { parseManifest } from '../published-manifest.mjs'
import { configuration, makeFolders, oldLibrary, person } from './photo-library.fixture.mjs'
import { movePhotos } from './photo-tables.mjs'
import { startControl } from './server.mjs'

const stages = ['photos-table-made', 'photos-copied', 'old-photos-dropped', 'photos-moved']
const people = [person('Ana'), person('Ben'), person('Kiko', 'member')]

function folders(t) {
  const made = makeFolders()
  t.after(() => rmSync(made.root, { recursive: true, force: true }))
  return made
}
const databasePath = state => join(state, 'control.sqlite')
const privately = made => ({ ...configuration(made), private: true })

function rows(path) {
  const db = path instanceof DatabaseSync ? path : new DatabaseSync(path)
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all()
    return new Map(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM ${name}`).all()
      .map(row => JSON.stringify(row)).sort()]))
  } finally { if (db !== path) db.close() }
}
function assertKept(before, after) {
  // Newer versions may add columns, and never change what was there.
  for (const [name, content] of before) {
    const columns = content.length ? Object.keys(JSON.parse(content[0])) : []
    assert.deepEqual(after.get(name).map(row => JSON.stringify(JSON.parse(row), columns)).sort(), content, name)
  }
}
function files(folder) {
  return new Map(readdirSync(folder).sort().map(name => [name, readFileSync(join(folder, name), 'base64')]))
}
function open(path) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON')
  return db
}
const check = db => {
  assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(row => ({ ...row })), [{ integrity_check: 'ok' }])
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
}

test('an old library of 1,000 photos keeps every photo, state, album, fingerprint and file', async t => {
  const made = folders(t)
  const photos = oldLibrary(made, { count: 1000, people })
  const path = databasePath(made.state)
  const before = rows(path)
  const pictures = files(join(made.state, 'photos'))
  assert.equal(before.get('photos').length, 1000)
  assert.ok(before.get('album_photos').length > 500)

  const moves = []
  const start = () => startControl(privately(made), { photoCheckpoint: stage => moves.push(stage) })
  await (await start()).close()
  assert.deepEqual(moves.filter(stage => stages.includes(stage)), stages)
  const after = rows(path)
  assertKept(before, after)
  assert.deepEqual(files(join(made.state, 'photos')), pictures)
  const shown = photos.filter(photo => photo.state === 'shown').map(photo => photo.id).reverse()
  const { photos: published } = parseManifest(readFileSync(join(made.publishedDir, 'manifest.json')))
  assert.deepEqual(published, shown)
  assert.deepEqual(after.get('deleted_photos'), [])

  // The names of who added them: from the log, or from the photo itself.
  const senders = new Map(after.get('photo_senders').map(row => Object.values(JSON.parse(row))))
  for (const { id, actor } of photos) assert.equal(senders.get(id) ?? null, actor)

  // Starting again changes nothing.
  moves.length = 0
  await (await start()).close()
  assert.deepEqual(moves.filter(stage => stages.includes(stage)), [])
  assert.deepEqual(rows(path), after)
  const db = open(path)
  try { check(db) } finally { db.close() }
})

test('a power cut at any point of the move leaves the old library or the finished one', t => {
  const made = folders(t)
  oldLibrary(made, { count: 1000, people })
  const path = databasePath(made.state)
  const before = rows(path)
  const db = open(path)
  // With hardly any memory, half-done pages reach the disk long before the end, as they could with a big library.
  db.exec('PRAGMA cache_size = 5')
  const copies = []
  function copy(stage) {
    const folder = join(made.root, stage)
    mkdirSync(folder)
    for (const name of readdirSync(made.state).filter(name => name.startsWith('control.sqlite'))) {
      copyFileSync(join(made.state, name), join(folder, name))
    }
    copies.push({ stage, path: databasePath(folder) })
  }
  assert.equal(movePhotos(db, copy), true)
  copy('finished')
  assert.deepEqual(copies.map(({ stage }) => stage), [...stages, 'finished'])
  assert.ok(copies.filter(({ path }) => existsSync(path + '-journal')).length >= 2)
  db.close()
  for (const { stage, path } of copies) {
    const left = open(path)
    try {
      check(left)
      assertKept(before, rows(left))
      assert.equal(movePhotos(left), stage !== 'finished', stage)
      assert.equal(movePhotos(left), false)
      check(left)
      assertKept(before, rows(left))
      assert.equal(left.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
      assert.deepEqual(rows(left).has('photos_moved'), false)
    } finally { left.close() }
  }
})

test('a move that fails leaves the old library untouched, and the next start finishes it', async t => {
  const made = folders(t)
  oldLibrary(made, { count: 60, people })
  const path = databasePath(made.state)
  const before = rows(path)
  for (const stage of stages) {
    await assert.rejects(startControl(privately(made), {
      photoCheckpoint(reached) { if (reached === stage) throw Error('disk full') }
    }), /disk full/)
    assert.deepEqual(rows(path), before, stage)
  }
  await (await startControl(privately(made))).close()
  assertKept(before, rows(path))
})

test('a photos table with something unknown in it is left alone', t => {
  const made = folders(t)
  oldLibrary(made, { count: 10, people })
  const db = open(databasePath(made.state))
  try {
    db.exec("ALTER TABLE photos ADD COLUMN note TEXT DEFAULT 'keep me'")
    const before = rows(db)
    assert.throws(() => movePhotos(db), /unknown-photos-table/)
    assert.deepEqual(rows(db), before)
  } finally { db.close() }
})
