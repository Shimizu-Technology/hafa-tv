import { randomBytes } from 'node:crypto'
import { MAX_PHOTOS } from '../published-manifest.mjs'
import { ControlError } from './devices.mjs'

export const ALBUM_ID = /^[0-9a-f]{32}$/

const maxAlbums = 50
const maxNameLength = 40
const maxPhotoIds = MAX_PHOTOS
const visibleName = /[^\p{Default_Ignorable_Code_Point}\p{White_Space}\p{C}\p{M}\u2800]/u
const forbiddenName = /[\p{Cc}\p{Bidi_Control}]/u
const isHex32 = value => typeof value === 'string' && ALBUM_ID.test(value)

function requireVersion(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new ControlError(400, 'invalid-version')
  return value
}

function requireAlbumName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!visibleName.test(name) || name.length > maxNameLength || forbiddenName.test(name)) {
    throw new ControlError(400, 'invalid-album-name')
  }
  return { name, key: name.normalize('NFC').toLowerCase() }
}

export function createAlbumTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS albums (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      on_tv INTEGER NOT NULL DEFAULT 0 CHECK (on_tv IN (0, 1)),
      version INTEGER NOT NULL CHECK (version >= 1),
      created INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS album_photos (
      album TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
      photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      PRIMARY KEY (album, photo)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS album_photos_photo ON album_photos(photo);
    CREATE TABLE IF NOT EXISTS tv_choice (
      one INTEGER PRIMARY KEY CHECK (one = 1),
      mode TEXT NOT NULL CHECK (mode IN ('all', 'albums')),
      version INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
    INSERT OR IGNORE INTO tv_choice (one, mode, version) VALUES (1, 'all', 1);
    CREATE VIEW IF NOT EXISTS tv_photos AS
    SELECT photos.id, photos.added
    FROM photos
    WHERE photos.state = 'shown'
      AND (
        (SELECT mode FROM tv_choice WHERE one = 1) = 'all'
        OR EXISTS (
          SELECT 1
          FROM album_photos
          JOIN albums ON albums.id = album_photos.album
          WHERE album_photos.photo = photos.id AND albums.on_tv = 1
        )
      );
  `)
}

export function albumStore(db, now, photos) {
  createAlbumTables(db)

  const selectChoice = db.prepare('SELECT mode, version FROM tv_choice WHERE one = 1')
  const selectAlbum = db.prepare('SELECT id, name, name_key, on_tv, version, created FROM albums WHERE id = ?')
  const selectByKey = db.prepare('SELECT id FROM albums WHERE name_key = ?')
  const selectAllIds = db.prepare('SELECT id, on_tv FROM albums')
  const countAlbums = db.prepare('SELECT COUNT(*) AS count FROM albums')
  const listRows = db.prepare(`
    SELECT
      albums.id,
      albums.name,
      albums.version,
      albums.on_tv,
      COUNT(photos.id) AS photos
    FROM albums
    LEFT JOIN album_photos ON album_photos.album = albums.id
    LEFT JOIN photos ON photos.id = album_photos.photo AND photos.state IN ('shown', 'hidden')
    GROUP BY albums.id
    ORDER BY albums.name_key, albums.id
  `)
  const uniqueOnTvPhotos = db.prepare(`
    SELECT ap.album, ap.photo
    FROM album_photos ap
    JOIN albums a ON a.id = ap.album
    JOIN photos p ON p.id = ap.photo
    WHERE a.on_tv = 1 AND p.state = 'shown'
      AND NOT EXISTS (
        SELECT 1
        FROM album_photos ap2
        JOIN albums a2 ON a2.id = ap2.album
        WHERE ap2.photo = ap.photo AND a2.on_tv = 1 AND a2.id <> ap.album
      )
  `)
  const photoMembership = db.prepare(`
    SELECT
      photos.id,
      EXISTS (SELECT 1 FROM tv_photos WHERE tv_photos.id = photos.id) AS in_tv,
      albums.id AS album_id
    FROM photos
    LEFT JOIN album_photos ON album_photos.photo = photos.id
    LEFT JOIN albums ON albums.id = album_photos.album
    WHERE photos.state IN ('shown', 'hidden')
    ORDER BY photos.id, albums.name_key, albums.id
  `)
  const selectPhoto = db.prepare('SELECT id, state FROM photos WHERE id = ?')
  const insertAlbum = db.prepare(
    'INSERT INTO albums (id, name, name_key, on_tv, version, created) VALUES (?, ?, ?, 0, 1, ?)'
  )
  const updateAlbumName = db.prepare(
    'UPDATE albums SET name = ?, name_key = ?, version = version + 1 WHERE id = ?'
  )
  const deleteAlbum = db.prepare('DELETE FROM albums WHERE id = ?')
  const bumpChoiceVersion = db.prepare('UPDATE tv_choice SET version = version + 1 WHERE one = 1')
  const updateChoiceMode = db.prepare('UPDATE tv_choice SET mode = ?, version = version + 1 WHERE one = 1')
  const clearOnTv = db.prepare('UPDATE albums SET on_tv = 0 WHERE on_tv = 1')
  const setOnTv = db.prepare('UPDATE albums SET on_tv = 1 WHERE id = ?')
  const insertAlbumPhoto = db.prepare('INSERT OR IGNORE INTO album_photos (album, photo) VALUES (?, ?)')
  const deleteAlbumPhoto = db.prepare('DELETE FROM album_photos WHERE album = ? AND photo = ?')

  const playableSet = () => new Set(photos.playable())
  const conflict = code => new ControlError(409, code, { current: list() })

  function list(playable) {
    const choice = selectChoice.get()
    const leaves = new Map()
    if (choice.mode === 'albums') {
      const available = playable ?? playableSet()
      for (const row of uniqueOnTvPhotos.all()) {
        if (available.has(row.photo)) leaves.set(row.album, (leaves.get(row.album) ?? 0) + 1)
      }
    }
    return {
      choice: { mode: choice.mode, version: choice.version },
      albums: listRows.all().map(row => ({
        id: row.id,
        name: row.name,
        version: row.version,
        onTv: Boolean(row.on_tv),
        photos: row.photos,
        leaves: leaves.get(row.id) ?? 0
      }))
    }
  }

  // Just what plays: every photo, or the albums with these names.
  function playing() {
    const { mode } = selectChoice.get()
    return { mode, albums: mode === 'albums' ? listRows.all().filter(row => row.on_tv).map(row => row.name) : [] }
  }

  function guardEmpty(allowEmpty, mutate) {
    const before = playableSet()
    let empty = false
    let result
    db.exec('SAVEPOINT album_write')
    try {
      result = mutate()
      if (before.size > 0 && playableSet().size === 0 && !allowEmpty) {
        empty = true
        db.exec('ROLLBACK TO SAVEPOINT album_write')
      }
      db.exec('RELEASE SAVEPOINT album_write')
    } catch (error) {
      try {
        db.exec('ROLLBACK TO SAVEPOINT album_write')
        db.exec('RELEASE SAVEPOINT album_write')
      } catch { /* Outer transaction rolls back. */ }
      throw error
    }
    if (empty) throw conflict('nothing-to-show')
    return result
  }

  function create(rawName) {
    const { name, key } = requireAlbumName(rawName)
    if (selectByKey.get(key)) throw conflict('album-name-taken')
    if (countAlbums.get().count >= maxAlbums) throw conflict('too-many-albums')
    const id = randomBytes(16).toString('hex')
    insertAlbum.run(id, name, key, now())
    return { ...list(), created: id }
  }

  function rename(id, version, rawName) {
    if (!isHex32(id)) throw new ControlError(404, 'not-found')
    requireVersion(version)
    const { name, key } = requireAlbumName(rawName)
    const album = selectAlbum.get(id)
    if (!album) throw new ControlError(404, 'not-found')
    if (album.version !== version) throw conflict('album-changed')
    const taken = selectByKey.get(key)
    if (taken && taken.id !== id) throw conflict('album-name-taken')
    updateAlbumName.run(name, key, id)
    return list()
  }

  function remove(id, version, { allowEmpty = false, choiceVersion } = {}) {
    if (!isHex32(id)) throw new ControlError(404, 'not-found')
    requireVersion(version)
    const confirmedEmpty = allowEmpty === true
    if (confirmedEmpty || choiceVersion !== undefined) requireVersion(choiceVersion)
    const album = selectAlbum.get(id)
    if (!album) throw new ControlError(404, 'not-found')
    if (album.version !== version) throw conflict('album-changed')
    const choice = selectChoice.get()
    if ((confirmedEmpty || choiceVersion !== undefined) && choice.version !== choiceVersion) {
      throw conflict('choice-changed')
    }
    guardEmpty(confirmedEmpty, () => {
      deleteAlbum.run(id)
      if (album.on_tv === 1) bumpChoiceVersion.run()
    })
    if (choice.mode === 'albums' && album.on_tv === 1) photos.markChanged()
    return list()
  }

  function changePhotos(id, { add, remove: drop, allowEmpty = false, choiceVersion } = {}) {
    if (!isHex32(id)) throw new ControlError(404, 'not-found')
    if ((add === undefined && drop === undefined) ||
        (add !== undefined && !Array.isArray(add)) ||
        (drop !== undefined && !Array.isArray(drop))) {
      throw new ControlError(400, 'invalid-photo-list')
    }
    const toAdd = add ?? []
    const toRemove = drop ?? []
    if (toAdd.length + toRemove.length > maxPhotoIds ||
        !toAdd.every(isHex32) || !toRemove.every(isHex32)) {
      throw new ControlError(400, 'invalid-photo-list')
    }
    const addSet = new Set(toAdd)
    const removeSet = new Set(toRemove)
    for (const photoId of addSet) {
      if (removeSet.has(photoId)) throw new ControlError(400, 'invalid-photo-list')
    }
    const confirmedEmpty = allowEmpty === true
    if (confirmedEmpty || choiceVersion !== undefined) requireVersion(choiceVersion)
    const album = selectAlbum.get(id)
    if (!album) throw new ControlError(404, 'not-found')
    const choice = selectChoice.get()
    if ((confirmedEmpty || choiceVersion !== undefined) && choice.version !== choiceVersion) {
      throw conflict('choice-changed')
    }
    const { ignored, changed, touchedShown } = guardEmpty(confirmedEmpty, () => {
      let ignored = 0
      let touchedShown = false
      const changed = [] // What an undo has to put back.
      for (const photoId of addSet) {
        const photo = selectPhoto.get(photoId)
        if (!photo || (photo.state !== 'shown' && photo.state !== 'hidden')) {
          ignored++
          continue
        }
        if (insertAlbumPhoto.run(id, photoId).changes > 0) {
          changed.push(photoId)
          if (photo.state === 'shown') touchedShown = true
        }
      }
      for (const photoId of removeSet) {
        const photo = selectPhoto.get(photoId)
        if (!photo || (photo.state !== 'shown' && photo.state !== 'hidden')) {
          ignored++
          continue
        }
        if (deleteAlbumPhoto.run(id, photoId).changes > 0) {
          changed.push(photoId)
          if (photo.state === 'shown') touchedShown = true
        }
      }
      return { ignored, changed, touchedShown }
    })
    if (choice.mode === 'albums' && album.on_tv === 1 && touchedShown) photos.markChanged()
    return { ...list(), ignored, changed }
  }

  function choose(version, mode, albumIds, { allowEmpty = false } = {}) {
    requireVersion(version)
    if (mode !== 'all' && mode !== 'albums') throw new ControlError(400, 'invalid-choice')
    if (mode === 'albums' && !Array.isArray(albumIds)) throw new ControlError(400, 'invalid-choice')
    if (albumIds !== undefined &&
        (!Array.isArray(albumIds) || albumIds.length > maxAlbums || !albumIds.every(isHex32))) {
      throw new ControlError(400, 'invalid-choice')
    }
    const confirmedEmpty = allowEmpty === true
    const choice = selectChoice.get()
    if (choice.version !== version) throw conflict('choice-changed')
    const existing = new Map(selectAllIds.all().map(row => [row.id, row.on_tv]))
    // "All photos" keeps the ticks as they are, so a list sent with it is ignored.
    const selected = new Set(mode === 'albums' ? albumIds : [])
    for (const albumId of selected) {
      if (!existing.has(albumId)) throw conflict('choice-changed')
    }
    let tickedChanged = false
    if (mode === 'albums') {
      for (const [albumId, onTv] of existing) {
        if ((onTv === 1) !== selected.has(albumId)) {
          tickedChanged = true
          break
        }
      }
    }
    guardEmpty(confirmedEmpty, () => {
      updateChoiceMode.run(mode)
      if (mode === 'albums') {
        clearOnTv.run()
        for (const albumId of selected) setOnTv.run(albumId)
      }
    })
    if (choice.mode !== mode || (mode === 'albums' && tickedChanged)) photos.markChanged()
    return list()
  }

  function photoStates(playable) {
    const available = playable ?? playableSet()
    const states = new Map()
    for (const row of photoMembership.all()) {
      let entry = states.get(row.id)
      if (!entry) {
        entry = { albums: [], plays: Boolean(row.in_tv) && available.has(row.id) }
        states.set(row.id, entry)
      }
      if (row.album_id !== null) entry.albums.push(row.album_id)
    }
    return states
  }

  return {
    list,
    playing,
    create,
    rename,
    remove,
    changePhotos,
    choose,
    photoStates
  }
}
