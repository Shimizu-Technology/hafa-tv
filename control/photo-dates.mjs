// When a photo is from. A camera's own date is exact, the date a photo was saved to a phone only says about
// when, so only its month is kept, and what a person set is as exact as they said. It's the wall clock where
// the photo was taken, so there are no time zones in here.
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import homePage from '../home.cjs'
import { ControlError } from './devices.mjs'

const maxFile = 16 * 1024 * 1024
const HASH = /^[0-9a-f]{64}$/
// What a camera or a phone says when its clock was never set.
const unsetDays = new Set(['1904-01-01', '1969-12-31', '1970-01-01', '1980-01-01'])
const guamDay = time => new Date(time + 10 * 3_600_000).toISOString().slice(0, 10)

// The date as it is kept, or null when it says nothing: no date, one in the future, before 1900, or a clock
// that was never set. Only a camera's date keeps the time of day.
export function knownDate(text, how, now) {
  if (typeof text !== 'string' || !['camera', 'saved', 'person'].includes(how)) return null
  const [day, time] = text.split('T')
  if (!homePage.dateParts(day) || day > guamDay(now).slice(0, day.length)) return null
  if (text !== day && !(day.length === 10 && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) && text === day + 'T' + time)) return null
  if (how === 'person') return text === day ? day : null
  if (unsetDays.has(day) || (day === '2000-01-01' && (time ?? '00:00') === '00:00')) return null
  return how === 'saved' ? day.slice(0, 7) : text
}

export function photoDates(db, now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS photo_dates (
      photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      taken TEXT, -- NULL: a person said it has no date, and nothing later brings one back.
      how TEXT NOT NULL CHECK (how IN ('camera', 'saved', 'person')),
      changed_by TEXT REFERENCES devices(id), changed_at INTEGER NOT NULL,
      -- What a person's change replaced, for one Undo. Without a before_how there was nothing.
      undo INTEGER NOT NULL DEFAULT 0 CHECK (undo IN (0, 1)),
      before_taken TEXT, before_how TEXT CHECK (before_how IN ('camera', 'saved', 'person')),
      CHECK (taken IS NOT NULL OR how = 'person')
    ) STRICT
  `)
  const all = db.prepare(`
    SELECT photo_dates.photo, taken, how, file FROM photo_dates
    LEFT JOIN photo_turns ON photo_turns.photo = photo_dates.photo WHERE taken IS NOT NULL
  `)
  const add = db.prepare('INSERT OR IGNORE INTO photo_dates (photo, taken, how, changed_at) VALUES (?, ?, ?, ?)')
  const row = db.prepare('SELECT * FROM photo_dates WHERE photo = ?')
  const put = db.prepare(`
    INSERT OR REPLACE INTO photo_dates (photo, taken, how, changed_by, changed_at, undo, before_taken, before_how)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const drop = db.prepare('DELETE FROM photo_dates WHERE photo = ?')
  const owner = db.prepare('SELECT photo FROM digests WHERE hash = ? AND photo IS NOT NULL')

  // Everything the list, the TV and the settings ask for, read again after a change.
  let read = null
  function current() {
    if (read) return read
    read = { photos: new Map(), files: new Map() }
    for (const { photo, taken, how, file } of all.all()) {
      read.photos.set(photo, { taken, takenHow: how })
      for (const name of [photo, file]) if (name) read.files.set(name, taken.slice(0, 10))
    }
    return read
  }

  // A date found in or with a photo. It never takes the place of one that's there.
  function found(id, text, how) {
    const taken = knownDate(text, how, now())
    if (!taken) return false
    read = null
    return add.run(id, taken, how, now()).changes > 0
  }

  return {
    of: id => current().photos.get(id),
    // For the TV, by the name of the photo's file: a day at most, never the time.
    forFile: file => current().files.get(file),
    forget() { read = null },
    found,
    set(id, taken, actor) {
      const known = taken === null ? null : knownDate(taken, 'person', now())
      if (known === null && taken !== null) throw new ControlError(400, 'invalid-taken')
      read = null
      const before = row.get(id)
      put.run(id, known, 'person', actor, now(), 1, before?.taken ?? null, before?.how ?? null)
    },
    // Puts back exactly what a person's last change replaced, once. False when there's nothing to put back.
    undo(id, actor) {
      const last = row.get(id)
      if (!last?.undo) return false
      read = null
      if (last.before_how) put.run(id, last.before_taken, last.before_how, actor, now(), 0, null, null)
      else drop.run(id)
      return true
    },
    fill(entries) {
      const result = { set: 0, already: 0, unknown: 0, invalid: 0 }
      for (const entry of entries) {
        const usable = typeof entry?.hash === 'string' && HASH.test(entry.hash) && ['camera', 'saved'].includes(entry.how) && knownDate(entry.taken, entry.how, now())
        const photo = usable && owner.get(entry.hash)?.photo
        result[!usable ? 'invalid' : !photo ? 'unknown' : found(photo, entry.taken, entry.how) ? 'set' : 'already']++
      }
      return result
    }
  }
}

// One { hash, taken, how } a line. A line that can't be read counts as invalid. The file itself is never quoted.
export function readDateList(path) {
  let fd
  try {
    if (typeof path !== 'string' || !path.startsWith('/')) throw Error()
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > maxFile) throw Error()
    return readFileSync(fd, 'utf8').split(/\r?\n/).filter(line => line.trim()).map(line => {
      try { return JSON.parse(line) } catch { return null }
    })
  } catch {
    throw new ControlError(400, 'invalid-date-list')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
