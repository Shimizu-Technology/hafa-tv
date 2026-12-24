import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inspect } from 'node:util'
import {
  createImmichClient,
  DEFAULT_LIMITS,
  eligible,
  ImmichError,
  normalizeAsset,
  parseStartDate,
  REQUIRED_PERMISSIONS
} from './immich.mjs'
import {
  createFakeImmich,
  makeSyntheticHeic,
  makeSyntheticJpeg,
  makeSyntheticWebp,
  sha1Base64,
  sha1Digest,
  sha256Digest
} from './immich.fixture.mjs'

const START_DAY = '2026-12-23'
const START_ISO = '2026-12-22T14:00:00.000Z'
const SAMPLE_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ht-immich-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(r => setTimeout(r, 10))
  }
  assert.fail('timed out waiting for condition')
}

function makeRawAsset(overrides = {}) {
  const bytes = makeSyntheticJpeg('raw-asset')
  return {
    id: SAMPLE_ID,
    type: 'IMAGE',
    visibility: 'timeline',
    isArchived: false,
    isTrashed: false,
    isOffline: false,
    libraryId: null,
    isEdited: false,
    createdAt: '2026-12-23T01:00:00.000Z',
    updatedAt: '2026-12-23T02:00:00.000Z',
    fileCreatedAt: '2024-11-12T05:30:00.000Z',
    fileModifiedAt: '2024-11-12T05:30:00.000Z',
    localDateTime: '2024-11-12T15:30:00.000Z',
    originalFileName: 'IMG_1001.HEIC',
    originalMimeType: 'image/heic',
    originalPath: '/upload/library/user/IMG_1001.HEIC',
    ownerId: '10000000-0000-4000-8000-000000000001',
    checksum: sha1Base64(bytes),
    exifInfo: {
      make: 'Apple',
      model: 'iPhone 15',
      latitude: 13.4443,
      longitude: 144.7937,
      city: 'Synthetic City'
    },
    people: [{ id: 'p1', name: 'Synthetic Person' }],
    tags: [{ id: 't1', name: 'Synthetic Tag' }],
    thumbhash: 'abc123',
    livePhotoVideoId: null,
    ...overrides
  }
}

test('address, key, start and limits validation', () => {
  const badAddresses = [
    '',
    null,
    undefined,
    1234,
    'https://127.0.0.1:2283',
    'http://localhost:2283',
    'http://[::1]:2283',
    'http://0.0.0.0:2283',
    'http://127.0.0.2:2283',
    'http://192.168.1.10:2283',
    'http://example.com:2283',
    'http://127.0.0.1',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:02283',
    'http://127.0.0.1:2283/',
    'http://127.0.0.1:2283/api',
    'http://127.0.0.1:2283?x=1',
    'http://127.0.0.1:2283#frag',
    'http://user:pass@127.0.0.1:2283',
    ' http://127.0.0.1:2283'
  ]
  for (const address of badAddresses) {
    assert.throws(
      () => createImmichClient({ address, key: 'valid-key', start: START_DAY }),
      err => err instanceof ImmichError && err.code === 'invalid-address',
      `expected address to be rejected: ${String(address)}`
    )
  }

  const badKeys = ['', '   ', 'has space', 'has\r\nheader', 'has\0nul', 'non-ascii-é', null, undefined, 42]
  for (const key of badKeys) {
    assert.throws(
      () => createImmichClient({ address: 'http://127.0.0.1:2283', key, start: START_DAY }),
      err => err instanceof ImmichError && err.code === 'invalid-key'
    )
  }

  // Start date parsing (Guam midnight UTC+10, ISO with tz, Date, epoch ms)
  assert.equal(new Date(parseStartDate('2026-12-23')).toISOString(), '2026-12-22T14:00:00.000Z')
  assert.equal(new Date(parseStartDate('2026-12-24')).toISOString(), '2026-12-23T14:00:00.000Z')
  assert.equal(parseStartDate('2026-12-22T14:00:00Z'), Date.parse('2026-12-22T14:00:00.000Z'))
  assert.equal(parseStartDate(new Date('2026-12-22T14:00:00Z')), Date.parse('2026-12-22T14:00:00.000Z'))
  assert.equal(parseStartDate(1766412000000), 1766412000000)

  for (const badStart of ['', '2026-02-30', '2026-13-01', '2026-12-23T00:00:00', 'not-a-date', NaN, Infinity, null, undefined, new Date('invalid')]) {
    assert.throws(
      () => createImmichClient({ address: 'http://127.0.0.1:2283', key: 'valid-key', start: badStart }),
      err => err instanceof ImmichError && err.code === 'invalid-start'
    )
  }

  for (const badLimits of [
    { unknownLimit: 1 },
    { maxConcurrent: 0 },
    { maxQueue: -1 },
    { checkTimeoutMs: 0 },
    { pageSize: 1001 },
    { maxPages: 0 },
    'bad'
  ]) {
    assert.throws(
      () => createImmichClient({ address: 'http://127.0.0.1:2283', key: 'valid-key', start: START_DAY, limits: badLimits }),
      err => err instanceof ImmichError && err.code === 'invalid-limits'
    )
  }

  assert.equal(DEFAULT_LIMITS.maxConcurrent, 4)
  assert.equal(DEFAULT_LIMITS.maxQueue, 16)
  assert.equal(DEFAULT_LIMITS.checkTimeoutMs, 5_000)
  assert.equal(DEFAULT_LIMITS.searchTimeoutMs, 20_000)
  assert.equal(DEFAULT_LIMITS.imageTimeoutMs, 12_000)
  assert.equal(DEFAULT_LIMITS.downloadTimeoutMs, 60_000)
  assert.equal(DEFAULT_LIMITS.maxImageBytes, 8 * 1024 * 1024)
  assert.equal(DEFAULT_LIMITS.maxOriginalBytes, 40 * 1024 * 1024)
  assert.equal(DEFAULT_LIMITS.pageSize, 250)
  assert.equal(DEFAULT_LIMITS.maxPages, 400)
})

test('checkKey validates exact permissions, version, headers, redirects and failures', async t => {
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  // Exact three permissions (in any order) succeed and return version.
  fake.setKeyPermissions(fake.defaultKey, ['asset.download', 'asset.read', 'asset.view'])
  const client = createImmichClient({ address: fake.address, key: fake.defaultKey, start: START_DAY })
  t.after(() => client.close())

  const info = await client.checkKey()
  assert.equal(info.version, '3.1.0')
  assert.equal(info.major, 3)
  assert.equal(info.minor, 1)
  assert.equal(info.patch, 0)
  assert.equal(info.prerelease, null)
  assert.deepEqual(info.permissions, [...REQUIRED_PERMISSIONS])

  // Key sent ONLY in x-api-key header to /api/api-keys/me, never in query, never to /api/server/version.
  assert.equal(fake.requests.length, 2)
  assert.equal(fake.requests[0].path, '/api/api-keys/me')
  assert.equal(fake.requests[0].headers['x-api-key'], fake.defaultKey)
  assert.deepEqual(fake.requests[0].query, {})
  assert.equal(fake.requests[1].path, '/api/server/version')
  assert.equal(fake.requests[1].headers['x-api-key'], undefined)

  // Refuses 'all', extra permissions, fewer permissions, duplicates, empty permissions.
  const badPermissionSets = [
    [['all'], 'has-all'],
    [['all', 'asset.read', 'asset.view', 'asset.download'], 'has-all'],
    [['asset.read', 'asset.view', 'asset.download', 'album.read'], 'extra-permissions'],
    [['asset.read', 'asset.read', 'asset.view', 'asset.download'], 'extra-permissions'],
    [['asset.read', 'asset.view'], 'missing-permissions'],
    [[], 'missing-permissions']
  ]
  for (const [perms, expectedReason] of badPermissionSets) {
    fake.setKeyPermissions(fake.defaultKey, perms)
    await assert.rejects(
      () => client.checkKey(),
      err => err instanceof ImmichError && err.code === 'key-permissions' && err.reason === expectedReason,
      `expected refusal for permissions ${JSON.stringify(perms)}`
    )
  }

  // Restore good permissions; test bad key (401) and forbidden (403).
  fake.setKeyPermissions(fake.defaultKey, REQUIRED_PERMISSIONS)
  const badKeyClient = createImmichClient({ address: fake.address, key: 'wrong-key-value', start: START_DAY })
  t.after(() => badKeyClient.close())
  await assert.rejects(() => badKeyClient.checkKey(), err => err instanceof ImmichError && err.code === 'key-refused')

  fake.setFault({ endpoint: 'api-key', type: 'broken', status: 403, once: true })
  await assert.rejects(() => client.checkKey(), err => err instanceof ImmichError && err.code === 'key-refused')

  // Redirect refused on api-key and on version.
  fake.setFault({ endpoint: 'api-key', type: 'redirect', status: 302, location: '/api/server/version', once: true })
  await assert.rejects(() => client.checkKey(), err => err instanceof ImmichError && err.code === 'redirect')

  fake.setFault({ endpoint: 'version', type: 'redirect', status: 301, location: '/api/server/version', once: true })
  await assert.rejects(() => client.checkKey(), err => err instanceof ImmichError && err.code === 'redirect')

  // Broken version payload / malformed JSON / 5xx.
  fake.setFault({ endpoint: 'version', type: 'broken', mutateBody: () => ({ major: '3', minor: 1, patch: 0 }), once: true })
  await assert.rejects(() => client.checkKey(), err => err instanceof ImmichError && err.code === 'bad-response')

  fake.setFault({ endpoint: 'api-key', type: 'broken', malformedJson: true, once: true })
  await assert.rejects(() => client.checkKey(), err => err instanceof ImmichError && err.code === 'bad-response')

  fake.setFault({ endpoint: 'version', type: 'broken', status: 503, once: true })
  await assert.rejects(() => client.checkKey(), err => err instanceof ImmichError && err.code === 'unreachable')

  // Prerelease version formatting.
  fake.setVersion({ major: 3, minor: 2, patch: 0, prerelease: 1 })
  const pre = await client.checkKey()
  assert.equal(pre.version, '3.2.0-1')
  assert.equal(pre.prerelease, 1)
})

