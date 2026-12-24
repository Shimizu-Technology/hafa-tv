import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ALBUM_ID, albumStore, createAlbumTables } from './albums.mjs'
import { ControlError } from './devices.mjs'

const hexId = n => n.toString(16).padStart(32, '0')
const missingId = 'f'.repeat(32)

function harness() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON;')
  // Matches the photos table shape from control/photos.mjs.
  db.exec(`
    CREATE TABLE photos (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL CHECK (state IN ('shown', 'hidden', 'waiting', 'skipped')),
      source TEXT NOT NULL,
      source_hash TEXT NOT NULL,
      added INTEGER NOT NULL,
      version INTEGER NOT NULL,
      changed_by TEXT,
      changed_at INTEGER NOT NULL
    );
    CREATE INDEX photo_order ON photos(state, added DESC, id DESC);
  `)
  let time = 1_700_000_000_000
  let markChangedCalls = 0
  const missingFiles = new Set()

  createAlbumTables(db)
  const tvPhotosStmt = db.prepare('SELECT id, added FROM tv_photos ORDER BY added DESC, id DESC')
  const insertPhoto = db.prepare(
    "INSERT INTO photos (id, state, source, source_hash, added, version, changed_by, changed_at) VALUES (?, ?, 'upload', ?, ?, 1, NULL, ?)"
  )
  const updatePhotoState = db.prepare('UPDATE photos SET state = ?, version = version + 1 WHERE id = ?')
  const deletePhotoStmt = db.prepare('DELETE FROM photos WHERE id = ?')
  const albumPhotoLinks = db.prepare('SELECT album, photo FROM album_photos ORDER BY album, photo')

  const photos = {
    markChanged() { markChangedCalls++ },
    playable() {
      return tvPhotosStmt.all().map(row => row.id).filter(id => !missingFiles.has(id))
    }
  }
  const store = albumStore(db, () => time, photos)

  function tx(job) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = job()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function addPhoto(id, state = 'shown', { added = ++time, fileMissing = false } = {}) {
    insertPhoto.run(id, state, `hash-${id}`, added, added)
    if (fileMissing) missingFiles.add(id)
    return id
  }

  function setPhotoState(id, state) {
    updatePhotoState.run(state, id)
  }

  function deletePhoto(id) {
    deletePhotoStmt.run(id)
  }

  function tvPhotoIds() {
    return tvPhotosStmt.all().map(row => row.id)
  }

  function resetChanged() {
    const count = markChangedCalls
    markChangedCalls = 0
    return count
  }

  function assertRefusal(fn, status, code, { hasCurrent = status === 409 } = {}) {
    let caught
    try {
      tx(fn)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof ControlError, `expected ControlError, got ${caught}`)
    assert.equal(caught.status, status)
    assert.equal(caught.message, code)
    if (hasCurrent) {
      assert.deepEqual(caught.details, { current: store.list() })
    } else {
      assert.deepEqual(caught.details, {})
    }
    return caught
  }

  return {
    db,
    store,
    tx,
    addPhoto,
    setPhotoState,
    deletePhoto,
    tvPhotoIds,
    missingFiles,
    albumPhotoLinks: () => albumPhotoLinks.all().map(({ album, photo }) => ({ album, photo })),
    get changed() { return markChangedCalls },
    resetChanged,
    setTime(next) { time = next },
    assertRefusal
  }
}

test('createAlbumTables creates schema, index, single tv_choice row, tv_photos view, and is idempotent', () => {
  const h = harness()
  const { db, store, tx } = h

  assert.deepEqual(store.list(), { choice: { mode: 'all', version: 1 }, albums: [] })

  const index = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'album_photos' AND name = 'album_photos_photo'"
  ).get()
  assert.ok(index, 'expected photo index on album_photos')

  const view = db.prepare("SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'tv_photos'").get()
  assert.ok(view, 'expected tv_photos view')

  // Second tv_choice row and invalid mode are blocked by table constraints.
  assert.throws(() => db.exec("INSERT INTO tv_choice (one, mode, version) VALUES (2, 'all', 1)"))
  assert.throws(() => db.exec("UPDATE tv_choice SET mode = 'invalid' WHERE one = 1"))

  // Mutate state, then call createAlbumTables again as at restart.
  const p1 = h.addPhoto(hexId(1))
  const created = tx(() => store.create('Beach'))
  const albumId = created.albums[0].id
  tx(() => store.changePhotos(albumId, { add: [p1], remove: [] }))
  tx(() => store.choose(1, 'albums', [albumId]))

  createAlbumTables(db)
  const after = store.list()
  assert.deepEqual(after.choice, { mode: 'albums', version: 2 })
  assert.equal(after.albums.length, 1)
  assert.equal(after.albums[0].name, 'Beach')
  assert.equal(after.albums[0].onTv, true)
  assert.equal(after.albums[0].photos, 1)
})

