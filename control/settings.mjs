import {
  DEFAULT_SECONDS, DEFAULT_THEME, MAX_MESSAGE_LENGTH, MAX_SECONDS, MIN_SECONDS,
  isTheme, isValidSeconds, normalizeMessageText
} from '../published-manifest.mjs'
import { ControlError } from './devices.mjs'
import { can } from './public/rights.js'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
// Guam (Pacific/Guam) is UTC+10 year-round with no daylight saving time.
const GUAM_OFFSET_MS = 10 * HOUR_MS
export const EXPIRY_CHOICES = Object.freeze(['1h', '4h', 'midnight', '3d', '7d'])

export function computeExpiry(choice, time) {
  if (typeof choice !== 'string' || !EXPIRY_CHOICES.includes(choice)) {
    throw new ControlError(400, 'invalid-expiry')
  }
  if (choice === '1h') return time + HOUR_MS
  if (choice === '4h') return time + 4 * HOUR_MS
  if (choice === '3d') return time + 3 * DAY_MS
  if (choice === '7d') return time + 7 * DAY_MS
  const guamDay = Math.floor((time + GUAM_OFFSET_MS) / DAY_MS)
  return (guamDay + 1) * DAY_MS - GUAM_OFFSET_MS
}

export function validateMessage(raw) {
  const normalized = normalizeMessageText(raw)
  if (normalized !== null) return normalized
  if (typeof raw !== 'string') throw new ControlError(400, 'invalid-message')
  const collapsed = raw
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/ +/g, ' ')
    .trim()
    .normalize('NFC')
  const count = [...collapsed].length
  if (count === 0) throw new ControlError(400, 'message-empty')
  if (count > MAX_MESSAGE_LENGTH) throw new ControlError(400, 'message-too-long')
  throw new ControlError(400, 'invalid-message')
}

