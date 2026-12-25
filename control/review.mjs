import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, statfsSync, unlinkSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isCleanConverterJpeg } from './convert.mjs'
import { ControlError } from './devices.mjs'
import { ImmichError } from './immich.mjs'

export const REVIEW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const SKIPPED_CURSOR = /^(\d+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

const ANY_CASE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_DECIDED_FILE_BYTES = 4 * 1024 * 1024
const PASS_INTERVAL_MS = 5 * 60_000
const QUICK_OVERLAP_MS = 60 * 60_000
const PICTURE_TIMEOUT_MS = 12_000
const DEMOTE_MS = 5 * 60_000
const PAUSE_RETRY_MS = 30_000
const BUSY_RETRY_MS = 1_000
const DAY_MS = 86_400_000
const RETRY_DELAYS_MS = Object.freeze([60_000, 120_000, 240_000, 480_000])
const MAX_RETRY_DELAY_MS = RETRY_DELAYS_MS.at(-1)
const SKIPPED_PAGE_SIZE = 60
const NEXT_LIMIT = 10
const RECENT_LIMIT = 10
const MIN_FREE_BYTES = 5 * 1024 ** 3

const UNEXPECTED_CODES = new Set(['redirect', 'bad-response', 'page-stalled', 'too-many-pages'])

const guamDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Pacific/Guam',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
})
const utf8 = new TextDecoder('utf-8', { fatal: true })

const isReviewId = value => typeof value === 'string' && REVIEW_ID.test(value)

function requireVersion(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ControlError(400, 'invalid-version')
  }
  return value
}

function isUnexpected(code, { allowTooBig = false } = {}) {
  if (UNEXPECTED_CODES.has(code)) return true
  return !allowTooBig && code === 'too-big'
}

function normalizeClock(clock) {
  if (typeof clock === 'function') {
    return {
      now: clock,
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: id => globalThis.clearTimeout(id)
    }
  }
  return {
    now: clock?.now ?? Date.now,
    setTimeout: clock?.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms)),
    clearTimeout: clock?.clearTimeout ?? (id => globalThis.clearTimeout(id))
  }
}

function defaultFreeSpace(dir) {
  const { bsize, bavail } = statfsSync(dir)
  return bsize * bavail >= MIN_FREE_BYTES
}

function cleanupStaleDownloads(workDir) {
  if (!workDir) return
  let entries
  try {
    entries = readdirSync(workDir)
  } catch {
    return
  }
  for (const name of entries) {
    if (!name.startsWith('review-')) continue
    const full = join(workDir, name)
    try {
      const st = lstatSync(full)
      if (!st.isDirectory()) unlinkSync(full)
    } catch {
      // Best-effort cleanup; new downloads always use fresh random names.
    }
  }
}