test('foreign keys stay enforced and deleting a photo or album cascades its links', () => {
  const h = harness()
  const { db, store, tx } = h

  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
  const p1 = h.addPhoto(hexId(1))
  const p2 = h.addPhoto(hexId(2))
  const albumA = tx(() => store.create('Album A')).albums[0].id
  const albumB = tx(() => store.create('Album B')).albums.find(a => a.name === 'Album B').id
  tx(() => store.changePhotos(albumA, { add: [p1, p2], remove: [] }))
  tx(() => store.changePhotos(albumB, { add: [p1], remove: [] }))

  assert.equal(h.albumPhotoLinks().length, 3)

  // Foreign key check rejects bogus references directly in album_photos.
  assert.throws(() => db.prepare('INSERT INTO album_photos (album, photo) VALUES (?, ?)').run(missingId, p1))
  assert.throws(() => db.prepare('INSERT INTO album_photos (album, photo) VALUES (?, ?)').run(albumA, missingId))

  // Deleting a photo removes its links from every album.
  h.deletePhoto(p1)
  assert.deepEqual(h.albumPhotoLinks(), [{ album: albumA, photo: p2 }])

  // Deleting an album removes its links while keeping the photo in photos.
  tx(() => store.remove(albumA, 1))
  assert.deepEqual(h.albumPhotoLinks(), [])
  assert.ok(db.prepare('SELECT id FROM photos WHERE id = ?').get(p2), 'removing an album must not delete its photos')
})

test('store writes participate in the caller transaction and never open or commit their own', () => {
  const h = harness()
  const { db, store } = h
  const p1 = h.addPhoto(hexId(1))

  // Create + rename + changePhotos + choose inside one transaction, then roll back.
  db.exec('BEGIN IMMEDIATE')
  const created = store.create('Temp')
  const id = created.albums[0].id
  store.rename(id, 1, 'Temp 2')
  store.changePhotos(id, { add: [p1], remove: [] })
  store.choose(1, 'albums', [id])
  db.exec('ROLLBACK')

  assert.deepEqual(store.list(), { choice: { mode: 'all', version: 1 }, albums: [] })
  assert.deepEqual(h.albumPhotoLinks(), [])

  // Also check remove rolled back by caller.
  const persisted = h.tx(() => store.create('Keep')).albums[0].id
  db.exec('BEGIN IMMEDIATE')
  store.remove(persisted, 1)
  db.exec('ROLLBACK')
  assert.equal(store.list().albums.length, 1)
  assert.equal(store.list().albums[0].id, persisted)
})

test('create validates names, normalizes case/spaces/accents, sorts by name_key, and enforces 50-album limit', () => {
  const h = harness()
  const { store, tx, assertRefusal } = h

  // Invalid names rejected with 400 invalid-album-name and no changes.
  for (const bad of [
    undefined, null, 42, {}, [],
    '', '   ', '\t\n',
    '\u200b\u200d\u034f\u00ad', '\u2800', ' \u2800\u200b ',
    'Line\nBreak', 'Tab\tName', 'Null\u0000Byte', 'Bidi\u202eFlip',
    'a'.repeat(41)
  ]) {
    assertRefusal(() => store.create(bad), 400, 'invalid-album-name')
  }
  assert.equal(store.list().albums.length, 0)
  assert.equal(h.changed, 0)

  // Trimmed, max 40 chars, emoji, and accented names work.
  const r1 = tx(() => store.create('  Caf\u00e9  '))
  assert.equal(r1.albums[0].name, 'Caf\u00e9')
  assert.match(r1.albums[0].id, ALBUM_ID)
  assert.equal(r1.albums[0].version, 1)
  assert.equal(r1.albums[0].onTv, false)

  // Duplicate names differing only by case, spaces, or accents written two ways (NFC vs NFD).
  for (const dup of [
    'caf\u00e9',
    'CAF\u00c9',
    '  Caf\u00e9  ',
    '\u00a0Caf\u00e9\u00a0',
    'Cafe\u0301',
    'cafe\u0301',
    '  CAFE\u0301  '
  ]) {
    assertRefusal(() => store.create(dup), 409, 'album-name-taken')
  }

  // Exact 40-char name with outer spaces and emoji name succeed, sorted by name_key.
  tx(() => store.create('  ' + 'z'.repeat(40) + '  '))
  tx(() => store.create('alpha'))
  tx(() => store.create('Beta'))
  tx(() => store.create('👩\u200d💻'))
  assert.deepEqual(
    store.list().albums.map(a => a.name),
    ['alpha', 'Beta', 'Caf\u00e9', 'z'.repeat(40), '👩\u200d💻']
  )

  // Fill to 50 albums, then 51st is refused with too-many-albums.
  for (let i = store.list().albums.length + 1; i <= 50; i++) {
    tx(() => store.create(`Album ${String(i).padStart(2, '0')}`))
  }
  assert.equal(store.list().albums.length, 50)
  assertRefusal(() => store.create('Album 51'), 409, 'too-many-albums')
  assert.equal(store.list().albums.length, 50)

  // Removing one album makes room for a new 50th.
  const first = store.list().albums[0]
  tx(() => store.remove(first.id, first.version))
  assert.equal(store.list().albums.length, 49)
  tx(() => store.create('Album 51'))
  assert.equal(store.list().albums.length, 50)
  assert.equal(h.changed, 0, 'create and unticked remove never call markChanged')
})