test('normalizeAsset strips unused fields and rejects any missing or odd field', () => {
  const raw = makeRawAsset({ isEdited: true })
  const normalized = normalizeAsset(raw)
  assert.deepEqual(Object.keys(normalized).sort(), ['added', 'changed', 'edited', 'id', 'sha1', 'taken'])
  assert.equal(normalized.id, SAMPLE_ID)
  assert.match(normalized.sha1, /^sha1:[0-9a-f]{40}$/)
  assert.equal(normalized.added, Date.parse('2026-12-23T01:00:00.000Z'))
  assert.equal(normalized.changed, Date.parse('2026-12-23T02:00:00.000Z'))
  assert.equal(normalized.taken, Date.parse('2024-11-12T15:30:00.000Z'))
  assert.equal(normalized.edited, true)
  // No sensitive or unused metadata survives normalization.
  for (const forbidden of ['originalFileName', 'originalPath', 'exifInfo', 'ownerId', 'people', 'tags', 'thumbhash', 'livePhotoVideoId', 'latitude', 'longitude', 'city']) {
    assert.equal(forbidden in normalized, false)
  }

  // Bad / missing fields all throw bad-response.
  const hexInsteadOfBase64 = 'a'.repeat(40)
  const nineteenBytes = Buffer.alloc(19, 1).toString('base64')
  const thirtyTwoBytes = Buffer.alloc(32, 1).toString('base64')
  const nonCanonicalBase64 = sha1Base64(Buffer.alloc(20, 0)).slice(0, 26) + 'B='

  const malformedCases = [
    null,
    [],
    makeRawAsset({ id: 'not-a-uuid' }),
    makeRawAsset({ id: '../escape' }),
    makeRawAsset({ checksum: hexInsteadOfBase64 }),
    makeRawAsset({ checksum: nineteenBytes }),
    makeRawAsset({ checksum: thirtyTwoBytes }),
    makeRawAsset({ checksum: nonCanonicalBase64 }),
    makeRawAsset({ checksum: undefined }),
    makeRawAsset({ createdAt: '2026-02-30T00:00:00Z' }),
    makeRawAsset({ createdAt: '2026-12-23T00:00:00' }),
    makeRawAsset({ updatedAt: 'invalid' }),
    makeRawAsset({ localDateTime: undefined }),
    makeRawAsset({ isEdited: 'true' }),
    makeRawAsset({ isEdited: undefined }),
    makeRawAsset({ type: 'UNKNOWN' }),
    makeRawAsset({ visibility: 'secret' }),
    makeRawAsset({ isArchived: 0 }),
    makeRawAsset({ isTrashed: null }),
    makeRawAsset({ isOffline: 'no' }),
    makeRawAsset({ libraryId: undefined }),
    makeRawAsset({ libraryId: 7 }),
    makeRawAsset({ originalFileName: null }),
    makeRawAsset({ originalMimeType: '' }),
    makeRawAsset({ exifInfo: 'not-an-object' }),
    makeRawAsset({ exifInfo: { make: 123 } })
  ]
  for (const bad of malformedCases) {
    assert.throws(
      () => normalizeAsset(bad),
      err => err instanceof ImmichError && err.code === 'bad-response'
    )
  }
})

test('eligible enforces the single rule with clear reasons', () => {
  // Eligible JPEG, HEIC, HEIF, exact start boundary, Live Photo still
  assert.deepEqual(eligible(makeRawAsset({ originalMimeType: 'image/jpeg' }), START_DAY), { ok: true })
  assert.deepEqual(eligible(makeRawAsset({ originalMimeType: 'image/heic' }), START_DAY), { ok: true })
  assert.deepEqual(eligible(makeRawAsset({ originalMimeType: 'image/heif' }), START_DAY), { ok: true })
  assert.deepEqual(eligible(makeRawAsset({ createdAt: START_ISO }), START_DAY), { ok: true })
  assert.deepEqual(eligible(makeRawAsset({ livePhotoVideoId: '99999999-9999-4999-8999-999999999999' }), START_DAY), { ok: true })
  // Late backup taken years ago is eligible because createdAt >= start.
  assert.deepEqual(eligible(makeRawAsset({ fileCreatedAt: '2018-05-01T10:00:00.000Z', localDateTime: '2018-05-01T10:00:00.000Z', createdAt: '2026-12-24T00:00:00.000Z' }), START_DAY), { ok: true })

  // Every refusal reason
  assert.deepEqual(eligible(null, START_DAY), { ok: false, reason: 'invalid-asset' })
  assert.deepEqual(eligible(makeRawAsset({ type: 'VIDEO' }), START_DAY), { ok: false, reason: 'not-image' })
  assert.deepEqual(eligible(makeRawAsset({ isTrashed: true }), START_DAY), { ok: false, reason: 'trashed' })
  assert.deepEqual(eligible(makeRawAsset({ visibility: 'locked' }), START_DAY), { ok: false, reason: 'locked' })
  assert.deepEqual(eligible(makeRawAsset({ isArchived: true, visibility: 'archive' }), START_DAY), { ok: false, reason: 'archived' })
  assert.deepEqual(eligible(makeRawAsset({ isArchived: true, visibility: 'timeline' }), START_DAY), { ok: false, reason: 'archived' })
  assert.deepEqual(eligible(makeRawAsset({ visibility: 'hidden' }), START_DAY), { ok: false, reason: 'not-timeline' })
  assert.deepEqual(eligible(makeRawAsset({ isOffline: true }), START_DAY), { ok: false, reason: 'offline' })
  assert.deepEqual(eligible(makeRawAsset({ libraryId: SAMPLE_ID }), START_DAY), { ok: false, reason: 'external-library' })
  assert.deepEqual(eligible(makeRawAsset({ createdAt: '2026-12-22T13:59:59.999Z' }), START_DAY), { ok: false, reason: 'before-start' })
  assert.deepEqual(eligible(makeRawAsset({ originalMimeType: 'image/png' }), START_DAY), { ok: false, reason: 'unsupported-type' })
  assert.deepEqual(eligible(makeRawAsset({ originalMimeType: 'image/webp' }), START_DAY), { ok: false, reason: 'unsupported-type' })
  assert.deepEqual(eligible(makeRawAsset({ originalMimeType: 'image/x-adobe-dng' }), START_DAY), { ok: false, reason: 'unsupported-type' })
  for (const name of ['Screenshot 2026-12-23.jpg', 'Screen Shot 2026-12-23.heic', 'screenshot_01.jpeg', 'SCREENSHOT.JPG']) {
    assert.deepEqual(eligible(makeRawAsset({ originalFileName: name }), START_DAY), { ok: false, reason: 'screenshot' })
  }
  assert.deepEqual(eligible(makeRawAsset({ exifInfo: undefined }), START_DAY), { ok: false, reason: 'no-camera-make' })
  assert.deepEqual(eligible(makeRawAsset({ exifInfo: null }), START_DAY), { ok: false, reason: 'no-camera-make' })
  assert.deepEqual(eligible(makeRawAsset({ exifInfo: { make: null } }), START_DAY), { ok: false, reason: 'no-camera-make' })
  assert.deepEqual(eligible(makeRawAsset({ exifInfo: { make: '   ' } }), START_DAY), { ok: false, reason: 'no-camera-make' })
})