function readDecidedFile(filePath) {
  let fd
  try {
    fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const st = fstatSync(fd)
    if (!st.isFile() || st.size > MAX_DECIDED_FILE_BYTES) {
      throw new ControlError(400, 'invalid-decided-list')
    }
    const raw = readFileSync(fd)
    if (raw.length > MAX_DECIDED_FILE_BYTES) {
      throw new ControlError(400, 'invalid-decided-list')
    }
    return utf8.decode(raw).split(/\r?\n/).filter(Boolean)
  } catch (err) {
    if (err instanceof ControlError) throw err
    throw new ControlError(400, 'invalid-decided-list')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * Parses CLI arguments for `immich-decided [--added LIST] [--skipped LIST]`
 * and reads the absolute-path files without following symlinks.
 */
export function readDecidedLists(args) {
  if (!Array.isArray(args) || args.length < 2 || args.length > 4 || args.length % 2 !== 0) {
    throw new ControlError(400, 'invalid-decided-arguments')
  }
  const paths = new Map()
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    const filePath = args[i + 1]
    if ((flag !== '--added' && flag !== '--skipped') || paths.has(flag) ||
        typeof filePath !== 'string' || !filePath || filePath.includes('\0') || !isAbsolute(filePath)) {
      throw new ControlError(400, 'invalid-decided-arguments')
    }
    paths.set(flag, filePath)
  }
  if (paths.size === 0) throw new ControlError(400, 'invalid-decided-arguments')
  return {
    ...(paths.has('--added') && { added: readDecidedFile(paths.get('--added')) }),
    ...(paths.has('--skipped') && { skipped: readDecidedFile(paths.get('--skipped')) })
  }
}

/**
 * Creates the review store tables and indexes. Safe to run on every start.
 */
export function createReviewTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_items (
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
    CREATE INDEX IF NOT EXISTS review_items_sha1 ON review_items(sha1);
    CREATE INDEX IF NOT EXISTS review_items_state ON review_items(state, added DESC, id DESC);
    CREATE INDEX IF NOT EXISTS review_items_skipped ON review_items(state, changed_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS review_items_recent ON review_items(changed_by, changed_at DESC, id DESC);
    CREATE TABLE IF NOT EXISTS review_progress (
      one INTEGER PRIMARY KEY CHECK (one = 1),
      since INTEGER,
      full_on TEXT
    ) STRICT;
    INSERT OR IGNORE INTO review_progress (one, since, full_on) VALUES (1, NULL, NULL);
  `)
}

/**
 * Outcome table for the approval worker, laid out row by row beside the design:
 *
 * Step       | Outcome                           | Row becomes                   | Worker
 * -----------|-----------------------------------|-------------------------------|---------------------------------------------
 * Any        | changed                           | keep (as they left it)        | next
 * 1, 5       | not-allowed                       | waiting, reason null          | next
 * 1, 4       | not-eligible, gone                | gone, reason null             | next
 * 1, 4       | sharing-off                       | approving (keep)              | pause (immich: sharing-off)
 * 1, 2, 4    | key-refused                       | approving (keep)              | pause (immich: key-refused)
 * 1, 2, 4    | unreachable, unexpected           | approving (keep)              | check-key (rows below)
 * check-key  | key-refused, key-permissions      | approving (keep)              | pause (immich: key-refused)
 * check-key  | unreachable                       | approving (keep)              | pause (immich: unreachable)
 * check-key  | busy                              | approving (keep)              | repeat-1s
 * check-key  | unexpected                        | approving (keep)              | pause (immich: unexpected)
 * check-key  | ok                                | approving (keep)              | later (could-not-prepare)
 * 1, 2, 4    | busy                              | approving (keep)              | repeat-1s
 * 2          | low-space                         | approving (keep)              | pause (paused: low-space)
 * 2          | photo-refused                     | approving (keep)              | live-check (if ok -> later could-not-prepare)
 * 2          | original-missing                  | approving (keep)              | live-check (if ok -> waiting original-missing, next)
 * 2          | too-big                           | waiting, reason too-big       | next
 * 2          | edit-not-ready, damaged           | approving (keep)              | later (same reason)
 * 3          | no-converter                      | approving (keep)              | pause (paused: no-converter)
 * 3          | unsupported, damaged              | waiting, same reason          | next
 * 3          | too_many_pixels, file_too_big,    | waiting, reason too-big       | next
 *            | result_too_big                    |                               |
 * 4          | edited-changed                    | approving (keep)              | later (edit-not-ready)
 * 5          | photo-checking                    | approving (keep)              | retry-step-4
 * 5          | deleted                           | approved, no photo            | next
 * 5          | added (alreadyKnown: false)       | approved, new photo           | next
 * 5          | already-known (alreadyKnown: true)| approved, existing, already-had| next
 * 5          | publish-failed (committed)        | approved (already committed)  | next (after reconcile)
 * Any        | closed, aborted                   | approving (keep)              | restart-when-client
 * Any        | anything else                     | approving (keep)              | later (could-not-prepare)
 */
export function decideWorkerOutcome(step, outcome) {
  if (outcome === 'changed') {
    return { row: 'keep', worker: 'next' }
  }
  if (outcome === 'closed' || outcome === 'aborted') {
    return { row: 'keep', worker: 'restart-when-client' }
  }

  if ((step === 1 || step === 5) && outcome === 'not-allowed') {
    return { row: 'waiting', reason: null, worker: 'next' }
  }

  if ((step === 1 || step === 4) && (outcome === 'not-eligible' || outcome === 'gone')) {
    return { row: 'gone', reason: null, worker: 'next' }
  }
  if ((step === 1 || step === 4) && outcome === 'sharing-off') {
    return { row: 'keep', worker: 'pause', immich: 'sharing-off' }
  }

  if ((step === 1 || step === 2 || step === 4) && outcome === 'key-refused') {
    return { row: 'keep', worker: 'pause', immich: 'key-refused' }
  }
  if ((step === 1 || step === 2 || step === 4) && (outcome === 'unreachable' || outcome === 'unexpected')) {
    return { row: 'keep', worker: 'check-key' }
  }
  if ((step === 1 || step === 2 || step === 4) && outcome === 'busy') {
    return { row: 'keep', worker: 'repeat-1s' }
  }

  if (step === 'check-key') {
    if (outcome === 'key-refused' || outcome === 'key-permissions') {
      return { row: 'keep', worker: 'pause', immich: 'key-refused' }
    }
    if (outcome === 'unreachable') {
      return { row: 'keep', worker: 'pause', immich: 'unreachable' }
    }
    if (outcome === 'busy') {
      return { row: 'keep', worker: 'repeat-1s' }
    }
    if (outcome === 'unexpected') {
      return { row: 'keep', worker: 'pause', immich: 'unexpected' }
    }
    if (outcome === 'ok') {
      return { row: 'keep', worker: 'later', reason: 'could-not-prepare' }
    }
  }

  if (step === 2) {
    if (outcome === 'low-space') {
      return { row: 'keep', worker: 'pause', paused: 'low-space' }
    }
    if (outcome === 'photo-refused') {
      return {
        row: 'keep',
        worker: 'live-check',
        onOk: { row: 'keep', worker: 'later', reason: 'could-not-prepare' }
      }
    }
    if (outcome === 'original-missing') {
      return {
        row: 'keep',
        worker: 'live-check',
        onOk: { row: 'waiting', reason: 'original-missing', worker: 'next' }
      }
    }
    if (outcome === 'too-big') {
      return { row: 'waiting', reason: 'too-big', worker: 'next' }
    }
    if (outcome === 'edit-not-ready' || outcome === 'damaged') {
      return { row: 'keep', worker: 'later', reason: outcome }
    }
  }

  if (step === 3) {
    if (outcome === 'no-converter') {
      return { row: 'keep', worker: 'pause', paused: 'no-converter' }
    }
    if (outcome === 'unsupported' || outcome === 'damaged') {
      return { row: 'waiting', reason: outcome, worker: 'next' }
    }
    if (outcome === 'too_many_pixels' || outcome === 'file_too_big' || outcome === 'result_too_big') {
      return { row: 'waiting', reason: 'too-big', worker: 'next' }
    }
  }

  if (step === 4 && outcome === 'edited-changed') {
    return { row: 'keep', worker: 'later', reason: 'edit-not-ready' }
  }

  if (step === 5) {
    if (outcome === 'photo-checking') {
      return { row: 'keep', worker: 'retry-step-4' }
    }
    if (outcome === 'deleted') {
      return { row: 'approved', reason: null, worker: 'next' }
    }
    if (outcome === 'added') {
      return { row: 'approved', reason: null, worker: 'next' }
    }
    if (outcome === 'already-known') {
      return { row: 'approved', reason: 'already-had', worker: 'next' }
    }
    if (outcome === 'publish-failed') {
      return { row: 'keep', worker: 'next-after-reconcile' }
    }
  }

  return { row: 'keep', worker: 'later', reason: 'could-not-prepare' }
}

const WAITING_CTE = `
  WITH ranked AS (
    SELECT
      r.id, r.sha1, r.added, r.taken, r.state, r.version, r.reason, r.photo,
      ROW_NUMBER() OVER (
        PARTITION BY r.sha1
        ORDER BY (r.reason IS NOT NULL) ASC, r.added DESC, r.id DESC
      ) AS rn
    FROM review_items r
    WHERE r.state = 'waiting'
      AND r.sha1 IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM digests d WHERE d.hash = r.sha1)
      AND NOT EXISTS (
        SELECT 1 FROM review_items r2
        WHERE r2.sha1 = r.sha1 AND r2.state IN ('approving', 'approved', 'skipped')
      )
  )
`

export function reviewStore(db, {
  clock = Date.now,
  convert = null,
  workDir,
  hasFreeSpace,
  mayApprove = () => false,
  transaction,
  reconciled = () => Promise.resolve(),
  addPhoto,
  photoStatus = () => null,
  client: initialClient = null,
  background = true,
  report = () => {},
  checkpoint = null
} = {}) {
  createReviewTables(db)

  const clk = normalizeClock(clock)
  const checkFreeSpace = hasFreeSpace ?? (() => defaultFreeSpace(workDir))
  if (typeof transaction !== 'function') {
    throw new TypeError('transaction is required')
  }
  const runTransaction = transaction

  if (workDir) {
    mkdirSync(workDir, { recursive: true, mode: 0o700 })
    cleanupStaleDownloads(workDir)
  }

  // Prepared statements
  const selectItem = db.prepare(
    'SELECT id, sha1, added, taken, state, version, reason, photo, changed_by, changed_at FROM review_items WHERE id = ?'
  )
  const selectProgress = db.prepare('SELECT since, full_on FROM review_progress WHERE one = 1')
  const saveQuickProgress = db.prepare('UPDATE review_progress SET since = ? WHERE one = 1')
  const saveFullProgress = db.prepare('UPDATE review_progress SET since = ?, full_on = ? WHERE one = 1')
  const selectWaitingIds = db.prepare("SELECT id FROM review_items WHERE state = 'waiting'")
  const selectApprovingIds = db.prepare("SELECT id FROM review_items WHERE state = 'approving'")
  const countApproving = db.prepare("SELECT COUNT(*) AS count FROM review_items WHERE state = 'approving'")
  const selectApprovingQueue = db.prepare(
    "SELECT id, sha1, added, taken, state, version, reason, photo, changed_by, changed_at FROM review_items WHERE state = 'approving' ORDER BY changed_at ASC, id ASC"
  )
  const insertWaiting = db.prepare(
    "INSERT INTO review_items (id, sha1, added, taken, state, version, reason, photo, changed_by, changed_at) VALUES (?, ?, ?, ?, 'waiting', 1, NULL, NULL, NULL, NULL)"
  )
  const reviveGone = db.prepare(
    "UPDATE review_items SET state = 'waiting', version = version + 1, reason = NULL, sha1 = ?, added = ?, taken = ? WHERE id = ? AND state = 'gone'"
  )
  const fillMetadata = db.prepare(
    'UPDATE review_items SET sha1 = ?, added = ?, taken = ? WHERE id = ? AND sha1 IS NULL'
  )
  const replaceWaiting = db.prepare(
    "UPDATE review_items SET version = version + 1, reason = NULL, sha1 = ?, added = ?, taken = ? WHERE id = ? AND state = 'waiting'"
  )
  const markGoneIfWaiting = db.prepare(
    "UPDATE review_items SET state = 'gone', version = version + 1, reason = NULL WHERE id = ? AND state = 'waiting'"
  )
  const markGoneIfWaitingOrApproving = db.prepare(
    "UPDATE review_items SET state = 'gone', version = version + 1, reason = NULL WHERE id = ? AND state IN ('waiting', 'approving')"
  )
  const ownerUpdate = db.prepare(
    'UPDATE review_items SET state = ?, version = version + 1, reason = NULL, changed_by = ?, changed_at = ? WHERE id = ?'
  )
  const workerUpdateState = db.prepare(
    "UPDATE review_items SET state = ?, version = version + 1, reason = ? WHERE id = ? AND state = 'approving' AND version = ?"
  )
  const workerResetReplaced = db.prepare(
    "UPDATE review_items SET state = 'waiting', version = version + 1, reason = NULL, sha1 = ?, added = ?, taken = ?, changed_by = NULL, changed_at = NULL WHERE id = ? AND state = 'approving' AND version = ?"
  )
  const workerApprove = db.prepare(
    "UPDATE review_items SET state = ?, version = version + 1, reason = ?, photo = ? WHERE id = ? AND state = 'approving' AND version = ?"
  )
  const insertDecided = db.prepare(
    'INSERT INTO review_items (id, sha1, added, taken, state, version, reason, photo, changed_by, changed_at) VALUES (?, NULL, NULL, NULL, ?, 1, NULL, NULL, NULL, ?)'
  )
  const settleDecided = db.prepare(
    "UPDATE review_items SET state = ?, version = version + 1, reason = NULL, photo = NULL, changed_by = NULL, changed_at = ? WHERE id = ? AND state IN ('waiting', 'gone') AND changed_by IS NULL"
  )
  const selectDigest = db.prepare('SELECT 1 AS found FROM digests WHERE hash = ?')
  const selectDeletedDigest = db.prepare(`
    SELECT 1 AS found FROM digests LEFT JOIN photos ON photos.id = digests.photo
    WHERE hash = ? AND (deleted = 1 OR photos.state = 'deleted')
  `)
  const countWaitingStmt = db.prepare(`${WAITING_CTE} SELECT COUNT(*) AS count FROM ranked WHERE rn = 1`)
  const isWaitingItemStmt = db.prepare(`
    SELECT 1 AS found
    FROM review_items r
    WHERE r.id = ?
      AND r.state = 'waiting'
      AND r.sha1 IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM digests d WHERE d.hash = r.sha1)
      AND NOT EXISTS (
        SELECT 1 FROM review_items r2
        WHERE r2.sha1 = r.sha1 AND r2.state IN ('approving', 'approved', 'skipped')
      )
      AND r.id = (
        SELECT r3.id
        FROM review_items r3
        WHERE r3.sha1 = r.sha1 AND r3.state = 'waiting'
        ORDER BY (r3.reason IS NOT NULL) ASC, r3.added DESC, r3.id DESC
        LIMIT 1
      )
  `)
  const listWaitingTopStmt = db.prepare(
    `${WAITING_CTE} SELECT id, state, version, added, taken, reason FROM ranked WHERE rn = 1 ORDER BY (reason IS NOT NULL) ASC, added DESC, id DESC LIMIT ?`
  )
  const listSkippedFirst = db.prepare(`
    SELECT r.id, r.state, r.version, r.added, r.taken, r.reason, r.changed_at
    FROM review_items r
    WHERE r.state = 'skipped'
      AND r.sha1 IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM digests d WHERE d.hash = r.sha1)
    ORDER BY r.changed_at DESC, r.id DESC
    LIMIT ?
  `)
  const listSkippedAfter = db.prepare(`
    SELECT r.id, r.state, r.version, r.added, r.taken, r.reason, r.changed_at
    FROM review_items r
    WHERE r.state = 'skipped'
      AND r.sha1 IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM digests d WHERE d.hash = r.sha1)
      AND (r.changed_at < ? OR (r.changed_at = ? AND r.id < ?))
    ORDER BY r.changed_at DESC, r.id DESC
    LIMIT ?
  `)
  const listRecentStmt = db.prepare(`
    SELECT id, state, version, added, taken, reason, photo, changed_at
    FROM review_items
    WHERE changed_by = ?
      AND changed_at > ?
      AND NOT (state = 'waiting' AND reason IS NULL)
    ORDER BY changed_at DESC, id DESC
    LIMIT ?
  `)

  // Runtime state
  let client = initialClient ?? null
  let closed = false
  let closePromise = null
  let immichStatus = client ? 'ok' : 'not-set-up'
  let pausedReason = null
  let fullDoneSinceStart = false

  // Pass coordination
  let passRunning = false
  let passKind = null // 'full' | 'quick'
  let pendingFull = false
  let passPromise = null
  let passTimer = null

  // Worker coordination
  let workerRunning = false
  let workerPromise = null
  let workerTimer = null
  let workerPausedUntil = 0
  let workerItemId = null
  let workerItemController = null
  let wakeQueued = false

  // In-memory maps
  const demoted = new Map() // id -> untilMs
  const retries = new Map() // id -> { count, retryAt, version }
  const activeSleeps = new Set() // { timer, cancel }
  const idleWaiters = new Set()

  function notifyIdleIfReady() {
    if (!passRunning && !pendingFull && !workerRunning && !wakeQueued) {
      for (const resolve of [...idleWaiters]) {
        idleWaiters.delete(resolve)
        resolve()
      }
    }
  }

  function clearTimerHandle(handle) {
    if (handle !== null && handle !== undefined) clk.clearTimeout(handle)
  }

  function sleep(ms, signal) {
    if (closed) return Promise.reject(new ImmichError('closed'))
    if (signal?.aborted) return Promise.reject(new ImmichError('aborted'))
    return new Promise((resolve, reject) => {
      const entry = { timer: null, cancel: null }
      const cleanup = () => {
        activeSleeps.delete(entry)
        if (signal) signal.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        clearTimerHandle(entry.timer)
        cleanup()
        reject(new ImmichError(closed ? 'closed' : 'aborted'))
      }
      entry.cancel = () => {
        clearTimerHandle(entry.timer)
        cleanup()
        reject(new ImmichError('closed'))
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      activeSleeps.add(entry)
      entry.timer = clk.setTimeout(() => {
        cleanup()
        resolve()
      }, Math.max(0, ms))
    })
  }

  function pruneDemoted() {
    const t = clk.now()
    for (const [id, until] of demoted) {
      if (until <= t) demoted.delete(id)
    }
  }

  function inDigests(sha1) {
    return sha1 !== null && Boolean(selectDigest.get(sha1))
  }

  function isDeletedDigest(hash) {
    return hash !== null && Boolean(selectDeletedDigest.get(hash))
  }

  function isOnWaitingList(id) {
    return Boolean(isWaitingItemStmt.get(id))
  }

  function formatItem(row) {
    return {
      id: row.id,
      state: row.state,
      version: row.version,
      added: row.added,
      taken: row.taken,
      reason: row.reason
    }
  }

  function formatDetailedItem(row) {
    return {
      ...formatItem(row),
      photo: row.photo ? (photoStatus(row.photo) ?? null) : null
    }
  }

  function formatCurrentItem(row, deviceId) {
    const mine = typeof deviceId === 'string' && deviceId !== '' && row.changed_by === deviceId
    const waiting = row.state === 'waiting' && isOnWaitingList(row.id)
    return {
      id: row.id,
      state: row.state,
      version: row.version,
      mine,
      waiting
    }
  }

  function conflict(row, actor) {
    const current = formatDetailedItem(row)
    current.mine = typeof actor === 'string' && actor !== '' && row.changed_by === actor
    return new ControlError(409, 'review-changed', { current })
  }

  async function runTxWithReconcile(job) {
    for (;;) {
      if (closed) throw new ImmichError('closed')
      try {
        return await runTransaction(job)
      } catch (err) {
        if (err instanceof ControlError && err.message === 'photo-checking') {
          await reconciled()
          continue
        }
        throw err
      }
    }
  }

  function classifyErrorCode(err, { allowTooBig = false } = {}) {
    if (err instanceof ImmichError) {
      if (isUnexpected(err.code, { allowTooBig })) return 'unexpected'
      return err.code
    }
    return 'other'
  }

  async function callPassImmich(activeClient, fn, { allowTooBig = false, updateUnreachable = true } = {}) {
    for (;;) {
      if (closed || client !== activeClient) throw new ImmichError('closed')
      try {
        return await fn()
      } catch (err) {
        if (closed || client !== activeClient) throw new ImmichError('closed')
        if (err instanceof ImmichError && err.code === 'busy') {
          await sleep(BUSY_RETRY_MS)
          continue
        }
        if (err instanceof ImmichError) {
          if (err.code === 'closed' || err.code === 'aborted') throw err
          if (err.code === 'key-refused') {
            if (client === activeClient) immichStatus = 'key-refused'
            throw err
          }
          if (err.code === 'unreachable') {
            if (updateUnreachable && client === activeClient) immichStatus = 'unreachable'
            throw err
          }
          if (isUnexpected(err.code, { allowTooBig })) {
            if (client === activeClient) immichStatus = 'unexpected'
            throw new ImmichError('unexpected')
          }
        }
        throw err
      }
    }
  }

  async function checkPassKey(activeClient) {
    try {
      await callPassImmich(activeClient, () => activeClient.checkKey())
      return 'ok'
    } catch (err) {
      if (closed || client !== activeClient) return 'aborted'
      if (err instanceof ImmichError) {
        if (err.code === 'closed' || err.code === 'aborted') return 'aborted'
        if (err.code === 'key-permissions') {
          if (client === activeClient) immichStatus = 'key-refused'
          return 'failed'
        }
      }
      return 'failed'
    }
  }

  function scheduleNextPass() {
    clearTimerHandle(passTimer)
    passTimer = null
    if (closed || !background || !client) return
    passTimer = clk.setTimeout(() => {
      passTimer = null
      if (closed || !background || !client) return
      startPass(false)
    }, PASS_INTERVAL_MS)
  }

  function needsFullPass() {
    if (!fullDoneSinceStart) return true
    const progress = selectProgress.get()
    if (!progress || progress.since === null || progress.full_on === null) return true
    return progress.full_on !== guamDate.format(clk.now())
  }

  async function executeSinglePass(activeClient, isFull) {
    let progress
    try {
      progress = selectProgress.get()
    } catch {
      return { outcome: 'failed' }
    }
    const savedSince = progress?.since ?? null
    const updatedAfter = !isFull && savedSince !== null ? savedSince - QUICK_OVERLAP_MS : undefined

    const seenEligible = isFull ? new Set() : null
    let page = 1
    let firstServerTime = null
    let sawAnyItem = false

    while (page !== null) {
      if (closed || client !== activeClient) return { outcome: 'aborted' }

      let result
      try {
        result = await callPassImmich(activeClient, () => activeClient.searchPage({ page, updatedAfter }))
      } catch {
        return { outcome: 'failed' }
      }
      if (closed || client !== activeClient) return { outcome: 'aborted' }

      if (!isFull && savedSince !== null && result.serverTime < savedSince) {
        return { outcome: 'clock-back' }
      }

      if (firstServerTime === null) firstServerTime = result.serverTime
      if (result.items.length > 0) sawAnyItem = true

      if (checkpoint) await checkpoint('pass-before-page-save', { page, isFull })
      if (closed || client !== activeClient) return { outcome: 'aborted' }

      const pageItems = result.items
      try {
        await runTxWithReconcile(() => {
          for (const item of pageItems) {
            if (!item.eligible) continue
            if (isFull) seenEligible.add(item.id)
            const existing = selectItem.get(item.id)
            if (!existing) {
              insertWaiting.run(item.id, item.sha1, item.added, item.taken)
            } else if (existing.state === 'gone') {
              reviveGone.run(item.sha1, item.added, item.taken, item.id)
            } else if (existing.sha1 === null) {
              fillMetadata.run(item.sha1, item.added, item.taken, item.id)
            } else if (existing.state === 'waiting' && existing.sha1 !== item.sha1) {
              replaceWaiting.run(item.sha1, item.added, item.taken, item.id)
              demoted.delete(item.id)
            }
          }
        })
      } catch {
        return { outcome: 'failed' }
      }

      if (checkpoint) await checkpoint('pass-after-page-save', { page, isFull })
      if (closed || client !== activeClient) return { outcome: 'aborted' }

      page = result.nextPage
    }

    let sawUnexpectedLeaving = false

    if (isFull) {
      if (!sawAnyItem) {
        let probe
        try {
          probe = await callPassImmich(activeClient, () => activeClient.checkPhoto(randomUUID()))
        } catch {
          return { outcome: 'failed' }
        }
        if (closed || client !== activeClient) return { outcome: 'aborted' }
        if (probe.status === 'sharing-off' || probe.status === 'key-refused' || probe.status === 'unreachable') {
          if (client === activeClient) immichStatus = probe.status
          return { outcome: 'failed' }
        }
      }

      // Leaving checks: every waiting row unseen in this full pass gets a live check.
      // After an empty full pass, also check approving rows (and hold off marking gone)
      // so 'Show in timeline' off is caught as sharing-off if any row still opens by ID.
      let unseenWaiting
      let approvingIds
      try {
        unseenWaiting = selectWaitingIds.all()
          .map(row => row.id)
          .filter(id => !seenEligible.has(id))
        approvingIds = sawAnyItem ? [] : selectApprovingIds.all().map(row => row.id)
      } catch {
        return { outcome: 'failed' }
      }

      const targets = [
        ...unseenWaiting.map(id => ({ id, canMarkGone: true })),
        ...approvingIds.map(id => ({ id, canMarkGone: false }))
      ]
      const toMarkGone = []
      for (const { id, canMarkGone } of targets) {
        if (closed || client !== activeClient) return { outcome: 'aborted' }
        let check
        try {
          check = await callPassImmich(activeClient, () => activeClient.checkPhoto(id), { updateUnreachable: false })
        } catch (err) {
          if (closed || client !== activeClient) return { outcome: 'aborted' }
          if (err instanceof ImmichError && err.code === 'unexpected') {
            sawUnexpectedLeaving = true
            continue
          }
          if (err instanceof ImmichError && err.code === 'unreachable') {
            check = { status: 'unreachable' }
          } else {
            return { outcome: 'failed' }
          }
        }
        if (closed || client !== activeClient) return { outcome: 'aborted' }
        if (!sawAnyItem && check.status === 'ok') {
          if (client === activeClient) immichStatus = 'sharing-off'
          return { outcome: 'failed' }
        }
        if (check.status === 'sharing-off' || check.status === 'key-refused') {
          if (client === activeClient) immichStatus = check.status
          return { outcome: 'failed' }
        }
        if (check.status === 'unreachable') {
          const keyState = await checkPassKey(activeClient)
          if (keyState === 'ok') continue
          return { outcome: keyState }
        }
        if (canMarkGone && (check.status === 'gone' || check.status === 'not-eligible')) {
          if (sawAnyItem) {
            try {
              await runTxWithReconcile(() => {
                markGoneIfWaiting.run(id)
                demoted.delete(id)
              })
            } catch {
              return { outcome: 'failed' }
            }
          } else {
            toMarkGone.push(id)
          }
        }
      }
      if (toMarkGone.length > 0) {
        try {
          await runTxWithReconcile(() => {
            for (const id of toMarkGone) {
              markGoneIfWaiting.run(id)
              demoted.delete(id)
            }
          })
        } catch {
          return { outcome: 'failed' }
        }
      }
    }

    if (closed || client !== activeClient) return { outcome: 'aborted' }

    try {
      await runTxWithReconcile(() => {
        if (isFull) {
          saveFullProgress.run(firstServerTime, guamDate.format(clk.now()))
        } else {
          saveQuickProgress.run(firstServerTime)
        }
      })
    } catch {
      return { outcome: 'failed' }
    }

    if (isFull) fullDoneSinceStart = true
    if (client === activeClient && !sawUnexpectedLeaving) {
      immichStatus = 'ok'
    }
    return { outcome: 'ok' }
  }

  function startPass(forceFull) {
    if (closed || !client) return false
    if (passRunning) {
      if (forceFull && passKind !== 'full') pendingFull = true
      return true
    }
    clearTimerHandle(passTimer)
    passTimer = null
    passRunning = true
    const activeClient = client

    passPromise = (async () => {
      try {
        let isFull = forceFull || needsFullPass()
        for (;;) {
          passKind = isFull ? 'full' : 'quick'
          let res
          try {
            res = await executeSinglePass(activeClient, isFull)
          } catch {
            res = { outcome: 'failed' }
          }
          if (closed || client !== activeClient) break
          if (res.outcome === 'clock-back') {
            pendingFull = false
            isFull = true
            continue
          }
          if (res.outcome === 'ok' && background && client === activeClient) {
            // A healthy pass can unblock a worker paused on Immich trouble.
            if (workerPausedUntil > 0 && pausedReason === null) {
              wakeWorker(true)
            }
          }
          if (pendingFull) {
            pendingFull = false
            isFull = true
            continue
          }
          break
        }
      } catch {
        // Count as a failed pass; never leave an unhandled rejection.
      } finally {
        passRunning = false
        passKind = null
        passPromise = null
        if (!closed && background && client) {
          if (client !== activeClient) {
            // A new client arrived while the old pass unwound; kick off its full pass.
            startPass(true)
          } else {
            scheduleNextPass()
          }
        }
        notifyIdleIfReady()
      }
    })()

    return true
  }

  // Worker helpers
  function scheduleWorkerAt(delayMs, maxMs) {
    clearTimerHandle(workerTimer)
    workerTimer = null
    if (closed || !background || !client) return
    const clamped = Math.min(Math.max(0, delayMs), maxMs)
    workerTimer = clk.setTimeout(() => {
      workerTimer = null
      if (closed || !background || !client) return
      runWorkerLoop()
    }, clamped)
  }

  function wakeWorker(clearPause = false) {
    if (closed || !background || !client) return
    if (clearPause) {
      workerPausedUntil = 0
      clearTimerHandle(workerTimer)
      workerTimer = null
    }
    if (workerRunning || wakeQueued) return
    wakeQueued = true
    queueMicrotask(() => {
      wakeQueued = false
      if (closed || !background || !client) {
        notifyIdleIfReady()
        return
      }
      runWorkerLoop()
    })
  }

  function isRowStillApproving(id, version) {
    const row = selectItem.get(id)
    return Boolean(row && row.state === 'approving' && row.version === version)
  }

  async function deferLater(id, version, reason) {
    const prev = retries.get(id)
    const count = prev && prev.version === version ? prev.count + 1 : 1
    if (count > RETRY_DELAYS_MS.length) {
      try {
        await runTxWithReconcile(() => {
          workerUpdateState.run('waiting', reason, id, version)
        })
        retries.delete(id)
      } catch {
        if (!closed) {
          retries.set(id, {
            count: RETRY_DELAYS_MS.length,
            version,
            retryAt: clk.now() + MAX_RETRY_DELAY_MS
          })
        }
      }
    } else {
      retries.set(id, {
        count,
        version,
        retryAt: clk.now() + RETRY_DELAYS_MS[count - 1]
      })
    }
  }

  async function callWorkerImmich(activeClient, id, version, step, itemSignal, fn, { allowTooBig = false, onError } = {}) {
    for (;;) {
      if (closed || client !== activeClient) return { done: true, result: 'restart' }
      if (!isRowStillApproving(id, version)) {
        retries.delete(id)
        return { done: true, result: 'next' }
      }
      let outcome
      try {
        const res = await fn()
        if (!isRowStillApproving(id, version)) {
          retries.delete(id)
          return { done: true, result: 'next' }
        }
        if (closed || client !== activeClient) return { done: true, result: 'restart' }
        if (res.ok) {
          if (client === activeClient) immichStatus = 'ok'
          return { done: false, value: res.value }
        }
        outcome = res.outcome
      } catch (err) {
        if (onError) await onError()
        if (!isRowStillApproving(id, version)) {
          retries.delete(id)
          return { done: true, result: 'next' }
        }
        if (closed || client !== activeClient) return { done: true, result: 'restart' }
        outcome = classifyErrorCode(err, { allowTooBig })
      }
      const action = decideWorkerOutcome(step, outcome)
      if (action.worker === 'repeat-1s') {
        try {
          await sleep(BUSY_RETRY_MS, itemSignal)
        } catch {
          if (!isRowStillApproving(id, version)) {
            retries.delete(id)
            return { done: true, result: 'next' }
          }
          return { done: true, result: 'restart' }
        }
        continue
      }
      return { done: true, result: await applyWorkerAction(activeClient, id, version, action, itemSignal) }
    }
  }

  async function applyWorkerAction(activeClient, id, version, action, itemSignal) {
    if (!isRowStillApproving(id, version)) {
      retries.delete(id)
      return 'next'
    }

    if (action.worker === 'next') {
      if (action.row === 'waiting' || action.row === 'gone') {
        await runTxWithReconcile(() => {
          workerUpdateState.run(action.row, action.reason ?? null, id, version)
        })
        if (action.row === 'gone') demoted.delete(id)
      }
      retries.delete(id)
      return 'next'
    }

    if (action.worker === 'next-after-reconcile') {
      await reconciled().catch(() => {})
      retries.delete(id)
      return 'next'
    }

    if (action.worker === 'restart-when-client') {
      if (!closed && client === activeClient) {
        workerPausedUntil = clk.now() + PAUSE_RETRY_MS
        return 'pause'
      }
      return 'restart'
    }

    if (action.worker === 'pause') {
      if (client === activeClient) {
        if (action.immich) {
          immichStatus = action.immich
          pausedReason = null
        } else if (action.paused) {
          pausedReason = action.paused
        }
      }
      workerPausedUntil = clk.now() + PAUSE_RETRY_MS
      return 'pause'
    }

    if (action.worker === 'later') {
      await deferLater(id, version, action.reason)
      return 'next'
    }

    if (action.worker === 'check-key') {
      const call = await callWorkerImmich(activeClient, id, version, 'check-key', itemSignal, async () => {
        await activeClient.checkKey({ signal: itemSignal })
        return { ok: true }
      })
      if (call.done) return call.result
      return applyWorkerAction(activeClient, id, version, decideWorkerOutcome('check-key', 'ok'), itemSignal)
    }

    if (action.worker === 'live-check') {
      const call = await callWorkerImmich(activeClient, id, version, 1, itemSignal, async () => {
        const check = await activeClient.checkPhoto(id, { signal: itemSignal })
        return check.status === 'ok' ? { ok: true, value: check.photo } : { ok: false, outcome: check.status }
      })
      if (call.done) return call.result
      return applyWorkerAction(activeClient, id, version, action.onOk, itemSignal)
    }

    return 'next'
  }

  async function processOneApproval(activeClient, row) {
    const { id, version } = row
    const itemController = new AbortController()
    workerItemId = id
    workerItemController = itemController
    const itemSignal = itemController.signal

    let downloadPath = null
    try {
      // Step 1: check that the approver still may, then live check.
      if (checkpoint) await checkpoint('worker-step-1', { id, version })
      if (closed || client !== activeClient) return 'restart'
      if (!isRowStillApproving(id, version)) {
        retries.delete(id)
        return 'next'
      }
      if (!mayApprove(row.changed_by)) {
        return await applyWorkerAction(activeClient, id, version, decideWorkerOutcome(1, 'not-allowed'), itemSignal)
      }

      const step1 = await callWorkerImmich(activeClient, id, version, 1, itemSignal, async () => {
        const check = await activeClient.checkPhoto(id, { signal: itemSignal })
        return check.status === 'ok' ? { ok: true, value: check.photo } : { ok: false, outcome: check.status }
      })
      if (step1.done) return step1.result
      const step1Photo = step1.value

      if (step1Photo.sha1 !== row.sha1) {
        await runTxWithReconcile(() => {
          workerResetReplaced.run(step1Photo.sha1, step1Photo.added, step1Photo.taken, id, version)
        })
        demoted.delete(id)
        retries.delete(id)
        return 'next'
      }

      // Step 2: check free space, download to work/.
      if (checkpoint) await checkpoint('worker-step-2', { id, version })
      if (closed || client !== activeClient) return 'restart'
      if (!isRowStillApproving(id, version)) {
        retries.delete(id)
        return 'next'
      }

      let enoughSpace
      try {
        enoughSpace = Boolean(checkFreeSpace())
      } catch {
        return await applyWorkerAction(activeClient, id, version, decideWorkerOutcome(2, 'other'), itemSignal)
      }
      if (!enoughSpace) {
        return await applyWorkerAction(activeClient, id, version, decideWorkerOutcome(2, 'low-space'), itemSignal)
      }
      if (pausedReason === 'low-space') pausedReason = null

      const step2 = await callWorkerImmich(activeClient, id, version, 2, itemSignal, async () => {
        downloadPath = join(workDir, `review-${randomBytes(12).toString('hex')}`)
        const value = await activeClient.downloadOriginal(id, downloadPath, {
          checksum: step1Photo.sha1,
          edited: step1Photo.edited,
          signal: itemSignal
        })
        return { ok: true, value }
      }, {
        allowTooBig: true,
        onError: async () => {
          if (downloadPath) {
            await unlink(downloadPath).catch(() => {})
            downloadPath = null
          }
        }
      })
      if (step2.done) return step2.result
      const downloaded = step2.value

      // Step 3: convert, always removing the download on every path.
      let converted
      try {
        if (checkpoint) await checkpoint('worker-step-3', { id, version, downloadPath })
        if (closed || client !== activeClient) return 'restart'
        if (!isRowStillApproving(id, version)) {
          retries.delete(id)
          return 'next'
        }
        if (!convert) {
          return await applyWorkerAction(activeClient, id, version, decideWorkerOutcome(3, 'no-converter'), itemSignal)
        }
        if (pausedReason === 'no-converter') pausedReason = null

        try {
          converted = await convert(downloadPath, { signal: itemSignal })
        } catch {
          converted = { ok: false, reason: 'other' }
        }
      } finally {
        if (downloadPath) {
          await unlink(downloadPath).catch(() => {})
          downloadPath = null
        }
      }

      if (!isRowStillApproving(id, version)) {
        retries.delete(id)
        return 'next'
      }
      if (closed || client !== activeClient) return 'restart'
      if (converted?.ok !== true) {
        const reason = typeof converted?.reason === 'string' ? converted.reason : 'other'
        return await applyWorkerAction(activeClient, id, version, decideWorkerOutcome(3, reason), itemSignal)
      }
      if (!isCleanConverterJpeg(converted.photo) || !isCleanConverterJpeg(converted.thumbnail)) {
        return await applyWorkerAction(activeClient, id, version, decideWorkerOutcome(3, 'invalid_output'), itemSignal)
      }

      const downloadSha256Hex = downloaded.sha256.replace(/^sha256:/, '')
      const preparedSha256Hex = createHash('sha256').update(converted.photo).digest('hex')
      const digests = [downloadSha256Hex, preparedSha256Hex, downloaded.sha1, step1Photo.sha1]

      // Step 4 & Step 5 loop (Step 5 'photo-checking' returns to Step 4).
      for (;;) {
        if (checkpoint) await checkpoint('worker-step-4', { id, version })
        if (closed || client !== activeClient) return 'restart'
        if (!isRowStillApproving(id, version)) {
          retries.delete(id)
          return 'next'
        }

        try {
          await reconciled()
        } catch {
          if (closed || client !== activeClient) return 'restart'
          return await applyWorkerAction(activeClient, id, version, decideWorkerOutcome(4, 'other'), itemSignal)
        }

        if (closed || client !== activeClient) return 'restart'
        if (!isRowStillApproving(id, version)) {
          retries.delete(id)
          return 'next'
        }

        // Second live check
        const step4 = await callWorkerImmich(activeClient, id, version, 4, itemSignal, async () => {
          const check = await activeClient.checkPhoto(id, { signal: itemSignal })
          return check.status === 'ok' ? { ok: true, value: check.photo } : { ok: false, outcome: check.status }
        })
        if (step4.done) return step4.result
        const step4Photo = step4.value

        if (step4Photo.edited !== step1Photo.edited) {
          return await applyWorkerAction(activeClient, id, version, decideWorkerOutcome(4, 'edited-changed'), itemSignal)
        }

        // Step 5: single transaction: verify version & approver, check deleted SHA-1, addPhoto, mark approved.
        if (checkpoint) await checkpoint('worker-step-5', { id, version })
        if (closed || client !== activeClient) return 'restart'
        if (!isRowStillApproving(id, version)) {
          retries.delete(id)
          return 'next'
        }

        let step5Outcome
        try {
          step5Outcome = await runTransaction(() => {
            const current = selectItem.get(id)
            if (!current || current.state !== 'approving' || current.version !== version) {
              return 'changed'
            }
            if (!mayApprove(current.changed_by)) {
              const decision = decideWorkerOutcome(5, 'not-allowed')
              workerUpdateState.run(decision.row, decision.reason, id, version)
              return 'not-allowed'
            }
            if (isDeletedDigest(current.sha1) || isDeletedDigest(downloaded.sha1) || isDeletedDigest(step1Photo.sha1)) {
              const decision = decideWorkerOutcome(5, 'deleted')
              workerApprove.run(decision.row, decision.reason, null, id, version)
              return 'deleted'
            }
            const added = addPhoto({
              state: 'shown',
              source: 'immich',
              actor: current.changed_by,
              digests,
              photo: converted.photo,
              thumbnail: converted.thumbnail,
              // Immich fills in its own date from the file's when there's no camera date, so that one only says about when.
              taken: converted.taken,
              savedAt: new Date(step1Photo.taken).toISOString().slice(0, 16)
            })
            const outcome = added.alreadyKnown ? 'already-known' : 'added'
            const decision = decideWorkerOutcome(5, outcome)
            workerApprove.run(decision.row, decision.reason, added.id, id, version)
            return outcome
          })
        } catch (err) {
          const after = selectItem.get(id)
          if (after && after.state === 'approved') {
            step5Outcome = 'publish-failed'
          } else if (err instanceof ControlError && err.message === 'photo-checking') {
            step5Outcome = 'photo-checking'
          } else if (closed || client !== activeClient) {
            return 'restart'
          } else {
            step5Outcome = 'other'
          }
        }

        const action = decideWorkerOutcome(5, step5Outcome)
        if (action.worker === 'retry-step-4') {
          continue
        }
        if (action.worker === 'next-after-reconcile') {
          await reconciled().catch(() => {})
          retries.delete(id)
          return 'next'
        }
        if (action.worker === 'next') {
          retries.delete(id)
          return 'next'
        }
        return await applyWorkerAction(activeClient, id, version, action, itemSignal)
      }
    } finally {
      if (downloadPath) {
        await unlink(downloadPath).catch(() => {})
      }
      if (workerItemController === itemController) {
        workerItemId = null
        workerItemController = null
      }
    }
  }

  function runWorkerLoop() {
    if (closed || !background || !client || workerRunning) {
      notifyIdleIfReady()
      return
    }
    clearTimerHandle(workerTimer)
    workerTimer = null
    workerRunning = true

    workerPromise = (async () => {
      try {
        while (!closed && background && client) {
          const activeClient = client
          const queue = selectApprovingQueue.all()
          if (queue.length === 0) {
            pausedReason = null
            workerPausedUntil = 0
            break
          }

          const nowMs = clk.now()
          if (workerPausedUntil > 0) {
            const pauseRemaining = workerPausedUntil - nowMs
            if (pauseRemaining > 0 && pauseRemaining <= PAUSE_RETRY_MS) {
              scheduleWorkerAt(pauseRemaining, PAUSE_RETRY_MS)
              break
            }
            workerPausedUntil = 0
          }

          let nextRow = null
          let earliestRetry = Infinity
          for (const row of queue) {
            const entry = retries.get(row.id)
            if (!entry || entry.version !== row.version ||
                entry.retryAt <= nowMs || entry.retryAt - nowMs > MAX_RETRY_DELAY_MS) {
              nextRow = row
              break
            }
            if (entry.retryAt < earliestRetry) earliestRetry = entry.retryAt
          }

          if (!nextRow) {
            scheduleWorkerAt(earliestRetry - nowMs, MAX_RETRY_DELAY_MS)
            break
          }

          let result
          try {
            result = await processOneApproval(activeClient, nextRow)
          } catch {
            if (closed || !background || !client) break
            if (client !== activeClient) continue
            await deferLater(nextRow.id, nextRow.version, 'could-not-prepare')
            continue
          }
          if (closed || !background || !client) break
          if (result === 'pause') {
            if (client !== activeClient || workerPausedUntil === 0) continue
            const remaining = workerPausedUntil - clk.now()
            if (remaining <= 0 || remaining > PAUSE_RETRY_MS) {
              workerPausedUntil = 0
              continue
            }
            scheduleWorkerAt(remaining, PAUSE_RETRY_MS)
            break
          }
          if (result === 'restart') {
            if (client !== activeClient) continue
            workerPausedUntil = clk.now() + PAUSE_RETRY_MS
            scheduleWorkerAt(PAUSE_RETRY_MS, PAUSE_RETRY_MS)
            break
          }
          // 'next' loops immediately to pick the next ready item.
        }
      } catch {
        report('controlReviewWorkerFailed')
      } finally {
        workerRunning = false
        workerPromise = null
        notifyIdleIfReady()
      }
    })()
  }

  // Public methods
  function overview(deviceId, currentId) {
    if (currentId !== undefined && !isReviewId(currentId)) {
      throw new ControlError(404, 'not-found')
    }
    pruneDemoted()
    const approvingCount = countApproving.get().count
    if (approvingCount === 0) pausedReason = null
    const waitingCount = countWaitingStmt.get().count

    let nextItems
    if (demoted.size === 0) {
      nextItems = listWaitingTopStmt.all(NEXT_LIMIT).map(formatItem)
    } else {
      const demotedIds = [...demoted.keys()]
      const placeholders = demotedIds.map(() => '?').join(',')
      const nonDemoted = db.prepare(
        `${WAITING_CTE} SELECT id, state, version, added, taken, reason FROM ranked WHERE rn = 1 AND id NOT IN (${placeholders}) ORDER BY (reason IS NOT NULL) ASC, added DESC, id DESC LIMIT ?`
      ).all(...demotedIds, NEXT_LIMIT)

      if (nonDemoted.length >= NEXT_LIMIT) {
        nextItems = nonDemoted.map(formatItem)
      } else {
        const demotedRows = db.prepare(
          `${WAITING_CTE} SELECT id, state, version, added, taken, reason FROM ranked WHERE rn = 1 AND id IN (${placeholders})`
        ).all(...demotedIds)
        demotedRows.sort((a, b) => {
          const ua = demoted.get(a.id) ?? 0
          const ub = demoted.get(b.id) ?? 0
          if (ua !== ub) return ua - ub
          const fa = a.reason !== null ? 1 : 0
          const fb = b.reason !== null ? 1 : 0
          if (fa !== fb) return fa - fb
          if (a.added !== b.added) return b.added - a.added
          return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
        })
        nextItems = [
          ...nonDemoted,
          ...demotedRows.slice(0, NEXT_LIMIT - nonDemoted.length)
        ].map(formatItem)
      }
    }

    const recent = typeof deviceId === 'string' && deviceId
      ? listRecentStmt.all(deviceId, clk.now() - DAY_MS, RECENT_LIMIT).map(formatDetailedItem)
      : []

    const current = currentId !== undefined
      ? (() => {
          const row = selectItem.get(currentId)
          return row ? formatCurrentItem(row, deviceId) : null
        })()
      : undefined

    return {
      immich: client ? immichStatus : 'not-set-up',
      paused: client ? pausedReason : null,
      checking: passRunning || pendingFull,
      waiting: waitingCount,
      approving: approvingCount,
      next: nextItems,
      recent,
      ...(currentId !== undefined && { current })
    }
  }

  function listSkipped(cursor) {
    let rows
    if (cursor === undefined || cursor === null || cursor === '') {
      rows = listSkippedFirst.all(SKIPPED_PAGE_SIZE + 1)
    } else {
      if (typeof cursor !== 'string') throw new ControlError(404, 'not-found')
      const match = SKIPPED_CURSOR.exec(cursor)
      if (!match) throw new ControlError(404, 'not-found')
      const cursorAt = Number(match[1])
      if (!Number.isSafeInteger(cursorAt)) throw new ControlError(404, 'not-found')
      rows = listSkippedAfter.all(cursorAt, cursorAt, match[2], SKIPPED_PAGE_SIZE + 1)
    }
    const hasMore = rows.length > SKIPPED_PAGE_SIZE
    const page = hasMore ? rows.slice(0, SKIPPED_PAGE_SIZE) : rows
    const last = page.at(-1)
    return {
      items: page.map(formatItem),
      next: hasMore ? `${last.changed_at}-${last.id}` : null
    }
  }

  function approve(id, version, actor) {
    if (!isReviewId(id)) throw new ControlError(404, 'not-found')
    requireVersion(version)
    const row = selectItem.get(id)
    if (!row) throw new ControlError(404, 'not-found')
    if (row.version !== version || row.state !== 'waiting' || !isOnWaitingList(id)) {
      throw conflict(row, actor)
    }
    ownerUpdate.run('approving', actor, clk.now(), id)
    demoted.delete(id)
    retries.delete(id)
    wakeWorker(false)
    return formatDetailedItem(selectItem.get(id))
  }

  function skip(id, version, actor) {
    if (!isReviewId(id)) throw new ControlError(404, 'not-found')
    requireVersion(version)
    const row = selectItem.get(id)
    if (!row) throw new ControlError(404, 'not-found')
    if (row.version !== version || row.state !== 'waiting' || !isOnWaitingList(id)) {
      throw conflict(row, actor)
    }
    ownerUpdate.run('skipped', actor, clk.now(), id)
    demoted.delete(id)
    retries.delete(id)
    return formatDetailedItem(selectItem.get(id))
  }

  function back(id, version, actor) {
    if (!isReviewId(id)) throw new ControlError(404, 'not-found')
    requireVersion(version)
    const row = selectItem.get(id)
    if (!row) throw new ControlError(404, 'not-found')
    if (row.version !== version || (row.state !== 'approving' && row.state !== 'skipped')) {
      throw conflict(row, actor)
    }
    if (row.state === 'skipped' && (row.sha1 === null || inDigests(row.sha1))) {
      throw conflict(row, actor)
    }
    ownerUpdate.run('waiting', actor, clk.now(), id)
    demoted.delete(id)
    retries.delete(id)
    if (row.state === 'approving' && workerItemId === id && workerItemController) {
      workerItemController.abort()
    }
    if (countApproving.get().count === 0) pausedReason = null
    return formatDetailedItem(selectItem.get(id))
  }

  function checkNow() {
    if (closed || !client) return { checking: false }
    startPass(true)
    wakeWorker(true)
    return { checking: true }
  }

  function visible(id) {
    if (!isReviewId(id)) return false
    const row = selectItem.get(id)
    if (!row) return false
    if (row.state === 'approving') return true
    if (row.state === 'waiting') return isOnWaitingList(id)
    if (row.state === 'skipped') return row.sha1 !== null && !inDigests(row.sha1)
    return false
  }

  async function picture(id, size, { signal, actor } = {}) {
    if (typeof actor !== 'string' || !actor || !mayApprove(actor)) {
      throw new ControlError(403, 'access-denied')
    }
    if (size !== 'preview' && size !== 'thumb') {
      throw new ControlError(404, 'not-found')
    }
    if (!visible(id)) {
      throw new ControlError(404, 'not-found')
    }
    const activeClient = client
    if (closed || !activeClient) {
      throw new ControlError(503, 'picture-unavailable')
    }
    if (signal?.aborted) {
      throw new ControlError(503, 'picture-unavailable')
    }

    const combined = new AbortController()
    let timedOut = false
    let callerAborted = false
    const onCallerAbort = () => {
      callerAborted = true
      combined.abort()
    }
    if (signal) signal.addEventListener('abort', onCallerAbort, { once: true })
    const timer = clk.setTimeout(() => {
      timedOut = true
      combined.abort()
    }, PICTURE_TIMEOUT_MS)

    const handleLiveResult = async check => {
      if (closed || client !== activeClient) {
        throw new ControlError(503, 'picture-unavailable')
      }
      if (check.status === 'ok') {
        immichStatus = 'ok'
        return
      }
      if (check.status === 'not-eligible' || check.status === 'gone') {
        immichStatus = 'ok'
        try {
          await runTransaction(() => {
            markGoneIfWaitingOrApproving.run(id)
            demoted.delete(id)
          })
        } catch (err) {
          if (err instanceof ControlError && err.message === 'photo-checking') {
            throw new ControlError(503, 'picture-unavailable')
          }
          throw new ControlError(503, 'picture-unavailable')
        }
        throw new ControlError(404, 'not-found')
      }
      if (check.status === 'sharing-off' || check.status === 'key-refused' || check.status === 'unreachable') {
        immichStatus = check.status
        throw new ControlError(503, 'picture-unavailable')
      }
      throw new ControlError(503, 'picture-unavailable')
    }

    const handleClientError = err => {
      if (err instanceof ControlError) throw err
      if (err instanceof ImmichError) {
        if (err.code === 'aborted') {
          if (!callerAborted && timedOut && client === activeClient) {
            immichStatus = 'unreachable'
          }
          throw new ControlError(503, 'picture-unavailable')
        }
        if (err.code === 'closed' || err.code === 'busy') {
          throw new ControlError(503, 'picture-unavailable')
        }
        if (err.code === 'key-refused' || err.code === 'unreachable') {
          if (client === activeClient) immichStatus = err.code
          throw new ControlError(503, 'picture-unavailable')
        }
        if (isUnexpected(err.code, { allowTooBig: false })) {
          if (client === activeClient) immichStatus = 'unexpected'
          throw new ControlError(503, 'picture-unavailable')
        }
      }
      throw new ControlError(503, 'picture-unavailable')
    }

    try {
      let check
      try {
        check = await activeClient.checkPhoto(id, { signal: combined.signal })
      } catch (err) {
        handleClientError(err)
      }
      await handleLiveResult(check)

      let image
      try {
        image = size === 'preview'
          ? await activeClient.getPreview(id, { signal: combined.signal })
          : await activeClient.getThumbnail(id, { signal: combined.signal })
      } catch (err) {
        if (err instanceof ImmichError) {
          if (err.code === 'not-ready' || err.code === 'wrong-type' || err.code === 'too-big') {
            demoted.set(id, clk.now() + DEMOTE_MS)
            throw new ControlError(503, 'picture-unavailable')
          }
          if (err.code === 'photo-refused') {
            let recheck
            try {
              recheck = await activeClient.checkPhoto(id, { signal: combined.signal })
            } catch (recheckErr) {
              handleClientError(recheckErr)
            }
            if (recheck.status === 'ok') {
              if (client === activeClient) immichStatus = 'ok'
              demoted.set(id, clk.now() + DEMOTE_MS)
              throw new ControlError(503, 'picture-unavailable')
            }
            await handleLiveResult(recheck)
            throw new ControlError(503, 'picture-unavailable')
          }
        }
        handleClientError(err)
      }

      if (closed || callerAborted || signal?.aborted) {
        throw new ControlError(503, 'picture-unavailable')
      }
      if (typeof actor !== 'string' || !actor || !mayApprove(actor)) {
        throw new ControlError(403, 'access-denied')
      }
      if (!visible(id)) {
        throw new ControlError(404, 'not-found')
      }
      if (client === activeClient) immichStatus = 'ok'
      return { bytes: image.bytes, type: image.type }
    } finally {
      clearTimerHandle(timer)
      if (signal) signal.removeEventListener('abort', onCallerAbort)
    }
  }

  function decided({ added, skipped } = {}) {
    if ((added === undefined && skipped === undefined) ||
        (added !== undefined && !Array.isArray(added)) ||
        (skipped !== undefined && !Array.isArray(skipped))) {
      throw new ControlError(400, 'invalid-decided-arguments')
    }

    const normalizeList = list => {
      const set = new Set()
      for (const entry of list ?? []) {
        if (typeof entry !== 'string' || !ANY_CASE_UUID.test(entry)) {
          throw new ControlError(400, 'invalid-decided-id')
        }
        set.add(entry.toLowerCase())
      }
      return set
    }

    const addedSet = normalizeList(added)
    const skippedSet = normalizeList(skipped)
    for (const id of addedSet) {
      if (skippedSet.has(id)) {
        throw new ControlError(400, 'conflicting-decided-ids')
      }
    }

    const time = clk.now()
    let addedCount = 0
    let skippedCount = 0
    let alreadyCount = 0

    db.exec('SAVEPOINT review_decided')
    try {
      for (const id of addedSet) {
        const row = selectItem.get(id)
        if (!row) {
          insertDecided.run(id, 'approved', time)
          addedCount++
        } else if ((row.state === 'waiting' || row.state === 'gone') && row.changed_by === null) {
          settleDecided.run('approved', time, id)
          demoted.delete(id)
          addedCount++
        } else {
          alreadyCount++
        }
      }
      for (const id of skippedSet) {
        const row = selectItem.get(id)
        if (!row) {
          insertDecided.run(id, 'skipped', time)
          skippedCount++
        } else if ((row.state === 'waiting' || row.state === 'gone') && row.changed_by === null) {
          settleDecided.run('skipped', time, id)
          demoted.delete(id)
          skippedCount++
        } else {
          alreadyCount++
        }
      }
      db.exec('RELEASE SAVEPOINT review_decided')
    } catch (err) {
      try {
        db.exec('ROLLBACK TO SAVEPOINT review_decided')
        db.exec('RELEASE SAVEPOINT review_decided')
      } catch { /* ignore */ }
      throw err
    }

    return { added: addedCount, skipped: skippedCount, already: alreadyCount }
  }

  function setClient(nextClient) {
    const normalized = nextClient ?? null
    if (closed) {
      return normalized ? Promise.resolve(normalized.close?.()).catch(() => {}) : Promise.resolve()
    }
    const previous = client
    client = normalized
    clearTimerHandle(passTimer)
    passTimer = null
    clearTimerHandle(workerTimer)
    workerTimer = null
    workerPausedUntil = 0
    if (workerItemController) workerItemController.abort()

    const closingOld = previous ? Promise.resolve(previous.close?.()).catch(() => {}) : Promise.resolve()

    if (!client) {
      immichStatus = 'not-set-up'
      pausedReason = null
      pendingFull = false
      fullDoneSinceStart = false
    } else {
      immichStatus = 'ok'
      fullDoneSinceStart = false
      if (background) {
        if (!passRunning) {
          startPass(true)
        }
        wakeWorker(true)
      }
    }
    return closingOld
  }

  function close() {
    if (closePromise) return closePromise
    closed = true
    clearTimerHandle(passTimer)
    passTimer = null
    clearTimerHandle(workerTimer)
    workerTimer = null
    pendingFull = false
    for (const entry of [...activeSleeps]) entry.cancel()
    if (workerItemController) workerItemController.abort()
    const currentClient = client
    client = null
    closePromise = (async () => {
      await Promise.allSettled([
        currentClient ? Promise.resolve(currentClient.close?.()) : Promise.resolve(),
        passPromise ?? Promise.resolve(),
        workerPromise ?? Promise.resolve()
      ])
      notifyIdleIfReady()
    })()
    return closePromise
  }

  function whenIdle() {
    if (!passRunning && !pendingFull && !workerRunning && !wakeQueued) {
      return Promise.resolve()
    }
    return new Promise(resolve => {
      idleWaiters.add(resolve)
    })
  }

  if (client && background) {
    startPass(true)
    wakeWorker(true)
  }

  return {
    overview,
    listSkipped,
    approve,
    skip,
    back,
    checkNow,
    visible,
    picture,
    decided,
    setClient,
    close,
    whenIdle
  }
}