test('rename checks id, version, name rules, collisions, allows same-album recase/normalization, and never calls markChanged', () => {
  const h = harness()
  const { store, tx, assertRefusal } = h
  const p1 = h.addPhoto(hexId(1))

  const a = tx(() => store.create('Beach')).albums[0]
  const b = tx(() => store.create('Garden')).albums.find(x => x.name === 'Garden')
  tx(() => store.changePhotos(a.id, { add: [p1], remove: [] }))
  tx(() => store.choose(1, 'albums', [a.id]))
  h.resetChanged()

  // Invalid id / missing album.
  assertRefusal(() => store.rename('not-hex', 1, 'New'), 404, 'not-found')
  assertRefusal(() => store.rename(missingId, 1, 'New'), 404, 'not-found')

  // Invalid version.
  for (const bad of [undefined, null, 0, -1, 1.5, '1', NaN]) {
    assertRefusal(() => store.rename(a.id, bad, 'New'), 400, 'invalid-version')
  }

  // Invalid name.
  assertRefusal(() => store.rename(a.id, 1, '   '), 400, 'invalid-album-name')
  assertRefusal(() => store.rename(a.id, 1, 'x'.repeat(41)), 400, 'invalid-album-name')

  // Stale version leaves album unchanged.
  assertRefusal(() => store.rename(a.id, 2, 'Coast'), 409, 'album-changed')
  assert.equal(store.list().albums.find(x => x.id === a.id).name, 'Beach')

  // Colliding with another album's name (case/spaces/accent).
  assertRefusal(() => store.rename(a.id, 1, '  garden  '), 409, 'album-name-taken')
  assert.equal(store.list().albums.find(x => x.id === a.id).version, 1)

  // Renaming an album to its own name with different case/spaces succeeds.
  const recased = tx(() => store.rename(a.id, 1, '  BEACH  '))
  const a2 = recased.albums.find(x => x.id === a.id)
  assert.equal(a2.name, 'BEACH')
  assert.equal(a2.version, 2)

  // Renaming to accented NFC and then NFD of the same album succeeds, and another album cannot take it.
  tx(() => store.rename(a.id, 2, 'Caf\u00e9'))
  tx(() => store.rename(a.id, 3, 'Cafe\u0301'))
  assertRefusal(() => store.rename(b.id, 1, 'Caf\u00e9'), 409, 'album-name-taken')

  // Even on a ticked album in albums mode, rename never calls markChanged and never bumps choice version.
  assert.equal(h.changed, 0)
  assert.equal(store.list().choice.version, 2)
})