test('searchPage sends pinned v3.1.0 request, handles clock rollback, 300 same-timestamp photos, mid-pass deletion, and page errors', async t => {
  const fake = await createFakeImmich({ now: Date.parse('2026-12-24T12:00:00.000Z') })
  t.after(() => fake.close())

  // Add 300 photos with the exact same timestamp across 2 pages (250 + 50).
  const sharedTime = '2026-12-23T10:00:00.000Z'
  const addedIds = new Set()
  for (let i = 0; i < 300; i++) {
    const p = fake.addPhoto({
      createdAt: sharedTime,
      updatedAt: sharedTime,
      fileCreatedAt: sharedTime,
      localDateTime: '2026-12-23T20:00:00.000Z',
      isEdited: i % 10 === 0
    })
    addedIds.add(p.id)
  }
  // Partner rules: trashed, archived, locked photos must NOT be returned by search.
  fake.addPhoto({ isTrashed: true, createdAt: sharedTime })
  fake.addPhoto({ visibility: 'archive', isArchived: true, createdAt: sharedTime })
  fake.addPhoto({ visibility: 'locked', createdAt: sharedTime })

  const client = createImmichClient({ address: fake.address, key: fake.defaultKey, start: START_DAY })
  t.after(() => client.close())

  const p1 = await client.searchPage({ page: 1 })
  assert.equal(p1.serverTime, Date.parse('2026-12-24T12:00:00.000Z'))
  assert.equal(p1.items.length, 250)
  assert.equal(p1.nextPage, 2)
  assert.equal(p1.items.every(item => typeof item.edited === 'boolean' && item.eligible === true), true)

  // Verify exact pinned v3.1.0 request payload (never withDeleted).
  const req1 = fake.requests.at(-1)
  assert.equal(req1.path, '/api/search/metadata')
  assert.deepEqual(req1.body, {
    type: 'IMAGE',
    visibility: 'timeline',
    withExif: true,
    order: 'asc',
    size: 250,
    page: 1,
    createdAfter: START_ISO
  })
  assert.equal('withDeleted' in req1.body, false)

  // Set server clock BACK before page 2 and confirm Date header reflects rollback.
  fake.setNow(Date.parse('2026-12-24T06:00:00.000Z'))
  const p2 = await client.searchPage({ page: p1.nextPage })
  assert.equal(p2.serverTime, Date.parse('2026-12-24T06:00:00.000Z'))
  assert.equal(p2.items.length, 50)
  assert.equal(p2.nextPage, null)

  const seen = new Set([...p1.items, ...p2.items].map(x => x.id))
  assert.equal(seen.size, 300)
  assert.deepEqual(seen, addedIds)

  // Quick pass sends updatedAfter and picks up newly changed photo.
  const late = fake.addPhoto({
    createdAt: '2026-12-23T01:00:00.000Z',
    updatedAt: '2026-12-24T15:00:00.000Z',
    fileCreatedAt: '2019-01-01T00:00:00.000Z',
    localDateTime: '2019-01-01T10:00:00.000Z'
  })
  const quick = await client.searchPage({ page: 1, updatedAfter: '2026-12-24T14:00:00.000Z' })
  assert.equal(quick.items.length, 1)
  assert.equal(quick.items[0].id, late.id)
  assert.equal(quick.items[0].taken, Date.parse('2019-01-01T10:00:00.000Z'))
  assert.equal(fake.requests.at(-1).body.updatedAfter, '2026-12-24T14:00:00.000Z')

  // Photo deleted between pages (paging by position shifts item 251 into position 250).
  const firstPage = await client.searchPage({ page: 1 })
  const firstPageIds = new Set(firstPage.items.map(i => i.id))
  // Delete the very first photo from page 1 before requesting page 2.
  fake.deletePhoto(firstPage.items[0].id)
  const shiftedPage2 = await client.searchPage({ page: 2 })
  assert.equal(shiftedPage2.items.length, 50) // 301 - 1 deleted = 300 total -> 50 remain at offset 250
  assert.equal(shiftedPage2.nextPage, null)
  for (const item of shiftedPage2.items) {
    assert.equal(firstPageIds.has(item.id), false)
  }

  // Page that doesn't move forward -> page-stalled.
  fake.setFault({ endpoint: 'search', type: 'broken', stalledNextPage: 1, once: true })
  await assert.rejects(() => client.searchPage({ page: 1 }), err => err instanceof ImmichError && err.code === 'page-stalled')

  fake.setFault({ endpoint: 'search', type: 'broken', stalledNextPage: 1, once: true })
  await assert.rejects(() => client.searchPage({ page: 2 }), err => err instanceof ImmichError && err.code === 'page-stalled')

  // Missing or odd field on ONE item fails the ENTIRE page.
  fake.setFault({
    endpoint: 'search',
    type: 'broken',
    once: true,
    mutateBody: payload => {
      payload.assets.items[10].checksum = 'not-valid-base64'
      return payload
    }
  })
  await assert.rejects(() => client.searchPage({ page: 1 }), err => err instanceof ImmichError && err.code === 'bad-response')

  // Bad or missing Date header fails the page.
  fake.setFault({ endpoint: 'search', type: 'broken', badDate: true, once: true })
  await assert.rejects(() => client.searchPage({ page: 1 }), err => err instanceof ImmichError && err.code === 'bad-response')

  fake.setFault({ endpoint: 'search', type: 'broken', missingDate: true, once: true })
  await assert.rejects(() => client.searchPage({ page: 1 }), err => err instanceof ImmichError && err.code === 'bad-response')

  // Max pages enforced (both requested page and returned nextPage).
  const smallPageClient = createImmichClient({
    address: fake.address,
    key: fake.defaultKey,
    start: START_DAY,
    limits: { pageSize: 100, maxPages: 2 }
  })
  t.after(() => smallPageClient.close())
  // Page 2 has nextPage "3" > maxPages (2) -> too-many-pages.
  await assert.rejects(() => smallPageClient.searchPage({ page: 2 }), err => err instanceof ImmichError && err.code === 'too-many-pages')
  await assert.rejects(() => smallPageClient.searchPage({ page: 3 }), err => err instanceof ImmichError && err.code === 'too-many-pages')
  await assert.rejects(() => smallPageClient.searchPage({ page: 0 }), err => err instanceof ImmichError && err.code === 'invalid-page')
})

