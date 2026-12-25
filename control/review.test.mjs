import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, chownSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { isCleanConverterJpeg } from './convert.mjs'
import { ControlError, deviceStore } from './devices.mjs'
import { createImmichClient, ImmichError } from './immich.mjs'
import {
  createFakeImmich,
  makeSyntheticHeic,
  makeSyntheticJpeg,
  makeSyntheticWebp,
  sha1Digest,
  sha256Digest
} from './immich.fixture.mjs'
import { photoStore } from './photos.mjs'
import {
  createReviewTables,
  decideWorkerOutcome,
  readDecidedLists,
  REVIEW_ID,
  reviewStore,
  SKIPPED_CURSOR
} from './review.mjs'

const START_DAY = '2026-12-23'
const BASE_TIME = Date.parse('2026-12-24T02:00:00.000Z') // 2026-12-24 12:00 Guam

// Minimal valid 16x16 clean baseline JPEG with strict JFIF APP0 and no EXIF/COM/ICC segments.
const CLEAN_BASE_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdAB//2Q==',
  'base64'
)

/**
 * Produces a distinct clean baseline JPEG (>= 128 bytes) that passes isCleanConverterJpeg,
 * varying only scan dimensions / quantization bytes derived from `seed` so every photo has a
 * unique prepared SHA-256 without adding any COM/APP1/metadata segments.
 */
function makeCleanJpeg(seed) {
  const hash = createHash('sha256').update(seed).digest()
  const copy = Buffer.from(CLEAN_BASE_JPEG)
  // Vary the 16x16 dimensions slightly within 1..255 so SOF0 stays strictly valid.
  const sof = copy.indexOf(Buffer.from([0xff, 0xc0]))
  copy.writeUInt16BE(16 + (hash[0] % 64), sof + 5)
  copy.writeUInt16BE(16 + (hash[1] % 64), sof + 7)
  // Vary one luminance quantization table byte (non-zero) so hashes differ cleanly.
  const dqt = copy.indexOf(Buffer.from([0xff, 0xdb]))
  copy[dqt + 10] = 1 + (hash[2] % 200)
  copy[dqt + 11] = 1 + (hash[3] % 200)
  assert.ok(isCleanConverterJpeg(copy), 'synthetic clean JPEG must pass isCleanConverterJpeg')
  return copy
}

/**
 * Builds a JPEG with an APP1 EXIF/GPS segment containing synthetic coordinates.
 */
function makeJpegWithGps(tag = 'gps') {
  const payload = Buffer.from(`Exif\0\0GPS:13.4443N,144.7937E:${tag}`, 'ascii')
  const app1 = Buffer.alloc(4 + payload.length)
  app1[0] = 0xff
  app1[1] = 0xe1
  app1.writeUInt16BE(payload.length + 2, 2)
  payload.copy(app1, 4)
  return Buffer.concat([CLEAN_BASE_JPEG.subarray(0, 2), app1, CLEAN_BASE_JPEG.subarray(2)])
}

function createFakeClock(initialMs = BASE_TIME) {
  let current = initialMs
  let nextId = 1
  const timers = new Map() // id -> { at, fn }

  async function flushMicrotasks(rounds = 12) {
    for (let i = 0; i < rounds; i++) {
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  const timerDelays = []

  return {
    now: () => current,
    setNow(ms) { current = ms },
    timerDelays,
    setTimeout(fn, ms) {
      timerDelays.push(ms)
      const id = nextId++
      timers.set(id, { at: current + Math.max(0, ms), fn })
      return id
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    pendingCount: () => timers.size,
    async advance(deltaMs) {
      const target = current + deltaMs
      for (;;) {
        let earliestId = null
        let earliestAt = Infinity
        for (const [id, entry] of timers) {
          if (entry.at <= target && entry.at < earliestAt) {
            earliestAt = entry.at
            earliestId = id
          }
        }
        if (earliestId === null) break
        const entry = timers.get(earliestId)
        timers.delete(earliestId)
        current = Math.max(current, entry.at)
        entry.fn()
        await flushMicrotasks(6)
      }
      current = target
      await flushMicrotasks(6)
    }
  }
}

async function createHarness(t, opts = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-review-')))
  chownSync(dir, process.getuid(), process.getgid())
  const stateDir = join(dir, 'state')
  const publishedDir = join(dir, 'published')
  mkdirSync(stateDir, { mode: 0o700 })
  chmodSync(stateDir, 0o700)
  mkdirSync(publishedDir, { mode: 0o750 })
  chmodSync(publishedDir, 0o750)
  const dbPath = join(stateDir, 'control.sqlite')
  const workDir = join(dir, 'work')
  const clock = opts.clock ?? createFakeClock(opts.now ?? BASE_TIME)
  const fake = opts.fake ?? await createFakeImmich({ now: clock.now(), ...(opts.immichOpts ?? {}) })

  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON;')
  deviceStore(db, clock.now)
  const insertDevice = db.prepare(
    "INSERT OR IGNORE INTO devices (id, name, role, token_hash, state, created, last_seen) VALUES (?, ?, 'owner', ?, 'active', ?, ?)"
  )
  for (const ownerId of (opts.owners ?? ['owner-1', 'owner-2'])) {
    insertDevice.run(ownerId, ownerId, createHash('sha256').update(ownerId).digest('hex'), clock.now(), clock.now())
  }
  const realPhotos = photoStore(
    db,
    { state: stateDir, publishedDir, sharedGid: process.getgid() },
    clock.now,
    () => {}
  )

  const selectPhotoRow = db.prepare('SELECT id, state, version FROM photos WHERE id = ?')

  const owners = new Set(opts.owners ?? ['owner-1', 'owner-2'])
  const reports = []
  const addedCalls = []
  let freeSpace = opts.freeSpace ?? true
  let reconcilingPromise = null
  let resolveReconcile = null
  let failPublishOnce = false
  let failTxOnce = null
  let failTxWhen = null
  let beforeTxOnce = null

  function startReconcile() {
    if (reconcilingPromise) return
    reconcilingPromise = new Promise(resolve => { resolveReconcile = resolve })
  }

  function finishReconcile() {
    if (!reconcilingPromise) return
    const done = resolveReconcile
    reconcilingPromise = null
    resolveReconcile = null
    done()
  }

  function transaction(job) {
    if (reconcilingPromise) {
      throw new ControlError(503, 'photo-checking')
    }
    if (failTxOnce) {
      const err = failTxOnce
      failTxOnce = null
      throw err
    }
    if (beforeTxOnce) {
      const fn = beforeTxOnce
      beforeTxOnce = null
      fn()
    }
    db.exec('BEGIN IMMEDIATE')
    realPhotos.begin()
    let result
    try {
      result = job()
      if (failTxWhen) failTxWhen()
      realPhotos.beforeCommit()
      db.exec('COMMIT')
    } catch (err) {
      try { db.exec('ROLLBACK') } catch { /* ignore */ }
      realPhotos.rolledBack()
      throw err
    }
    if (failPublishOnce) {
      failPublishOnce = false
      startReconcile()
      throw new ControlError(503, 'photo-publish-failed')
    }
    realPhotos.committed()
    return result
  }

  function addPhoto(input) {
    addedCalls.push({ ...input, digests: [...input.digests] })
    if (opts.onAddPhoto) opts.onAddPhoto(input)
    return realPhotos.addPhoto(input)
  }

  function insertExistingPhoto({ state = 'shown', digests = [], source = 'upload' } = {}) {
    const photo = makeCleanJpeg(randomBytes(16))
    const thumbnail = makeCleanJpeg(randomBytes(16))
    const fullDigests = digests.length >= 2
      ? digests
      : [digests[0] ?? randomBytes(32).toString('hex'), createHash('sha256').update(photo).digest('hex')]
    return transaction(() => realPhotos.addPhoto({
      state,
      source,
      actor: 'owner-1',
      digests: fullDigests,
      photo,
      thumbnail
    }).id)
  }

  function deleteExistingPhoto(id, { forGood = true } = {}) {
    const row = selectPhotoRow.get(id)
    assert.ok(row, 'photo must exist to delete')
    const deleted = transaction(() => realPhotos.changePhoto(id, 'delete', row.version, 'owner-1'))
    if (forGood) transaction(() => realPhotos.removePhotos([deleted], 'owner-1'))
  }

  let convertFn = 'convert' in opts
    ? opts.convert
    : async inputPath => {
        const raw = readFileSync(inputPath)
        const photo = makeCleanJpeg(raw)
        const thumbnail = makeCleanJpeg(Buffer.concat([Buffer.from('thumb:'), raw]))
        return { ok: true, photo, thumbnail }
      }

  const makeClient = (clientOpts = {}) => createImmichClient({
    address: fake.address,
    key: fake.defaultKey,
    start: START_DAY,
    ...clientOpts
  })

  const clients = []
  const initialClient = opts.noClient ? null : makeClient(opts.clientOpts)
  if (initialClient) clients.push(initialClient)

  const stores = []
  function openStore(overrides = {}) {
    const s = reviewStore(db, {
      clock,
      convert: 'convert' in overrides ? overrides.convert : (convertFn ? (...args) => convertFn(...args) : null),
      workDir,
      hasFreeSpace: () => freeSpace,
      mayApprove: deviceId => owners.has(deviceId),
      transaction,
      reconciled: () => reconcilingPromise ?? Promise.resolve(),
      addPhoto,
      photoStatus: realPhotos.photoStatus,
      client: 'client' in overrides ? overrides.client : initialClient,
      background: overrides.background ?? opts.background ?? true,
      report: event => reports.push(event),
      checkpoint: overrides.checkpoint ?? opts.checkpoint ?? null
    })
    stores.push(s)
    return s
  }

  const store = opts.deferOpen ? null : openStore()

  t.after(async () => {
    for (const s of stores) await s.close().catch(() => {})
    for (const c of clients) await c.close().catch(() => {})
    try { db.close() } catch { /* ignore */ }
    if (!opts.fake) await fake.close().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  })

  return {
    dir,
    dbPath,
    workDir,
    db,
    clock,
    fake,
    store,
    openStore,
    makeClient(clientOpts) {
      const c = makeClient(clientOpts)
      clients.push(c)
      return c
    },
    owners,
    reports,
    addedCalls,
    setFreeSpace(v) { freeSpace = v },
    setConvert(fn) { convertFn = fn },
    startReconcile,
    finishReconcile,
    setFailPublishOnce() { failPublishOnce = true },
    setFailTxOnce(err) { failTxOnce = err },
    setFailTxWhen(fn) { failTxWhen = fn },
    setBeforeTxOnce(fn) { beforeTxOnce = fn },
    realPhotos,
    insertExistingPhoto,
    deleteExistingPhoto, photos: realPhotos,
    getRow: id => db.prepare('SELECT * FROM review_items WHERE id = ?').get(id),
    allRows: () => db.prepare('SELECT * FROM review_items ORDER BY id').all(),
    getProgress: () => db.prepare('SELECT * FROM review_progress WHERE one = 1').get(),
    allPhotos: () => db.prepare('SELECT * FROM photos ORDER BY added, id').all(),
    allDigests: () => db.prepare('SELECT * FROM digests ORDER BY hash').all(),
    tx: transaction
  }
}

function createPrng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ============================================================================
// 1. Tables, setup, and no-key mode
// ============================================================================

test('tables are safe to create repeatedly and no-client mode stays idle without losing approving rows', async t => {
  const h = await createHarness(t, { noClient: true })
  createReviewTables(h.db)
  createReviewTables(h.db)

  assert.equal(h.store.overview('owner-1').immich, 'not-set-up')
  assert.equal(h.store.overview('owner-1').paused, null)
  assert.equal(h.store.overview('owner-1').checking, false)
  assert.deepEqual(h.store.checkNow(), { checking: false })

  // Seed an approving row before startup and verify no-client mode leaves it untouched.
  const id = randomUUID()
  h.db.prepare(
    "INSERT INTO review_items VALUES (?, ?, ?, ?, 'approving', 2, NULL, NULL, 'owner-1', ?)"
  ).run(id, sha1Digest(Buffer.from('x')), BASE_TIME, BASE_TIME, BASE_TIME)

  await h.clock.advance(10 * 60_000)
  assert.equal(h.getRow(id).state, 'approving')
  assert.equal(h.store.overview('owner-1').approving, 1)
  assert.equal(h.store.overview('owner-1').immich, 'not-set-up')
  assert.equal(h.fake.requests.length, 0)
})

test('stale download files in work/ from a previous crash are removed at startup and never block downloads', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const photo = h.fake.addPhoto({ createdAt: BASE_TIME })
  const stalePath = join(h.workDir, 'review-deadbeef0000000000000000')
  const otherPath = join(h.workDir, 'other-file-keep')
  writeFileSync(join(h.dir, 'keep'), 'x')
  const store1 = h.openStore({ noClient: true, client: null })
  writeFileSync(stalePath, 'leftover')
  writeFileSync(otherPath, 'keep')
  await store1.close()

  const client = h.makeClient()
  const store2 = h.openStore({ client })
  await store2.whenIdle()
  assert.equal(readdirSync(h.workDir).includes('review-deadbeef0000000000000000'), false)
  assert.equal(readdirSync(h.workDir).includes('other-file-keep'), true)

  const item = store2.approve(photo.id, 1, 'owner-1')
  assert.equal(item.state, 'approving')
  await store2.whenIdle()
  assert.equal(h.getRow(photo.id).state, 'approved')
  assert.deepEqual(readdirSync(h.workDir), ['other-file-keep'])
})

// ============================================================================
// 2. Passes (Section 3 & 10)
// ============================================================================

test('passes: late backup taken years ago, eligibility filtering, quick vs full, next Guam day, and late camera data', async t => {
  const h = await createHarness(t, { deferOpen: true })

  // Late backup taken in 2019, added after start date
  const lateBackup = h.fake.addPhoto({
    createdAt: BASE_TIME - 60_000,
    fileCreatedAt: '2019-06-15T08:30:00.000Z',
    localDateTime: '2019-06-15T18:30:00.000Z'
  })
  // Ineligible items that must never enter review_items
  const beforeStart = h.fake.addPhoto({ createdAt: '2026-12-22T13:59:59.000Z' }) // 23:59:59 Dec 22 Guam
  const screenshot = h.fake.addPhoto({ createdAt: BASE_TIME, originalFileName: 'Screenshot 2026-12-24.jpg' })
  const video = h.fake.addPhoto({ createdAt: BASE_TIME, type: 'VIDEO', originalMimeType: 'video/mp4' })
  const noExif = h.fake.addPhoto({ createdAt: BASE_TIME, exifInfo: { make: null } })
  const externalLib = h.fake.addPhoto({ createdAt: BASE_TIME, libraryId: randomUUID() })
  const archived = h.fake.addPhoto({ createdAt: BASE_TIME, visibility: 'archive' })
  const trashed = h.fake.addPhoto({ createdAt: BASE_TIME, isTrashed: true })
  const locked = h.fake.addPhoto({ createdAt: BASE_TIME, visibility: 'locked' })

  const store = h.openStore()
  await store.whenIdle()

  const ov = store.overview('owner-1')
  assert.equal(ov.immich, 'ok')
  assert.equal(ov.waiting, 1)
  assert.deepEqual(ov.next.map(x => x.id), [lateBackup.id])
  assert.equal(ov.next[0].taken, Date.parse('2019-06-15T18:30:00.000Z'))
  for (const excluded of [beforeStart, screenshot, video, noExif, externalLib, archived, trashed, locked]) {
    assert.equal(h.getRow(excluded.id), undefined)
  }

  // Late camera data arrives and trashed/archived photo is restored -> quick pass finds them (with 1h overlap)
  h.fake.clearRequests()
  h.fake.advanceTime(5 * 60_000)
  h.fake.updatePhoto(noExif.id, { exifInfo: { make: 'Apple' }, updatedAt: h.fake.now() - 30 * 60_000 })
  h.fake.updatePhoto(trashed.id, { isTrashed: false, updatedAt: h.fake.now() })
  h.fake.updatePhoto(archived.id, { visibility: 'timeline', isArchived: false, updatedAt: h.fake.now() })

  await h.clock.advance(5 * 60_000)
  await store.whenIdle()

  const searchReqs = h.fake.requests.filter(r => r.path === '/api/search/metadata')
  assert.equal(searchReqs.length, 1)
  assert.ok(searchReqs[0].body.updatedAfter, '5-minute pass on same Guam day must be quick (updatedAfter)')
  assert.equal(store.overview('owner-1').waiting, 4)

  // Next Guam day triggers a full pass (no updatedAfter)
  h.fake.clearRequests()
  h.fake.advanceTime(24 * 60 * 60_000)
  h.clock.setNow(h.clock.now() + 24 * 60 * 60_000)
  await h.clock.advance(5 * 60_000)
  await store.whenIdle()

  const day2Search = h.fake.requests.filter(r => r.path === '/api/search/metadata')
  assert.ok(day2Search.some(r => r.body.updatedAfter === undefined), 'next Guam day must run a full pass')
})

test('passes: photo deleted mid-pass, kill between pages, clock going back, reconcile while saving, Check now coalescing', async t => {
  const h = await createHarness(t, { deferOpen: true, clientOpts: { limits: { pageSize: 2 } } })
  const p1 = h.fake.addPhoto({ createdAt: BASE_TIME, fileCreatedAt: BASE_TIME + 1000 })
  const p2 = h.fake.addPhoto({ createdAt: BASE_TIME, fileCreatedAt: BASE_TIME + 2000 })
  const p3 = h.fake.addPhoto({ createdAt: BASE_TIME, fileCreatedAt: BASE_TIME + 3000 })
  const p4 = h.fake.addPhoto({ createdAt: BASE_TIME, fileCreatedAt: BASE_TIME + 4000 })

  // 1) Kill between pages: page 1 saved in its own tx, progress NOT saved.
  let store1
  store1 = h.openStore({
    checkpoint: async (name, info) => {
      if (name === 'pass-after-page-save' && info.page === 1) {
        void store1.close()
      }
    }
  })
  await store1.whenIdle()
  await store1.close()

  assert.equal(h.allRows().length, 2, 'page 1 committed before kill')
  assert.equal(h.getProgress().since, null, 'failed/interrupted pass saves no time')

  // 2) Reconcile while saving page 2, AND photo p1 deleted mid-pass (shifts p3 out of page 2!)
  let reconcileTriggered = false
  let holdQuickPass = null
  let quickPassPaused = null
  const client2 = h.makeClient({ limits: { pageSize: 2 } })
  const store2 = h.openStore({
    client: client2,
    checkpoint: async (name, info) => {
      if (name === 'pass-after-page-save' && info.page === 1 && !reconcileTriggered) {
        reconcileTriggered = true
        // Delete p1 mid-pass so position paging shifts p3 to index 1 (missed on page 2!)
        h.fake.deletePhoto(p1.id)
        // Start reconcile before page 2 saves
        h.startReconcile()
        setTimeout(() => h.finishReconcile(), 10)
      } else if (name === 'pass-before-page-save' && !info.isFull && holdQuickPass) {
        if (quickPassPaused) quickPassPaused()
        await holdQuickPass
      }
    }
  })
  await store2.whenIdle()

  // p1 was seen on page 1 before deletion; p2 & p4 saved; p3 was shifted out of page 2 by the deletion!
  assert.equal(h.getRow(p1.id).state, 'waiting')
  assert.equal(h.getRow(p2.id).state, 'waiting')
  assert.equal(h.getRow(p3.id), undefined, 'p3 shifted out of page 2 until next pass')
  assert.equal(h.getRow(p4.id).state, 'waiting')
  assert.ok(h.getProgress().since !== null)

  // Next full pass via Check now marks deleted p1 gone AND finds shifted p3!
  assert.deepEqual(store2.checkNow(), { checking: true })
  await store2.whenIdle()
  assert.equal(h.getRow(p1.id).state, 'gone')
  assert.equal(h.getRow(p3.id).state, 'waiting')

  // 3) Immich clock going back during a quick pass stops it and runs a full pass whose time replaces saved since
  const savedBefore = h.getProgress().since
  h.fake.setNow(savedBefore - 10 * 60_000)
  h.fake.clearRequests()
  await h.clock.advance(5 * 60_000)
  await store2.whenIdle()

  const searchReqs = h.fake.requests.filter(r => r.path === '/api/search/metadata')
  assert.ok(searchReqs.some(r => r.body.updatedAfter !== undefined), 'started quick pass')
  assert.ok(searchReqs.some(r => r.body.updatedAfter === undefined), 'switched to full pass on clock rollback')
  assert.equal(h.getProgress().since, savedBefore - 10 * 60_000)

  // 4) Check now while quick pass is running queues a full pass right after it; Check now during full pass joins it.
  let releaseQuick
  holdQuickPass = new Promise(r => { releaseQuick = r })
  const onQuickPaused = new Promise(r => { quickPassPaused = r })
  h.fake.clearRequests()
  h.fake.advanceTime(5 * 60_000)
  await h.clock.advance(5 * 60_000)
  await onQuickPaused
  // Quick pass is now in flight; call checkNow twice -> should queue one full pass after it
  assert.equal(store2.overview('owner-1').checking, true)
  assert.deepEqual(store2.checkNow(), { checking: true })
  assert.deepEqual(store2.checkNow(), { checking: true })
  holdQuickPass = null
  releaseQuick()
  await store2.whenIdle()
  assert.equal(store2.overview('owner-1').checking, false)
  const coalesced = h.fake.requests.filter(r => r.path === '/api/search/metadata')
  assert.equal(coalesced.filter(r => r.body.updatedAfter !== undefined && r.body.page === 1).length, 1)
  assert.equal(coalesced.filter(r => r.body.updatedAfter === undefined && r.body.page === 1).length, 1)
})

test('passes: sharing-off and Show-in-timeline-off with waiting, approving, neither, and only-new-photo-deleted', async t => {
  // Subcase A: sharing off with waiting, approving, and neither
  for (const mode of ['sharing-off', 'timeline-off']) {
    for (const setup of ['waiting', 'approving', 'neither']) {
      const h = await createHarness(t, { deferOpen: true })
      let photo = null
      if (setup !== 'neither') {
        photo = h.fake.addPhoto({ createdAt: BASE_TIME })
      }
      const store = h.openStore({ background: false })
      store.checkNow()
      await store.whenIdle()
      if (setup === 'approving') {
        store.approve(photo.id, 1, 'owner-1')
      }

      if (mode === 'sharing-off') h.fake.setSharingEnabled(false)
      else h.fake.setShowInTimeline(false)

      store.checkNow()
      await store.whenIdle()

      assert.equal(store.overview('owner-1').immich, 'sharing-off', `${mode} with ${setup}`)
      if (setup === 'waiting') assert.equal(h.getRow(photo.id).state, 'waiting', 'must not mark gone when sharing/timeline off')
      if (setup === 'approving') assert.equal(h.getRow(photo.id).state, 'approving', 'must not touch approving when sharing/timeline off')
    }
  }

  // Subcase B: Show-in-timeline off when search-without-dates STILL returns an older photo (probe returns 'gone'),
  // yet a waiting or approving row opens by ID as 'ok' -> MUST STILL count as sharing-off and mark nothing gone!
  for (const setup of ['waiting', 'approving']) {
    const h = await createHarness(t, { deferOpen: true })
    const photo = h.fake.addPhoto({ createdAt: BASE_TIME })
    const store = h.openStore({ background: false })
    store.checkNow()
    await store.whenIdle()
    if (setup === 'approving') store.approve(photo.id, 1, 'owner-1')

    // Simulate: search with createdAfter returns empty, search without createdAfter returns 1 item (so probe='gone'),
    // while GET /api/assets/<photo.id> returns 200 ok!
    h.fake.addFault({
      endpoint: 'search',
      match: req => Boolean(req.body?.createdAfter),
      type: 'broken',
      mutateBody: body => ({ ...body, assets: { ...body.assets, items: [], count: 0, total: 0, nextPage: null } })
    })

    store.checkNow()
    await store.whenIdle()
    assert.equal(store.overview('owner-1').immich, 'sharing-off', `empty full pass with ok ${setup} row`)
    assert.equal(h.getRow(photo.id).state, setup)
  }

  // Subcase C: the only new photo was deleted while an older photo exists before start -> marks it gone, immich ok!
  const h = await createHarness(t, { deferOpen: true })
  h.fake.addPhoto({ createdAt: '2026-12-20T00:00:00.000Z' }) // older photo before start
  const onlyNew = h.fake.addPhoto({ createdAt: BASE_TIME })
  const store = h.openStore()
  await store.whenIdle()
  assert.equal(h.getRow(onlyNew.id).state, 'waiting')

  h.fake.deletePhoto(onlyNew.id)
  store.checkNow()
  await store.whenIdle()
  assert.equal(store.overview('owner-1').immich, 'ok')
  assert.equal(h.getRow(onlyNew.id).state, 'gone')
})

// ============================================================================
// 3. Decided by hand (immich-decided)
// ============================================================================

test('decided by hand: one/both lists, before/after pass, rerun, brought back, duplicate copy, capitals, repeats, bad IDs, files', async t => {
  const h = await createHarness(t, { deferOpen: true, noClient: true })
  const pAddedBefore = h.fake.addPhoto({ createdAt: BASE_TIME })
  const pAddedCopy = h.fake.addPhoto({ createdAt: BASE_TIME + 1000, originalBytes: pAddedBefore.originalBytes })
  const pSkippedBefore = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
  const pAfterPass = h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })
  const pGoneBefore = h.fake.addPhoto({ createdAt: BASE_TIME + 4000 })

  const store = h.openStore({ client: null, background: false })

  // Bad ID and conflict refuse the lot atomically without leaking the ID
  const secretBadId = 'not-a-uuid-secret-999'
  assert.throws(
    () => store.decided({ added: [pAddedBefore.id, secretBadId] }),
    err => err instanceof ControlError && err.status === 400 && !err.message.includes(secretBadId)
  )
  assert.equal(h.allRows().length, 0)

  assert.throws(
    () => store.decided({ added: [pAddedBefore.id.toUpperCase()], skipped: [pAddedBefore.id] }),
    err => err instanceof ControlError && err.status === 400 && !err.message.includes(pAddedBefore.id)
  )
  assert.equal(h.allRows().length, 0)

  // File reading via readDecidedLists: capitals + repeats + one list only
  const addedFile = join(h.dir, 'added.txt')
  const skippedFile = join(h.dir, 'skipped.txt')
  writeFileSync(addedFile, `${pAddedBefore.id.toUpperCase()}\n\n${pAddedBefore.id}\n`)
  writeFileSync(skippedFile, `${pSkippedBefore.id.toUpperCase()}\n`)

  assert.throws(() => readDecidedLists(['--added', 'relative/path.txt']), { status: 400 })
  const sym = join(h.dir, 'sym.txt')
  symlinkSync(addedFile, sym)
  assert.throws(() => readDecidedLists(['--added', sym]), { status: 400 })

  assert.deepEqual(store.decided(readDecidedLists(['--added', addedFile])), { added: 1, skipped: 0, already: 0 })
  assert.deepEqual(store.decided(readDecidedLists(['--skipped', skippedFile])), { added: 0, skipped: 1, already: 0 })

  // Before first pass: sha1/added/taken are null, skipped item not in listSkipped and cannot be brought back
  assert.equal(h.getRow(pAddedBefore.id).state, 'approved')
  assert.equal(h.getRow(pAddedBefore.id).photo, null)
  assert.equal(h.getRow(pAddedBefore.id).sha1, null)
  assert.equal(h.getRow(pAddedBefore.id).changed_by, null)
  assert.equal(store.listSkipped().items.length, 0)
  assert.throws(() => store.back(pSkippedBefore.id, 1, 'owner-1'), { status: 409, message: 'review-changed' })

  // Run first pass -> fills sha1/dates on decided rows AND hides duplicate copy pAddedCopy from waiting list!
  const client = h.makeClient()
  await store.setClient(client)
  store.checkNow()
  await store.whenIdle()

  assert.equal(h.getRow(pAddedBefore.id).sha1, pAddedBefore.sha1)
  assert.equal(h.getRow(pAddedBefore.id).state, 'approved')
  assert.equal(h.getRow(pSkippedBefore.id).sha1, pSkippedBefore.sha1)
  assert.equal(h.getRow(pSkippedBefore.id).state, 'skipped')

  // Waiting list excludes pAddedCopy (same SHA-1 as pAddedBefore)
  const waitingIds = store.overview('owner-1').next.map(x => x.id)
  assert.equal(waitingIds.includes(pAddedCopy.id), false)
  assert.equal(waitingIds.includes(pAfterPass.id), true)
  // Stale approve on duplicate copy fails with 409
  assert.throws(() => store.approve(pAddedCopy.id, 1, 'owner-1'), { status: 409, message: 'review-changed' })

  // Now skipped item appears on listSkipped and owner brings it back
  assert.deepEqual(store.listSkipped().items.map(x => x.id), [pSkippedBefore.id])
  const brought = store.back(pSkippedBefore.id, 1, 'owner-1')
  assert.equal(brought.state, 'waiting')

  // Mark pGoneBefore gone, then run decided AFTER first pass with all of them:
  // - pAfterPass (untouched waiting) -> settled to skipped
  // - pGoneBefore (untouched gone) -> settled to approved
  // - pAddedBefore (already approved) -> already
  // - pSkippedBefore (brought back by owner -> changed_by non-null) -> left waiting, counted as already!
  h.fake.deletePhoto(pGoneBefore.id)
  store.checkNow()
  await store.whenIdle()
  assert.equal(h.getRow(pGoneBefore.id).state, 'gone')

  const second = store.decided({
    added: [pAddedBefore.id, pGoneBefore.id],
    skipped: [pSkippedBefore.id, pAfterPass.id]
  })
  assert.deepEqual(second, { added: 1, skipped: 1, already: 2 })
  assert.equal(h.getRow(pSkippedBefore.id).state, 'waiting')
  assert.equal(h.getRow(pAfterPass.id).state, 'skipped')
  assert.equal(h.getRow(pGoneBefore.id).state, 'approved')

  // Rerun changes nothing
  assert.deepEqual(
    store.decided({ added: [pAddedBefore.id, pGoneBefore.id], skipped: [pSkippedBefore.id, pAfterPass.id] }),
    { added: 0, skipped: 0, already: 4 }
  )
})