test('changePhotos enforces limits, overlap, states, ignored count, idempotency, and markChanged rules', () => {
  const h = harness()
  const { store, tx, assertRefusal } = h

  const shown1 = h.addPhoto(hexId(1), 'shown')
  const shown2 = h.addPhoto(hexId(2), 'shown')
  const hidden1 = h.addPhoto(hexId(3), 'hidden')
  const waiting1 = h.addPhoto(hexId(4), 'waiting')
  const skipped1 = h.addPhoto(hexId(5), 'skipped')

  const albumA = tx(() => store.create('Album A')).albums[0].id
  const albumB = tx(() => store.create('Album B')).albums.find(a => a.name === 'Album B').id

  // Invalid id / missing album.
  assertRefusal(() => store.changePhotos('bad', { add: [shown1], remove: [] }), 404, 'not-found')
  assertRefusal(() => store.changePhotos(missingId, { add: [shown1], remove: [] }), 404, 'not-found')

  // Invalid lists: neither add nor remove, non-arrays, bad IDs, uppercase hex, overlap.
  assertRefusal(() => store.changePhotos(albumA, {}), 400, 'invalid-photo-list')
  assertRefusal(() => store.changePhotos(albumA, { add: 'bad', remove: [] }), 400, 'invalid-photo-list')
  assertRefusal(() => store.changePhotos(albumA, { add: [], remove: null }), 400, 'invalid-photo-list')
  assertRefusal(() => store.changePhotos(albumA, { add: ['short'], remove: [] }), 400, 'invalid-photo-list')
  assertRefusal(() => store.changePhotos(albumA, { add: ['A'.repeat(32)], remove: [] }), 400, 'invalid-photo-list')
  assertRefusal(() => store.changePhotos(albumA, { add: [shown1], remove: [shown1] }), 400, 'invalid-photo-list')

  // As many photos as the library can hold fit in one change; one more is rejected with nothing changed.
  const bulk = Array.from({ length: 201 }, (_, i) => h.addPhoto(hexId(1000 + i), 'shown'))
  const tooMany = [...bulk, ...Array.from({ length: 4800 }, (_, i) => hexId(100_000 + i))]
  assert.equal(tooMany.length, 5001)
  assertRefusal(() => store.changePhotos(albumA, { add: tooMany, remove: [] }), 400, 'invalid-photo-list')
  assertRefusal(
    () => store.changePhotos(albumA, { add: tooMany.slice(0, 100), remove: tooMany.slice(100) }),
    400, 'invalid-photo-list'
  )
  assert.equal(store.list().albums.find(a => a.id === albumA).photos, 0)

  const added200 = tx(() => store.changePhotos(albumA, { add: bulk.slice(0, 200), remove: [] }))
  assert.equal(added200.ignored, 0)
  assert.equal(added200.albums.find(a => a.id === albumA).photos, 200)

  const split200 = tx(() => store.changePhotos(albumA, {
    add: [bulk[200], ...bulk.slice(0, 99)],
    remove: bulk.slice(100, 200)
  }))
  assert.equal(split200.ignored, 0)
  assert.equal(split200.albums.find(a => a.id === albumA).photos, 101)
  // Clear bulk photos from albumA for clean assertions below.
  tx(() => store.changePhotos(albumA, { add: [], remove: [bulk[200], ...bulk.slice(0, 100)] }))
  assert.equal(store.list().albums.find(a => a.id === albumA).photos, 0)

  // Adding shown + hidden works; waiting, skipped, and deleted are ignored and never linked.
  const res = tx(() => store.changePhotos(albumA, {
    add: [shown1, hidden1, waiting1, skipped1, missingId],
    remove: []
  }))
  assert.equal(res.ignored, 3)
  assert.equal(res.albums.find(a => a.id === albumA).photos, 2)
  assert.deepEqual(
    h.albumPhotoLinks().map(r => r.photo),
    [shown1, hidden1]
  )

  // Adding the same photo twice and removing an absent shown photo are harmless (ignored: 0).
  const dupAdd = tx(() => store.changePhotos(albumA, { add: [shown1], remove: [shown2] }))
  assert.equal(dupAdd.ignored, 0)
  assert.equal(dupAdd.albums.find(a => a.id === albumA).photos, 2)

  // Removing waiting, skipped, or missing IDs counts them as ignored.
  const badRemove = tx(() => store.changePhotos(albumA, { add: [], remove: [waiting1, skipped1, missingId] }))
  assert.equal(badRemove.ignored, 3)

  // No markChanged while mode is 'all'.
  assert.equal(h.changed, 0)

  // Switch to albums mode with albumA ticked; albumB stays unticked.
  tx(() => store.choose(1, 'albums', [albumA]))
  h.resetChanged()

  // Adding shown photo to unticked albumB does NOT call markChanged.
  tx(() => store.changePhotos(albumB, { add: [shown2], remove: [] }))
  assert.equal(h.changed, 0)

  // Adding already-present shown photo or toggling hidden photo on ticked albumA does NOT call markChanged.
  tx(() => store.changePhotos(albumA, { add: [shown1], remove: [hidden1] }))
  assert.equal(h.changed, 0)
  tx(() => store.changePhotos(albumA, { add: [hidden1], remove: [] }))
  assert.equal(h.changed, 0)

  // Adding a new shown photo to ticked albumA DOES call markChanged; removing it DOES call markChanged.
  tx(() => store.changePhotos(albumA, { add: [shown2], remove: [] }))
  assert.equal(h.resetChanged(), 1)
  tx(() => store.changePhotos(albumA, { add: [], remove: [shown2] }))
  assert.equal(h.resetChanged(), 1)
})