test('checkPhoto tells apart fine, not-eligible, gone, sharing-off, key-refused, unreachable, and treats 404 as unexpected', async t => {
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  // An older photo (before start) exists in the shared library.
  fake.addPhoto({ createdAt: '2026-01-01T00:00:00.000Z' })
  // Only ONE new photo after start.
  const onlyNew = fake.addPhoto({ createdAt: '2026-12-24T01:00:00.000Z', isEdited: false })
  const screenshot = fake.addPhoto({ createdAt: '2026-12-24T01:00:00.000Z', originalFileName: 'Screenshot 2026-12-24.jpg' })
  const trashed = fake.addPhoto({ createdAt: '2026-12-24T01:00:00.000Z', isTrashed: true })
  const archived = fake.addPhoto({ createdAt: '2026-12-24T01:00:00.000Z', visibility: 'archive', isArchived: true })
  const locked = fake.addPhoto({ createdAt: '2026-12-24T01:00:00.000Z', visibility: 'locked' })

  const client = createImmichClient({ address: fake.address, key: fake.defaultKey, start: START_DAY })
  t.after(() => client.close())

  // Fine, carrying edited flag across live checks.
  const ok1 = await client.checkPhoto(onlyNew.id)
  assert.equal(ok1.status, 'ok')
  assert.equal(ok1.photo.id, onlyNew.id)
  assert.equal(ok1.photo.edited, false)
  assert.equal(ok1.photo.sha1, onlyNew.sha1)

  fake.updatePhoto(onlyNew.id, { isEdited: true })
  const ok2 = await client.checkPhoto(onlyNew.id)
  assert.equal(ok2.status, 'ok')
  assert.equal(ok2.photo.edited, true)

  // Not eligible.
  const notElig = await client.checkPhoto(screenshot.id)
  assert.equal(notElig.status, 'not-eligible')
  assert.equal(notElig.reason, 'screenshot')
  assert.equal(notElig.photo.edited, false)

  // Delete the ONLY new photo (leaving only the pre-start photo).
  // The one-item search MUST have no date filter so this reports 'gone', NOT 'sharing-off'.
  fake.deletePhoto(onlyNew.id)
  fake.deletePhoto(screenshot.id)
  fake.clearRequests()
  const goneRes = await client.checkPhoto(onlyNew.id)
  assert.equal(goneRes.status, 'gone')
  assert.equal(fake.requests.length, 2)
  assert.equal(fake.requests[0].path, `/api/assets/${onlyNew.id}`)
  assert.equal(fake.requests[1].path, '/api/search/metadata')
  assert.equal(fake.requests[1].body.size, 1)
  assert.equal('createdAfter' in fake.requests[1].body, false, 'one-item sharing probe must have no createdAfter')
  assert.equal('updatedAfter' in fake.requests[1].body, false, 'one-item sharing probe must have no updatedAfter')

  // Partner access rules: trashed, archived, locked refused with 400 -> gone while sharing is on.
  assert.equal((await client.checkPhoto(trashed.id)).status, 'gone')
  assert.equal((await client.checkPhoto(archived.id)).status, 'gone')
  assert.equal((await client.checkPhoto(locked.id)).status, 'gone')

  // 'Show in timeline' off: search is empty, yet the photo itself still opens.
  const shown = fake.addPhoto({ createdAt: '2026-12-24T00:30:00.000Z' })
  fake.setShowInTimeline(false)
  assert.equal((await client.searchPage({ page: 1 })).items.length, 0)
  assert.equal((await client.checkPhoto(shown.id)).status, 'ok')
  fake.setShowInTimeline(true)

  // Sharing turned off: 400 on photo + one-item search returns 0 items -> sharing-off.
  fake.setSharingEnabled(false)
  assert.equal((await client.checkPhoto(trashed.id)).status, 'sharing-off')
  fake.setSharingEnabled(true)

  // Owner mode: archived & trashed are readable by GET /api/assets/:id, so eligible() refuses them.
  fake.setMode('owner')
  assert.deepEqual(
    { status: (await client.checkPhoto(archived.id)).status, reason: (await client.checkPhoto(archived.id)).reason },
    { status: 'not-eligible', reason: 'archived' }
  )
  assert.deepEqual(
    { status: (await client.checkPhoto(trashed.id)).status, reason: (await client.checkPhoto(trashed.id)).reason },
    { status: 'not-eligible', reason: 'trashed' }
  )
  fake.setMode('partner')

  // 404 on photo check is unexpected -> fails the call (NOT 'gone').
  fake.setFault({ endpoint: 'asset', type: 'broken', status: 404, once: true })
  await assert.rejects(() => client.checkPhoto(SAMPLE_ID), err => err instanceof ImmichError && err.code === 'bad-response')

  // Key refused (401 / 403).
  fake.setFault({ endpoint: 'asset', type: 'broken', status: 401, once: true })
  assert.equal((await client.checkPhoto(SAMPLE_ID)).status, 'key-refused')

  fake.setFault({ endpoint: 'asset', type: 'broken', status: 403, once: true })
  assert.equal((await client.checkPhoto(SAMPLE_ID)).status, 'key-refused')

  // Unreachable (5xx, dropped connection).
  fake.setFault({ endpoint: 'asset', type: 'broken', status: 502, once: true })
  assert.equal((await client.checkPhoto(SAMPLE_ID)).status, 'unreachable')

  fake.setFault({ endpoint: 'asset', type: 'broken', drop: true, once: true })
  assert.equal((await client.checkPhoto(SAMPLE_ID)).status, 'unreachable')

  // Redirect -> fails with redirect.
  fake.setFault({ endpoint: 'asset', type: 'redirect', status: 302, once: true })
  await assert.rejects(() => client.checkPhoto(SAMPLE_ID), err => err instanceof ImmichError && err.code === 'redirect')

  // Mismatched ID from server -> bad-response.
  const realPhoto = fake.addPhoto({ createdAt: '2026-12-24T01:00:00.000Z' })
  fake.setFault({
    endpoint: 'asset',
    type: 'broken',
    once: true,
    mutateBody: p => ({ ...p, id: SAMPLE_ID })
  })
  await assert.rejects(() => client.checkPhoto(realPhoto.id), err => err instanceof ImmichError && err.code === 'bad-response')

  // Bad UUID input rejected.
  await assert.rejects(() => client.checkPhoto('../etc/passwd'), err => err instanceof ImmichError && err.code === 'invalid-id')
})

test('getPreview and getThumbnail sniff JPEG/WebP bytes, enforce 8 MB ceiling, and distinguish not-ready', async t => {
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  const photo = fake.addPhoto({ createdAt: '2026-12-24T00:00:00.000Z' })
  const webpPreviewPhoto = fake.addPhoto({
    createdAt: '2026-12-24T00:00:00.000Z',
    previewBytes: makeSyntheticWebp('webp-preview'),
    // Lying Content-Type header to prove we sniff bytes, not headers!
    previewContentType: 'image/jpeg'
  })
  const notReady = fake.addPhoto({
    createdAt: '2026-12-24T00:00:00.000Z',
    previewReady: false,
    thumbnailReady: false
  })
  const archived = fake.addPhoto({ createdAt: '2026-12-24T00:00:00.000Z', visibility: 'archive' })

  const client = createImmichClient({
    address: fake.address,
    key: fake.defaultKey,
    start: START_DAY,
    limits: { maxImageBytes: 64 * 1024 }
  })
  t.after(() => client.close())

  // Preview (JPEG) and Thumbnail (WebP default), both send edited=true.
  const prev = await client.getPreview(photo.id)
  assert.equal(prev.type, 'image/jpeg')
  assert.ok(prev.bytes.equals(photo.previewBytes))
  assert.equal(fake.requests.at(-1).url, `/api/assets/${photo.id}/thumbnail?size=preview&edited=true`)

  const thumb = await client.getThumbnail(photo.id)
  assert.equal(thumb.type, 'image/webp')
  assert.ok(thumb.bytes.equals(photo.thumbnailBytes))
  assert.equal(fake.requests.at(-1).url, `/api/assets/${photo.id}/thumbnail?size=thumbnail&edited=true`)

  // Magic-byte sniffing overrides lying Content-Type.
  const webpPrev = await client.getPreview(webpPreviewPhoto.id)
  assert.equal(webpPrev.type, 'image/webp')

  // Not made yet (404) is its own answer ('not-ready').
  await assert.rejects(() => client.getPreview(notReady.id), err => err instanceof ImmichError && err.code === 'not-ready')
  await assert.rejects(() => client.getThumbnail(notReady.id), err => err instanceof ImmichError && err.code === 'not-ready')

  // Refused (400) could be this photo or all sharing, so the caller has to ask checkPhoto().
  await assert.rejects(() => client.getPreview(archived.id), err => err instanceof ImmichError && err.code === 'photo-refused')

  // Wrong type (HTML / PNG even with image/jpeg header) -> 'wrong-type'.
  fake.setFault({ endpoint: 'preview', type: 'wrong-type', contentType: 'image/jpeg', once: true })
  await assert.rejects(() => client.getPreview(photo.id), err => err instanceof ImmichError && err.code === 'wrong-type')

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0])
  fake.setFault({ endpoint: 'thumbnail', type: 'wrong-type', body: pngBytes, contentType: 'image/webp', once: true })
  await assert.rejects(() => client.getThumbnail(photo.id), err => err instanceof ImmichError && err.code === 'wrong-type')

  // Oversized with declared Content-Length AND without Content-Length (chunked).
  fake.setFault({ endpoint: 'preview', type: 'oversized', mode: 'declared', bytes: 80 * 1024, once: true })
  await assert.rejects(() => client.getPreview(photo.id), err => err instanceof ImmichError && err.code === 'too-big')

  fake.setFault({ endpoint: 'preview', type: 'oversized', mode: 'undeclared', bytes: 80 * 1024, once: true })
  await assert.rejects(() => client.getPreview(photo.id), err => err instanceof ImmichError && err.code === 'too-big')

  // Redirect, 5xx, truncated.
  fake.setFault({ endpoint: 'preview', type: 'redirect', status: 307, once: true })
  await assert.rejects(() => client.getPreview(photo.id), err => err instanceof ImmichError && err.code === 'redirect')

  fake.setFault({ endpoint: 'preview', type: 'broken', status: 500, once: true })
  await assert.rejects(() => client.getPreview(photo.id), err => err instanceof ImmichError && err.code === 'unreachable')

  fake.setFault({ endpoint: 'preview', type: 'broken', truncated: true, once: true })
  await assert.rejects(() => client.getPreview(photo.id), err => err instanceof ImmichError && err.code === 'unreachable')
})