// ============================================================================
// 4. Owner actions, Skipped pagination, two owners, duplicate SHA-1
// ============================================================================

test('owner actions: Skipped 60-item pages, duplicate SHA-1 stale pages, two owners, recent window', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const dupBytes = makeSyntheticJpeg('dup-shared-bytes')
  const dup1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000, originalBytes: dupBytes })
  const dup2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000, originalBytes: dupBytes })
  const solo = h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })

  const store = h.openStore({ background: false })
  store.checkNow()
  await store.whenIdle()

  // Waiting list shows only 1 copy of dupBytes (newest added = dup2) + solo = 2 items
  const ov1 = store.overview('owner-1')
  assert.equal(ov1.waiting, 2)
  assert.deepEqual(ov1.next.map(x => x.id), [solo.id, dup2.id])

  // Stale page trying to approve/skip dup1 fails with 409 review-changed (current still waiting)
  assert.throws(
    () => store.approve(dup1.id, 1, 'owner-2'),
    err => err instanceof ControlError && err.status === 409 && err.message === 'review-changed' && err.details.current.state === 'waiting'
  )
  assert.throws(
    () => store.skip(dup1.id, 1, 'owner-2'),
    err => err instanceof ControlError && err.status === 409 && err.message === 'review-changed'
  )

  // Owner 1 skips dup2; Owner 2 with stale version of dup2 gets 409 with current.state === 'skipped'
  const skipped = store.skip(dup2.id, 1, 'owner-1')
  assert.equal(skipped.state, 'skipped')
  assert.equal(skipped.version, 2)
  assert.throws(
    () => store.approve(dup2.id, 1, 'owner-2'),
    err => err instanceof ControlError && err.status === 409 && err.details.current.state === 'skipped' && err.details.current.version === 2
  )

  // If dup2's SHA-1 enters digests, it disappears from Skipped and Bring back refuses with 409
  assert.deepEqual(store.listSkipped().items.map(x => x.id), [dup2.id])
  h.insertExistingPhoto({ digests: [dup2.sha1] })
  assert.equal(store.listSkipped().items.length, 0)
  assert.throws(() => store.back(dup2.id, 2, 'owner-1'), { status: 409, message: 'review-changed' })

  // Recent is per-device and only covers the past 24 hours
  assert.equal(store.overview('owner-1').recent.length, 1)
  assert.equal(store.overview('owner-2').recent.length, 0)
  await h.clock.advance(86_400_000)
  assert.equal(store.overview('owner-1').recent.length, 0)

  // Skipped pagination: 65 items across 2 pages (60 + 5), with tied timestamps
  const tiedTs = h.clock.now()
  const skippedIds = []
  for (let i = 0; i < 65; i++) {
    const id = randomUUID()
    skippedIds.push(id)
    h.db.prepare(
      "INSERT INTO review_items VALUES (?, ?, ?, ?, 'skipped', 2, NULL, NULL, 'owner-1', ?)"
    ).run(id, sha1Digest(Buffer.from(`skip-${i}`)), BASE_TIME, BASE_TIME, tiedTs - Math.floor(i / 5))
  }
  const page1 = store.listSkipped()
  assert.equal(page1.items.length, 60)
  assert.match(page1.next, SKIPPED_CURSOR)
  const page2 = store.listSkipped(page1.next)
  assert.equal(page2.items.length, 5)
  assert.equal(page2.next, null)
  const combined = new Set([...page1.items, ...page2.items].map(x => x.id))
  assert.equal(combined.size, 65)
  assert.throws(() => store.listSkipped('bad-cursor'), { status: 404, message: 'not-found' })
})

// ============================================================================
// 5. Pictures (Section 5 & 10)
// ============================================================================