test('tv_photos view: multi-album deduplication, hidden never plays, restoring into unchosen album, 151 photos', () => {
  const h = harness()
  const { store, tx } = h

  const p1 = h.addPhoto(hexId(1), 'shown')
  const p2 = h.addPhoto(hexId(2), 'shown')
  const hidden1 = h.addPhoto(hexId(3), 'hidden')

  const albumA = tx(() => store.create('Album A')).albums[0].id
  const albumB = tx(() => store.create('Album B')).albums.find(a => a.name === 'Album B').id
  const albumC = tx(() => store.create('Album C')).albums.find(a => a.name === 'Album C').id

  // p1 in both A and B; hidden1 in A and C; p2 only in B.
  tx(() => store.changePhotos(albumA, { add: [p1, hidden1], remove: [] }))
  tx(() => store.changePhotos(albumB, { add: [p1, p2], remove: [] }))
  tx(() => store.changePhotos(albumC, { add: [hidden1], remove: [] }))

  // Mode 'albums' with A and B chosen.
  const state = tx(() => store.choose(1, 'albums', [albumA, albumB]))
  // p1 plays once; hidden1 never plays.
  assert.deepEqual(new Set(h.tvPhotoIds()), new Set([p1, p2]))
  assert.equal(h.tvPhotoIds().length, 2, 'photo in two chosen albums must appear once in tv_photos')

  // leaves: A has p1 (also in B) + hidden1 -> leaves 0; B has p1 (also in A) + p2 (unique) -> leaves 1; C unticked -> leaves 0.
  assert.equal(state.albums.find(a => a.id === albumA).leaves, 0)
  assert.equal(state.albums.find(a => a.id === albumB).leaves, 1)
  assert.equal(state.albums.find(a => a.id === albumC).leaves, 0)

  // Unticking A keeps p1 playing (via B) and raises B's leaves to 2.
  const afterUntick = tx(() => store.choose(2, 'albums', [albumB]))
  assert.deepEqual(new Set(h.tvPhotoIds()), new Set([p1, p2]))
  assert.equal(afterUntick.albums.find(a => a.id === albumB).leaves, 2)

  // Restoring hidden1 (which is only in unchosen albums A and C) does NOT make it play.
  h.setPhotoState(hidden1, 'shown')
  assert.equal(h.tvPhotoIds().includes(hidden1), false)
  assert.equal(store.photoStates().get(hidden1).plays, false)
  assert.deepEqual(store.photoStates().get(hidden1).albums, [albumA, albumC])

  // 151 shown photos in one chosen album all appear in tv_photos (150 cap is applied later by photos.mjs).
  const album151 = tx(() => store.create('Big Album')).albums.find(a => a.name === 'Big Album').id
  const many = Array.from({ length: 151 }, (_, i) => h.addPhoto(hexId(2000 + i), 'shown'))
  tx(() => store.changePhotos(album151, { add: many, remove: [] }))
  const bigChoice = tx(() => store.choose(3, 'albums', [album151]))
  assert.equal(h.tvPhotoIds().length, 151)
  assert.equal(bigChoice.albums.find(a => a.id === album151).photos, 151)
  assert.equal(bigChoice.albums.find(a => a.id === album151).leaves, 151)
})

