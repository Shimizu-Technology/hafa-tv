// The tables that hold the photos, and the one-time move that lets a photo be "recently deleted".
const columns = ['id', 'state', 'source', 'source_hash', 'added', 'version', 'changed_by', 'changed_at']

const photosTable = name => `
  CREATE TABLE ${name} (
    id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('shown', 'hidden', 'waiting', 'skipped', 'deleted')),
    source TEXT NOT NULL, source_hash TEXT NOT NULL, added INTEGER NOT NULL,
    version INTEGER NOT NULL, changed_by TEXT, changed_at INTEGER NOT NULL
  );
`

const tableSql = db => db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'photos'").get()?.sql

function rowCounts(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
  return JSON.stringify(tables.map(({ name }) => [name, db.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get().count]))
}

// SQLite can't change a CHECK, so the photos go into a new table that takes the old one's place.
// It's one transaction: after a power cut the database is either as before or finished.
// Must run outside a transaction. Does nothing when the table is already new.
export function movePhotos(db, checkpoint = () => {}) {
  const old = tableSql(db)
  if (!old || old.includes("'deleted'")) return false
  const found = db.prepare('PRAGMA table_info(photos)').all().map(column => column.name)
  if (found.join() !== columns.join()) throw Error('unknown-photos-table')

  // With foreign keys on, dropping the old table would empty every album.
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    if (db.prepare('PRAGMA foreign_keys').get().foreign_keys !== 0) throw Error('photo-move-unsafe')
    db.exec('BEGIN EXCLUSIVE')
    try {
      const list = columns.join(', ')
      const before = rowCounts(db)
      const broken = db.prepare('PRAGMA foreign_key_check').all().length
      const views = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'view'").all()
      const helpers = db.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name = 'photos' AND type IN ('index', 'trigger') AND sql IS NOT NULL").all()
      for (const { name } of views) db.exec(`DROP VIEW "${name}"`)
      db.exec(photosTable('photos_moved'))
      checkpoint('photos-table-made')
      db.exec(`INSERT INTO photos_moved (${list}) SELECT ${list} FROM photos ORDER BY rowid`)
      checkpoint('photos-copied')
      const differences = db.prepare(`
        SELECT (SELECT COUNT(*) FROM (SELECT ${list} FROM photos EXCEPT SELECT ${list} FROM photos_moved)) +
               (SELECT COUNT(*) FROM (SELECT ${list} FROM photos_moved EXCEPT SELECT ${list} FROM photos)) AS count
      `).get().count
      if (differences) throw Error('photo-move-differs')
      db.exec('DROP TABLE photos')
      checkpoint('old-photos-dropped')
      db.exec('ALTER TABLE photos_moved RENAME TO photos')
      for (const { sql } of [...helpers, ...views]) db.exec(sql)
      if (rowCounts(db) !== before || db.prepare('PRAGMA foreign_key_check').all().length !== broken) {
        throw Error('photo-move-differs')
      }
      checkpoint('photos-moved')
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* SQLite already rolled back. */ }
      throw error
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
  return true
}

// Every other table is new and stands beside the photos, so an older version of this
// server still runs on the same database. It doesn't show deleted photos and keeps their files.
export function createPhotoTables(db) {
  if (!tableSql(db)) db.exec(photosTable('photos'))
  db.exec(`
    CREATE INDEX IF NOT EXISTS photo_order ON photos(state, added DESC, id DESC);
    CREATE TABLE IF NOT EXISTS digests (
      hash TEXT PRIMARY KEY, photo TEXT REFERENCES photos(id),
      deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
      CHECK ((deleted = 1) = (photo IS NULL))
    );
    CREATE INDEX IF NOT EXISTS digest_photo ON digests(photo);
    CREATE INDEX IF NOT EXISTS event_age ON events(created);
    CREATE TABLE IF NOT EXISTS deleted_photos (
      photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      was TEXT NOT NULL CHECK (was IN ('shown', 'hidden', 'waiting', 'skipped')),
      deleted_at INTEGER NOT NULL, -- Only for the order on the page. A clock can be wrong.
      kept INTEGER NOT NULL        -- How many ms it was kept while the server was on.
    ) STRICT;
    CREATE TABLE IF NOT EXISTS photo_senders (
      photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      device TEXT NOT NULL REFERENCES devices(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS photo_turns (
      photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      quarters INTEGER NOT NULL CHECK (quarters IN (1, 2, 3)),
      file TEXT NOT NULL UNIQUE
    ) STRICT;
    -- Who added a photo is only in the 90-day event log and, until its first change, on the photo.
    INSERT OR IGNORE INTO photo_senders (photo, device)
      SELECT photos.id, events.actor FROM events
      JOIN photos ON photos.id = events.photo AND photos.source = events.action
      JOIN devices ON devices.id = events.actor
      ORDER BY events.id;
    INSERT OR IGNORE INTO photo_senders (photo, device)
      SELECT photos.id, photos.changed_by FROM photos
      JOIN devices ON devices.id = photos.changed_by
      WHERE photos.version = 1;
  `)
}