test('pictures: WebP thumb, JPEG preview, nothing on disk, trashed/archived, device removed, client leaving, not-ready, photo-refused, busy, combined 12s timeout', async t => {
  const h = await createHarness(t, { deferOpen: true })
  h.fake.addPhoto({ createdAt: '2026-12-20T00:00:00.000Z' }) // older photo so sharing probe stays 'gone' when newer items are trashed
  const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
  const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
  const p3 = h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })

  const store = h.openStore({ background: false })
  store.checkNow()
  await store.whenIdle()

  // 1) Normal JPEG preview & WebP thumbnail; nothing written to disk
  const prev = await store.picture(p1.id, 'preview', { actor: 'owner-1' })
  assert.equal(prev.type, 'image/jpeg')
  assert.deepEqual(prev.bytes, p1.previewBytes)
  const thumb = await store.picture(p1.id, 'thumb', { actor: 'owner-1' })
  assert.equal(thumb.type, 'image/webp')
  assert.deepEqual(thumb.bytes, p1.thumbnailBytes)
  assert.deepEqual(readdirSync(h.workDir), [])

  // 2) Device removed while Immich answers -> 403 access-denied, no bytes returned
  let releaseDeviceCheck
  const holdDevice = new Promise(r => { releaseDeviceCheck = r })
  h.fake.addFault({ endpoint: 'preview', once: true, type: 'slow', hold: holdDevice })
  const pendingPic = store.picture(p1.id, 'preview', { actor: 'owner-2' })
  h.owners.delete('owner-2')
  releaseDeviceCheck()
  await assert.rejects(pendingPic, { status: 403, message: 'access-denied' })

  // 3) Client leaving aborts in-flight picture without poisoning immichStatus
  let startedLeave
  const leftStarted = new Promise(r => { startedLeave = r })
  h.fake.addFault({ endpoint: 'preview', once: true, type: 'endless', beforeHeaders: true, onStart: startedLeave })
  const leaveAc = new AbortController()
  const leavePromise = store.picture(p1.id, 'preview', { signal: leaveAc.signal, actor: 'owner-1' })
  await leftStarted
  leaveAc.abort()
  await assert.rejects(leavePromise, { status: 503, message: 'picture-unavailable' })
  assert.equal(store.overview('owner-1').immich, 'ok')

  // 4) not-ready puts item last in queue for 5 minutes, then returns to normal order
  h.fake.updatePhoto(p3.id, { previewReady: false })
  assert.equal(store.overview('owner-1').next[0].id, p3.id)
  await assert.rejects(store.picture(p3.id, 'preview', { actor: 'owner-1' }), { status: 503, message: 'picture-unavailable' })
  assert.equal(store.overview('owner-1').next.at(-1).id, p3.id, 'demoted to end of queue')
  await h.clock.advance(5 * 60_000)
  assert.equal(store.overview('owner-1').next[0].id, p3.id, 'restored after 5 minutes')
  h.fake.updatePhoto(p3.id, { previewReady: true })

  // 5) photo-refused from picture call repeats live check once: if ok -> demoted as not-ready; if gone -> marks gone + 404
  h.fake.addFault({ endpoint: 'preview', once: true, type: 'broken', status: 400 })
  await assert.rejects(store.picture(p3.id, 'preview', { actor: 'owner-1' }), { status: 503, message: 'picture-unavailable' })
  assert.equal(store.overview('owner-1').next.at(-1).id, p3.id, 'photo-refused + ok recheck demotes like not-ready')
  await h.clock.advance(5 * 60_000)

  // 6) busy from picture call changes nothing (not demoted, immich stays ok)
  const busyClient = h.makeClient({ limits: { maxConcurrent: 1, maxQueue: 0 } })
  await store.setClient(busyClient)
  let releaseSlot
  const holdSlot = new Promise(r => { releaseSlot = r })
  let slotStarted
  const onSlotStart = new Promise(r => { slotStarted = r })
  h.fake.addFault({ endpoint: 'version', once: true, type: 'slow', hold: holdSlot, onStart: slotStarted })
  const keyHold = busyClient.checkKey()
  await onSlotStart
  await assert.rejects(store.picture(p3.id, 'preview', { actor: 'owner-1' }), { status: 503, message: 'picture-unavailable' })
  assert.equal(store.overview('owner-1').next[0].id, p3.id, 'busy does not demote')
  assert.equal(store.overview('owner-1').immich, 'ok', 'busy does not change immich status')
  releaseSlot()
  await keyHold
  await store.setClient(h.makeClient())

  // 7) Slow check (7s) + slow picture (7s) together exceed one 12s signal -> aborted by our 12s timer, NOT immich.mjs's own timeout!
  await store.setClient(h.makeClient({ limits: { checkTimeoutMs: 30_000, imageTimeoutMs: 30_000 } }))
  let checkStart, picStart, releaseCheck, releasePic
  const checkStarted = new Promise(r => { checkStart = r })
  const picStarted = new Promise(r => { picStart = r })
  const holdCheck = new Promise(r => { releaseCheck = r })
  const holdPic = new Promise(r => { releasePic = r })
  h.fake.addFault({ endpoint: 'asset', once: true, type: 'slow', hold: holdCheck, onStart: checkStart })
  h.fake.addFault({ endpoint: 'preview', once: true, type: 'slow', hold: holdPic, onStart: picStart })
  let slowSettled = false
  const slowBoth = store.picture(p2.id, 'preview', { actor: 'owner-1' }).then(
    val => { slowSettled = true; return val },
    err => { slowSettled = true; return err }
  )
  await checkStarted
  await h.clock.advance(7_000)
  releaseCheck()
  await picStarted
  await h.clock.advance(4_999) // 11.999s -> must NOT have timed out yet
  assert.equal(slowSettled, false, 'must not time out before 12s')
  await h.clock.advance(1) // 7s + 5s = 12s -> combined 12s timer must abort now!
  releasePic() // Release immediately so removing our 12s timer would resolve with the image instead of hanging
  const slowErr = await slowBoth
  assert.ok(slowErr instanceof ControlError, '12s combined timer must reject with ControlError, not resolve with image')
  assert.equal(slowErr.status, 503)
  assert.equal(slowErr.message, 'picture-unavailable')
  assert.equal(store.overview('owner-1').immich, 'unreachable')
  await store.setClient(h.makeClient())

  // 7b) wrong-type and too-big from picture call also demote for 5 minutes; photo-refused + gone marks item gone (404)
  h.fake.addFault({ endpoint: 'preview', once: true, type: 'wrong-type' })
  await assert.rejects(store.picture(p3.id, 'preview', { actor: 'owner-1' }), { status: 503, message: 'picture-unavailable' })
  assert.equal(store.overview('owner-1').next.at(-1).id, p3.id, 'wrong-type demotes')
  await h.clock.advance(5 * 60_000)

  h.fake.addFault({ endpoint: 'preview', once: true, type: 'oversized', mode: 'declared', bytes: 20 * 1024 * 1024 })
  await assert.rejects(store.picture(p3.id, 'preview', { actor: 'owner-1' }), { status: 503, message: 'picture-unavailable' })
  assert.equal(store.overview('owner-1').next.at(-1).id, p3.id, 'too-big demotes')
  await h.clock.advance(5 * 60_000)

  h.fake.addFault({
    endpoint: 'preview',
    once: true,
    type: 'slow',
    delayMs: 0,
    onStart: () => h.fake.updatePhoto(p3.id, { isTrashed: true })
  })
  await assert.rejects(store.picture(p3.id, 'preview', { actor: 'owner-1' }), { status: 404, message: 'not-found' })
  assert.equal(h.getRow(p3.id).state, 'gone', 'photo-refused + trashed recheck marks waiting item gone')

  // 8) Archived or trashed after listing: waiting becomes gone (404); skipped stays skipped (404)
  h.fake.updatePhoto(p2.id, { isTrashed: true })
  await assert.rejects(store.picture(p2.id, 'preview', { actor: 'owner-1' }), { status: 404, message: 'not-found' })
  assert.equal(h.getRow(p2.id).state, 'gone')

  store.skip(p1.id, 1, 'owner-1')
  h.fake.updatePhoto(p1.id, { visibility: 'archive' })
  await assert.rejects(store.picture(p1.id, 'thumb', { actor: 'owner-1' }), { status: 404, message: 'not-found' })
  assert.equal(h.getRow(p1.id).state, 'skipped', 'skipped survives photo leaving Immich')
})

// ============================================================================
// 6. Worker outcome table — EVERY row tested with a 2nd photo behind it
// ============================================================================

test('decideWorkerOutcome covers every row of the section 6 table', () => {
  assert.deepEqual(decideWorkerOutcome(1, 'changed'), { row: 'keep', worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(1, 'not-allowed'), { row: 'waiting', reason: null, worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(5, 'not-allowed'), { row: 'waiting', reason: null, worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(1, 'not-eligible'), { row: 'gone', reason: null, worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(4, 'gone'), { row: 'gone', reason: null, worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(1, 'sharing-off'), { row: 'keep', worker: 'pause', immich: 'sharing-off' })
  assert.deepEqual(decideWorkerOutcome(2, 'key-refused'), { row: 'keep', worker: 'pause', immich: 'key-refused' })
  assert.deepEqual(decideWorkerOutcome(1, 'unreachable'), { row: 'keep', worker: 'check-key' })
  assert.deepEqual(decideWorkerOutcome('check-key', 'key-permissions'), { row: 'keep', worker: 'pause', immich: 'key-refused' })
  assert.deepEqual(decideWorkerOutcome('check-key', 'unreachable'), { row: 'keep', worker: 'pause', immich: 'unreachable' })
  assert.deepEqual(decideWorkerOutcome('check-key', 'busy'), { row: 'keep', worker: 'repeat-1s' })
  assert.deepEqual(decideWorkerOutcome('check-key', 'unexpected'), { row: 'keep', worker: 'pause', immich: 'unexpected' })
  assert.deepEqual(decideWorkerOutcome('check-key', 'ok'), { row: 'keep', worker: 'later', reason: 'could-not-prepare' })
  assert.deepEqual(decideWorkerOutcome(2, 'busy'), { row: 'keep', worker: 'repeat-1s' })
  assert.deepEqual(decideWorkerOutcome(2, 'low-space'), { row: 'keep', worker: 'pause', paused: 'low-space' })
  assert.equal(decideWorkerOutcome(2, 'photo-refused').worker, 'live-check')
  assert.equal(decideWorkerOutcome(2, 'original-missing').worker, 'live-check')
  assert.deepEqual(decideWorkerOutcome(2, 'too-big'), { row: 'waiting', reason: 'too-big', worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(2, 'edit-not-ready'), { row: 'keep', worker: 'later', reason: 'edit-not-ready' })
  assert.deepEqual(decideWorkerOutcome(2, 'damaged'), { row: 'keep', worker: 'later', reason: 'damaged' })
  assert.deepEqual(decideWorkerOutcome(3, 'no-converter'), { row: 'keep', worker: 'pause', paused: 'no-converter' })
  assert.deepEqual(decideWorkerOutcome(3, 'unsupported'), { row: 'waiting', reason: 'unsupported', worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(3, 'too_many_pixels'), { row: 'waiting', reason: 'too-big', worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(3, 'file_too_big'), { row: 'waiting', reason: 'too-big', worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(3, 'result_too_big'), { row: 'waiting', reason: 'too-big', worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(4, 'edited-changed'), { row: 'keep', worker: 'later', reason: 'edit-not-ready' })
  assert.deepEqual(decideWorkerOutcome(5, 'photo-checking'), { row: 'keep', worker: 'retry-step-4' })
  assert.deepEqual(decideWorkerOutcome(5, 'deleted'), { row: 'approved', reason: null, worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(5, 'added'), { row: 'approved', reason: null, worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(5, 'already-known'), { row: 'approved', reason: 'already-had', worker: 'next' })
  assert.deepEqual(decideWorkerOutcome(5, 'publish-failed'), { row: 'keep', worker: 'next-after-reconcile' })
  assert.deepEqual(decideWorkerOutcome(2, 'closed'), { row: 'keep', worker: 'restart-when-client' })
  assert.deepEqual(decideWorkerOutcome(3, 'cannot_write'), { row: 'keep', worker: 'later', reason: 'could-not-prepare' })
})

test('worker rows: immediate-next and later failures never hold up a second photo behind them', async t => {
  // Helper: queues badPhoto then goodPhoto, verifies badPhoto's outcome AND that goodPhoto still gets approved!
  async function runPair(name, setupBad, verifyBad) {
    await t.test(name, async st => {
      const h = await createHarness(st, { deferOpen: true })
      const bad = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
      const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
      const store = h.openStore({ background: true })
      await store.whenIdle()

      await setupBad(h, store, bad, good)

      store.approve(bad.id, 1, 'owner-1')
      await h.clock.advance(10)
      store.approve(good.id, 1, 'owner-1')
      await store.whenIdle()

      assert.equal(h.getRow(good.id).state, 'approved', `${name}: second photo must still get through`)
      assert.ok(h.getRow(good.id).photo, `${name}: second photo must have a photo ID`)
      await verifyBad(h, store, bad, good)
      assert.deepEqual(readdirSync(h.workDir), [], `${name}: workDir must be empty after worker`)
    })
  }

  // Clean step 1 not-allowed with two distinct actors
  await t.test('step 1 not-allowed with second photo by active owner', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const bad = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const store = h.openStore({ background: false })
    store.checkNow()
    await store.whenIdle()
    store.approve(bad.id, 1, 'owner-2')
    await h.clock.advance(10)
    store.approve(good.id, 1, 'owner-1')
    h.owners.delete('owner-2')

    const store2 = h.openStore({ client: h.makeClient(), background: true })
    await store2.whenIdle()
    assert.equal(h.getRow(bad.id).state, 'waiting')
    assert.equal(h.getRow(bad.id).reason, null)
    assert.equal(h.getRow(good.id).state, 'approved')
  })

  await t.test('step 5 not-allowed (approver removed after step 1)', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const bad = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const store = h.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-5' && info.id === bad.id) h.owners.delete('owner-2')
      }
    })
    await store.whenIdle()
    store.approve(bad.id, 1, 'owner-2')
    await h.clock.advance(10)
    store.approve(good.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(h.getRow(bad.id).state, 'waiting')
    assert.equal(h.getRow(good.id).state, 'approved')
    assert.equal(h.allPhotos().length, 1)
  })

  await runPair('step 1 gone/not-eligible', async (h, _s, bad) => {
    h.fake.updatePhoto(bad.id, { isTrashed: true })
  }, async (h, _s, bad) => {
    assert.equal(h.getRow(bad.id).state, 'gone')
  })

  await t.test('step 4 gone (trashed during convert)', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const bad = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const store = h.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-4' && info.id === bad.id) h.fake.updatePhoto(bad.id, { isTrashed: true })
      }
    })
    await store.whenIdle()
    store.approve(bad.id, 1, 'owner-1')
    await h.clock.advance(10)
    store.approve(good.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(h.getRow(bad.id).state, 'gone')
    assert.equal(h.getRow(good.id).state, 'approved')
    assert.equal(h.allPhotos().length, 1)
  })

  await runPair('step 1 unreachable on single photo (checkKey ok -> Later could-not-prepare + 5th failure -> waiting)', async (h, _s, bad) => {
    h.fake.addFault({
      endpoint: 'asset',
      match: req => req.path.endsWith(bad.id),
      type: 'broken',
      status: 500
    })
  }, async (h, store, bad) => {
    assert.equal(h.getRow(bad.id).state, 'approving')
    assert.equal(store.overview('owner-1').immich, 'ok')
    // Advance through 1m, 2m, 4m, 8m retries -> 5th failure makes it waiting with reason could-not-prepare!
    for (const mins of [1, 2, 4]) {
      await h.clock.advance(mins * 60_000)
      await store.whenIdle()
      assert.equal(h.getRow(bad.id).state, 'approving', `still approving after +${mins}m`)
    }
    await h.clock.advance(8 * 60_000)
    await store.whenIdle()
    assert.equal(h.getRow(bad.id).state, 'waiting')
    assert.equal(h.getRow(bad.id).reason, 'could-not-prepare')
  })

  await runPair('step 2 photo-refused -> live check ok -> Later could-not-prepare', async (h, _s, bad) => {
    h.fake.addFault({
      endpoint: 'original',
      match: req => req.path.includes(bad.id),
      type: 'broken',
      status: 400
    })
  }, async (h, _s, bad) => {
    assert.equal(h.getRow(bad.id).state, 'approving')
  })

  await t.test('step 2 photo-refused -> live check gone -> row becomes gone while second photo gets through', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const bad = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const store = h.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-2' && info.id === bad.id) {
          h.fake.addFault({ endpoint: 'original', match: req => req.path.includes(bad.id), once: true, type: 'broken', status: 400 })
          h.fake.updatePhoto(bad.id, { isTrashed: true })
        }
      }
    })
    await store.whenIdle()
    store.approve(bad.id, 1, 'owner-1')
    await h.clock.advance(10)
    store.approve(good.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(h.getRow(bad.id).state, 'gone')
    assert.equal(h.getRow(good.id).state, 'approved')
  })

  await t.test('step 2 original-missing runs live check first (ok -> waiting original-missing; trashed -> gone)', async st => {
    // Case A: original missing on disk, asset still live -> waiting, original-missing
    const h1 = await createHarness(st, { deferOpen: true })
    const bad1 = h1.fake.addPhoto({ createdAt: BASE_TIME + 1000, originalMissing: true })
    const good1 = h1.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const s1 = h1.openStore({ background: true })
    await s1.whenIdle()
    s1.approve(bad1.id, 1, 'owner-1')
    await h1.clock.advance(10)
    s1.approve(good1.id, 1, 'owner-1')
    await s1.whenIdle()
    assert.equal(h1.getRow(bad1.id).state, 'waiting')
    assert.equal(h1.getRow(bad1.id).reason, 'original-missing')
    assert.equal(h1.getRow(good1.id).state, 'approved')

    // Case B: trashed between step 1 and step 2 -> original returns 404 (original-missing) -> live check sees gone -> row becomes gone!
    const h2 = await createHarness(st, { deferOpen: true })
    const bad2 = h2.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const good2 = h2.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const s2 = h2.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-2' && info.id === bad2.id) h2.fake.updatePhoto(bad2.id, { isTrashed: true })
      }
    })
    await s2.whenIdle()
    s2.approve(bad2.id, 1, 'owner-1')
    await h2.clock.advance(10)
    s2.approve(good2.id, 1, 'owner-1')
    await s2.whenIdle()
    assert.equal(h2.getRow(bad2.id).state, 'gone')
    assert.equal(h2.getRow(good2.id).state, 'approved')
  })

  await runPair('step 2 too-big -> waiting too-big', async (h, _s, bad) => {
    h.fake.addFault({
      endpoint: 'original',
      match: req => req.path.includes(bad.id),
      type: 'oversized',
      mode: 'declared',
      bytes: 50 * 1024 * 1024
    })
  }, async (h, _s, bad) => {
    assert.equal(h.getRow(bad.id).state, 'waiting')
    assert.equal(h.getRow(bad.id).reason, 'too-big')
  })

  await runPair('step 2 edit-not-ready -> Later edit-not-ready, then succeeds when editReady becomes true', async (h, _s, bad) => {
    h.fake.updatePhoto(bad.id, { isEdited: true, editReady: false })
  }, async (h, store, bad) => {
    assert.equal(h.getRow(bad.id).state, 'approving')
    assert.equal(h.allPhotos().length, 1, 'uncropped original must NEVER reach addPhoto')
    // Make edit ready and advance 1 minute -> now downloads editedBytes and approves!
    h.fake.updatePhoto(bad.id, { editReady: true })
    await h.clock.advance(60_000)
    await store.whenIdle()
    assert.equal(h.getRow(bad.id).state, 'approved')
    const call = h.addedCalls.find(c => c.digests.includes(bad.editedSha1))
    assert.ok(call, 'approved photo must use editedBytes digests')
    assert.ok(call.digests.includes(bad.sha1), 'original checksum must also be recorded in digests')
  })

  await runPair('step 2 damaged -> Later damaged, 5th failure -> waiting damaged', async (h, _s, bad) => {
    h.fake.addFault({
      endpoint: 'original',
      match: req => req.path.includes(bad.id),
      type: 'broken',
      corruptOriginal: true
    })
  }, async (h, store, bad) => {
    assert.equal(h.getRow(bad.id).state, 'approving')
    for (const mins of [1, 2, 4, 8]) {
      await h.clock.advance(mins * 60_000)
      await store.whenIdle()
    }
    assert.equal(h.getRow(bad.id).state, 'waiting')
    assert.equal(h.getRow(bad.id).reason, 'damaged')
  })

  for (const [convReason, expectedReason] of [
    ['unsupported', 'unsupported'],
    ['damaged', 'damaged'],
    ['too_many_pixels', 'too-big'],
    ['file_too_big', 'too-big'],
    ['result_too_big', 'too-big']
  ]) {
    await runPair(`step 3 converter ${convReason} -> waiting ${expectedReason}`, async (h, _s, bad) => {
      h.setConvert(async inputPath => {
        const raw = readFileSync(inputPath)
        if (raw.equals(bad.originalBytes)) return { ok: false, reason: convReason }
        return { ok: true, photo: makeCleanJpeg(raw), thumbnail: makeCleanJpeg(Buffer.concat([Buffer.from('t'), raw])) }
      })
    }, async (h, _s, bad) => {
      assert.equal(h.getRow(bad.id).state, 'waiting')
      assert.equal(h.getRow(bad.id).reason, expectedReason)
    })
  }

  await runPair('step 3 anything else (converter timeout) -> Later could-not-prepare', async (h, _s, bad) => {
    h.setConvert(async inputPath => {
      const raw = readFileSync(inputPath)
      if (raw.equals(bad.originalBytes)) return { ok: false, reason: 'timeout' }
      return { ok: true, photo: makeCleanJpeg(raw), thumbnail: makeCleanJpeg(Buffer.concat([Buffer.from('t'), raw])) }
    })
  }, async (h, _s, bad) => {
    assert.equal(h.getRow(bad.id).state, 'approving')
  })

  await t.test('step 4 edited differs from step 1 -> Later edit-not-ready, never adds uncropped', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const bad = h.fake.addPhoto({ createdAt: BASE_TIME + 1000, isEdited: false })
    const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    let flipped = false
    const store = h.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-4' && info.id === bad.id && !flipped) {
          flipped = true
          h.fake.updatePhoto(bad.id, { isEdited: true, editReady: false })
        }
      }
    })
    await store.whenIdle()
    store.approve(bad.id, 1, 'owner-1')
    await h.clock.advance(10)
    store.approve(good.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(h.getRow(bad.id).state, 'approving')
    assert.equal(h.getRow(good.id).state, 'approved')
    assert.equal(h.allPhotos().length, 1, 'uncropped version must NOT be added')
  })

  await t.test('step 5 publish-failed (committed) awaits reconcile and moves to second photo', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const first = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const second = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    let reconcileDone = false
    const store = h.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-5' && info.id === first.id) {
          h.setFailPublishOnce()
          setTimeout(() => { reconcileDone = true; h.finishReconcile() }, 15)
        }
      }
    })
    await store.whenIdle()
    store.approve(first.id, 1, 'owner-1')
    await h.clock.advance(10)
    store.approve(second.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(reconcileDone, true)
    assert.equal(h.getRow(first.id).state, 'approved')
    assert.equal(h.getRow(second.id).state, 'approved')
  })

  await t.test('step 5 rollback -> Later could-not-prepare while second photo gets through', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const bad = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    let failedOnce = false
    const store = h.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-5' && info.id === bad.id && !failedOnce) {
          failedOnce = true
          h.setFailTxOnce(new ControlError(503, 'photo-change-failed'))
        }
      }
    })
    await store.whenIdle()
    store.approve(bad.id, 1, 'owner-1')
    await h.clock.advance(10)
    store.approve(good.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(h.getRow(bad.id).state, 'approving')
    assert.equal(h.getRow(good.id).state, 'approved')
  })
})