test('choose keeps ticks in mode all, rejects invalid inputs, stale versions, and unknown albums', () => {
  const h = harness()
  const { store, tx, assertRefusal } = h

  const p1 = h.addPhoto(hexId(1), 'shown')
  const a = tx(() => store.create('Album A')).albums[0].id
  const b = tx(() => store.create('Album B')).albums.find(x => x.name === 'Album B').id
  tx(() => store.changePhotos(a, { add: [p1], remove: [] }))

  // Validation errors.
  for (const badVersion of [undefined, null, 0, -1, 1.2, '1']) {
    assertRefusal(() => store.choose(badVersion, 'all', []), 400, 'invalid-version')
  }
  assertRefusal(() => store.choose(1, 'other', []), 400, 'invalid-choice')
  assertRefusal(() => store.choose(1, 'albums', undefined), 400, 'invalid-choice')
  assertRefusal(() => store.choose(1, 'albums', 'not-array'), 400, 'invalid-choice')
  assertRefusal(() => store.choose(1, 'albums', ['bad-id']), 400, 'invalid-choice')
  assertRefusal(() => store.choose(1, 'albums', Array.from({ length: 51 }, (_, i) => hexId(i + 1))), 400, 'invalid-choice')

  // Unknown album ID is 409 choice-changed with current.
  assertRefusal(() => store.choose(1, 'albums', [missingId]), 409, 'choice-changed')
  assert.equal(store.list().choice.version, 1)

  // Stale version is 409 choice-changed with nothing changed.
  assertRefusal(() => store.choose(2, 'albums', [a]), 409, 'choice-changed')
  assert.equal(store.list().choice.mode, 'all')

  // Choose album A.
  const c2 = tx(() => store.choose(1, 'albums', [a]))
  assert.equal(c2.choice.mode, 'albums')
  assert.equal(c2.choice.version, 2)
  assert.equal(c2.albums.find(x => x.id === a).onTv, true)
  assert.equal(c2.albums.find(x => x.id === b).onTv, false)
  assert.equal(h.resetChanged(), 1)

  // Re-choosing the exact same albums in albums mode bumps version but does NOT call markChanged.
  const c3 = tx(() => store.choose(2, 'albums', [a]))
  assert.equal(c3.choice.version, 3)
  assert.equal(h.resetChanged(), 0)

  // Switching to mode 'all' keeps the tick on A for later and sets leaves to 0.
  const c4 = tx(() => store.choose(3, 'all', []))
  assert.equal(c4.choice.mode, 'all')
  assert.equal(c4.choice.version, 4)
  assert.equal(c4.albums.find(x => x.id === a).onTv, true, 'mode all must keep ticks for later')
  assert.equal(c4.albums.find(x => x.id === a).leaves, 0)
  assert.equal(h.resetChanged(), 1)

  // Staying in mode 'all' keeps ticks and does NOT call markChanged.
  // A list sent with 'all' is ignored, even one naming an album that's gone.
  const c5 = tx(() => store.choose(4, 'all', [b, 'f'.repeat(32)]))
  assert.equal(c5.choice.version, 5)
  assert.equal(c5.albums.find(x => x.id === a).onTv, true)
  assert.equal(c5.albums.find(x => x.id === b).onTv, false)
  assert.equal(h.resetChanged(), 0)

  // Removing a ticked album while in mode 'all' raises choice.version, does NOT call markChanged.
  const afterRemoveTicked = tx(() => store.remove(a, 1))
  assert.equal(afterRemoveTicked.choice.version, 6)
  assert.equal(h.resetChanged(), 0)

  // Removing an unticked album does NOT raise choice.version and does NOT call markChanged.
  assertRefusal(() => store.remove('bad-id', 1), 404, 'not-found')
  assertRefusal(() => store.remove(missingId, 1), 404, 'not-found')
  for (const badVersion of [undefined, null, 0, -1, 1.5, '1']) {
    assertRefusal(() => store.remove(b, badVersion), 400, 'invalid-version')
  }
  assertRefusal(() => store.remove(b, 2), 409, 'album-changed')
  assert.equal(store.list().albums.some(x => x.id === b), true)
  const afterRemoveUnticked = tx(() => store.remove(b, 1))
  assert.equal(afterRemoveUnticked.choice.version, 6)
  assert.equal(h.resetChanged(), 0)

  // Mode 'all' with albums omitted also works cleanly.
  const c6 = tx(() => store.choose(6, 'all', undefined))
  assert.equal(c6.choice.mode, 'all')
  assert.equal(c6.choice.version, 7)
  assert.equal(h.resetChanged(), 0)
})

test('removing a ticked album in albums mode raises choice version and calls markChanged', () => {
  const h = harness()
  const { store, tx } = h

  const p1 = h.addPhoto(hexId(1), 'shown')
  const p2 = h.addPhoto(hexId(2), 'shown')
  const a = tx(() => store.create('Album A')).albums[0].id
  const b = tx(() => store.create('Album B')).albums.find(x => x.name === 'Album B').id
  tx(() => store.changePhotos(a, { add: [p1], remove: [] }))
  tx(() => store.changePhotos(b, { add: [p2], remove: [] }))
  tx(() => store.choose(1, 'albums', [a, b]))
  h.resetChanged()

  const after = tx(() => store.remove(a, 1))
  assert.equal(after.choice.version, 3)
  assert.equal(after.albums.length, 1)
  assert.equal(after.albums[0].id, b)
  assert.equal(h.resetChanged(), 1)
  assert.deepEqual(h.tvPhotoIds(), [p2])
})