export function settingsStore(db, { publishedDir }, now, { markChanged = () => {}, isPublished = () => true } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      seconds INTEGER NOT NULL CHECK (seconds >= ${MIN_SECONDS} AND seconds <= ${MAX_SECONDS}),
      seconds_version INTEGER NOT NULL CHECK (seconds_version >= 1),
      message TEXT,
      message_until INTEGER,
      message_version INTEGER NOT NULL CHECK (message_version >= 1),
      CHECK ((message IS NULL) = (message_until IS NULL))
    ) STRICT;
    INSERT OR IGNORE INTO settings (id, seconds, seconds_version, message, message_until, message_version)
    VALUES (1, ${DEFAULT_SECONDS}, 1, NULL, NULL, 1);
    CREATE TABLE IF NOT EXISTS home_theme (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      theme TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
    INSERT OR IGNORE INTO home_theme (id, theme, version) VALUES (1, '${DEFAULT_THEME}', 1);
    CREATE TABLE IF NOT EXISTS tv_dates (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      shown INTEGER NOT NULL CHECK (shown IN (0, 1)),
      version INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
    INSERT OR IGNORE INTO tv_dates (id, shown, version) VALUES (1, 1, 1);
  `)

  const select = db.prepare(`
    SELECT seconds, seconds_version, message, message_until, message_version
    FROM settings WHERE id = 1
  `)
  const updateSpeed = db.prepare('UPDATE settings SET seconds = ?, seconds_version = seconds_version + 1 WHERE id = 1')
  const selectTheme = db.prepare('SELECT theme, version FROM home_theme WHERE id = 1')
  const updateTheme = db.prepare('UPDATE home_theme SET theme = ?, version = version + 1 WHERE id = 1')
  const selectDates = db.prepare('SELECT shown, version FROM tv_dates WHERE id = 1')
  const updateDates = db.prepare('UPDATE tv_dates SET shown = ?, version = version + 1 WHERE id = 1')
  const updateMessage = db.prepare(`
    UPDATE settings SET message = ?, message_until = ?, message_version = message_version + 1 WHERE id = 1
  `)
  const clearRow = db.prepare(`
    UPDATE settings SET message = NULL, message_until = NULL, message_version = message_version + 1 WHERE id = 1
  `)
  const event = db.prepare('INSERT INTO events(actor, action, created) VALUES (?, ?, ?)')

  function active(time = now()) {
    const row = select.get()
    const look = selectTheme.get()
    const dates = selectDates.get()
    const message = row.message !== null && row.message_until > time
      ? { text: row.message, until: row.message_until }
      : null
    return {
      seconds: row.seconds,
      secondsVersion: row.seconds_version,
      message,
      messageVersion: row.message_version,
      theme: isTheme(look.theme) ? look.theme : DEFAULT_THEME,
      themeVersion: look.version,
      dates: dates.shown === 1,
      datesVersion: dates.version
    }
  }

  function view(identity, { time = now(), published } = {}) {
    const state = active(time)
    const live = published ?? isPublished(state, time)
    const base = {
      message: state.message,
      messageVersion: state.messageVersion,
      published: live,
      serverTime: time
    }
    return can(identity, 'tv')
      ? {
          seconds: state.seconds, secondsVersion: state.secondsVersion, theme: state.theme, themeVersion: state.themeVersion,
          dates: state.dates, datesVersion: state.datesVersion, ...base
        }
      : base
  }

  function requireAvailable() {
    if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
  }

  function requireVersion(version) {
    if (!Number.isSafeInteger(version) || version < 1) throw new ControlError(400, 'invalid-version')
  }

  return {
    forManifest(time = now()) {
      const { seconds, message, theme, dates } = active(time)
      return { seconds, message, theme, dates }
    },
    readSettings(identity) {
      requireAvailable()
      return view(identity)
    },
    setSpeed(seconds, version, identity) {
      requireAvailable()
      requireVersion(version)
      if (!isValidSeconds(seconds)) throw new ControlError(400, 'invalid-seconds')
      const time = now()
      const current = active(time)
      if (current.secondsVersion !== version) {
        throw new ControlError(409, 'settings-changed', { current: view(identity, { time }) })
      }
      updateSpeed.run(seconds)
      event.run(identity.id, 'settings-speed', time)
      markChanged()
      return view(identity, { time, published: true })
    },
    setTheme(theme, version, identity) {
      requireAvailable()
      requireVersion(version)
      if (!isTheme(theme)) throw new ControlError(400, 'invalid-theme')
      const time = now()
      if (active(time).themeVersion !== version) {
        throw new ControlError(409, 'settings-changed', { current: view(identity, { time }) })
      }
      updateTheme.run(theme)
      event.run(identity.id, 'settings-theme', time)
      markChanged()
      return view(identity, { time, published: true })
    },
    // Whether the TV says when each photo is from.
    setDates(dates, version, identity) {
      requireAvailable()
      requireVersion(version)
      if (typeof dates !== 'boolean') throw new ControlError(400, 'invalid-dates')
      const time = now()
      if (active(time).datesVersion !== version) {
        throw new ControlError(409, 'settings-changed', { current: view(identity, { time }) })
      }
      updateDates.run(Number(dates))
      event.run(identity.id, 'settings-dates', time)
      markChanged()
      return view(identity, { time, published: true })
    },
    setMessage(rawText, expiry, version, identity) {
      requireAvailable()
      requireVersion(version)
      const text = validateMessage(rawText)
      const time = now()
      const until = computeExpiry(expiry, time)
      const current = active(time)
      if (current.messageVersion !== version) {
        throw new ControlError(409, 'settings-changed', { current: view(identity, { time }) })
      }
      updateMessage.run(text, until)
      event.run(identity.id, 'settings-message', time)
      markChanged()
      return view(identity, { time, published: true })
    },
    clearMessage(version, identity) {
      requireAvailable()
      requireVersion(version)
      const time = now()
      const current = active(time)
      if (current.messageVersion !== version) {
        throw new ControlError(409, 'settings-changed', { current: view(identity, { time }) })
      }
      clearRow.run()
      event.run(identity.id, 'settings-message-clear', time)
      markChanged()
      return view(identity, { time, published: true })
    }
  }
}