test('downloadOriginal streams to 0600 file, verifies SHA-1/SHA-256, catches unready edits, enforces ceiling, and cleans up on every failure', async t => {
  const dir = makeTempDir(t)
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  const heicBytes = makeSyntheticHeic('camera-heic-1')
  const unedited = fake.addPhoto({
    createdAt: '2026-12-24T00:00:00.000Z',
    originalMimeType: 'image/heic',
    originalBytes: heicBytes
  })
  const chunkedUnedited = fake.addPhoto({
    createdAt: '2026-12-24T00:00:00.000Z',
    omitContentLength: true
  })
  const editedPending = fake.addPhoto({
    createdAt: '2026-12-24T00:00:00.000Z',
    isEdited: true,
    editReady: false
  })
  const missingOrig = fake.addPhoto({
    createdAt: '2026-12-24T00:00:00.000Z',
    originalMissing: true
  })

  const client = createImmichClient({
    address: fake.address,
    key: fake.defaultKey,
    start: START_DAY,
    limits: { maxOriginalBytes: 64 * 1024 }
  })
  t.after(() => client.close())

  // 1. Unedited original succeeds, mode 0600, exact SHA-1 & SHA-256, sends edited=true.
  const out1 = join(dir, 'orig-1.heic')
  const res1 = await client.downloadOriginal(unedited.id, out1, { checksum: unedited.sha1, edited: false })
  assert.equal(fake.requests.at(-1).url, `/api/assets/${unedited.id}/original?edited=true`)
  assert.equal(res1.sha1, sha1Digest(heicBytes))
  assert.equal(res1.sha256, sha256Digest(heicBytes))
  assert.equal(res1.bytes, heicBytes.length)
  assert.equal(statSync(out1).mode & 0o777, 0o600)
  assert.ok(readFileSync(out1).equals(heicBytes))

  // Chunked (no Content-Length) download works too.
  const outChunked = join(dir, 'orig-chunked.jpg')
  const resChunked = await client.downloadOriginal(chunkedUnedited.id, outChunked, { checksum: chunkedUnedited.sha1, edited: false })
  assert.equal(resChunked.sha1, chunkedUnedited.sha1)
  assert.equal(statSync(outChunked).mode & 0o777, 0o600)

  // 2. Exclusive creation (O_EXCL): pre-existing file is refused AND NOT deleted!
  const existingFile = join(dir, 'existing.bin')
  writeFileSync(existingFile, 'keep-me')
  await assert.rejects(
    () => client.downloadOriginal(unedited.id, existingFile, { checksum: unedited.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'cannot-write'
  )
  assert.equal(readFileSync(existingFile, 'utf8'), 'keep-me')

  // Symlink target is refused (O_NOFOLLOW) AND NOT touched!
  const symlinkTarget = join(dir, 'sym-target.bin')
  const symlinkPath = join(dir, 'sym-link.bin')
  writeFileSync(symlinkTarget, 'target-intact')
  symlinkSync(symlinkTarget, symlinkPath)
  await assert.rejects(
    () => client.downloadOriginal(unedited.id, symlinkPath, { checksum: unedited.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'cannot-write'
  )
  assert.equal(readFileSync(symlinkTarget, 'utf8'), 'target-intact')

  // The caller must say whether the photo is edited: no guess may let an uncropped original through.
  const outNoEdited = join(dir, 'no-edited.jpg')
  await assert.rejects(
    () => client.downloadOriginal(editedPending.id, outNoEdited, { checksum: editedPending.sha1 }),
    err => err instanceof ImmichError && err.code === 'invalid-options'
  )
  assert.equal(existsSync(outNoEdited), false)

  // 3. Edited photo where Immich falls back to uncropped original -> edit-not-ready & file removed.
  const outEditPending = join(dir, 'edit-pending.jpg')
  await assert.rejects(
    () => client.downloadOriginal(editedPending.id, outEditPending, { checksum: editedPending.sha1, edited: true }),
    err => err instanceof ImmichError && err.code === 'edit-not-ready'
  )
  assert.equal(existsSync(outEditPending), false)

  // Once Immich finishes making the edit, download succeeds with the new hashes!
  fake.updatePhoto(editedPending.id, { editReady: true })
  const outEditDone = join(dir, 'edit-done.jpg')
  const resEdit = await client.downloadOriginal(editedPending.id, outEditDone, { checksum: editedPending.sha1, edited: true })
  assert.equal(resEdit.sha1, editedPending.editedSha1)
  assert.equal(resEdit.sha256, editedPending.editedSha256)
  assert.notEqual(resEdit.sha1, editedPending.sha1)
  assert.ok(readFileSync(outEditDone).equals(editedPending.editedBytes))

  // 4. Unedited photo whose bytes don't match checksum -> damaged & file removed.
  const outDamaged = join(dir, 'damaged.jpg')
  fake.setFault({ endpoint: 'original', type: 'broken', corruptOriginal: true, once: true })
  await assert.rejects(
    () => client.downloadOriginal(unedited.id, outDamaged, { checksum: unedited.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'damaged'
  )
  assert.equal(existsSync(outDamaged), false)

  // 5. Oversized (declared AND undeclared chunked) -> too-big & file removed.
  const outBig1 = join(dir, 'big-declared.jpg')
  fake.setFault({ endpoint: 'original', type: 'oversized', mode: 'declared', bytes: 96 * 1024, once: true })
  await assert.rejects(
    () => client.downloadOriginal(unedited.id, outBig1, { checksum: unedited.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'too-big'
  )
  assert.equal(existsSync(outBig1), false)

  const outBig2 = join(dir, 'big-chunked.jpg')
  fake.setFault({ endpoint: 'original', type: 'oversized', mode: 'undeclared', bytes: 96 * 1024, once: true })
  await assert.rejects(
    () => client.downloadOriginal(unedited.id, outBig2, { checksum: unedited.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'too-big'
  )
  assert.equal(existsSync(outBig2), false)

  // 6. Original missing (404) vs photo refused (400), redirect, truncated, 5xx -> file removed.
  const outMissing = join(dir, 'missing.jpg')
  await assert.rejects(
    () => client.downloadOriginal(missingOrig.id, outMissing, { checksum: missingOrig.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'original-missing'
  )
  assert.equal(existsSync(outMissing), false)

  const outRefused = join(dir, 'refused.jpg')
  fake.setFault({ endpoint: 'original', type: 'broken', status: 400, once: true })
  await assert.rejects(
    () => client.downloadOriginal(unedited.id, outRefused, { checksum: unedited.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'photo-refused'
  )
  assert.equal(existsSync(outRefused), false)

  const outTrunc = join(dir, 'truncated.jpg')
  fake.setFault({ endpoint: 'original', type: 'broken', truncated: true, once: true })
  await assert.rejects(
    () => client.downloadOriginal(unedited.id, outTrunc, { checksum: unedited.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'unreachable'
  )
  assert.equal(existsSync(outTrunc), false)

  const outRedir = join(dir, 'redir.jpg')
  fake.setFault({ endpoint: 'original', type: 'redirect', status: 302, once: true })
  await assert.rejects(
    () => client.downloadOriginal(unedited.id, outRedir, { checksum: unedited.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'redirect'
  )
  assert.equal(existsSync(outRedir), false)
})

test('endless reply hits deadline on every call and leaves no file or open socket', async t => {
  const dir = makeTempDir(t)
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  const photo = fake.addPhoto({ createdAt: '2026-12-24T00:00:00.000Z' })
  const missingId = '99999999-9999-4999-8999-999999999999'

  const client = createImmichClient({
    address: fake.address,
    key: fake.defaultKey,
    start: START_DAY,
    limits: {
      checkTimeoutMs: 60,
      searchTimeoutMs: 60,
      imageTimeoutMs: 60,
      downloadTimeoutMs: 60
    }
  })
  t.after(() => client.close())

  // 1. checkKey endless on /api-keys/me (before headers) & on /server/version (mid-body)
  fake.setFault({ endpoint: 'api-key', type: 'endless', beforeHeaders: true, once: true })
  await assert.rejects(
    () => client.checkKey(),
    err => err instanceof ImmichError && err.code === 'unreachable' && err.reason === 'timeout'
  )

  fake.setFault({ endpoint: 'version', type: 'endless', contentType: 'application/json', initialChunk: '{"major":3', once: true })
  await assert.rejects(
    () => client.checkKey(),
    err => err instanceof ImmichError && err.code === 'unreachable' && err.reason === 'timeout'
  )

  // 2. searchPage endless mid-body
  fake.setFault({ endpoint: 'search', type: 'endless', contentType: 'application/json', initialChunk: '{"assets":', once: true })
  await assert.rejects(
    () => client.searchPage({ page: 1 }),
    err => err instanceof ImmichError && err.code === 'unreachable' && err.reason === 'timeout'
  )

  // 3. checkPhoto endless on /assets/:id AND on 400 fallback search
  fake.setFault({ endpoint: 'asset', type: 'endless', contentType: 'application/json', initialChunk: '{"id":', once: true })
  assert.deepEqual(await client.checkPhoto(photo.id), { status: 'unreachable' })

  fake.setFault({ endpoint: 'search', type: 'endless', beforeHeaders: true, once: true })
  assert.deepEqual(await client.checkPhoto(missingId), { status: 'unreachable' })

  // 4. getPreview & getThumbnail endless after JPEG/WebP prefix
  fake.setFault({
    endpoint: 'preview',
    type: 'endless',
    contentType: 'image/jpeg',
    initialChunk: makeSyntheticJpeg('endless-prev').subarray(0, 20),
    dripMs: 15,
    once: true
  })
  await assert.rejects(
    () => client.getPreview(photo.id),
    err => err instanceof ImmichError && err.code === 'unreachable' && err.reason === 'timeout'
  )

  fake.setFault({
    endpoint: 'thumbnail',
    type: 'endless',
    contentType: 'image/webp',
    initialChunk: makeSyntheticWebp('endless-thumb').subarray(0, 16),
    dripMs: 15,
    once: true
  })
  await assert.rejects(
    () => client.getThumbnail(photo.id),
    err => err instanceof ImmichError && err.code === 'unreachable' && err.reason === 'timeout'
  )

  // 5. downloadOriginal endless while streaming to disk -> removes partial file
  const dlPath = join(dir, 'endless-download.jpg')
  fake.setFault({
    endpoint: 'original',
    type: 'endless',
    contentType: 'image/jpeg',
    initialChunk: Buffer.alloc(4096, 0x55),
    dripMs: 15,
    once: true
  })
  await assert.rejects(
    () => client.downloadOriginal(photo.id, dlPath, { checksum: photo.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'unreachable' && err.reason === 'timeout'
  )

  // Zero leftover files, zero active slots, zero open sockets.
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(client.stats().active, 0)
  assert.equal(client.stats().queued, 0)
  await waitFor(() => fake.openSockets() === 0)
})

test('21 calls at once: 4 active, 16 queued, 21st gets busy, and all 20 complete', async t => {
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  const photo = fake.addPhoto({ createdAt: '2026-12-24T00:00:00.000Z' })
  let startedCount = 0
  let maxObservedConcurrent = 0
  let currentInServer = 0
  const gate = Promise.withResolvers()

  fake.setFault({
    endpoint: 'preview',
    type: 'slow',
    onStart: (_req, res) => {
      startedCount++
      currentInServer++
      if (currentInServer > maxObservedConcurrent) maxObservedConcurrent = currentInServer
      res.once('close', () => { currentInServer-- })
    },
    hold: gate.promise
  })

  const client = createImmichClient({ address: fake.address, key: fake.defaultKey, start: START_DAY })
  t.after(() => client.close())

  const calls = []
  for (let i = 0; i < 20; i++) {
    calls.push(client.getPreview(photo.id))
  }

  // Wait for the 4 active requests to arrive at the server.
  await waitFor(() => startedCount === 4)
  assert.equal(client.stats().active, 4)
  assert.equal(client.stats().queued, 16)
  assert.equal(maxObservedConcurrent, 4)

  // 21st concurrent call is refused immediately with 'busy'.
  await assert.rejects(
    () => client.getPreview(photo.id),
    err => err instanceof ImmichError && err.code === 'busy'
  )

  // Release the gate and confirm all 20 succeed without exceeding 4 concurrent.
  fake.clearFaults()
  gate.resolve()
  const results = await Promise.all(calls)
  assert.equal(results.length, 20)
  assert.equal(results.every(r => r.type === 'image/jpeg'), true)
  assert.equal(maxObservedConcurrent, 4)
  assert.equal(client.stats().active, 0)
  assert.equal(client.stats().queued, 0)
  await waitFor(() => fake.openSockets() === 0)
})

test('abort at each stage frees its place at once and leaves no file or socket', async t => {
  const dir = makeTempDir(t)
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  const photo = fake.addPhoto({ createdAt: '2026-12-24T00:00:00.000Z' })
  const client = createImmichClient({
    address: fake.address,
    key: fake.defaultKey,
    start: START_DAY,
    limits: { maxConcurrent: 2, maxQueue: 2 }
  })
  t.after(() => client.close())

  // Stage 1: pre-aborted signal rejects immediately without touching server or queue.
  const preAborted = new AbortController()
  preAborted.abort()
  fake.clearRequests()
  await assert.rejects(
    () => client.getPreview(photo.id, { signal: preAborted.signal }),
    err => err instanceof ImmichError && err.code === 'aborted'
  )
  assert.equal(fake.requests.length, 0)
  assert.equal(client.stats().active, 0)

  // Fill 2 active slots (held before headers) + 2 queue slots.
  let heldRequests = 0
  const holdGate = Promise.withResolvers()
  fake.setFault({
    endpoint: 'preview',
    type: 'slow',
    onStart: () => { heldRequests++ },
    hold: holdGate.promise
  })

  const activeAc1 = new AbortController()
  const activeAc2 = new AbortController()
  const queuedAc1 = new AbortController()
  const queuedAc2 = new AbortController()

  const pActive1 = client.getPreview(photo.id, { signal: activeAc1.signal })
  const pActive2 = client.getPreview(photo.id, { signal: activeAc2.signal })
  const pQueued1 = client.getPreview(photo.id, { signal: queuedAc1.signal })
  const pQueued2 = client.getPreview(photo.id, { signal: queuedAc2.signal })

  await waitFor(() => heldRequests === 2)
  assert.equal(client.stats().active, 2)
  assert.equal(client.stats().queued, 2)
  // Queue is full right now -> busy.
  await assert.rejects(() => client.getPreview(photo.id), err => err instanceof ImmichError && err.code === 'busy')

  // Stage 2: abort while waiting in queue -> frees queue slot AT ONCE!
  queuedAc1.abort()
  assert.equal(client.stats().queued, 1, 'queue slot must be freed synchronously on abort')
  await assert.rejects(() => pQueued1, err => err instanceof ImmichError && err.code === 'aborted')

  // Because queue slot freed, a replacement queued call is accepted immediately.
  const pReplacement = client.getPreview(photo.id)
  assert.equal(client.stats().queued, 2)

  // Stage 3: abort while waiting for response headers -> frees active slot AT ONCE and starts next queued item!
  activeAc1.abort()
  assert.equal(client.stats().active, 2, 'next queued call takes the freed active slot immediately')
  assert.equal(client.stats().queued, 1)
  await assert.rejects(() => pActive1, err => err instanceof ImmichError && err.code === 'aborted')

  // Release remaining preview calls.
  fake.clearFaults()
  holdGate.resolve()
  const [r2, rq2, rRep] = await Promise.all([pActive2, pQueued2, pReplacement])
  assert.equal(r2.type, 'image/jpeg')
  assert.equal(rq2.type, 'image/jpeg')
  assert.equal(rRep.type, 'image/jpeg')

  // Stage 4: abort mid-body while streaming downloadOriginal to disk -> frees slot at once and deletes partial file!
  const dlPath = join(dir, 'abort-mid-stream.jpg')
  let startedStream = false
  fake.setFault({
    endpoint: 'original',
    type: 'endless',
    contentType: 'image/jpeg',
    initialChunk: Buffer.alloc(8192, 0xaa),
    onStart: () => { startedStream = true },
    once: true
  })

  const streamAc = new AbortController()
  const pDl = client.downloadOriginal(photo.id, dlPath, {
    checksum: photo.sha1,
    edited: false,
    signal: streamAc.signal
  })
  // Wait until the file is created and initial chunk written to disk.
  await waitFor(() => startedStream && existsSync(dlPath) && statSync(dlPath).size >= 8192)
  assert.equal(client.stats().active, 1)

  streamAc.abort()
  assert.equal(client.stats().active, 0, 'active slot must be freed at once on mid-stream abort')
  await assert.rejects(() => pDl, err => err instanceof ImmichError && err.code === 'aborted')
  assert.equal(existsSync(dlPath), false, 'partial file must be removed on abort')
  assert.deepEqual(readdirSync(dir), [])
  await waitFor(() => fake.openSockets() === 0)
})

test('close() cancels active and queued calls, removes partial files, closes sockets, and refuses new calls', async t => {
  const dir = makeTempDir(t)
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  const photo = fake.addPhoto({ createdAt: '2026-12-24T00:00:00.000Z' })
  const client = createImmichClient({
    address: fake.address,
    key: fake.defaultKey,
    start: START_DAY,
    limits: { maxConcurrent: 1, maxQueue: 2 }
  })

  const dlPath = join(dir, 'close-mid-download.jpg')
  fake.setFault({
    endpoint: 'original',
    type: 'endless',
    contentType: 'image/jpeg',
    initialChunk: Buffer.alloc(4096, 0xbb)
  })

  const pActive = client.downloadOriginal(photo.id, dlPath, { checksum: photo.sha1, edited: false })
  const pQueued = client.getPreview(photo.id)
  const activeErr = pActive.then(() => null, err => err)
  const queuedErr = pQueued.then(() => null, err => err)

  await waitFor(() => existsSync(dlPath) && statSync(dlPath).size >= 4096)
  assert.equal(client.stats().active, 1)
  assert.equal(client.stats().queued, 1)

  await client.close()
  assert.equal(client.stats().closed, true)
  assert.equal(client.stats().active, 0)
  assert.equal(client.stats().queued, 0)
  assert.deepEqual(readdirSync(dir), [], 'close() must resolve only after partial download file is removed')

  const eActive = await activeErr
  const eQueued = await queuedErr
  assert.ok(eActive instanceof ImmichError && eActive.code === 'closed')
  assert.ok(eQueued instanceof ImmichError && eQueued.code === 'closed')
  await assert.rejects(() => client.checkKey(), err => err instanceof ImmichError && err.code === 'closed')
  await assert.rejects(() => client.searchPage({ page: 1 }), err => err instanceof ImmichError && err.code === 'closed')
  await assert.rejects(() => client.checkPhoto(photo.id), err => err instanceof ImmichError && err.code === 'closed')
  await assert.rejects(() => client.getPreview(photo.id), err => err instanceof ImmichError && err.code === 'closed')
  await assert.rejects(() => client.downloadOriginal(photo.id, dlPath, { checksum: photo.sha1, edited: false }), err => err instanceof ImmichError && err.code === 'closed')

  await waitFor(() => fake.openSockets() === 0)
})

test('API key and photo IDs never appear in any thrown error, nested cause, inspected client, or printed output', async t => {
  const dir = makeTempDir(t)
  const SECRET_KEY = 'ULTRA-SECRET-IMMICH-KEY-9876543210-XYZ'
  const SECRET_ID = 'deadbeef-1234-4567-89ab-cdef01234567'

  const fake = await createFakeImmich({ key: SECRET_KEY })
  t.after(() => fake.close())

  const photo = fake.addPhoto({ id: SECRET_ID, createdAt: '2026-12-24T00:00:00.000Z', isEdited: true, editReady: false })
  const client = createImmichClient({
    address: fake.address,
    key: SECRET_KEY,
    start: START_DAY,
    limits: {
      maxConcurrent: 1,
      maxQueue: 0,
      checkTimeoutMs: 50,
      searchTimeoutMs: 50,
      imageTimeoutMs: 50,
      downloadTimeoutMs: 50,
      maxImageBytes: 1024,
      maxOriginalBytes: 1024
    }
  })
  t.after(() => client.close())

  const printed = []
  const origStdout = process.stdout.write
  const origStderr = process.stderr.write
  process.stdout.write = (chunk, ...args) => { printed.push(String(chunk)); return origStdout.call(process.stdout, chunk, ...args) }
  process.stderr.write = (chunk, ...args) => { printed.push(String(chunk)); return origStderr.call(process.stderr, chunk, ...args) }
  t.after(() => {
    process.stdout.write = origStdout
    process.stderr.write = origStderr
  })

  function assertRedacted(value, label) {
    const dumps = [
      inspect(value, { depth: 10, showHidden: true }),
      value instanceof Error ? String(value.message) : '',
      value instanceof Error ? String(value.stack ?? '') : '',
      value instanceof Error && 'cause' in value ? inspect(value.cause, { depth: 10, showHidden: true }) : ''
    ]
    try { dumps.push(JSON.stringify(value)) } catch {}
    const combined = dumps.join('\n')
    assert.equal(combined.includes(SECRET_KEY), false, `API key leaked in ${label}`)
    assert.equal(combined.toLowerCase().includes(SECRET_ID), false, `Photo ID leaked in ${label}`)
  }

  // Inspect the client instance itself: key must never be exposed.
  assertRedacted(client, 'client instance')

  const thrown = []
  async function captureThrow(label, fn) {
    try {
      await fn()
      assert.fail(`expected throw for ${label}`)
    } catch (err) {
      thrown.push([label, err])
      assertRedacted(err, label)
      assert.equal('cause' in err, false, `no raw nested cause on ${label}`)
    }
  }

  // Constructor validation errors containing secrets in input.
  await captureThrow('bad-address-with-secret', () => createImmichClient({ address: `http://example.com/${SECRET_KEY}/${SECRET_ID}`, key: SECRET_KEY, start: START_DAY }))
  await captureThrow('bad-key-with-secret', () => createImmichClient({ address: fake.address, key: `${SECRET_KEY}\n`, start: START_DAY }))
  await captureThrow('bad-id-with-secret', () => client.checkPhoto(`bad-${SECRET_ID}`))

  // Operational errors across every method.
  fake.setKeyPermissions(SECRET_KEY, ['all'])
  await captureThrow('key-permissions', () => client.checkKey())
  fake.setKeyPermissions(SECRET_KEY, REQUIRED_PERMISSIONS)

  fake.setFault({ endpoint: 'api-key', type: 'broken', status: 401, once: true })
  await captureThrow('key-refused', () => client.checkKey())

  fake.setFault({ endpoint: 'search', type: 'redirect', status: 302, location: `/${SECRET_ID}`, once: true })
  await captureThrow('redirect', () => client.searchPage({ page: 1 }))

  fake.setFault({ endpoint: 'asset', type: 'broken', status: 404, once: true })
  await captureThrow('checkPhoto-404', () => client.checkPhoto(SECRET_ID))

  fake.setFault({ endpoint: 'preview', type: 'wrong-type', once: true })
  await captureThrow('wrong-type', () => client.getPreview(SECRET_ID))

  fake.setFault({ endpoint: 'preview', type: 'oversized', mode: 'declared', bytes: 2048, once: true })
  await captureThrow('too-big-preview', () => client.getPreview(SECRET_ID))

  fake.setFault({ endpoint: 'preview', type: 'endless', beforeHeaders: true, once: true })
  await captureThrow('timeout-preview', () => client.getPreview(SECRET_ID))

  // Download failures: edit-not-ready, damaged, cannot-write, original-missing, photo-refused, network error.
  const dlPath = join(dir, `${SECRET_ID}.jpg`)
  await captureThrow('edit-not-ready', () => client.downloadOriginal(SECRET_ID, dlPath, { checksum: photo.sha1, edited: true }))

  fake.setFault({ endpoint: 'original', type: 'broken', corruptOriginal: true, once: true })
  await captureThrow('damaged', () => client.downloadOriginal(SECRET_ID, dlPath, { checksum: photo.sha1, edited: false }))

  fake.setFault({ endpoint: 'original', type: 'broken', status: 400, once: true })
  await captureThrow('photo-refused', () => client.downloadOriginal(SECRET_ID, dlPath, { checksum: photo.sha1, edited: false }))

  fake.setFault({ endpoint: 'original', type: 'broken', status: 404, once: true })
  await captureThrow('original-missing', () => client.downloadOriginal(SECRET_ID, dlPath, { checksum: photo.sha1, edited: false }))

  writeFileSync(dlPath, 'exists')
  await captureThrow('cannot-write', () => client.downloadOriginal(SECRET_ID, dlPath, { checksum: photo.sha1, edited: false }))

  // Unreachable port (ECONNREFUSED).
  const closedFake = await createFakeImmich({ key: SECRET_KEY })
  const deadAddress = closedFake.address
  await closedFake.close()
  const deadClient = createImmichClient({ address: deadAddress, key: SECRET_KEY, start: START_DAY })
  t.after(() => deadClient.close())
  await captureThrow('econnrefused', () => deadClient.getPreview(SECRET_ID))

  // Busy & aborted.
  const ac = new AbortController()
  ac.abort()
  await captureThrow('aborted', () => client.getPreview(SECRET_ID, { signal: ac.signal }))

  // Nothing printed to stdout/stderr contained the key or photo ID.
  const allPrinted = printed.join('')
  assert.equal(allPrinted.includes(SECRET_KEY), false, 'API key printed to stdout/stderr')
  assert.equal(allPrinted.toLowerCase().includes(SECRET_ID), false, 'Photo ID printed to stdout/stderr')
  assert.ok(thrown.length >= 15)
})

test('unwritable destination folder fails cleanly with cannot-write and leaves no file', async t => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return
  const dir = makeTempDir(t)
  const lockedDir = join(dir, 'locked')
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  const photo = fake.addPhoto({ createdAt: '2026-12-24T00:00:00.000Z' })
  const client = createImmichClient({ address: fake.address, key: fake.defaultKey, start: START_DAY })
  t.after(() => client.close())

  // Write into a non-existent directory -> cannot-write.
  await assert.rejects(
    () => client.downloadOriginal(photo.id, join(lockedDir, 'out.jpg'), { checksum: photo.sha1, edited: false }),
    err => err instanceof ImmichError && err.code === 'cannot-write'
  )

  // Read-only parent directory -> cannot-write.
  const roDir = join(dir, 'readonly')
  writeFileSync(join(dir, 'keep'), 'ok')
  mkdirSync(roDir, { mode: 0o500 })
  chmodSync(roDir, 0o500)
  try {
    await assert.rejects(
      () => client.downloadOriginal(photo.id, join(roDir, 'blocked.jpg'), { checksum: photo.sha1, edited: false }),
      err => err instanceof ImmichError && err.code === 'cannot-write'
    )
  } finally {
    chmodSync(roDir, 0o700)
  }
})

test('searchPage reports mixed eligibility without leaking raw metadata, and checkPhoto handles fallback search errors and queued timeout', async t => {
  const fake = await createFakeImmich()
  t.after(() => fake.close())

  const good = fake.addPhoto({ createdAt: '2026-12-24T00:00:00.000Z' })
  const shot = fake.addPhoto({ createdAt: '2026-12-24T00:00:01.000Z', originalFileName: 'Screen Shot 2026-12-24.jpg' })
  const png = fake.addPhoto({ createdAt: '2026-12-24T00:00:02.000Z', originalMimeType: 'image/png', originalFileName: 'IMG_02.PNG' })
  const noMake = fake.addPhoto({ createdAt: '2026-12-24T00:00:03.000Z', exifInfo: null })

  const client = createImmichClient({
    address: fake.address,
    key: fake.defaultKey,
    start: START_DAY,
    limits: { maxConcurrent: 1, maxQueue: 1, checkTimeoutMs: 60 }
  })
  t.after(() => client.close())

  const page = await client.searchPage({ page: 1 })
  assert.equal(page.items.length, 4)
  const byId = new Map(page.items.map(item => [item.id, item]))
  assert.equal(byId.get(good.id).eligible, true)
  assert.equal(byId.get(good.id).reason, null)
  assert.equal(byId.get(shot.id).eligible, false)
  assert.equal(byId.get(shot.id).reason, 'screenshot')
  assert.equal(byId.get(png.id).eligible, false)
  assert.equal(byId.get(png.id).reason, 'unsupported-type')
  assert.equal(byId.get(noMake.id).eligible, false)
  assert.equal(byId.get(noMake.id).reason, 'no-camera-make')
  for (const item of page.items) {
    assert.deepEqual(Object.keys(item).sort(), ['added', 'changed', 'edited', 'eligible', 'id', 'reason', 'sha1', 'taken'])
  }

  // checkPhoto 400 fallback search returning 401 -> key-refused; returning 500 -> unreachable.
  const missingId = '77777777-7777-4777-8777-777777777777'
  fake.setFault({ endpoint: 'search', type: 'broken', status: 401, once: true })
  assert.deepEqual(await client.checkPhoto(missingId), { status: 'key-refused' })

  fake.setFault({ endpoint: 'search', type: 'broken', status: 500, once: true })
  assert.deepEqual(await client.checkPhoto(missingId), { status: 'unreachable' })

  // Empty and tiny (< 3 byte) preview replies are refused with wrong-type.
  fake.setFault({ endpoint: 'preview', type: 'wrong-type', body: Buffer.alloc(0), contentType: 'image/jpeg', once: true })
  await assert.rejects(() => client.getPreview(good.id), err => err instanceof ImmichError && err.code === 'wrong-type')
  fake.setFault({ endpoint: 'preview', type: 'wrong-type', body: Buffer.from([0xff, 0xd8]), contentType: 'image/jpeg', once: true })
  await assert.rejects(() => client.getPreview(good.id), err => err instanceof ImmichError && err.code === 'wrong-type')

  // A check that never left our own queue is 'busy': it says nothing about Immich.
  const gate = Promise.withResolvers()
  fake.setFault({ endpoint: 'preview', type: 'slow', hold: gate.promise, once: true })
  const holding = client.getPreview(good.id)
  await assert.rejects(() => client.checkPhoto(good.id), err => err instanceof ImmichError && err.code === 'busy')
  await assert.rejects(() => client.checkKey(), err => err instanceof ImmichError && err.code === 'busy')
  gate.resolve()
  await holding
})

test('no leftover timers, sockets or files remain after failures (clean natural process exit)', async t => {
  const dir = makeTempDir(t)
  const here = dirname(fileURLToPath(import.meta.url))
  const clientUrl = pathToFileURL(join(here, 'immich.mjs')).href
  const fixtureUrl = pathToFileURL(join(here, 'immich.fixture.mjs')).href
  const scriptPath = join(dir, 'hygiene-check.mjs')
  const dlDir = join(dir, 'downloads')
  mkdirSync(dlDir)

  writeFileSync(scriptPath, `
    import { readdirSync } from 'node:fs'
    import { join } from 'node:path'
    import { createImmichClient } from ${JSON.stringify(clientUrl)}
    import { createFakeImmich } from ${JSON.stringify(fixtureUrl)}

    const fake = await createFakeImmich()
    const photo = fake.addPhoto({ createdAt: '2026-12-24T00:00:00.000Z', isEdited: true, editReady: false })
    const client = createImmichClient({
      address: fake.address,
      key: fake.defaultKey,
      start: '2026-12-23',
      limits: { checkTimeoutMs: 40, searchTimeoutMs: 40, imageTimeoutMs: 40, downloadTimeoutMs: 40, maxImageBytes: 256, maxOriginalBytes: 256 }
    })

    // Trigger timeout, redirect, oversized, damaged, edit-not-ready, and abort.
    fake.setFault({ endpoint: 'search', type: 'endless', beforeHeaders: true, once: true })
    await client.searchPage({ page: 1 }).catch(() => {})

    fake.setFault({ endpoint: 'preview', type: 'redirect', once: true })
    await client.getPreview(photo.id).catch(() => {})

    fake.setFault({ endpoint: 'preview', type: 'oversized', mode: 'undeclared', bytes: 2048, once: true })
    await client.getPreview(photo.id).catch(() => {})

    await client.downloadOriginal(photo.id, join(${JSON.stringify(dlDir)}, 'a.jpg'), { checksum: photo.sha1, edited: true }).catch(() => {})

    fake.setFault({ endpoint: 'original', type: 'endless', initialChunk: Buffer.alloc(128, 1), once: true })
    await client.downloadOriginal(photo.id, join(${JSON.stringify(dlDir)}, 'b.jpg'), { checksum: photo.sha1, edited: false }).catch(() => {})

    const ac = new AbortController()
    fake.setFault({ endpoint: 'original', type: 'endless', initialChunk: Buffer.alloc(64, 2), once: true })
    const p = client.downloadOriginal(photo.id, join(${JSON.stringify(dlDir)}, 'c.jpg'), { checksum: photo.sha1, edited: false, signal: ac.signal })
    setTimeout(() => ac.abort(), 15)
    await p.catch(() => {})

    await client.close()
    await fake.close()
    if (readdirSync(${JSON.stringify(dlDir)}).length !== 0) process.exit(2)
    // Intentionally do NOT call process.exit(0): any leaked timer or socket will keep Node alive.
  `)

  const child = spawn(process.execPath, [scriptPath], { stdio: 'inherit' })
  t.after(() => { try { child.kill('SIGKILL') } catch {} })

  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('child process did not exit naturally — leaked timer or socket'))
    }, 5000)
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    })
  })

  assert.equal(exit.code, 0)
  assert.equal(exit.signal, null)
})