test('nothing-to-show across choose, remove, and changePhotos, with fileMissing, stale versions, and confirmation', () => {
  const h = harness()
  const { store, tx, assertRefusal } = h

  const good1 = h.addPhoto(hexId(1), 'shown')
  const good2 = h.addPhoto(hexId(2), 'shown')
  const missingFilePhoto = h.addPhoto(hexId(3), 'shown', { fileMissing: true })
  const hiddenPhoto = h.addPhoto(hexId(4), 'hidden')

  const albumGood = tx(() => store.create('Good')).albums[0].id
  const albumBroken = tx(() => store.create('Broken')).albums.find(a => a.name === 'Broken').id
  const albumHidden = tx(() => store.create('HiddenOnly')).albums.find(a => a.name === 'HiddenOnly').id
  tx(() => store.changePhotos(albumGood, { add: [good1, missingFilePhoto], remove: [] }))
  tx(() => store.changePhotos(albumBroken, { add: [missingFilePhoto], remove: [] }))
  tx(() => store.changePhotos(albumHidden, { add: [hiddenPhoto], remove: [] }))

  // 1. choose: refusing empty, only-fileMissing, or only-hidden sets leaves choice unchanged.
  assertRefusal(() => store.choose(1, 'albums', []), 409, 'nothing-to-show')
  assertRefusal(() => store.choose(1, 'albums', [albumBroken]), 409, 'nothing-to-show')
  assertRefusal(() => store.choose(1, 'albums', [albumHidden]), 409, 'nothing-to-show')
  assertRefusal(() => store.choose(1, 'albums', [albumBroken], { allowEmpty: 'true' }), 409, 'nothing-to-show')
  assert.deepEqual(store.list().choice, { mode: 'all', version: 1 })
  assert.equal(h.changed, 0)

  // Choice changes in between -> allowEmpty with stale version fails with choice-changed.
  tx(() => store.choose(1, 'albums', [albumGood]))
  h.resetChanged()
  assertRefusal(() => store.choose(1, 'albums', [albumBroken], { allowEmpty: true }), 409, 'choice-changed')
  assert.equal(store.list().albums.find(a => a.id === albumGood).onTv, true)
  assert.equal(h.changed, 0)

  // 2. changePhotos: removing good1 leaves only missingFilePhoto -> refused, nothing changed.
  assert.equal(store.list().albums.find(a => a.id === albumGood).leaves, 1)
  assertRefusal(() => store.changePhotos(albumGood, { add: [], remove: [good1] }), 409, 'nothing-to-show')
  // Atomic swap with hidden photo also refused and neither add nor remove happens.
  assertRefusal(() => store.changePhotos(albumGood, { add: [hiddenPhoto], remove: [good1] }), 409, 'nothing-to-show')
  assert.deepEqual(
    h.albumPhotoLinks().filter(l => l.album === albumGood).map(l => l.photo),
    [good1, missingFilePhoto]
  )
  assert.equal(h.changed, 0)

  // Atomic swap with another playable shown photo succeeds without allowEmpty.
  tx(() => store.changePhotos(albumGood, { add: [good2], remove: [good1] }))
  assert.equal(h.resetChanged(), 1)
  assert.deepEqual(h.tvPhotoIds().sort(), [good2, missingFilePhoto].sort())

  // changePhotos with allowEmpty requires valid, matching choiceVersion.
  assertRefusal(
    () => store.changePhotos(albumGood, { add: [], remove: [good2], allowEmpty: true }),
    400, 'invalid-version'
  )
  assertRefusal(
    () => store.changePhotos(albumGood, { add: [], remove: [good2], allowEmpty: true, choiceVersion: 1 }),
    409, 'choice-changed'
  )
  // Choice changes in between (choice version becomes 3).
  tx(() => store.choose(2, 'albums', [albumGood]))
  assertRefusal(
    () => store.changePhotos(albumGood, { add: [], remove: [good2], allowEmpty: true, choiceVersion: 2 }),
    409, 'choice-changed'
  )
  // Confirming with current choiceVersion (3) succeeds and leaves only missingFilePhoto.
  h.resetChanged()
  tx(() => store.changePhotos(albumGood, { add: [], remove: [good2], allowEmpty: true, choiceVersion: 3 }))
  assert.equal(h.resetChanged(), 1)

  // When playable() is ALREADY empty, choosing another empty album works without allowEmpty.
  tx(() => store.choose(3, 'albums', [albumBroken]))
  assert.equal(store.list().choice.mode, 'albums')
  assert.equal(store.list().choice.version, 4)

  // Restore playable photo in albumGood and switch to it (version -> 5).
  tx(() => store.changePhotos(albumGood, { add: [good1], remove: [] }))
  tx(() => store.choose(4, 'albums', [albumGood]))
  h.resetChanged()

  // 3. remove: removing albumGood empties playable() -> refused, album and links and choice version unchanged.
  assertRefusal(() => store.remove(albumGood, 1), 409, 'nothing-to-show')
  assert.equal(store.list().albums.some(a => a.id === albumGood), true)
  assert.equal(store.list().choice.version, 5)
  assert.equal(h.albumPhotoLinks().filter(l => l.album === albumGood).length, 2)
  assert.equal(h.changed, 0)

  // allowEmpty without choiceVersion -> 400 invalid-version; with stale choiceVersion -> 409 choice-changed.
  assertRefusal(() => store.remove(albumGood, 1, { allowEmpty: true }), 400, 'invalid-version')
  assertRefusal(() => store.remove(albumGood, 1, { allowEmpty: true, choiceVersion: 4 }), 409, 'choice-changed')

  // Album renamed in between -> stale album version -> 409 album-changed even with right choiceVersion.
  tx(() => store.rename(albumGood, 1, 'Good Renamed'))
  assertRefusal(() => store.remove(albumGood, 1, { allowEmpty: true, choiceVersion: 5 }), 409, 'album-changed')

  // Choice changes in between -> stale choiceVersion -> 409 choice-changed even with right album version.
  tx(() => store.choose(5, 'albums', [albumGood]))
  assertRefusal(() => store.remove(albumGood, 2, { allowEmpty: true, choiceVersion: 5 }), 409, 'choice-changed')

  // Confirming with right album version (2) and choiceVersion (6) succeeds and stays in mode 'albums' (never falls back to 'all').
  h.resetChanged()
  const finalState = tx(() => store.remove(albumGood, 2, { allowEmpty: true, choiceVersion: 6 }))
  assert.equal(finalState.choice.mode, 'albums')
  assert.equal(finalState.choice.version, 7)
  assert.equal(finalState.albums.some(a => a.id === albumGood), false)
  assert.equal(h.resetChanged(), 1)
})