test('worker pauses: sharing-off, key-refused, unreachable, unexpected, low-space, no-converter, busy 1s repeat (incl. checkKey busy)', async t => {
  // 1) Pause rows: sharing-off, key-refused, unreachable, unexpected, low-space, no-converter
  const pauseCases = [
    {
      name: 'sharing-off',
      breakIt: h => h.fake.setSharingEnabled(false),
      fixIt: h => h.fake.setSharingEnabled(true),
      checkStatus: ov => assert.equal(ov.immich, 'sharing-off')
    },
    {
      name: 'key-refused (via asset 401)',
      breakIt: h => h.fake.revokeKey(h.fake.defaultKey),
      fixIt: h => h.fake.addKey(h.fake.defaultKey, ['asset.read', 'asset.view', 'asset.download']),
      checkStatus: ov => assert.equal(ov.immich, 'key-refused')
    },
    {
      name: 'key-permissions (via unreachable -> checkKey key-permissions)',
      breakIt: h => {
        h.fake.addFault({ endpoint: 'asset', type: 'broken', status: 500 })
        h.fake.setKeyPermissions(h.fake.defaultKey, ['all'])
      },
      fixIt: h => {
        h.fake.clearFaults()
        h.fake.setKeyPermissions(h.fake.defaultKey, ['asset.read', 'asset.view', 'asset.download'])
      },
      checkStatus: ov => assert.equal(ov.immich, 'key-refused')
    },
    {
      name: 'unreachable (asset 500 -> checkKey 500)',
      breakIt: h => h.fake.addFault({ endpoint: 'any', type: 'broken', status: 500 }),
      fixIt: h => h.fake.clearFaults(),
      checkStatus: ov => assert.equal(ov.immich, 'unreachable')
    },
    {
      name: 'unexpected (asset redirect -> checkKey redirect)',
      breakIt: h => h.fake.addFault({ endpoint: 'any', type: 'redirect' }),
      fixIt: h => h.fake.clearFaults(),
      checkStatus: ov => assert.equal(ov.immich, 'unexpected')
    },
    {
      name: 'low-space',
      breakIt: h => h.setFreeSpace(false),
      fixIt: h => h.setFreeSpace(true),
      checkStatus: ov => assert.equal(ov.paused, 'low-space')
    },
    {
      name: 'no-converter',
      breakIt: () => {},
      fixIt: () => {},
      noConverter: true,
      checkStatus: ov => assert.equal(ov.paused, 'no-converter')
    }
  ]

  for (const tc of pauseCases) {
    await t.test(`pause: ${tc.name}`, async st => {
      const h = await createHarness(st, {
        deferOpen: true,
        ...(tc.noConverter ? { convert: null } : {})
      })
      const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
      const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
      const store = h.openStore({ background: true })
      await store.whenIdle()

      tc.breakIt(h)
      store.approve(p1.id, 1, 'owner-1')
      await h.clock.advance(10)
      store.approve(p2.id, 1, 'owner-1')
      await store.whenIdle()

      assert.equal(h.getRow(p1.id).state, 'approving')
      assert.equal(h.getRow(p2.id).state, 'approving')
      tc.checkStatus(store.overview('owner-1'))

      if (tc.noConverter) {
        // Undo both -> paused clears when nothing is approving
        store.back(p1.id, 2, 'owner-1')
        store.back(p2.id, 2, 'owner-1')
        assert.equal(store.overview('owner-1').paused, null)
        return
      }

      // Pause must not count against retries even across 6 pause cycles (3 minutes), then succeeds on fix!
      for (let i = 0; i < 6; i++) {
        await h.clock.advance(30_000)
        await store.whenIdle()
        assert.equal(h.getRow(p1.id).state, 'approving')
      }
      tc.fixIt(h)
      await h.clock.advance(30_000)
      await store.whenIdle()
      assert.equal(h.getRow(p1.id).state, 'approved')
      assert.equal(h.getRow(p2.id).state, 'approved')
      assert.equal(store.overview('owner-1').immich, 'ok')
      assert.equal(store.overview('owner-1').paused, null)
    })
  }

  // 2) busy on checkPhoto AND busy on checkKey both repeat after 1 s
  await t.test('busy on checkPhoto and busy on checkKey both repeat after 1 s', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const realClient = h.makeClient()
    let checkPhotoBusyOnce = true
    let checkKeyBusyOnce = true
    let failP1Once = true
    const wrappedClient = {
      ...realClient,
      async checkPhoto(id, opts) {
        if (id === p1.id && checkPhotoBusyOnce) {
          checkPhotoBusyOnce = false
          throw new ImmichError('busy')
        }
        if (id === p1.id && failP1Once) {
          failP1Once = false
          throw new ImmichError('unreachable')
        }
        return realClient.checkPhoto(id, opts)
      },
      async checkKey(opts) {
        if (checkKeyBusyOnce) {
          checkKeyBusyOnce = false
          throw new ImmichError('busy')
        }
        return realClient.checkKey(opts)
      }
    }
    const store = h.openStore({ client: wrappedClient, background: true })
    await store.whenIdle()

    store.approve(p1.id, 1, 'owner-1')
    await h.clock.advance(10)
    store.approve(p2.id, 1, 'owner-1')
    // Advance 1s for checkPhoto busy, then 1s for checkKey busy -> checkKey ok -> p1 deferred Later, p2 approved!
    await h.clock.advance(1_000)
    await h.clock.advance(1_000)
    await store.whenIdle()
    assert.equal(checkPhotoBusyOnce, false)
    assert.equal(checkKeyBusyOnce, false)
    assert.equal(h.getRow(p2.id).state, 'approved')
    assert.equal(h.getRow(p1.id).state, 'approving')
    // After 1 min retry, p1 succeeds too
    await h.clock.advance(60_000)
    await store.whenIdle()
    assert.equal(h.getRow(p1.id).state, 'approved')
  })
})

// ============================================================================
// 7. Kill & Undo at each step, long reconcile between step 4 & 5, digests, GPS, key swap, delete
// ============================================================================

test('worker: kill and Undo at every step (1..5), long reconcile between 4 & 5 with photo trashed', async t => {
  for (const step of ['worker-step-1', 'worker-step-2', 'worker-step-3', 'worker-step-4', 'worker-step-5']) {
    await t.test(`kill at ${step} resumes cleanly on restart without losing approval or duplicating`, async st => {
      const h = await createHarness(st, { deferOpen: true })
      const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
      let killed = false
      let s1
      s1 = h.openStore({
        background: true,
        checkpoint: async (name, info) => {
          if (name === step && info.id === p1.id && !killed) {
            killed = true
            void s1.close()
          }
        }
      })
      await s1.whenIdle()
      s1.approve(p1.id, 1, 'owner-1')
      await s1.whenIdle()
      await s1.close()
      assert.equal(h.getRow(p1.id).state, 'approving')
      assert.equal(h.allPhotos().length, 0)
      assert.deepEqual(readdirSync(h.workDir), [])

      // Restart on same DB -> completes cleanly
      const s2 = h.openStore({ client: h.makeClient(), background: true })
      await s2.whenIdle()
      assert.equal(h.getRow(p1.id).state, 'approved')
      assert.equal(h.allPhotos().length, 1)
    })

    await t.test(`Undo at ${step} prevents addPhoto and lets second photo through`, async st => {
      const h = await createHarness(st, { deferOpen: true })
      const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
      const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
      let undone = false
      let s1
      s1 = h.openStore({
        background: true,
        checkpoint: async (name, info) => {
          if (name === step && info.id === p1.id && !undone) {
            undone = true
            s1.back(p1.id, info.version, 'owner-1')
          }
        }
      })
      await s1.whenIdle()
      s1.approve(p1.id, 1, 'owner-1')
      await h.clock.advance(10)
      s1.approve(p2.id, 1, 'owner-1')
      await s1.whenIdle()

      assert.equal(h.getRow(p1.id).state, 'waiting')
      assert.equal(h.getRow(p1.id).reason, null)
      assert.equal(h.getRow(p2.id).state, 'approved')
      assert.equal(h.allPhotos().length, 1)
      assert.deepEqual(readdirSync(h.workDir), [])
    })
  }

  // Long reconcile between step 4 and step 5 with photo trashed meanwhile -> step 5 gets photo-checking ->
  // returns to step 4 -> fresh live check sees gone -> photo NEVER reaches addPhoto!
  await t.test('long reconcile between step 4 and 5 with photo trashed meanwhile', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const trashed = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    let triggered = false
    const store = h.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-5' && info.id === trashed.id && !triggered) {
          triggered = true
          h.startReconcile()
          h.fake.updatePhoto(trashed.id, { isTrashed: true })
          setTimeout(() => h.finishReconcile(), 15)
        }
      }
    })
    await store.whenIdle()
    store.approve(trashed.id, 1, 'owner-1')
    await h.clock.advance(10)
    store.approve(good.id, 1, 'owner-1')
    await store.whenIdle()

    assert.equal(h.getRow(trashed.id).state, 'gone')
    assert.equal(h.getRow(good.id).state, 'approved')
    assert.equal(h.allPhotos().length, 1)
  })

  await t.test('Undo inside step 5 transaction boundary is caught by in-transaction version guard', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    let armed = false
    let s1
    s1 = h.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-5' && info.id === p1.id && !armed) {
          armed = true
          h.setBeforeTxOnce(() => s1.back(p1.id, info.version, 'owner-1'))
        }
      }
    })
    await s1.whenIdle()
    s1.approve(p1.id, 1, 'owner-1')
    await h.clock.advance(10)
    s1.approve(p2.id, 1, 'owner-1')
    await s1.whenIdle()

    assert.equal(h.getRow(p1.id).state, 'waiting')
    assert.equal(h.getRow(p2.id).state, 'approved')
    assert.equal(h.allPhotos().length, 1)
  })
})

