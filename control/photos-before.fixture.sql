-- The control database as it was before photos could be "recently deleted" (p8.02).
CREATE TABLE devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      token_hash TEXT UNIQUE NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('active', 'removed')),
      created INTEGER NOT NULL, last_seen INTEGER NOT NULL
    ) STRICT;
CREATE TABLE invites (
      id TEXT PRIMARY KEY, secret_hash TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      purpose TEXT NOT NULL CHECK (purpose IN ('normal', 'first-owner', 'replace-owner')),
      target_device TEXT REFERENCES devices(id), inviter TEXT REFERENCES devices(id),
      created INTEGER NOT NULL, expires INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('open', 'used', 'cancelled')),
      name TEXT
    ) STRICT;
CREATE TABLE joins (
      id TEXT PRIMARY KEY, invite TEXT NOT NULL REFERENCES invites(id),
      token_hash TEXT NOT NULL, name TEXT NOT NULL, code TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'approved', 'declined')),
      created INTEGER NOT NULL, UNIQUE (invite, token_hash)
    ) STRICT;
CREATE INDEX recent_codes ON joins(created, code);
CREATE UNIQUE INDEX waiting_codes ON joins(code) WHERE state = 'waiting';
CREATE UNIQUE INDEX waiting_tokens ON joins(token_hash) WHERE state = 'waiting';
CREATE TABLE events (
      id INTEGER PRIMARY KEY, actor TEXT REFERENCES devices(id), action TEXT NOT NULL,
      device TEXT REFERENCES devices(id), photo TEXT, created INTEGER NOT NULL
    ) STRICT;
CREATE TABLE photos (
      id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('shown', 'hidden', 'waiting', 'skipped')),
      source TEXT NOT NULL, source_hash TEXT NOT NULL, added INTEGER NOT NULL,
      version INTEGER NOT NULL, changed_by TEXT, changed_at INTEGER NOT NULL
    );
CREATE INDEX photo_order ON photos(state, added DESC, id DESC);
CREATE TABLE digests (
      hash TEXT PRIMARY KEY, photo TEXT REFERENCES photos(id),
      deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
      CHECK ((deleted = 1) = (photo IS NULL))
    );
CREATE INDEX digest_photo ON digests(photo);
CREATE INDEX event_age ON events(created);
CREATE TABLE albums (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      on_tv INTEGER NOT NULL DEFAULT 0 CHECK (on_tv IN (0, 1)),
      version INTEGER NOT NULL CHECK (version >= 1),
      created INTEGER NOT NULL
    ) STRICT;
CREATE TABLE album_photos (
      album TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
      photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      PRIMARY KEY (album, photo)
    ) STRICT;
CREATE INDEX album_photos_photo ON album_photos(photo);
CREATE TABLE tv_choice (
      one INTEGER PRIMARY KEY CHECK (one = 1),
      mode TEXT NOT NULL CHECK (mode IN ('all', 'albums')),
      version INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
CREATE VIEW tv_photos AS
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
CREATE TABLE photo_resends (
      photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE
    );
CREATE TABLE upload_receipts (
      device TEXT NOT NULL REFERENCES devices(id), request TEXT NOT NULL,
      source_hash TEXT NOT NULL, photo TEXT NOT NULL, role TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY (device, request)
    );
CREATE INDEX upload_receipt_age ON upload_receipts(created);
CREATE TABLE settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      seconds INTEGER NOT NULL CHECK (seconds >= 5 AND seconds <= 60),
      seconds_version INTEGER NOT NULL CHECK (seconds_version >= 1),
      message TEXT,
      message_until INTEGER,
      message_version INTEGER NOT NULL CHECK (message_version >= 1),
      CHECK ((message IS NULL) = (message_until IS NULL))
    ) STRICT;
CREATE TABLE review_items (
      id TEXT PRIMARY KEY,
      sha1 TEXT,
      added INTEGER,
      taken INTEGER,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'approving', 'approved', 'skipped', 'gone')),
      version INTEGER NOT NULL CHECK (version >= 1),
      reason TEXT,
      photo TEXT REFERENCES photos(id) ON DELETE SET NULL,
      changed_by TEXT,
      changed_at INTEGER
    ) STRICT;
CREATE INDEX review_items_sha1 ON review_items(sha1);
CREATE INDEX review_items_state ON review_items(state, added DESC, id DESC);
CREATE INDEX review_items_skipped ON review_items(state, changed_at DESC, id DESC);
CREATE INDEX review_items_recent ON review_items(changed_by, changed_at DESC, id DESC);
CREATE TABLE review_progress (
      one INTEGER PRIMARY KEY CHECK (one = 1),
      since INTEGER,
      full_on TEXT
    ) STRICT;