test('photoStates returns album IDs and plays for shown and hidden photos in a single SQL query', () => {
  const h = harness()
  const { db, store, tx } = h

  const pShownChosen = h.addPhoto(hexId(1), 'shown')
  const pShownUnchosen = h.addPhoto(hexId(2), 'shown')
  const pShownMissing = h.addPhoto(hexId(3), 'shown', { fileMissing: true })
  const pShownNone = h.addPhoto(hexId(4), 'shown')
  const pHidden = h.addPhoto(hexId(5), 'hidden')
  const pWaiting = h.addPhoto(hexId(6), 'waiting')
  const pSkipped = h.addPhoto(hexId(7), 'skipped')

  const albumZ = tx(() => store.create('Zebra')).albums[0].id
  const albumA = tx(() => store.create('Apple')).albums.find(a => a.name === 'Apple').id
  tx(() => store.changePhotos(albumZ, { add: [pShownChosen, pShownUnchosen, pHidden], remove: [] }))
  tx(() => store.changePhotos(albumA, { add: [pShownChosen, pShownMissing, pHidden], remove: [] }))
  tx(() => store.choose(1, 'albums', [albumA]))

  const states = store.photoStates()
  assert.equal(states.has(pWaiting), false)
  assert.equal(states.has(pSkipped), false)
  assert.deepEqual(states.get(pShownChosen), { albums: [albumA, albumZ], plays: true })
  assert.deepEqual(states.get(pShownUnchosen), { albums: [albumZ], plays: false })
  assert.deepEqual(states.get(pShownMissing), { albums: [albumA], plays: false })
  assert.deepEqual(states.get(pShownNone), { albums: [], plays: false })
  assert.deepEqual(states.get(pHidden), { albums: [albumA, albumZ], plays: false })

  // Verify single-query scaling: adding 200 more photos runs the same constant query count, not N+1.
  let playableCalls = 0
  const spyDb = new DatabaseSync(':memory:')
  spyDb.exec('PRAGMA foreign_keys = ON;')
  spyDb.exec(`
    CREATE TABLE photos (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      source TEXT NOT NULL,
      source_hash TEXT NOT NULL,
      added INTEGER NOT NULL,
      version INTEGER NOT NULL,
      changed_by TEXT,
      changed_at INTEGER NOT NULL
    );
  `)
  createAlbumTables(spyDb)
  let queryCount = 0
  const origPrepare = spyDb.prepare.bind(spyDb)
  spyDb.prepare = sql => {
    const stmt = origPrepare(sql)
    const origAll = stmt.all.bind(stmt)
    const origGet = stmt.get.bind(stmt)
    stmt.all = (...args) => { queryCount++; return origAll(...args) }
    stmt.get = (...args) => { queryCount++; return origGet(...args) }
    return stmt
  }
  const tvStmt = origPrepare('SELECT id FROM tv_photos')
  const spyStore = albumStore(spyDb, () => 1_700_000_000_000, {
    markChanged() {},
    playable() { playableCalls++; return tvStmt.all().map(r => r.id) }
  })
  const ins = origPrepare("INSERT INTO photos VALUES (?, ?, 'upload', 'h', 1, 1, NULL, 1)")
  for (let i = 1; i <= 250; i++) ins.run(hexId(i), i <= 200 ? 'shown' : 'hidden')
  const alb = spyStore.create('Many').albums[0].id
  spyStore.changePhotos(alb, { add: Array.from({ length: 200 }, (_, i) => hexId(i + 1)), remove: [] })

  queryCount = 0
  playableCalls = 0
  const bigStates = spyStore.photoStates()
  assert.equal(bigStates.size, 250)
  assert.equal(queryCount, 1, 'photoStates must execute one SQL query, not one per photo')
  assert.equal(playableCalls, 1)
})