test('an approved photo keeps the camera\'s date, and without one Immich\'s own date only as a month', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const camera = h.fake.addPhoto({ createdAt: BASE_TIME + 1000, localDateTime: '2015-02-03T18:30:00.000Z' })
  const saved = h.fake.addPhoto({ createdAt: BASE_TIME + 2000, localDateTime: '2016-04-05T18:30:00.000Z' })
  // Midnight has passed where it was taken, though not yet in UTC. The month on that clock counts.
  const offset = h.fake.addPhoto({ createdAt: BASE_TIME + 3000, localDateTime: '2026-04-01T02:00:00.000+10:00' })
  const store = h.openStore({
    convert: async inputPath => {
      const raw = readFileSync(inputPath)
      return {
        ok: true, photo: makeCleanJpeg(raw), thumbnail: makeCleanJpeg(Buffer.concat([Buffer.from('t'), raw])),
        taken: raw.equals(camera.originalBytes) ? '2014-01-02T08:09' : null
      }
    }
  })
  await store.whenIdle()
  store.approve(camera.id, 1, 'owner-1')
  await store.whenIdle()
  for (const { id } of [saved, offset]) {
    store.approve(id, 1, 'owner-1')
    await store.whenIdle()
  }
  const date = item => h.db.prepare('SELECT taken, how FROM photo_dates WHERE photo = ?').get(h.getRow(item.id).photo)
  assert.deepEqual({ ...date(camera) }, { taken: '2014-01-02T08:09', how: 'camera' })
  assert.deepEqual({ ...date(saved) }, { taken: '2016-04', how: 'saved' })
  assert.deepEqual({ ...date(offset) }, { taken: '2026-04', how: 'saved' })
})

test('worker: digests order, bare sha256 hex, duplicate upload matched by every digest and every photo state, GPS absent, key swap, delete', async t => {
  // 1) Digests order & bare hex + GPS absent from result + unstripped GPS rejected by store
  await t.test('digests format and GPS stripped / unstripped rejected', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const gpsJpeg = makeJpegWithGps('location-secret')
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000, originalBytes: gpsJpeg })
    const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000, originalBytes: makeJpegWithGps('other') })

    // First prove a buggy converter returning GPS APP1 is rejected before addPhoto
    const store = h.openStore({
      background: true,
      convert: async inputPath => {
        const raw = readFileSync(inputPath)
        if (raw.equals(p2.originalBytes)) {
          return { ok: true, photo: raw, thumbnail: raw } // still has GPS APP1!
        }
        return { ok: true, photo: makeCleanJpeg(raw), thumbnail: makeCleanJpeg(Buffer.concat([Buffer.from('t'), raw])) }
      }
    })
    await store.whenIdle()
    store.approve(p1.id, 1, 'owner-1')
    await h.clock.advance(10)
    store.approve(p2.id, 1, 'owner-1')
    await store.whenIdle()

    assert.equal(h.getRow(p1.id).state, 'approved')
    assert.equal(h.getRow(p2.id).state, 'approving', 'dirty GPS output must be rejected')
    assert.equal(h.addedCalls.length, 1)
    const call = h.addedCalls[0]
    assert.ok(isCleanConverterJpeg(call.photo))
    assert.ok(isCleanConverterJpeg(call.thumbnail))
    assert.equal(call.photo.includes(Buffer.from('GPS')), false)

    // Verify exact digest order & bare sha256 hex
    const expectedDownloadSha256 = sha256Digest(gpsJpeg).replace(/^sha256:/, '')
    const expectedPreparedSha256 = createHash('sha256').update(call.photo).digest('hex')
    assert.deepEqual(call.digests, [expectedDownloadSha256, expectedPreparedSha256, p1.sha1, p1.sha1])
    assert.match(call.digests[0], /^[0-9a-f]{64}$/)
    assert.match(call.digests[1], /^[0-9a-f]{64}$/)
    assert.match(call.digests[2], /^sha1:[0-9a-f]{40}$/)
    assert.match(call.digests[3], /^sha1:[0-9a-f]{40}$/)
  })

  // 2) Upload landing first matched by each of the 4 digests AND in every photo state (shown, hidden, waiting, skipped)
  for (const [idx, state] of ['shown', 'hidden', 'waiting', 'skipped'].entries()) {
    await t.test(`already-had match by digest #${idx} against existing photo in state ${state}`, async st => {
      const h = await createHarness(st, { deferOpen: true })
      const p = h.fake.addPhoto({ createdAt: BASE_TIME + 1000, isEdited: true, editReady: true })
      const prepared = makeCleanJpeg(p.editedBytes)
      const fourDigests = [
        p.editedSha256.replace(/^sha256:/, ''),
        createHash('sha256').update(prepared).digest('hex'),
        p.editedSha1,
        p.sha1
      ]
      const existingPhotoId = h.insertExistingPhoto({ state, digests: [fourDigests[idx]] })

      // For idx === 3 (checksum = p.sha1), p would already be hidden from waiting list, so insert it AFTER approve!
      let store
      if (idx === 3) {
        h.db.prepare('DELETE FROM digests WHERE hash = ?').run(fourDigests[3])
        store = h.openStore({
          background: true,
          checkpoint: async name => {
            if (name === 'worker-step-3') {
              h.db.prepare('INSERT INTO digests (hash, photo, deleted) VALUES (?, ?, 0)').run(fourDigests[3], existingPhotoId)
            }
          }
        })
      } else {
        store = h.openStore({ background: true })
      }
      await store.whenIdle()
      store.approve(p.id, 1, 'owner-1')
      await store.whenIdle()

      const row = h.getRow(p.id)
      assert.equal(row.state, 'approved')
      assert.equal(row.reason, 'already-had')
      assert.equal(row.photo, existingPhotoId)
      // Existing photo's state must be untouched!
      const photoRow = h.db.prepare('SELECT state FROM photos WHERE id = ?').get(existingPhotoId)
      assert.equal(photoRow.state, state)
      assert.equal(h.allPhotos().length, 1)
    })
  }

  // 3) Key removed and replaced midway: row stays approving, resumes on new key; deleting approved photo sets photo=null and never re-offers
  await t.test('key removed and replaced midway + deleting approved photo', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const p1Copy = h.fake.addPhoto({ createdAt: BASE_TIME + 1000, originalBytes: p1.originalBytes })
    let swapped = false
    let store
    store = h.openStore({
      background: true,
      checkpoint: async name => {
        if (name === 'worker-step-2' && !swapped) {
          swapped = true
          await store.setClient(null)
        }
      }
    })
    await store.whenIdle()
    store.approve(p1.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(store.overview('owner-1').immich, 'not-set-up')
    assert.equal(h.getRow(p1.id).state, 'approving')

    // Replace with a brand new key
    const key2 = 'synthetic-immich-api-key-0002'
    h.fake.addKey(key2, ['asset.read', 'asset.view', 'asset.download'])
    await store.setClient(h.makeClient({ key: key2 }))
    await store.whenIdle()
    assert.equal(h.getRow(p1.id).state, 'approved')
    const approvedPhotoId = h.getRow(p1.id).photo
    assert.ok(approvedPhotoId)

    // Delete the approved photo -> review_items.photo becomes NULL, recent shows photo: null,
    // and neither p1 nor p1Copy is ever offered again on future passes!
    h.deleteExistingPhoto(approvedPhotoId, { forGood: false })
    assert.equal(store.overview('owner-1').recent.find(r => r.id === p1.id).photo, null)
    store.checkNow()
    await store.whenIdle()
    assert.equal(store.overview('owner-1').waiting, 0, 'a recently deleted photo is not offered again')
    assert.throws(() => store.approve(p1Copy.id, 1, 'owner-1'), { status: 409, message: 'review-changed' })
    h.tx(() => h.photos.removePhotos([h.allPhotos()[0]], 'owner-1'))
    assert.equal(h.getRow(p1.id).state, 'approved')
    assert.equal(h.getRow(p1.id).photo, null)
    const rec = store.overview('owner-1').recent.find(r => r.id === p1.id)
    assert.equal(rec.photo, null)

    store.checkNow()
    await store.whenIdle()
    assert.equal(store.overview('owner-1').waiting, 0)
    assert.equal(h.getRow(p1Copy.id).state, 'waiting')
    assert.throws(() => store.approve(p1Copy.id, 1, 'owner-1'), { status: 409, message: 'review-changed' })
  })

  // 4) Key and photo IDs absent from errors, reports, checkNow, and work/ filenames; store stays responsive while Immich hangs
  await t.test('no key/ID leaks and store stays responsive while Immich hangs', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const store = h.openStore({ background: true })
    await store.whenIdle()

    // Hang search forever and verify overview/skip/back/checkNow stay instant
    let hangStarted
    const onHang = new Promise(r => { hangStarted = r })
    h.fake.addFault({ endpoint: 'search', once: true, type: 'endless', beforeHeaders: true, onStart: hangStarted })
    const checkReply = store.checkNow()
    assert.deepEqual(checkReply, { checking: true })
    assert.equal(JSON.stringify(checkReply).includes(p1.id), false)
    assert.equal(JSON.stringify(checkReply).includes(h.fake.defaultKey), false)
    await onHang

    // Overview works instantaneously while Immich hangs
    const ov = store.overview('owner-1')
    assert.equal(ov.checking, true)
    assert.equal(ov.waiting, 1)

    // Error replies never include key or IDs
    const bogusId = randomUUID()
    let caught
    try {
      await store.picture(bogusId, 'preview', { actor: 'owner-1' })
    } catch (err) { caught = err }
    assert.equal(caught.message.includes(bogusId), false)
    assert.equal(caught.message.includes(h.fake.defaultKey), false)
    for (const ev of h.reports) {
      assert.equal(String(ev).includes(h.fake.defaultKey), false)
      assert.equal(String(ev).includes(p1.id), false)
    }

    // HEIC asset also works cleanly when eligible
    const heic = h.fake.addPhoto({
      createdAt: BASE_TIME + 2000,
      originalMimeType: 'image/heic',
      originalFileName: 'IMG_9999.HEIC',
      originalBytes: makeSyntheticHeic('heic-sample')
    })
    await store.close()
    const s2 = h.openStore({ client: h.makeClient(), background: true })
    await s2.whenIdle()
    assert.equal(h.getRow(heic.id).state, 'waiting')
    s2.approve(heic.id, 1, 'owner-1')
    await s2.whenIdle()
    assert.equal(h.getRow(heic.id).state, 'approved')
  })
})

// ============================================================================
// 8. Long fixed-seed randomized sequence of actions, passes, failures, restarts
// ============================================================================

test('fixed-seed randomized sequence preserves every approval, liveness, edit, and deduplication invariant', async t => {
  const rng = createPrng(0x5eed4b06)
  const pick = arr => arr[Math.floor(rng() * arr.length)]

  const liveTruth = new Map() // immichId -> { eligible, isEdited, editReady, originalBytes, editedBytes, sha1 }
  const addedPhotoDigests = new Set()
  const addedReviewIds = new Set()
  let sharingOn = true
  let timelineOn = true

  let h
  h = await createHarness(t, {
    deferOpen: true,
    onAddPhoto({ state, source, actor, digests, photo, thumbnail }) {
      // Every photo reaching addPhoto MUST be clean, from an active owner, and match an approved live eligible photo!
      assert.equal(state, 'shown')
      assert.equal(source, 'immich')
      assert.ok(h.owners.has(actor), 'approver must be an active owner at commit')
      assert.ok(isCleanConverterJpeg(photo), 'photo must be clean JPEG')
      assert.ok(isCleanConverterJpeg(thumbnail), 'thumbnail must be clean JPEG')
      assert.equal(sharingOn, true, 'must never add photo while sharing is off')

      // Find the approving row matching this commit (the one currently in approving state with this checksum)
      const checksum = digests[3]
      const approvingRows = h.db.prepare(
        "SELECT id, sha1 FROM review_items WHERE state = 'approving' AND sha1 = ?"
      ).all(checksum)
      assert.ok(approvingRows.length >= 1, 'commit must correspond to an approving row')

      // At least one approving row with this checksum must be live, eligible, and unedited-or-ready right now!
      const liveMatches = approvingRows.filter(r => {
        const truth = liveTruth.get(r.id)
        if (!truth || !truth.eligible) return false
        if (truth.isEdited) {
          if (!truth.editReady) return false
          return digests[2] === sha1Digest(truth.editedBytes)
        }
        return digests[2] === sha1Digest(truth.originalBytes)
      })
      assert.ok(liveMatches.length >= 1, 'photo added must be approved, live, eligible, and unedited-or-ready at that exact moment')

      // Check we never add the same photo twice as a brand new photo
      const existing = digests.some(d => addedPhotoDigests.has(d))
      if (!existing) {
        for (const d of digests) addedPhotoDigests.add(d)
      }
    }
  })

  // Seed initial photos
  for (let i = 0; i < 8; i++) {
    const isEdited = i % 4 === 0
    const p = h.fake.addPhoto({
      createdAt: BASE_TIME + i * 1000,
      isEdited,
      editReady: false
    })
    liveTruth.set(p.id, {
      eligible: true,
      isEdited,
      editReady: false,
      originalBytes: p.originalBytes,
      editedBytes: p.editedBytes,
      sha1: p.sha1
    })
  }

  let store = h.openStore({ background: true })
  await store.whenIdle()

  for (let step = 0; step < 180; step++) {
    const roll = rng()

    if (roll < 0.14) {
      // Add a new photo (sometimes duplicate bytes, sometimes edited, sometimes ineligible)
      const ids = [...liveTruth.keys()]
      const duplicate = ids.length > 0 && rng() < 0.25
      const isEdited = rng() < 0.3
      const editReady = isEdited && rng() < 0.4
      const ineligible = rng() < 0.2
      const orig = duplicate ? liveTruth.get(pick(ids)).originalBytes : undefined
      const p = h.fake.addPhoto({
        createdAt: h.clock.now(),
        ...(orig ? { originalBytes: orig } : {}),
        isEdited,
        editReady,
        ...(ineligible ? { originalFileName: 'Screenshot 1.jpg' } : {})
      })
      liveTruth.set(p.id, {
        eligible: !ineligible,
        isEdited,
        editReady,
        originalBytes: p.originalBytes,
        editedBytes: p.editedBytes,
        sha1: p.sha1
      })
    } else if (roll < 0.28) {
      // Mutate an existing Immich photo (trash, archive, restore, edit, finish edit, delete)
      const ids = [...liveTruth.keys()]
      if (ids.length > 0) {
        const id = pick(ids)
        const truth = liveTruth.get(id)
        if (h.fake.getPhoto(id)) {
          const action = Math.floor(rng() * 6)
          if (action === 0) {
            h.fake.updatePhoto(id, { isTrashed: true })
            truth.eligible = false
          } else if (action === 1) {
            h.fake.updatePhoto(id, { visibility: 'archive' })
            truth.eligible = false
          } else if (action === 2) {
            h.fake.updatePhoto(id, { isTrashed: false, visibility: 'timeline', isArchived: false })
            const raw = h.fake.getPhoto(id)
            truth.eligible = !raw.originalFileName.startsWith('Screenshot')
          } else if (action === 3) {
            h.fake.updatePhoto(id, { isEdited: true, editReady: false })
            truth.isEdited = true
            truth.editReady = false
          } else if (action === 4 && truth.isEdited) {
            h.fake.updatePhoto(id, { editReady: true })
            truth.editReady = true
          } else if (action === 5) {
            h.fake.deletePhoto(id)
            truth.eligible = false
          }
        }
      }
    } else if (roll < 0.50) {
      // Owner action: approve, skip, or back
      const actor = rng() < 0.7 ? 'owner-1' : 'owner-2'
      const ov = store.overview(actor)
      const sub = rng()
      if (sub < 0.45 && ov.next.length > 0) {
        const item = pick(ov.next)
        try { store.approve(item.id, item.version, actor) } catch (e) {
          assert.equal(e.status, 409)
        }
      } else if (sub < 0.75 && ov.next.length > 0) {
        const item = pick(ov.next)
        try { store.skip(item.id, item.version, actor) } catch (e) {
          assert.equal(e.status, 409)
        }
      } else {
        // Undo an approving item or bring back a skipped item
        const candidates = h.allRows().filter(r => r.state === 'approving' || r.state === 'skipped')
        if (candidates.length > 0) {
          const item = pick(candidates)
          try { store.back(item.id, item.version, actor) } catch (e) {
            assert.equal(e.status, 409)
          }
        }
      }
    } else if (roll < 0.62) {
      // Trigger pass or advance clock
      const sub = rng()
      if (sub < 0.3) {
        store.checkNow()
      } else if (sub < 0.6) {
        h.fake.advanceTime(60_000)
        await h.clock.advance(60_000)
      } else if (sub < 0.9) {
        h.fake.advanceTime(5 * 60_000)
        await h.clock.advance(5 * 60_000)
      } else {
        h.fake.advanceTime(30_000)
        await h.clock.advance(30_000)
      }
    } else if (roll < 0.78) {
      // Toggle faults / space / sharing / owner-2 status
      const sub = Math.floor(rng() * 6)
      if (sub === 0) {
        sharingOn = !sharingOn
        h.fake.setSharingEnabled(sharingOn)
      } else if (sub === 1) {
        timelineOn = !timelineOn
        h.fake.setShowInTimeline(timelineOn)
      } else if (sub === 2) {
        h.setFreeSpace(rng() < 0.75)
      } else if (sub === 3) {
        if (h.owners.has('owner-2')) h.owners.delete('owner-2')
        else h.owners.add('owner-2')
      } else if (sub === 4) {
        h.fake.addFault({ endpoint: 'original', once: true, type: 'broken', status: 500 })
      } else {
        h.fake.clearFaults()
        sharingOn = true
        timelineOn = true
        h.fake.setSharingEnabled(true)
        h.fake.setShowInTimeline(true)
        h.setFreeSpace(true)
      }
    } else if (roll < 0.88) {
      // Swap or remove key
      if (rng() < 0.3) {
        await store.setClient(null)
      } else {
        await store.setClient(h.makeClient())
      }
    } else {
      // Full restart on the same DB!
      await store.close()
      store = h.openStore({ client: h.makeClient(), background: true })
    }

    await store.whenIdle()

    // Check invariants after EVERY step:
    // 1) No photo row was added twice for the same source_hash
    const photos = h.allPhotos()
    const sourceHashes = new Set(photos.map(p => p.source_hash))
    assert.equal(sourceHashes.size, photos.length, `step ${step}: duplicate source_hash in photos`)

    // 2) Every newly approved review row points to an existing photo (or null only if deleted)
    for (const row of h.allRows()) {
      if (row.state === 'approved') {
        assert.ok(row.photo !== null, `step ${step}: approved row must link to a photo`)
        if (!addedReviewIds.has(row.id)) {
          addedReviewIds.add(row.id)
        }
      }
    }
    // 3) No leftover download files when idle
    assert.deepEqual(readdirSync(h.workDir), [], `step ${step}: no stale download files when idle`)
  }

  // Final settle with healthy Immich: verify at least some photos got approved cleanly across the run
  h.fake.clearFaults()
  sharingOn = true
  timelineOn = true
  h.fake.setSharingEnabled(true)
  h.fake.setShowInTimeline(true)
  h.setFreeSpace(true)
  h.owners.add('owner-1')
  h.owners.add('owner-2')
  await store.setClient(h.makeClient())
  await store.whenIdle()
  assert.ok(h.allPhotos().length >= 1, 'randomized run should approve photos cleanly')
})

// ============================================================================
// 9. Rework items 1-9 and protection coverage (item 10)
// ============================================================================

test('rework 1: one failed write (full disk) defers photo A as Later and photo B still arrives', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const bad = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
  const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
  const third = h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })

  // Photo A hits too-big at step 2, which tries to write 'waiting' via runTxWithReconcile.
  // Fail every DB write touching Photo A with a full-disk error, always.
  h.fake.addFault({
    endpoint: 'original',
    match: req => req.path.includes(bad.id),
    type: 'oversized',
    mode: 'declared',
    bytes: 50 * 1024 * 1024
  })

  const store = h.openStore({ background: true })
  await store.whenIdle()

  store.approve(bad.id, 1, 'owner-1')
  await h.clock.advance(10)
  store.approve(good.id, 1, 'owner-1')

  h.setFailTxWhen(() => {
    const r = h.getRow(bad.id)
    if (r && r.state !== 'approving') {
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    }
  })

  await store.whenIdle()

  assert.equal(h.getRow(bad.id).state, 'approving', 'photo A becomes Later (stays approving)')
  assert.equal(h.getRow(good.id).state, 'approved', 'photo B still arrives despite photo A failing writes')
  assert.ok(h.getRow(good.id).photo)
  assert.equal(h.reports.includes('controlReviewWorkerFailed'), false)

  // Even across all 4 Later retries (1m, 2m, 4m, 8m) while full disk persists for photo A,
  // worker stays alive, does not crash, and a third photo still arrives.
  for (const mins of [1, 2, 4, 8]) {
    await h.clock.advance(mins * 60_000)
    await store.whenIdle()
  }
  assert.equal(h.getRow(bad.id).state, 'approving')
  assert.equal(h.reports.includes('controlReviewWorkerFailed'), false)

  store.approve(third.id, 1, 'owner-1')
  await store.whenIdle()
  assert.equal(h.getRow(third.id).state, 'approved')
  assert.equal(h.allPhotos().length, 2)
})

for (const forGood of [true, false]) test('rework 2: photo ' + (forGood ? '' : 'recently ') + 'deleted from Hafa TV before step 5 marks approved with no photo and never calls addPhoto', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const deletedPhoto = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
  const goodPhoto = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })

  let deletedMidway = false
  const store = h.openStore({
    background: true,
    checkpoint: async (name, info) => {
      if (name === 'worker-step-3' && info.id === deletedPhoto.id && !deletedMidway) {
        deletedMidway = true
        // Real photoStore add + delete: creates digests row with deleted = 1, photo = NULL.
        const existingId = h.insertExistingPhoto({ digests: [deletedPhoto.sha1] })
        h.deleteExistingPhoto(existingId, { forGood })
      }
    }
  })
  await store.whenIdle()

  store.approve(deletedPhoto.id, 1, 'owner-1')
  await h.clock.advance(10)
  store.approve(goodPhoto.id, 1, 'owner-1')
  await store.whenIdle()

  const row = h.getRow(deletedPhoto.id)
  assert.equal(row.state, 'approved')
  assert.equal(row.photo, null)
  assert.equal(row.reason, null)
  assert.equal(h.addedCalls.some(c => c.digests.includes(deletedPhoto.sha1)), false, 'addPhoto must not be called')
  assert.equal(h.db.prepare('SELECT deleted, photo FROM digests WHERE hash = ?').get(deletedPhoto.sha1).deleted, Number(forGood))
  assert.equal(h.getRow(goodPhoto.id).state, 'approved')
  assert.equal(h.allPhotos().filter(photo => photo.state !== 'deleted').length, 1, 'deleted photo must not come back')
})

test('rework 3: clock going back treats overdue pause (>30s) and Later (>8m) as due now and caps timers', async t => {
  // Subcase A: pause (30 s max)
  await t.test('clock going back unsticks pause immediately and never schedules > 30 s', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const store = h.openStore({ background: true })
    await store.whenIdle()

    h.setFreeSpace(false)
    store.approve(p1.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(h.getRow(p1.id).state, 'approving')
    assert.equal(store.overview('owner-1').paused, 'low-space')

    // Jump clock back 2 hours; fix space; wake worker by approving p2 (clearPause=false).
    h.clock.setNow(h.clock.now() - 2 * 3_600_000)
    h.setFreeSpace(true)
    h.clock.timerDelays.length = 0
    store.approve(p2.id, 1, 'owner-1')
    await store.whenIdle()

    assert.equal(h.getRow(p1.id).state, 'approved', 'pause wait > 30 s must be due now')
    assert.equal(h.getRow(p2.id).state, 'approved')
    assert.ok(h.clock.timerDelays.every(d => d <= 30_000), `no pause timer may exceed 30 s: ${h.clock.timerDelays}`)
  })

  // Subcase B: Later (8 min max)
  await t.test('clock going back unsticks Later immediately and never schedules > 8 min', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const store = h.openStore({ background: true })
    await store.whenIdle()

    h.fake.addFault({
      endpoint: 'asset',
      match: req => req.path.endsWith(p1.id),
      type: 'broken',
      status: 500
    })
    store.approve(p1.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(h.getRow(p1.id).state, 'approving')

    // Jump clock back 2 hours; clear fault; wake worker by approving p2.
    h.clock.setNow(h.clock.now() - 2 * 3_600_000)
    h.fake.clearFaults()
    h.clock.timerDelays.length = 0
    store.approve(p2.id, 1, 'owner-1')
    await store.whenIdle()

    assert.equal(h.getRow(p1.id).state, 'approved', 'Later wait > 8 min must be due now')
    assert.equal(h.getRow(p2.id).state, 'approved')
    assert.ok(h.clock.timerDelays.every(d => d <= 480_000), `no Later timer may exceed 8 min: ${h.clock.timerDelays}`)
  })

  // Subcase C: clock jumps back right between setting workerPausedUntil and computing remaining delay
  await t.test('clock jumping back during a pause result never schedules > 30 s', async st => {
    const baseClock = createFakeClock(BASE_TIME)
    let jumpAfterPauseSet = false
    let pauseNowSeen = 0
    const jumpingClock = {
      ...baseClock,
      now() {
        const tNow = baseClock.now()
        if (jumpAfterPauseSet) {
          pauseNowSeen++
          // Call 1 sets workerPausedUntil = tNow + 30_000; call 2 computes remaining = workerPausedUntil - now().
          if (pauseNowSeen === 2) {
            jumpAfterPauseSet = false
            baseClock.setNow(tNow - 3_600_000)
            h.setFreeSpace(true)
            return baseClock.now()
          }
        }
        return tNow
      }
    }
    const h = await createHarness(st, { deferOpen: true, clock: jumpingClock })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    let pausedOnce = false
    const store = h.openStore({
      background: true,
      checkpoint: async name => {
        if (name === 'worker-step-2' && !pausedOnce) {
          pausedOnce = true
          h.setFreeSpace(false)
          jumpAfterPauseSet = true
        }
      }
    })
    await store.whenIdle()

    baseClock.timerDelays.length = 0
    store.approve(p1.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(h.getRow(p1.id).state, 'approved')
    assert.ok(baseClock.timerDelays.every(d => d <= 30_000), `no timer > 30 s: ${baseClock.timerDelays}`)
  })
})

test('rework 4: closed current client and converter returning closed pause 30 s instead of spinning', async t => {
  await t.test('closed current client pauses 30 s instead of spinning', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const realClient = h.makeClient()
    let checkCalls = 0
    const wrapped = {
      ...realClient,
      async checkPhoto(id, opts) {
        checkCalls++
        return realClient.checkPhoto(id, opts)
      }
    }
    const store = h.openStore({ client: wrapped, background: true })
    await store.whenIdle()

    // Close the current client directly without calling setClient.
    await realClient.close()
    checkCalls = 0
    store.approve(p1.id, 1, 'owner-1')
    await store.whenIdle()

    assert.equal(checkCalls, 1, 'must pause 30 s instead of spinning on closed current client')
    assert.equal(h.getRow(p1.id).state, 'approving')

    await h.clock.advance(29_999)
    await store.whenIdle()
    assert.equal(checkCalls, 1, 'must remain paused until 30 s elapse')

    await h.clock.advance(1)
    await store.whenIdle()
    assert.equal(checkCalls, 2, 'retries once after 30 s and pauses again')

    await store.setClient(h.makeClient())
    await store.whenIdle()
    assert.equal(h.getRow(p1.id).state, 'approved')
  })

  await t.test('converter returning closed pauses 30 s instead of spinning', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    let convertCalls = 0
    let converterClosed = true
    const store = h.openStore({
      background: true,
      convert: async inputPath => {
        convertCalls++
        if (converterClosed) return { ok: false, reason: 'closed' }
        const raw = readFileSync(inputPath)
        return { ok: true, photo: makeCleanJpeg(raw), thumbnail: makeCleanJpeg(Buffer.concat([Buffer.from('t:'), raw])) }
      }
    })
    await store.whenIdle()

    store.approve(p1.id, 1, 'owner-1')
    await store.whenIdle()
    assert.equal(convertCalls, 1, 'must pause 30 s instead of spinning when converter answers closed')
    assert.equal(h.getRow(p1.id).state, 'approving')

    await h.clock.advance(29_999)
    await store.whenIdle()
    assert.equal(convertCalls, 1)

    converterClosed = false
    await h.clock.advance(1)
    await store.whenIdle()
    assert.equal(convertCalls, 2)
    assert.equal(h.getRow(p1.id).state, 'approved')
  })
})

test('rework 5: database read errors during a pass count as a failed pass with no unhandled rejection', async t => {
  const unhandled = []
  const onUnhandled = err => unhandled.push(err)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.off('unhandledRejection', onUnhandled))

  // Subcase A: read error on review_progress (line 622)
  await t.test('read error on selectProgress counts as failed pass', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    let failProgressOnce = true
    const origPrepare = h.db.prepare.bind(h.db)
    h.db.prepare = sql => {
      const stmt = origPrepare(sql)
      if (sql.includes('SELECT since, full_on FROM review_progress')) {
        const origGet = stmt.get.bind(stmt)
        stmt.get = (...args) => {
          if (failProgressOnce) {
            failProgressOnce = false
            throw new Error('SQLITE_IOERR: simulated progress read failure')
          }
          return origGet(...args)
        }
      }
      return stmt
    }

    const store = h.openStore({ background: true })
    await store.whenIdle()
    assert.equal(unhandled.length, 0, 'no unhandled rejection')
    assert.equal(h.getProgress().since, null, 'failed pass must save no progress')

    // Next pass runs full and succeeds once DB reads recover.
    h.fake.clearRequests()
    await h.clock.advance(5 * 60_000)
    await store.whenIdle()
    assert.equal(unhandled.length, 0)
    assert.ok(h.getProgress().since !== null)
    assert.equal(h.getRow(p1.id).state, 'waiting')
    const searchReqs = h.fake.requests.filter(r => r.path === '/api/search/metadata')
    assert.ok(searchReqs.some(r => r.body.updatedAfter === undefined), 'retried as full pass')
  })

  // Subcase B: read error on selectWaitingIds during leaving checks (line 698)
  await t.test('read error on selectWaitingIds counts as failed pass', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    let failWaitingOnce = true
    const origPrepare = h.db.prepare.bind(h.db)
    h.db.prepare = sql => {
      const stmt = origPrepare(sql)
      if (sql.trim() === "SELECT id FROM review_items WHERE state = 'waiting'") {
        const origAll = stmt.all.bind(stmt)
        stmt.all = (...args) => {
          if (failWaitingOnce) {
            failWaitingOnce = false
            throw new Error('SQLITE_IOERR: simulated waiting read failure')
          }
          return origAll(...args)
        }
      }
      return stmt
    }

    const store = h.openStore({ background: true })
    await store.whenIdle()
    assert.equal(unhandled.length, 0, 'no unhandled rejection')
    assert.equal(h.getProgress().since, null, 'failed leaving read must not save progress')

    h.fake.clearRequests()
    await h.clock.advance(5 * 60_000)
    await store.whenIdle()
    assert.equal(unhandled.length, 0)
    assert.ok(h.getProgress().since !== null)
    assert.equal(h.getRow(p1.id).state, 'waiting')
    const searchReqs = h.fake.requests.filter(r => r.path === '/api/search/metadata')
    assert.ok(searchReqs.some(r => r.body.updatedAfter === undefined), 'retried as full pass')
  })
})

test('rework 6: picture() requires actor and rejects when missing or empty even if mayApprove returns true', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const p = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
  const store = reviewStore(h.db, {
    clock: h.clock,
    workDir: h.workDir,
    hasFreeSpace: () => true,
    mayApprove: () => true,
    transaction: h.tx,
    reconciled: () => Promise.resolve(),
    addPhoto: () => { throw new Error('unused') },
    client: h.makeClient(),
    background: false
  })
  t.after(() => store.close())

  store.checkNow()
  await store.whenIdle()
  h.fake.clearRequests()

  await assert.rejects(store.picture(p.id, 'preview'), { status: 403, message: 'access-denied' })
  await assert.rejects(store.picture(p.id, 'preview', {}), { status: 403, message: 'access-denied' })
  await assert.rejects(store.picture(p.id, 'preview', { actor: undefined }), { status: 403, message: 'access-denied' })
  await assert.rejects(store.picture(p.id, 'preview', { actor: '' }), { status: 403, message: 'access-denied' })
  await assert.rejects(store.picture(p.id, 'preview', { actor: null }), { status: 403, message: 'access-denied' })
  assert.equal(h.fake.requests.length, 0, 'rejected missing actor before contacting Immich')

  const ok = await store.picture(p.id, 'preview', { actor: 'owner-1' })
  assert.equal(ok.type, 'image/jpeg')
})

test('rework 7: single unseen photo returning 500 asks checkKey(); skips it if Immich answers, fails if Immich is down', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const pSeen = h.fake.addPhoto({ id: '00000000-0000-4000-8000-000000000001', createdAt: BASE_TIME + 1000 })
  const pDeleted2 = h.fake.addPhoto({ id: '00000000-0000-4000-8000-000000000002', createdAt: BASE_TIME + 2000 })
  const pDeleted = h.fake.addPhoto({ id: '00000000-0000-4000-8000-000000000003', createdAt: BASE_TIME + 3000 })
  const pBroken = h.fake.addPhoto({ id: '00000000-0000-4000-8000-000000000004', createdAt: BASE_TIME + 4000 })

  const store = h.openStore({ background: false })
  store.checkNow()
  await store.whenIdle()
  assert.equal(store.overview('owner-1').waiting, 4)

  // Hide pBroken from search and make its asset endpoint always return 500 while Immich (checkKey) is healthy.
  h.fake.deletePhoto(pDeleted.id)
  h.fake.addFault({
    endpoint: 'search',
    type: 'broken',
    mutateBody: body => ({
      ...body,
      assets: {
        ...body.assets,
        items: body.assets.items.filter(item => item.id !== pBroken.id && item.id !== pDeleted2.id)
      }
    })
  })
  h.fake.addFault({
    endpoint: 'asset',
    match: req => req.path.endsWith(pBroken.id),
    type: 'broken',
    status: 500
  })

  h.fake.clearRequests()
  h.fake.advanceTime(60_000)
  store.checkNow()
  await store.whenIdle()

  assert.ok(h.fake.requests.some(r => r.path === '/api/api-keys/me'), 'asked checkKey() on 500 unseen photo')
  assert.equal(h.getRow(pBroken.id).state, 'waiting', '500 photo skipped for this pass')
  assert.equal(h.getRow(pDeleted.id).state, 'gone', 'pass continued and marked pDeleted gone')
  assert.equal(h.getRow(pSeen.id).state, 'waiting')
  assert.equal(store.overview('owner-1').immich, 'ok')
  const savedAfterHealthy = h.getProgress().since
  assert.equal(savedAfterHealthy, h.fake.now())

  // Now make checkKey() ALSO return 500 (Immich down) and delete pDeleted2 -> pass must fail and stop leaving checks!
  h.fake.deletePhoto(pDeleted2.id)
  h.fake.addFault({ endpoint: 'api-key', type: 'broken', status: 500 })
  h.fake.advanceTime(60_000)
  store.checkNow()
  await store.whenIdle()

  assert.equal(store.overview('owner-1').immich, 'unreachable')
  assert.equal(h.getProgress().since, savedAfterHealthy, 'failed pass must not save progress')
  assert.equal(h.getRow(pDeleted2.id).state, 'waiting', 'leaving checks must stop when Immich is down')
})

test('rework 8: waiting-list check for one ID asks the database for that ID, not the whole ranked list', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const dupBytes = makeSyntheticJpeg('dup-id-lookup')
  const dupOlder = h.fake.addPhoto({ createdAt: BASE_TIME + 1000, originalBytes: dupBytes })
  const dupNewer = h.fake.addPhoto({ createdAt: BASE_TIME + 2000, originalBytes: dupBytes })

  const calledSql = []
  const origPrepare = h.db.prepare.bind(h.db)
  h.db.prepare = sql => {
    const stmt = origPrepare(sql)
    const origGet = stmt.get.bind(stmt)
    stmt.get = (...args) => {
      calledSql.push(sql)
      return origGet(...args)
    }
    return stmt
  }

  const store = h.openStore({ background: false })
  store.checkNow()
  await store.whenIdle()

  calledSql.length = 0
  assert.equal(store.visible(dupNewer.id), true)
  assert.equal(store.visible(dupOlder.id), false)

  const waitingCheckSql = calledSql.find(sql => sql.includes('AS found') && sql.includes('review_items'))
  assert.ok(waitingCheckSql, 'visible() must execute waiting-list check statement')
  const plan = origPrepare(`EXPLAIN QUERY PLAN ${waitingCheckSql}`).all(dupNewer.id)
  const details = plan.map(row => row.detail).join('\n')
  assert.match(details, /SEARCH r USING .*id=\?/i, `must look up row by id, got:\n${details}`)
  assert.equal(/CO-ROUTINE ranked|SCAN r\b/i.test(details), false, `must not scan or rank whole table, got:\n${details}`)

  // When dupNewer gets a failure reason, dupOlder (no reason) becomes the waiting-list representative.
  h.db.prepare("UPDATE review_items SET reason = 'too-big' WHERE id = ?").run(dupNewer.id)
  assert.equal(store.visible(dupOlder.id), true)
  assert.equal(store.visible(dupNewer.id), false)
})

test('rework 9: reviewStore requires transaction option', async t => {
  const h = await createHarness(t, { deferOpen: true })
  assert.throws(
    () => reviewStore(h.db, { workDir: h.workDir }),
    err => err instanceof TypeError && /transaction/.test(err.message)
  )
})

test('rework 10a: version checks in Approve and Undo, hiding known SHA-1s, and new Approve resetting retries', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
  const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
  const p3 = h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })
  const store = h.openStore({ background: false })
  store.checkNow()
  await store.whenIdle()

  // 1) Version checks in Approve and Undo when state ALREADY matches (so only version check catches it!)
  // waiting v1 -> skipped v2 -> waiting v3
  store.skip(p1.id, 1, 'owner-1')
  store.back(p1.id, 2, 'owner-1')
  assert.equal(h.getRow(p1.id).state, 'waiting')
  assert.equal(h.getRow(p1.id).version, 3)
  assert.throws(() => store.approve(p1.id, 1, 'owner-1'), { status: 409, message: 'review-changed' })
  assert.throws(() => store.approve(p1.id, 0, 'owner-1'), { status: 400, message: 'invalid-version' })
  assert.throws(() => store.approve(p1.id, '3', 'owner-1'), { status: 400, message: 'invalid-version' })

  // waiting v3 -> approving v4 -> waiting v5 -> approving v6
  store.approve(p1.id, 3, 'owner-1')
  store.back(p1.id, 4, 'owner-1')
  store.approve(p1.id, 5, 'owner-1')
  assert.equal(h.getRow(p1.id).state, 'approving')
  assert.equal(h.getRow(p1.id).version, 6)
  assert.throws(() => store.back(p1.id, 4, 'owner-1'), { status: 409, message: 'review-changed' })
  assert.throws(() => store.back(p1.id, -1, 'owner-1'), { status: 400, message: 'invalid-version' })
  assert.throws(() => store.back(p1.id, 6.5, 'owner-1'), { status: 400, message: 'invalid-version' })
  store.back(p1.id, 6, 'owner-1')

  // 2) Hiding known SHA-1s from the waiting list via digests ONLY (both deleted = 0 and deleted = 1)
  assert.equal(store.visible(p2.id), true)
  const existingPhotoId = h.insertExistingPhoto({ digests: [p2.sha1] })
  assert.equal(store.visible(p2.id), false)
  assert.equal(store.overview('owner-1').next.some(item => item.id === p2.id), false)
  assert.throws(() => store.approve(p2.id, 1, 'owner-1'), { status: 409, message: 'review-changed' })

  h.deleteExistingPhoto(existingPhotoId)
  assert.equal(store.visible(p2.id), false, 'deleted digest must still hide SHA-1 from waiting list')
  assert.equal(store.overview('owner-1').next.some(item => item.id === p2.id), false)
  assert.throws(() => store.approve(p2.id, 1, 'owner-1'), { status: 409, message: 'review-changed' })

  // 3) New Approve resets retries (both backoff delay and failure count)
  await store.close()
  const storeBg = h.openStore({ client: h.makeClient(), background: true })
  await storeBg.whenIdle()

  let attempts = 0
  h.fake.addFault({
    endpoint: 'asset',
    match: req => {
      if (req.path.endsWith(p3.id)) { attempts++; return true }
      return false
    },
    type: 'broken',
    status: 500
  })

  storeBg.approve(p3.id, 1, 'owner-1')
  await storeBg.whenIdle()
  assert.equal(attempts, 1)
  // Run retries at 1m, 2m, 4m -> 4 failures total, next retry would be in 8m (5th failure -> waiting).
  for (const mins of [1, 2, 4]) {
    await h.clock.advance(mins * 60_000)
    await storeBg.whenIdle()
  }
  assert.equal(attempts, 4)
  assert.equal(h.getRow(p3.id).state, 'approving')

  // Undo and immediately re-Approve: must attempt IMMEDIATELY (not wait 8 min) and get 4 fresh retries!
  storeBg.back(p3.id, 2, 'owner-1')
  storeBg.approve(p3.id, 3, 'owner-1')
  await storeBg.whenIdle()
  assert.equal(attempts, 5, 're-approve must retry immediately without waiting 8 min')
  assert.equal(h.getRow(p3.id).state, 'approving', 're-approve must reset failure count (1st failure, not 5th)')

  for (const mins of [1, 2, 4]) {
    await h.clock.advance(mins * 60_000)
    await storeBg.whenIdle()
    assert.equal(h.getRow(p3.id).state, 'approving', `still approving after fresh +${mins}m retry`)
  }
  await h.clock.advance(8 * 60_000)
  await storeBg.whenIdle()
  assert.equal(h.getRow(p3.id).state, 'waiting', '5th fresh failure finally returns to waiting')
})

test('rework 10b: visible() before and after picture, and busy leaving status alone', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const p1 = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
  const p2 = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
  const store = h.openStore({ background: false })
  store.checkNow()
  await store.whenIdle()

  // 1) visible() BEFORE picture: non-visible item (in digests) rejects 404 without calling Immich
  h.insertExistingPhoto({ digests: [p1.sha1] })
  h.fake.clearRequests()
  await assert.rejects(store.picture(p1.id, 'preview', { actor: 'owner-1' }), { status: 404, message: 'not-found' })
  assert.equal(h.fake.requests.length, 0, 'visible() before picture must prevent Immich calls')

  // 2) visible() AFTER picture: item becomes invisible while Immich answers -> rejects 404, no bytes returned
  let releasePreview
  let previewStarted
  const holdPreview = new Promise(r => { releasePreview = r })
  const onPreviewStart = new Promise(r => { previewStarted = r })
  h.fake.addFault({ endpoint: 'preview', once: true, type: 'slow', hold: holdPreview, onStart: previewStarted })
  const picPromise = store.picture(p2.id, 'preview', { actor: 'owner-1' })
  await onPreviewStart
  // Hide p2 by inserting its SHA-1 into digests while Immich is responding.
  h.insertExistingPhoto({ digests: [p2.sha1] })
  releasePreview()
  await assert.rejects(picPromise, { status: 404, message: 'not-found' })

  // 3) busy leaving status alone (both when immichStatus is 'ok' and when 'unreachable')
  const p3 = h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })
  store.checkNow()
  await store.whenIdle()
  assert.equal(store.overview('owner-1').immich, 'ok')

  // Force immichStatus to 'unreachable', then trigger busy on picture -> status must stay 'unreachable' (unchanged)
  h.fake.addFault({ endpoint: 'asset', once: true, type: 'broken', status: 500 })
  await assert.rejects(store.picture(p3.id, 'preview', { actor: 'owner-1' }), { status: 503, message: 'picture-unavailable' })
  assert.equal(store.overview('owner-1').immich, 'unreachable')

  const realClient = h.makeClient()
  const busyOnceClient = {
    ...realClient,
    async checkPhoto() { throw new ImmichError('busy') }
  }
  await store.setClient(busyOnceClient)
  // Trigger unreachable via searchPage, then busy via picture
  h.fake.addFault({ endpoint: 'search', once: true, type: 'broken', status: 500 })
  store.checkNow()
  await store.whenIdle()
  assert.equal(store.overview('owner-1').immich, 'unreachable')
  await assert.rejects(store.picture(p3.id, 'preview', { actor: 'owner-1' }), { status: 503, message: 'picture-unavailable' })
  assert.equal(store.overview('owner-1').immich, 'unreachable', 'busy must leave existing immich status alone')
})

test('rework 10c: pass protections (first server time, failed page no progress, stop leaving on sharing-off, leaving touches only waiting, gone -> waiting, full pass after new key, close old client)', async t => {
  // 1) Keeping the first server time across multiple pages
  await t.test('pass keeps first server time across pages', async st => {
    const h = await createHarness(st, { deferOpen: true, clientOpts: { limits: { pageSize: 2 } } })
    h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })
    const page1Time = h.fake.now()

    const store = h.openStore({
      background: false,
      checkpoint: async (name, info) => {
        if (name === 'pass-after-page-save' && info.page === 1) {
          h.fake.advanceTime(60_000)
        }
      }
    })
    store.checkNow()
    await store.whenIdle()

    assert.equal(h.getProgress().since, page1Time, 'must save page 1 serverTime, not page 2')
  })

  // 2) Not saving progress after a failed page (both full and quick pass)
  await t.test('failed page 2 saves no progress', async st => {
    const h = await createHarness(st, { deferOpen: true, clientOpts: { limits: { pageSize: 2 } } })
    h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })

    h.fake.addFault({
      endpoint: 'search',
      match: req => req.body?.page === 2,
      once: true,
      type: 'broken',
      status: 500
    })

    const store = h.openStore({ background: false })
    store.checkNow()
    await store.whenIdle()

    assert.equal(h.allRows().length, 2, 'page 1 saved')
    assert.equal(h.getProgress().since, null, 'failed page 2 must save no progress')
    assert.equal(store.overview('owner-1').immich, 'unreachable')

    // Next pass completes full and saves progress
    store.checkNow()
    await store.whenIdle()
    assert.equal(h.allRows().length, 3)
    const saved = h.getProgress().since
    assert.ok(saved !== null)

    // Quick pass failing on page 2 keeps prior saved progress
    h.fake.advanceTime(120_000)
    h.fake.addFault({
      endpoint: 'search',
      match: req => req.body?.page === 2,
      once: true,
      type: 'broken',
      status: 500
    })
    await h.clock.advance(5 * 60_000)
    // Trigger quick pass via background store
    const store2 = h.openStore({ client: h.makeClient({ limits: { pageSize: 2 } }), background: true })
    await store2.whenIdle()
    const saved2 = h.getProgress().since
    h.fake.advanceTime(120_000)
    h.fake.addFault({
      endpoint: 'search',
      match: req => req.body?.page === 2,
      once: true,
      type: 'broken',
      status: 500
    })
    await h.clock.advance(5 * 60_000)
    await store2.whenIdle()
    assert.equal(h.getProgress().since, saved2, 'failed quick pass page 2 must not overwrite progress')
  })

  // 3) Stopping leaving checks immediately on sharing-off
  await t.test('leaving checks stop immediately on sharing-off', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const pSeen = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const pA = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const pB = h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })
    const pC = h.fake.addPhoto({ createdAt: BASE_TIME + 4000 })

    let flipAfterSearch = false
    const store = h.openStore({
      background: false,
      checkpoint: async name => {
        if (name === 'pass-after-page-save' && flipAfterSearch) {
          flipAfterSearch = false
          h.fake.setSharingEnabled(false)
        }
      }
    })
    store.checkNow()
    await store.whenIdle()
    const savedBefore = h.getProgress().since

    // Next full pass sees pSeen only, then sharing turns off before leaving checks for pA, pB, pC!
    h.fake.addFault({
      endpoint: 'search',
      match: req => Boolean(req.body?.createdAfter),
      once: true,
      type: 'broken',
      mutateBody: body => ({
        ...body,
        assets: { ...body.assets, items: body.assets.items.filter(item => item.id === pSeen.id) }
      })
    })
    flipAfterSearch = true
    h.fake.clearRequests()
    h.fake.advanceTime(60_000)
    store.checkNow()
    await store.whenIdle()

    const assetChecks = h.fake.requests.filter(r => r.path.startsWith('/api/assets/'))
    assert.equal(assetChecks.length, 1, 'must stop after first sharing-off and not check remaining unseen items')
    assert.equal(store.overview('owner-1').immich, 'sharing-off')
    assert.equal(h.getRow(pA.id).state, 'waiting')
    assert.equal(h.getRow(pB.id).state, 'waiting')
    assert.equal(h.getRow(pC.id).state, 'waiting')
    assert.equal(h.getProgress().since, savedBefore)
  })

  // 4) Leaving checks touch only waiting rows (and don't overwrite a row skipped while check is in flight)
  await t.test('leaving checks touch only waiting rows', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const pSeen = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const pApproving = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })
    const pSkipped = h.fake.addPhoto({ createdAt: BASE_TIME + 3000 })
    const pApproved = h.fake.addPhoto({ createdAt: BASE_TIME + 4000 })
    const pRace = h.fake.addPhoto({ createdAt: BASE_TIME + 5000 })

    const store = h.openStore({ background: false })
    store.checkNow()
    await store.whenIdle()

    store.approve(pApproving.id, 1, 'owner-1')
    store.skip(pSkipped.id, 1, 'owner-1')
    h.db.prepare("UPDATE review_items SET state = 'approved', version = 2 WHERE id = ?").run(pApproved.id)

    // Delete all 4 non-seen photos from Immich; while pRace's live check is in flight, owner skips pRace!
    for (const p of [pApproving, pSkipped, pApproved, pRace]) h.fake.deletePhoto(p.id)
    let releaseRace
    let raceStarted
    const holdRace = new Promise(r => { releaseRace = r })
    const onRaceStart = new Promise(r => { raceStarted = r })
    h.fake.addFault({
      endpoint: 'asset',
      match: req => req.path.endsWith(pRace.id),
      once: true,
      type: 'slow',
      hold: holdRace,
      onStart: raceStarted
    })

    h.fake.clearRequests()
    store.checkNow()
    await onRaceStart
    store.skip(pRace.id, 1, 'owner-1')
    releaseRace()
    await store.whenIdle()

    const checkedIds = h.fake.requests.filter(r => r.path.startsWith('/api/assets/')).map(r => r.path.split('/').at(-1))
    assert.deepEqual(checkedIds, [pRace.id], 'must only check waiting rows, never approving/skipped/approved')
    assert.equal(h.getRow(pSeen.id).state, 'waiting')
    assert.equal(h.getRow(pApproving.id).state, 'approving')
    assert.equal(h.getRow(pSkipped.id).state, 'skipped')
    assert.equal(h.getRow(pApproved.id).state, 'approved')
    assert.equal(h.getRow(pRace.id).state, 'skipped', 'in-flight skip must not be overwritten with gone')
  })

  // 5) gone becoming waiting again when restored in Immich
  await t.test('gone row becomes waiting again when restored', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const pKeep = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const pRestore = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })

    const store = h.openStore({ background: true })
    await store.whenIdle()
    assert.equal(h.getRow(pRestore.id).state, 'waiting')
    assert.equal(h.getRow(pRestore.id).version, 1)

    h.fake.updatePhoto(pRestore.id, { isTrashed: true })
    store.checkNow()
    await store.whenIdle()
    assert.equal(h.getRow(pRestore.id).state, 'gone')
    assert.equal(h.getRow(pRestore.id).version, 2)

    h.fake.advanceTime(5 * 60_000)
    h.fake.updatePhoto(pRestore.id, { isTrashed: false, updatedAt: h.fake.now() })
    await h.clock.advance(5 * 60_000)
    await store.whenIdle()

    assert.equal(h.getRow(pRestore.id).state, 'waiting')
    assert.equal(h.getRow(pRestore.id).version, 3)
    assert.equal(h.getRow(pRestore.id).reason, null)
    assert.equal(store.overview('owner-1').next.some(item => item.id === pRestore.id), true)
    assert.equal(h.getRow(pKeep.id).state, 'waiting')
  })

  // 6) Full pass after a new key + closing the old client
  await t.test('setClient runs a full pass after a new key and closes the old client', async st => {
    const h = await createHarness(st, { deferOpen: true })
    h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const c1 = h.makeClient()
    let c1Closed = false
    const origClose1 = c1.close.bind(c1)
    const wrappedC1 = {
      ...c1,
      async close() {
        c1Closed = true
        return origClose1()
      }
    }

    const store = h.openStore({ client: wrappedC1, background: true })
    await store.whenIdle()

    // Verify normal scheduled pass is now quick (updatedAfter present)
    h.fake.clearRequests()
    h.fake.advanceTime(5 * 60_000)
    await h.clock.advance(5 * 60_000)
    await store.whenIdle()
    assert.ok(h.fake.requests.some(r => r.path === '/api/search/metadata' && r.body.updatedAfter !== undefined))

    // Swap to a new key -> must close c1 AND run a FULL pass (no updatedAfter)
    const key2 = 'synthetic-immich-api-key-new-0002'
    h.fake.addKey(key2, ['asset.read', 'asset.view', 'asset.download'])
    const c2 = h.makeClient({ key: key2 })
    let c2Closed = false
    const origClose2 = c2.close.bind(c2)
    const wrappedC2 = {
      ...c2,
      async close() {
        c2Closed = true
        return origClose2()
      }
    }

    h.fake.clearRequests()
    await store.setClient(wrappedC2)
    await store.whenIdle()

    assert.equal(c1Closed, true, 'old client must be closed on setClient')
    await assert.rejects(c1.checkKey(), { code: 'closed' })
    const searches = h.fake.requests.filter(r => r.path === '/api/search/metadata')
    assert.ok(searches.some(r => r.body.updatedAfter === undefined), 'new key must trigger a full pass')

    await store.setClient(null)
    assert.equal(c2Closed, true, 'old client must be closed when setting null client')
  })
})

test('rework 10d: close() waits for worker and cancels sleeps, step 4 awaits reconciled(), thumbnail clean-JPEG check', async t => {
  // 1) close() waits for in-flight worker
  await t.test('close() waits for in-flight worker before resolving', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const p = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    let releaseConvert
    let convertStarted
    const holdConvert = new Promise(r => { releaseConvert = r })
    const onConvertStart = new Promise(r => { convertStarted = r })
    const store = h.openStore({
      background: true,
      convert: async inputPath => {
        convertStarted()
        await holdConvert
        const raw = readFileSync(inputPath)
        return { ok: true, photo: makeCleanJpeg(raw), thumbnail: makeCleanJpeg(Buffer.concat([Buffer.from('t:'), raw])) }
      }
    })
    await store.whenIdle()

    store.approve(p.id, 1, 'owner-1')
    await onConvertStart

    let closeDone = false
    const closing = store.close().then(() => { closeDone = true })
    for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r))
    assert.equal(closeDone, false, 'close() must wait for worker to finish')

    releaseConvert()
    await closing
    assert.equal(closeDone, true)
    assert.equal(h.getRow(p.id).state, 'approving')
  })

  // 2) close() cancels active busy sleeps immediately without advancing clock (both worker and pass)
  await t.test('close() cancels active sleeps immediately', async st => {
    // Subcase A: worker busy sleep
    const h = await createHarness(st, { deferOpen: true })
    const p = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const realClient = h.makeClient()
    let busyReturned
    const onBusy = new Promise(r => { busyReturned = r })
    const wrapped = {
      ...realClient,
      async checkPhoto() {
        busyReturned()
        throw new ImmichError('busy')
      }
    }
    const store = h.openStore({ client: wrapped, background: true })
    await store.whenIdle()

    store.approve(p.id, 1, 'owner-1')
    await onBusy
    for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r))
    assert.ok(h.clock.pendingCount() >= 1, 'worker must be in busy sleep timer')

    // Must resolve immediately without advancing fake clock!
    await store.close()
    assert.equal(h.clock.pendingCount(), 0, 'close() must cancel all active worker sleeps and timers')

    // Subcase B: pass busy sleep (no AbortSignal, cancelled exclusively via activeSleeps)
    const h2 = await createHarness(st, { deferOpen: true })
    const realClient2 = h2.makeClient()
    let passBusyReturned
    const onPassBusy = new Promise(r => { passBusyReturned = r })
    const wrapped2 = {
      ...realClient2,
      async searchPage() {
        passBusyReturned()
        throw new ImmichError('busy')
      }
    }
    const store2 = h2.openStore({ client: wrapped2, background: true })
    await onPassBusy
    for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r))
    assert.ok(h2.clock.pendingCount() >= 1, 'pass must be in busy sleep timer')

    await store2.close()
    assert.equal(h2.clock.pendingCount(), 0, 'close() must cancel all active pass sleeps and timers')
  })

  // 3) Step 4 waits for reconciled() before running second live check
  await t.test('step 4 waits for reconciled() before second live check', async st => {
    const h = await createHarness(st, { deferOpen: true })
    h.fake.addPhoto({ createdAt: '2026-12-20T00:00:00.000Z' }) // older photo so sharing probe sees library active
    const p = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    let enteredStep4
    const onStep4 = new Promise(r => { enteredStep4 = r })

    const store = h.openStore({
      background: true,
      checkpoint: async (name, info) => {
        if (name === 'worker-step-4' && info.id === p.id) {
          h.startReconcile()
          enteredStep4()
        }
      }
    })
    await store.whenIdle()

    h.fake.clearRequests()
    store.approve(p.id, 1, 'owner-1')
    await onStep4
    for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r))

    const assetCallsBefore = h.fake.requests.filter(r => r.path === `/api/assets/${p.id}`).length
    assert.equal(assetCallsBefore, 1, 'step 4 live check must wait until reconciled() resolves')

    // Trash photo while reconciling, then finish reconcile -> step 4 live check catches it!
    h.fake.updatePhoto(p.id, { isTrashed: true })
    h.finishReconcile()
    await store.whenIdle()

    const assetCallsAfter = h.fake.requests.filter(r => r.path === `/api/assets/${p.id}`).length
    assert.equal(assetCallsAfter, 2, 'second live check ran after reconciled()')
    assert.equal(h.getRow(p.id).state, 'gone')
    assert.equal(h.allPhotos().length, 0)
  })

  // 4) Thumbnail half of the clean-JPEG check (clean photo + dirty GPS thumbnail rejected)
  await t.test('clean photo with dirty GPS thumbnail is rejected before addPhoto', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const badThumb = h.fake.addPhoto({ createdAt: BASE_TIME + 1000 })
    const good = h.fake.addPhoto({ createdAt: BASE_TIME + 2000 })

    const store = h.openStore({
      background: true,
      convert: async inputPath => {
        const raw = readFileSync(inputPath)
        if (raw.equals(badThumb.originalBytes)) {
          return { ok: true, photo: makeCleanJpeg(raw), thumbnail: makeJpegWithGps('thumb-gps') }
        }
        return { ok: true, photo: makeCleanJpeg(raw), thumbnail: makeCleanJpeg(Buffer.concat([Buffer.from('t:'), raw])) }
      }
    })
    await store.whenIdle()

    store.approve(badThumb.id, 1, 'owner-1')
    await h.clock.advance(10)
    store.approve(good.id, 1, 'owner-1')
    await store.whenIdle()

    assert.equal(h.getRow(badThumb.id).state, 'approving', 'dirty thumbnail must be rejected')
    assert.equal(h.getRow(good.id).state, 'approved', 'second photo still arrives')
    assert.equal(h.addedCalls.length, 1)
    assert.equal(h.allPhotos().length, 1)
  })
})

test('rework 2 (#1 & #6): overview(deviceId, currentId) reports exact row state, waiting, and mine; 409 current includes mine', async t => {
  const h = await createHarness(t, { deferOpen: true })
  const sharedBytes = makeCleanJpeg('dup-rework-2')
  const items = []
  for (let i = 0; i < 12; i++) {
    items.push(h.fake.addPhoto({ createdAt: BASE_TIME + i * 1000 }))
  }
  const demotedPhoto = items[11] // newest, at top of next
  const trashedPhoto = items[10]
  const decidedByOne = items[9]
  const skippedByTwo = items[8]
  const olderCopy = h.fake.addPhoto({
    createdAt: BASE_TIME + 500,
    originalBytes: sharedBytes
  })
  const newerCopy = h.fake.addPhoto({
    createdAt: BASE_TIME + 20_000,
    originalBytes: sharedBytes
  })

  const store = h.openStore({ background: false })
  store.checkNow()
  await store.whenIdle()

  // Without currentId, overview omits current.
  const plain = store.overview('owner-1')
  assert.equal('current' in plain, false)

  // Invalid currentId rejects 404.
  assert.throws(() => store.overview('owner-1', 'not-a-uuid'), { status: 404, message: 'not-found' })
  assert.throws(() => store.overview('owner-1', demotedPhoto.id.toUpperCase()), { status: 404, message: 'not-found' })

  // Nonexistent row returns current: null.
  const missingId = '00000000-0000-4000-8000-000000000099'
  assert.equal(store.overview('owner-1', missingId).current, null)

  // Demote newest photo (not-ready preview) so it drops out of top 10 next, yet stays waiting!
  h.fake.updatePhoto(demotedPhoto.id, { previewReady: false })
  await assert.rejects(store.picture(demotedPhoto.id, 'preview', { actor: 'owner-1' }), { status: 503 })
  const demotedOv = store.overview('owner-1', demotedPhoto.id)
  assert.equal(demotedOv.next.some(i => i.id === demotedPhoto.id), false)
  assert.deepEqual(demotedOv.current, {
    id: demotedPhoto.id,
    state: 'waiting',
    version: 1,
    mine: false,
    waiting: true
  })

  // Trashed photo becomes gone -> current reports state: 'gone'.
  h.fake.updatePhoto(trashedPhoto.id, { isTrashed: true })
  store.checkNow()
  await store.whenIdle()
  assert.deepEqual(store.overview('owner-1', trashedPhoto.id).current, {
    id: trashedPhoto.id,
    state: 'gone',
    version: 2,
    mine: false,
    waiting: false
  })

  // Older copy replaced by newerCopy (same SHA-1): row's own state stays 'waiting', waiting is false.
  assert.deepEqual(store.overview('owner-1', olderCopy.id).current, {
    id: olderCopy.id,
    state: 'waiting',
    version: 1,
    mine: false,
    waiting: false
  })
  assert.deepEqual(store.overview('owner-1', newerCopy.id).current, {
    id: newerCopy.id,
    state: 'waiting',
    version: 1,
    mine: false,
    waiting: true
  })

  // Owner-1 approves decidedByOne; owner-2 skips skippedByTwo.
  store.approve(decidedByOne.id, 1, 'owner-1')
  store.skip(skippedByTwo.id, 1, 'owner-2')
  assert.deepEqual(store.overview('owner-1', decidedByOne.id).current, {
    id: decidedByOne.id,
    state: 'approving',
    version: 2,
    mine: true,
    waiting: false
  })
  assert.deepEqual(store.overview('owner-2', decidedByOne.id).current, {
    id: decidedByOne.id,
    state: 'approving',
    version: 2,
    mine: false,
    waiting: false
  })
  assert.deepEqual(store.overview('owner-2', skippedByTwo.id).current, {
    id: skippedByTwo.id,
    state: 'skipped',
    version: 2,
    mine: true,
    waiting: false
  })
  assert.deepEqual(store.overview('owner-1', skippedByTwo.id).current, {
    id: skippedByTwo.id,
    state: 'skipped',
    version: 2,
    mine: false,
    waiting: false
  })

  // 409 review-changed current includes mine: true for same actor, false for other owner.
  assert.throws(
    () => store.skip(decidedByOne.id, 1, 'owner-1'),
    err => err instanceof ControlError && err.status === 409 && err.details.current.mine === true
  )
  assert.throws(
    () => store.skip(decidedByOne.id, 1, 'owner-2'),
    err => err instanceof ControlError && err.status === 409 && err.details.current.mine === false
  )
  assert.throws(
    () => store.approve(skippedByTwo.id, 1, 'owner-2'),
    err => err instanceof ControlError && err.status === 409 && err.details.current.mine === true
  )
  assert.throws(
    () => store.approve(skippedByTwo.id, 1, 'owner-1'),
    err => err instanceof ControlError && err.status === 409 && err.details.current.mine === false
  )
})

test('last fixes (#3): file replaced in Immich under the same ID after being shown is never published unseen and returns to waiting with a new version', async t => {
  await t.test('worker compares current sha1 with row.sha1 before downloading', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const bytesA = makeCleanJpeg('original-shown-file-A')
    const bytesB = makeCleanJpeg('replaced-unseen-file-B')
    const p = h.fake.addPhoto({
      createdAt: BASE_TIME + 1000,
      originalBytes: bytesA
    })

    const store = h.openStore({ background: true })
    await store.whenIdle()

    // Photo is waiting at version 1 and shown to the owner via preview.
    const before = store.overview('owner-1')
    assert.equal(before.next.length, 1)
    assert.equal(before.next[0].id, p.id)
    assert.equal(before.next[0].version, 1)
    const pic = await store.picture(p.id, 'preview', { actor: 'owner-1' })
    assert.ok(pic.bytes.length > 0)

    // File is replaced in Immich under the SAME ID (different sha1) before approval runs.
    h.fake.clearRequests()
    h.fake.updatePhoto(p.id, {
      originalBytes: bytesB,
      updatedAt: h.fake.now() + 1000
    })

    // Owner approves the old version 1 that was shown.
    store.approve(p.id, 1, 'owner-1')
    await store.whenIdle()

    // Nothing downloaded or published; row returned to waiting with a new version and new sha1.
    assert.equal(h.addedCalls.length, 0, 'replaced file must never be published unseen')
    assert.equal(h.allPhotos().length, 0, 'no photo may be added to Hafa TV')
    assert.equal(
      h.fake.requests.filter(r => r.path.includes('/original')).length,
      0,
      'worker must reject replaced sha1 before downloading original'
    )
    const row = h.getRow(p.id)
    assert.equal(row.state, 'waiting')
    assert.equal(row.sha1, sha1Digest(bytesB))
    assert.equal(row.reason, null)
    assert.ok(row.version > 1, 'version must advance for the replacement file')

    const after = store.overview('owner-1')
    assert.equal(after.waiting, 1)
    assert.equal(after.approving, 0)
    assert.equal(after.next[0].id, p.id)
    assert.equal(after.next[0].version, row.version)

    // Another approval using the old version gets the normal 409 review-changed answer.
    assert.throws(
      () => store.approve(p.id, 1, 'owner-1'),
      err => err instanceof ControlError &&
        err.status === 409 &&
        err.message === 'review-changed' &&
        err.details.current.state === 'waiting' &&
        err.details.current.version === row.version
    )

    // Approving the new version (after seeing the new picture) publishes the replacement.
    store.approve(p.id, row.version, 'owner-1')
    await store.whenIdle()
    assert.equal(h.getRow(p.id).state, 'approved')
    assert.equal(h.allPhotos().length, 1)
    assert.ok(h.addedCalls[0].digests.includes(sha1Digest(bytesB)))
  })

  await t.test('pass bumps version and updates sha1 when a waiting file is replaced', async st => {
    const h = await createHarness(st, { deferOpen: true })
    const bytesA = makeCleanJpeg('pass-shown-file-A')
    const bytesB = makeCleanJpeg('pass-replaced-file-B')
    const p = h.fake.addPhoto({
      createdAt: BASE_TIME + 1000,
      originalBytes: bytesA
    })

    const store = h.openStore({ background: false })
    store.checkNow()
    await store.whenIdle()
    assert.equal(h.getRow(p.id).version, 1)

    h.fake.updatePhoto(p.id, {
      originalBytes: bytesB,
      updatedAt: h.fake.now() + 1000
    })
    store.checkNow()
    await store.whenIdle()

    const row = h.getRow(p.id)
    assert.equal(row.state, 'waiting')
    assert.equal(row.version, 2)
    assert.equal(row.sha1, sha1Digest(bytesB))
    assert.throws(
      () => store.approve(p.id, 1, 'owner-1'),
      err => err instanceof ControlError &&
        err.status === 409 &&
        err.message === 'review-changed' &&
        err.details.current.state === 'waiting' &&
        err.details.current.version === 2
    )
    assert.equal(h.allPhotos().length, 0)
  })
})
