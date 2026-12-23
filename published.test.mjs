import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { webcrypto } from 'node:crypto'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { runInNewContext } from 'node:vm'
import {
  MANIFEST_FILENAME, MAX_MANIFEST_BYTES, MAX_PHOTO_BYTES, MAX_PHOTOS,
  NOW_FILENAME, manifestSetId, parseManifest, parseNowStatus,
  serializeManifest, serializeNowStatus, SHARED_DIR_MODE, SHARED_FILE_MODE
} from './published-manifest.mjs'
import { createNowStatusWriter, createPublishedReader } from './published.mjs'
import { createPublishedFixture, syntheticJpeg, syntheticPhotoId } from './published.fixture.mjs'
import { gridHandler, PHOTO_GRACE } from './proof.mjs'
import { favoritesOperator } from './favorites-operator.mjs'
import { APPROVED_VERSION } from './jellyfin-operator.mjs'
import { supervisedJournal } from './journal.mjs'
import { vmGrid } from './served-grid.fixture.mjs'

const homeJs = readFileSync(new URL('./home.cjs', import.meta.url), 'utf8')
const gridJs = readFileSync(new URL('./grid.cjs', import.meta.url), 'utf8')

const ID1 = syntheticPhotoId(1)
const ID2 = syntheticPhotoId(2)
const ID3 = syntheticPhotoId(3)

function tempDir(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-pub-test-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// --- 1. Manifest & status format tests ---

test('manifest serialization and parsing validate schema, ignore unknown fields, and key setId by SHA-256', () => {
  const empty = serializeManifest({ revision: 0, photos: [] })
  const parsedEmpty = parseManifest(empty)
  assert.deepEqual(parsedEmpty, { v: 1, revision: 0, photos: [], setId: manifestSetId(empty) })

  const bytes1 = serializeManifest({ revision: 42, photos: [ID1, ID2] })
  const bytes2 = serializeManifest({ revision: 42, photos: [ID2, ID1] })
  assert.notEqual(manifestSetId(bytes1), manifestSetId(bytes2), 'same revision with different photos has a different setId')

  // Unknown top-level fields are ignored by readers.
  const future = Buffer.from(JSON.stringify({ v: 1, revision: 42, photos: [ID1], speed: 12, message: { text: 'Hi' } }))
  const parsedFuture = parseManifest(future)
  assert.equal(parsedFuture.revision, 42)
  assert.deepEqual(parsedFuture.photos, [ID1])
  assert.equal(parsedFuture.setId, manifestSetId(future))

  // Max photos (150) succeeds; 151 fails.
  const maxIds = Array.from({ length: MAX_PHOTOS }, (_, i) => syntheticPhotoId(i + 1))
  assert.equal(parseManifest(serializeManifest({ revision: 1, photos: maxIds })).photos.length, MAX_PHOTOS)
  assert.throws(() => serializeManifest({ revision: 1, photos: [...maxIds, syntheticPhotoId(MAX_PHOTOS + 1)] }))

  // Invalid manifests return null.
  const badInputs = [
    Buffer.alloc(0),
    Buffer.from([0xff, 0xfe, 0xfd]),
    Buffer.from('not json'),
    Buffer.from('[]'),
    Buffer.from('null'),
    Buffer.from(JSON.stringify({ v: 2, revision: 1, photos: [] })),
    Buffer.from(JSON.stringify({ v: 1, revision: -1, photos: [] })),
    Buffer.from(JSON.stringify({ v: 1, revision: 1.5, photos: [] })),
    Buffer.from(JSON.stringify({ v: 1, revision: '1', photos: [] })),
    Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: 'nope' })),
    Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: [ID1, ID1] })),
    Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: ['A'.repeat(32)] })),
    Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: ['../' + ID1] })),
    Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: ['short'] })),
    Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: [...maxIds, syntheticPhotoId(999)] })),
    Buffer.concat([Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: [] })), Buffer.alloc(MAX_MANIFEST_BYTES, 0x20)])
  ]
  for (const bad of badInputs) assert.equal(parseManifest(bad), null)
})

test('status now.json format accepts 1 or 2 photos with setId and updatedAt and rejects extra fields', () => {
  const setId = 'a'.repeat(64)
  const one = serializeNowStatus({ setId, photos: [ID1], updatedAt: 1700000000000 })
  assert.deepEqual(parseNowStatus(one), { v: 1, setId, photos: [ID1], updatedAt: 1700000000000 })
  const two = serializeNowStatus({ setId, photos: [ID1, ID2], updatedAt: 1700000001000 })
  assert.deepEqual(parseNowStatus(two), { v: 1, setId, photos: [ID1, ID2], updatedAt: 1700000001000 })
  for (const bad of [
    Buffer.from(JSON.stringify({ v: 1, setId, photos: [], updatedAt: 1 })),
    Buffer.from(JSON.stringify({ v: 1, setId, photos: [ID1, ID2, ID3], updatedAt: 1 })),
    Buffer.from(JSON.stringify({ v: 1, setId, photos: [ID1, ID1], updatedAt: 1 })),
    Buffer.from(JSON.stringify({ v: 1, setId: 'bad', photos: [ID1], updatedAt: 1 })),
    Buffer.from(JSON.stringify({ v: 1, setId, photos: [ID1], updatedAt: 1, extra: true }))
  ]) {
    assert.equal(parseNowStatus(bad), null)
  }
})

// --- 2. Shared-file reader negative tests (injectable IDs, modes, links, sizes, swaps) ---

test('published reader validates owner, group, mode, symlinks, hard links, size limits, and JPEGs', async t => {
  const fx = createPublishedFixture({ photos: [ID1, ID2] })
  t.after(() => fx.cleanup())

  const reader = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid })
  const manifest = await reader.readManifest()
  assert.equal(manifest.setId, fx.setId)
  assert.deepEqual(manifest.photos, [ID1, ID2])
  const bytes = await reader.readPhoto(ID1)
  assert.ok(Buffer.isBuffer(bytes) && bytes.length >= 128)
  assert.equal(await reader.readPhoto('../' + ID1), null)
  assert.equal(await reader.readPhoto(ID3), null)

  // Wrong owner UID and wrong group GID (injectable so they run on Ubuntu and macOS without root).
  const wrongOwner = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid + 1, groupGid: fx.groupGid })
  assert.equal(await wrongOwner.readManifest(), null)
  assert.equal(await wrongOwner.readPhoto(ID1), null)
  const wrongGroup = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid + 1 })
  assert.equal(await wrongGroup.readManifest(), null)
  assert.equal(await wrongGroup.readPhoto(ID1), null)

  // Wrong modes on manifest, photo, photos/, and published/.
  for (const mode of [0o600, 0o644, 0o660]) {
    chmodSync(fx.manifestPath, mode)
    assert.equal(await reader.readManifest(), null, `manifest mode ${mode.toString(8)} must be rejected`)
  }
  chmodSync(fx.manifestPath, SHARED_FILE_MODE)
  assert.ok(await reader.readManifest())

  const p1 = join(fx.photosDir, ID1 + '.jpg')
  for (const mode of [0o600, 0o644, 0o660]) {
    chmodSync(p1, mode)
    assert.equal(await reader.readPhoto(ID1), null, `photo mode ${mode.toString(8)} must be rejected`)
  }
  chmodSync(p1, SHARED_FILE_MODE)
  assert.ok(await reader.readPhoto(ID1))

  for (const mode of [0o700, 0o755, 0o770]) {
    chmodSync(fx.photosDir, mode)
    assert.equal(await reader.readPhoto(ID1), null, `photos/ mode ${mode.toString(8)} must be rejected`)
  }
  chmodSync(fx.photosDir, SHARED_DIR_MODE)

  for (const mode of [0o700, 0o755, 0o770]) {
    chmodSync(fx.dir, mode)
    assert.equal(await reader.readManifest(), null, `published/ mode ${mode.toString(8)} must be rejected`)
    assert.equal(await reader.readPhoto(ID1), null, `published/ mode ${mode.toString(8)} must reject photos`)
  }
  chmodSync(fx.dir, SHARED_DIR_MODE)

  // Hard links (nlink === 2) rejected on manifest and photo.
  const manifestAlias = join(fx.dir, 'manifest-alias.json')
  linkSync(fx.manifestPath, manifestAlias)
  assert.equal(await reader.readManifest(), null, 'hard-linked manifest rejected')
  rmSync(manifestAlias)
  assert.ok(await reader.readManifest())

  const photoAlias = join(fx.photosDir, 'photo-alias.jpg')
  linkSync(p1, photoAlias)
  assert.equal(await reader.readPhoto(ID1), null, 'hard-linked photo rejected')
  rmSync(photoAlias)
  assert.ok(await reader.readPhoto(ID1))

  // Symlinks rejected on manifest, photo, publishedDir, and ancestor.
  const other = tempDir(t)
  const realManifest = join(other, 'm.json')
  writeFileSync(realManifest, readFileSync(fx.manifestPath))
  chmodSync(realManifest, SHARED_FILE_MODE)
  rmSync(fx.manifestPath)
  symlinkSync(realManifest, fx.manifestPath)
  assert.equal(await reader.readManifest(), null, 'symlinked manifest rejected')
  rmSync(fx.manifestPath)
  fx.publish([ID1, ID2])

  const realPhoto = join(other, 'p.jpg')
  writeFileSync(realPhoto, syntheticJpeg('sym'))
  chmodSync(realPhoto, SHARED_FILE_MODE)
  rmSync(p1)
  symlinkSync(realPhoto, p1)
  assert.equal(await reader.readPhoto(ID1), null, 'symlinked photo rejected')
  assert.ok(await reader.readPhoto(ID2), 'sibling valid photo still readable')
  rmSync(p1)
  fx.publish([ID1, ID2])

  const linkedDir = join(other, 'published-link')
  symlinkSync(fx.dir, linkedDir)
  const linkedReader = createPublishedReader({ dir: linkedDir, ownerUid: fx.ownerUid, groupGid: fx.groupGid })
  assert.equal(await linkedReader.readManifest(), null, 'symlinked publishedDir rejected')
  assert.equal(await linkedReader.readPhoto(ID1), null, 'symlinked publishedDir rejects photos')

  const linkedAncestor = join(other, 'ancestor-link')
  symlinkSync(fx.root, linkedAncestor)
  const ancestorReader = createPublishedReader({
    dir: join(linkedAncestor, 'published'), ownerUid: fx.ownerUid, groupGid: fx.groupGid
  })
  assert.equal(await ancestorReader.readManifest(), null, 'ancestor symlink rejected')

  // Oversized manifest (> 64 KiB) and oversized photo (> 4 MiB) and non-JPEG rejected.
  writeFileSync(fx.manifestPath, Buffer.concat([
    Buffer.from('{"v":1,"revision":9,"photos":[],"pad":"'),
    Buffer.alloc(MAX_MANIFEST_BYTES, 0x61),
    Buffer.from('"}')
  ]))
  chmodSync(fx.manifestPath, SHARED_FILE_MODE)
  assert.equal(await reader.readManifest(), null, 'oversized manifest rejected')
  fx.publish([ID1, ID2])

  writeFileSync(p1, Buffer.concat([syntheticJpeg('huge'), Buffer.alloc(MAX_PHOTO_BYTES)]))
  chmodSync(p1, SHARED_FILE_MODE)
  assert.equal(await reader.readPhoto(ID1), null, 'oversized photo rejected')

  writeFileSync(p1, Buffer.from('<svg/>'))
  chmodSync(p1, SHARED_FILE_MODE)
  assert.equal(await reader.readPhoto(ID1), null, 'non-JPEG rejected')

  // Directory in place of photo file rejected.
  rmSync(p1)
  mkdirSync(p1, { mode: SHARED_DIR_MODE })
  chmodSync(p1, SHARED_DIR_MODE)
  assert.equal(await reader.readPhoto(ID1), null, 'directory in place of photo rejected')
})

test('published reader rejects a file or directory swapped during a read', async t => {
  const fx = createPublishedFixture({ photos: [ID1, ID2] })
  t.after(() => fx.cleanup())

  // Swap manifest.json mid-read (right after open, before read finishes).
  let swappedManifest = false
  const swapManifestFs = {
    ...fsPromises,
    async open(path, flags) {
      const fh = await fsPromises.open(path, flags)
      if (path === fx.manifestPath && !swappedManifest) {
        swappedManifest = true
        const tmp = join(fx.dir, '.swap.tmp')
        writeFileSync(tmp, serializeManifest({ revision: 99, photos: [ID2] }))
        chmodSync(tmp, SHARED_FILE_MODE)
        renameSync(tmp, fx.manifestPath)
      }
      return fh
    }
  }
  const reader1 = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid, fs: swapManifestFs })
  assert.equal(await reader1.readManifest(), null, 'manifest swapped during read is rejected')
  // Subsequent clean read sees the new manifest.
  const next = await reader1.readManifest()
  assert.equal(next.revision, 99)
  assert.deepEqual(next.photos, [ID2])

  // Swap a photo file mid-read.
  let swappedPhoto = false
  const photoPath = join(fx.photosDir, ID2 + '.jpg')
  const swapPhotoFs = {
    ...fsPromises,
    async open(path, flags) {
      const fh = await fsPromises.open(path, flags)
      if (path === photoPath && !swappedPhoto) {
        swappedPhoto = true
        const origRead = fh.read.bind(fh)
        fh.read = async (...args) => {
          const result = await origRead(...args)
          const tmp = join(fx.photosDir, '.swap-photo.tmp')
          writeFileSync(tmp, syntheticJpeg('replacement'))
          chmodSync(tmp, SHARED_FILE_MODE)
          renameSync(tmp, photoPath)
          return result
        }
      }
      return fh
    }
  }
  const reader2 = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid, fs: swapPhotoFs })
  assert.equal(await reader2.readPhoto(ID2), null, 'photo swapped during read is rejected')

  // File growing past size limit during read (fstat initially under limit, read returns more).
  const growFs = {
    ...fsPromises,
    async open(path, flags) {
      const fh = await fsPromises.open(path, flags)
      if (path === fx.manifestPath) {
        fh.read = async (buf, offset, length) => {
          buf.fill(0x20, offset, offset + length)
          return { bytesRead: length, buffer: buf }
        }
      }
      return fh
    }
  }
  const reader3 = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid, fs: growFs })
  assert.equal(await reader3.readManifest(), null, 'file growing past limit mid-read is rejected')
})

// --- 3. Status writer ("On TV now") tests ---

test('now status writer creates 0640 file atomically under umask 077, serializes clear, and refuses unsafe dirs', async t => {
  const fx = createPublishedFixture({ photos: [ID1, ID2], withStatus: true })
  t.after(() => fx.cleanup())
  const nowPath = join(fx.statusDir, NOW_FILENAME)

  const prevUmask = process.umask(0o077)
  t.after(() => process.umask(prevUmask))

  const writer = createNowStatusWriter({ dir: fx.statusDir, ownerUid: fx.ownerUid, groupGid: fx.groupGid })
  const ok = await writer.update(fx.setId, [ID1, ID2], 1700000005000)
  assert.equal(ok, true)
  const st = statSync(nowPath)
  assert.equal(st.mode & 0o7777, SHARED_FILE_MODE, 'explicit mode 0640 despite umask 077')
  assert.equal(st.gid, fx.groupGid)
  assert.equal(st.nlink, 1)
  assert.deepEqual(parseNowStatus(readFileSync(nowPath)), {
    v: 1, setId: fx.setId, photos: [ID1, ID2], updatedAt: 1700000005000
  })

  // Rapid update followed by clear never leaves a stale file behind.
  const p1 = writer.update(fx.setId, [ID1], 1700000006000)
  const p2 = writer.clear()
  await Promise.all([p1, p2])
  assert.equal(existsSync(nowPath), false)

  // Unsafe status directory (wrong mode) is refused cleanly without throwing.
  chmodSync(fx.statusDir, 0o755)
  assert.equal(await writer.update(fx.setId, [ID1], 1700000007000), false)
  assert.equal(existsSync(nowPath), false)
  chmodSync(fx.statusDir, SHARED_DIR_MODE)

  // Symlinked now.json is refused on clear.
  const target = join(fx.root, 'outside.txt')
  writeFileSync(target, 'keep')
  symlinkSync(target, nowPath)
  assert.equal(await writer.clear(), false)
  assert.equal(readFileSync(target, 'utf8'), 'keep')
})

// --- 4. TV host (proof.mjs) tests in published mode with fake clocks ---

function hostHarness(t, { photos = [ID1, ID2], wrapReader, withStatus = true } = {}) {
  const fx = createPublishedFixture({ photos, withStatus })
  t.after(() => fx.cleanup())
  const host = 'tv.example.test:8754', tv = '192.0.2.10'
  let now = 0, wall = 1700000000000, live = true, session = 'sess-1'
  const replies = {}
  const trial = {
    live: () => live ? session : null,
    begin: () => live ? { id: 'syn', challenge: 'c' } : null,
    submit: async packet => packet[0] in replies ? replies[packet[0]] : { state: 'active', challenge: 'next' },
    comparison: () => 'abcdabcdabcd'
  }
  const baseReader = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid })
  const published = wrapReader ? wrapReader(baseReader, fx) : baseReader
  const nowStatus = withStatus
    ? createNowStatusWriter({ dir: fx.statusDir, ownerUid: fx.ownerUid, groupGid: fx.groupGid })
    : undefined
  // Provide a non-empty legacy photos map to prove published mode NEVER reads it.
  const legacy = { assets: new Map([['/photos/0', ['image/jpeg', syntheticJpeg('legacy')]]]) }
  const serve = gridHandler(host, tv, trial, () => {}, {
    photos: legacy, published, nowStatus, clock: () => now, wallClock: () => wall
  })

  async function get(url) {
    const headers = {}
    let status = 200, body
    await serve({ url, method: 'GET', headers: { host }, socket: { encrypted: true, remoteAddress: tv } }, {
      setHeader(k, v) { headers[k.toLowerCase()] = v }, writeHead(code) { status = code }, end(data) { body = data }
    })
    return { status, headers, body }
  }
  async function post(url, value, key) {
    const headers = {}
    let status = 200, body
    const req = {
      url, method: 'POST', socket: { encrypted: true, remoteAddress: tv },
      headers: { host, origin: 'https://' + host, 'content-type': 'application/json', ...(key ? { 'x-hafa-photos': key } : {}) },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(value)) }
    }
    await serve(req, {
      setHeader(k, v) { headers[k.toLowerCase()] = v }, writeHead(code) { status = code }, end(d) { body = d },
      writable: true, socket: { writable: true }
    })
    return { status, headers, body, key: headers['x-hafa-photos'], count: headers['x-hafa-photo-count'] }
  }
  const readNow = () => {
    const p = join(fx.statusDir, NOW_FILENAME)
    return existsSync(p) ? parseNowStatus(readFileSync(p)) : null
  }
  return {
    fx, serve, replies, get, post, readNow,
    event: (name, key) => post('/event', [name, null, 'c2ln'], key),
    photo: (key, i = 0) => get('/photos/' + key + '/' + i),
    get now() { return now }, set now(v) { now = v },
    get wall() { return wall }, set wall(v) { wall = v },
    get live() { return live }, set live(v) { live = v },
    get session() { return session }, set session(v) { session = v }
  }
}

test('host reads manifest live, ignores legacy photos, retires keys on set change, handles missing/bad files and now.json', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2] })

  // GET / does not inject legacy photo count.
  const html = (await h.get('/')).body
  assert.doesNotMatch(html, /data-photos=/)

  // First heartbeat gets key bound to set 1.
  const r1 = await h.event('pulse')
  assert.equal(r1.count, '2')
  assert.match(r1.key, /^[0-9a-f]{32}$/)
  assert.equal(h.readNow(), null, 'no status before a photo is served')

  // Serving photo 0 and 1 updates now.json with last two IDs.
  const p0 = await h.photo(r1.key, 0)
  assert.equal(p0.status, 200)
  assert.deepEqual(h.readNow(), { v: 1, setId: h.fx.setId, photos: [ID1], updatedAt: h.wall })

  h.wall += 2000
  const p1 = await h.photo(r1.key, 1)
  assert.equal(p1.status, 200)
  assert.deepEqual(h.readNow(), { v: 1, setId: h.fx.setId, photos: [ID1, ID2], updatedAt: h.wall })

  // Valid heartbeat with unchanged set refreshes now.json updatedAt (keeps single/steady photo fresh).
  h.now += 2000
  h.wall += 2000
  const r1b = await h.event('pulse', r1.key)
  assert.equal(r1b.key, r1.key)
  assert.equal(h.readNow().updatedAt, h.wall)

  // Publish new manifest removing ID1 and adding ID3 -> old key immediately returns 404!
  h.fx.publish([ID2, ID3], { prune: true })
  assert.equal((await h.photo(r1.key, 0)).status, 404, 'old key refused as soon as manifest changes')
  assert.equal(h.readNow(), null, 'now.json cleared when set ID changes')

  // Next heartbeat gets a new key and serves the new set.
  const r2 = await h.event('pulse', r1.key)
  assert.notEqual(r2.key, r1.key)
  assert.equal(r2.count, '2')
  assert.equal((await h.photo(r2.key, 1)).status, 200)
  assert.deepEqual(h.readNow().photos, [ID3])

  // Corrupting one JPEG answers 404 for that photo while the other still serves 200.
  writeFileSync(join(h.fx.photosDir, ID2 + '.jpg'), Buffer.from('corrupt'))
  chmodSync(join(h.fx.photosDir, ID2 + '.jpg'), SHARED_FILE_MODE)
  assert.equal((await h.photo(r2.key, 0)).status, 404)
  assert.equal((await h.photo(r2.key, 1)).status, 200)

  // Missing/corrupt manifest: no key, count 0, clears now.json; restoring manifest restores photos.
  writeFileSync(h.fx.manifestPath, 'broken json')
  chmodSync(h.fx.manifestPath, SHARED_FILE_MODE)
  const bad = await h.event('pulse', r2.key)
  assert.equal(bad.key, undefined)
  assert.equal(bad.count, '0')
  assert.equal(h.readNow(), null)
  assert.equal((await h.photo(r2.key, 1)).status, 404)

  h.fx.publish([ID1])
  const restored = await h.event('pulse', r2.key)
  assert.match(restored.key, /^[0-9a-f]{32}$/)
  assert.equal(restored.count, '1')
  assert.equal((await h.photo(restored.key, 0)).status, 200)
  assert.deepEqual(h.readNow().photos, [ID1])

  // Session expiry via sync() clears now.json and retires grant.
  h.now += PHOTO_GRACE
  await h.serve.sync()
  assert.equal(h.readNow(), null)
  assert.equal((await h.photo(restored.key, 0)).status, 404)
})

test('revision, expiry, or session changing during a photo disk read blocks sending bytes', async t => {
  let pausePhoto = null
  const h = hostHarness(t, {
    photos: [ID1, ID2],
    wrapReader: base => ({
      readManifest: () => base.readManifest(),
      async readPhoto(id) {
        const bytes = await base.readPhoto(id)
        if (pausePhoto) await new Promise(resolve => { pausePhoto = resolve })
        return bytes
      }
    })
  })

  const waitPaused = async () => {
    const end = Date.now() + 2000
    while (typeof pausePhoto !== 'function') {
      assert(Date.now() < end, 'expected readPhoto to pause')
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  // Case 1: Revision changes while photo bytes are being read from disk.
  const r1 = await h.event('pulse')
  pausePhoto = true
  const inFlight1 = h.photo(r1.key, 0)
  await waitPaused()
  h.fx.publish([ID2], { prune: true })
  pausePhoto()
  pausePhoto = null
  const res1 = await inFlight1
  assert.equal(res1.status, 404, 'must refuse photo when manifest changed mid-read')
  assert.equal(res1.body, undefined)
  assert.equal(h.readNow(), null)

  // Case 2: Grant expires while photo bytes are being read from disk.
  const r2 = await h.event('pulse')
  pausePhoto = true
  const inFlight2 = h.photo(r2.key, 0)
  await waitPaused()
  h.now += PHOTO_GRACE
  pausePhoto()
  pausePhoto = null
  assert.equal((await inFlight2).status, 404, 'must refuse photo when grant expired mid-read')

  // Case 3: Session ends while photo bytes are being read from disk.
  const r3 = await h.event('pulse')
  pausePhoto = true
  const inFlight3 = h.photo(r3.key, 0)
  await waitPaused()
  h.session = 'sess-2'
  pausePhoto()
  pausePhoto = null
  assert.equal((await inFlight3).status, 404, 'must refuse photo when session changed mid-read')
})

test('a late heartbeat delayed in manifest read cannot issue a key or disturb its successor grant', async t => {
  const waiters = []
  const h = hostHarness(t, {
    photos: [ID1, ID2],
    wrapReader: base => ({
      readPhoto: id => base.readPhoto(id),
      async readManifest() {
        const manifest = await base.readManifest()
        if (waiters.length) {
          const gate = waiters.shift()
          await gate
        }
        return manifest
      }
    })
  })

  // Establish session 1 grant.
  const r1 = await h.event('pulse')
  assert.equal((await h.photo(r1.key, 0)).status, 200)

  // Start a heartbeat for session 1 that stalls in readManifest.
  let releaseLate
  waiters.push(new Promise(resolve => { releaseLate = resolve }))
  const latePulse = h.event('pulse', r1.key)
  await new Promise(resolve => setImmediate(resolve))

  // Session 2 replaces session 1 and gets its own grant.
  h.session = 'sess-2'
  const r2 = await h.event('pulse')
  assert.match(r2.key, /^[0-9a-f]{32}$/)
  assert.notEqual(r2.key, r1.key)
  assert.equal((await h.photo(r2.key, 1)).status, 200)

  // Now session 1's late heartbeat finishes reading the manifest.
  releaseLate()
  const lateResult = await latePulse
  assert.equal(lateResult.key, undefined, 'late heartbeat from retired session receives no key')
  assert.equal((await h.photo(r2.key, 1)).status, 200, 'successor grant stays intact')
  assert.deepEqual(h.readNow().photos, [ID2], 'successor now.json stays intact')

  // Same session: overlapping slower heartbeat with stale manifest cannot overwrite newer heartbeat grant.
  let releaseStale
  waiters.push(new Promise(resolve => { releaseStale = resolve }))
  const stalePulse = h.event('pulse', r2.key)
  await new Promise(resolve => setImmediate(resolve))

  h.fx.publish([ID3])
  const freshPulse = await h.event('pulse', r2.key)
  assert.notEqual(freshPulse.key, r2.key)
  assert.equal(freshPulse.count, '1')

  releaseStale()
  const staleRes = await stalePulse
  assert.equal(staleRes.key, undefined, 'stale overlapping heartbeat gets no key')
  assert.equal((await h.photo(freshPulse.key, 0)).status, 200, 'newer manifest grant stays intact')
})

// --- 5. Page (home.cjs + grid.cjs) fake-clock lease and rotation tests ---

function browserHarness({ rotate = 8000, decode = null, onEvent = null } = {}) {
  const names = ['Jellyfin', 'YouTube', 'Disney+', 'Netflix', 'Hulu', 'Spotify', 'Peacock']
  const tiles = names.map(name => ({ name, enabled: true, reason: '' }))
  const origin = 'https://tv.example.test:8754'
  const id = 'syn-session'
  const handlers = {}, timers = new Map(), layers = [], images = [], events = []
  let time = 0, seq = 0, challenge = 'c0', pubKey = null, errors = []

  const backdropHost = {
    appendChild(node) { node.parentNode = backdropHost; layers.push(node) },
    removeChild(node) { const i = layers.indexOf(node); if (i >= 0) layers.splice(i, 1); node.parentNode = null },
    replaceChild(node, old) { const i = layers.indexOf(old); if (i >= 0) layers[i] = node; node.parentNode = backdropHost }
  }
  const elements = {
    clock: {}, status: {}, check: {}, focused: {},
    'proof-trial': { getAttribute: () => null },
    backdrop: backdropHost
  }
  const on = (name, fn, capture) => {
    const list = handlers[name] ||= []
    if (capture) list.unshift(fn)
    else list.push(fn)
  }
  const buttons = names.map(name => ({
    textContent: name,
    setAttribute(k, v) { this[k] = v },
    addEventListener(k, fn) { this[k + 'Listener'] = fn },
    focus() { document.activeElement = this; this.onfocus(); this.focusListener?.() }
  }))
  const document = {
    hidden: false, body: { className: '' },
    addEventListener: on,
    getElementById: name => elements[name],
    querySelector: sel => sel === 'main' ? elements['proof-trial'] : null,
    querySelectorAll: sel => sel === 'nav button' ? buttons : [],
    createElement: tag => ({ tag, children: [], style: {}, appendChild(c) { this.children.push(c); c.parentNode = this }, getContext: () => ({ drawImage() {} }) })
  }
  class FakeImage {
    constructor() {
      this.style = {}
      this.className = ''
      if (decode) this.decode = () => decode(this)
      images.push(this)
    }
    removeAttribute(name) { delete this[name] }
  }
  let responsePlan = () => ({ key: 'a'.repeat(32), count: 3 })
  async function fetch(path, options) {
    try {
      const body = JSON.parse(options.body)
      if (path === '/begin') {
        return { ok: true, headers: { get: () => null }, json: async () => ({ id, challenge, tiles }) }
      }
      const [event, pub] = body
      if (event === 'focus') pubKey = pub
      events.push(event)
      challenge = 'c' + events.length
      if (names.includes(event)) {
        return { ok: true, headers: { get: () => null }, json: async () => ({ state: 'simulated' }) }
      }
      if (event === 'focus') {
        return { ok: true, headers: { get: () => null }, json: async () => ({ state: 'comparing', challenge }) }
      }
      const plan = onEvent ? await onEvent(event, options.headers['X-Hafa-Photos'] ?? null) : responsePlan(event)
      if (plan.rawReply !== undefined) {
        return {
          ok: true,
          headers: { get: n => n === 'X-Hafa-Photos' ? (plan.key ?? null) : n === 'X-Hafa-Photo-Count' ? (plan.count ?? null) : null },
          json: async () => plan.rawReply
        }
      }
      return {
        ok: true,
        headers: {
          get: n => n === 'X-Hafa-Photos' ? (plan.key ?? null)
            : n === 'X-Hafa-Photo-Count' ? (plan.count === undefined ? null : String(plan.count))
            : null
        },
        json: async () => ({ state: 'active', challenge })
      }
    } catch (e) { errors.push(e); throw e }
  }
  const win = {
    isSecureContext: true, crypto: webcrypto, addEventListener: on,
    hafaPhotoTiming: { rotate },
    matchMedia: () => ({ matches: false })
  }
  const ctx = {
    window: win, document, Image: FakeImage, location: { origin },
    btoa, TextEncoder, fetch, performance: { now: () => time },
    Math: Object.assign(Object.create(Math), { random: () => 0 }),
    setTimeout(fn, ms) { timers.set(++seq, { fn, at: time + ms }); return seq },
    clearTimeout(n) { timers.delete(n) }, setInterval() {}
  }
  runInNewContext(homeJs, ctx)
  runInNewContext(gridJs, ctx)

  function advance(ms) {
    const end = time + ms
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > end) break
      timers.delete(next[0])
      time = next[1].at
      next[1].fn()
    }
    time = end
  }
  async function until(pred) {
    const deadline = Date.now() + 3000
    while (!pred()) {
      if (errors.length) throw errors[0]
      assert(Date.now() < deadline, 'browser harness timed out')
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  function emit(type, props = {}) {
    let stopped = false
    const ev = { ...props, preventDefault() {}, stopImmediatePropagation() { stopped = true } }
    for (const fn of handlers[type] || []) { fn(ev); if (stopped) break }
  }
  return {
    images, layers, events, buttons, document, elements,
    get time() { return time },
    hasTimerAt: at => [...timers.values()].some(tm => tm.at === at),
    jump(ms) { time += ms },
    advance, until,
    setPlan(fn) { responsePlan = fn },
    shown: () => layers.filter(n => n.className === 'on'),
    press(key) { emit('keydown', { key }); emit('keyup', { key }) },
    async heartbeat(ms = 2000) {
      advance(ms)
      await until(() => [...timers.values()].some(tm => tm.at === time + 2000))
    },
    async activate() {
      await until(() => events.includes('focus') && [...timers.values()].some(tm => tm.at === 500))
      advance(500)
      await until(() => elements.check.textContent?.includes('Test only') &&
        [...timers.values()].some(tm => tm.at === time + 2000))
    }
  }
}

test('page enforces 8s photo lease from heartbeat send time: late reply, hanging heartbeat, and tiles stay usable', async () => {
  const K1 = '1'.repeat(32)
  const K2 = '2'.repeat(32)
  let mode = 'normal', releaseHang = null, releaseLate = null
  const b = browserHarness({
    onEvent: async () => {
      if (mode === 'delay-5s') {
        await new Promise(resolve => { releaseLate = resolve })
        return { key: K1, count: 2 }
      }
      if (mode === 'delay-8.5s') {
        await new Promise(resolve => { releaseLate = resolve })
        return { key: K1, count: 2 }
      }
      if (mode === 'hang') {
        await new Promise(resolve => { releaseHang = resolve })
        return { key: K2, count: 2 }
      }
      return { key: mode === 'k2' ? K2 : K1, count: 2 }
    }
  })

  // 1. Reply delayed 5s from send time keeps photos only until sendTime + 8000 (3s after arrival), not arrival + 8000.
  mode = 'delay-5s'
  await b.until(() => b.events.includes('focus') && b.hasTimerAt(500))
  b.advance(500) // sends first pulse at t=500 -> lease ends at t=8500
  await b.until(() => releaseLate !== null)
  b.advance(5000) // t=5500
  mode = 'hang'
  releaseLate()
  releaseLate = null
  await b.until(() => b.images.length === 1 && b.hasTimerAt(7500))
  b.images[0].onload()
  assert.equal(b.shown().length, 1, 'photo shows while inside lease')

  // Next heartbeat fires at t=7500 (5500 + 2000) and hangs!
  b.advance(2000) // t=7500
  await b.until(() => releaseHang !== null)
  assert.equal(b.shown().length, 1, 'photo still shown at t=7500')

  // At t=8499 (just before sendTime 500 + 8000 = 8500): still visible.
  b.advance(999) // t=8499
  assert.equal(b.shown().length, 1)

  // At t=8500 (8s from send time of last valid reply): photos CLEAR, while launcher watchdog (5500 + 9000 = 14500) is still alive!
  b.advance(1) // t=8500
  assert.equal(b.layers.length, 0, 'photos cleared at 8s from heartbeat send time')
  assert.equal(b.shown().length, 0)

  // Tiles remain usable after photo lease lapse!
  b.press('ArrowRight')
  assert.equal(b.document.activeElement, b.buttons[1], 'tiles stay usable after photos clear')
  b.press('ArrowLeft')

  // Unblock hanging heartbeat so it arrives at t=14400 (still < 14500 launcher watchdog,
  // but sent at t=7500 -> lease ended at t=15500? Wait: let's test reply arriving AFTER its own lease!).
  b.advance(5900) // t=14400 (< 14500) -> wait: sentAt=7500 so 7500+8000=15500. Let's test explicit >8s delay separately!
  mode = 'k2'
  releaseHang()
  releaseHang = null
  await b.until(() => b.images.some(img => img.src && img.src.startsWith('/photos/' + K2 + '/')))

  // 2. Reply arriving 8.1s after send time (before 9s launcher watchdog) is refused for photos before reaching backdrop!
  let mode2 = 'delay-8.1s', releaseLate2 = null
  const b2 = browserHarness({
    onEvent: async () => {
      if (mode2 === 'delay-8.1s') {
        await new Promise(resolve => { releaseLate2 = resolve })
        return { key: K1, count: 3 }
      }
      return { key: K2, count: 2 }
    }
  })
  await b2.until(() => b2.events.includes('focus') && b2.hasTimerAt(500))
  b2.advance(500) // focus reply was at t=0, pulse sent at t=500 -> lease ends at t=8500, watchdog at 9000
  await b2.until(() => releaseLate2 !== null)
  b2.advance(8100) // t=8600 (> 8500 lease end, < 9000 contact+9000 watchdog!)
  releaseLate2()
  releaseLate2 = null
  await b2.until(() => b2.elements.check.textContent?.includes('Test only') && b2.hasTimerAt(10600))
  assert.equal(b2.images.length, 0, 'expired reply refused before reaching backdrop')
  assert.equal(b2.layers.length, 0)
  // Launcher tiles are still usable, and the next timely heartbeat restores photos!
  b2.press('ArrowRight')
  assert.equal(b2.document.activeElement, b2.buttons[1])
  mode2 = 'normal'
  b2.advance(2000)
  await b2.until(() => b2.images.length === 1)
  assert.ok(b2.images[0].src.startsWith('/photos/' + K2 + '/'))
})

test('page checks deadline and key on decode, handles hiding during fade/preload, 5s & 60s speeds, and zero/restored counts', async () => {
  const K1 = '1'.repeat(32), K2 = '2'.repeat(32), K3 = '3'.repeat(32)

  // 1. Decode finishing after lease ended (even if clock jumped without timer firing) or after key changed.
  const decoders = []
  let plan = { key: K1, count: 3 }
  const b1 = browserHarness({
    decode: () => new Promise(resolve => decoders.push(resolve)),
    onEvent: async () => plan
  })
  await b1.activate()
  assert.equal(b1.images.length, 1)
  b1.images[0].onload()
  // Key changes while image 0 is decoding -> old decode resolves and must not show.
  plan = { key: K2, count: 2 }
  b1.advance(2000)
  await b1.until(() => b1.images.length === 2)
  decoders.shift()()
  await Promise.resolve()
  assert.equal(b1.shown().length, 0, 'decode for retired key never shows')

  // Image 1 (under K2) starts decoding; clock jumps past lease (without firing leaseTimer) -> decode resolves and must not show!
  b1.images[1].onload()
  b1.jump(8500)
  decoders.shift()()
  await Promise.resolve()
  assert.equal(b1.shown().length, 0, 'decode finishing past monotonic lease never shows')
  assert.equal(b1.layers.length, 0)

  // 2. Hiding during a fade AND during a preload drops retiring, front, and next immediately.
  plan = { key: K1, count: 3 }
  const b2 = browserHarness({ rotate: 5000, onEvent: async () => plan })
  await b2.activate()
  b2.images[0].onload()
  b2.images[1].onload()
  // Advance to t=4500 with live heartbeats (next heartbeat at t=6500), then advance 1000ms to t=5500
  // where photo 1 starts fading over photo 0 (cleanup at t=6700).
  await b2.heartbeat(2000) // t=2500
  await b2.heartbeat(2000) // t=4500
  b2.advance(1000) // t=5500 -> fade in progress (5500..6700)
  assert.equal(b2.layers.length, 2, 'fade in progress: front and retiring in DOM')
  assert.equal(b2.shown()[0], b2.images[1], 'photo 1 is fading in')
  // Hide RIGHT IN THE MIDDLE OF THE FADE at t=6500 (200ms before fade cleanup at t=6700)!
  plan = { key: K2, count: 1 }
  await b2.heartbeat(1000) // t=6500
  await b2.until(() => b2.images.some(img => img.src && img.src.startsWith('/photos/' + K2 + '/')))
  assert.equal(b2.images[0].src, undefined, 'retiring photo cleared mid-fade')
  assert.equal(b2.images[1].src, undefined, 'front photo cleared mid-fade')
  // Also hide during preload of K2's photo -> count drops to 0 (last photo removed)!
  plan = { key: K3, count: 0 }
  await b2.heartbeat(2000)
  await b2.until(() => b2.layers.length === 0)
  assert.ok(b2.images.every(img => !img.src), 'preloaded photo cleared when count hits 0')
  // Launcher still works with 0 photos!
  b2.press('ArrowRight')
  assert.equal(b2.document.activeElement, b2.buttons[1])
  // Adding photos back restores backdrop without restart!
  plan = { key: '4'.repeat(32), count: 2 }
  await b2.heartbeat(2000)
  await b2.until(() => b2.images.some(img => img.src && img.src.startsWith('/photos/' + '4'.repeat(32) + '/')))
  b2.images.at(-1).onload()
  assert.equal(b2.shown().length, 1)

  // 3. Slideshow speeds of 5s and 60s per photo: removed photo leaves within 10s (both via heartbeat and via lease expiry).
  for (const rotate of [5000, 60000]) {
    let hang = false
    let speedPlan = { key: K1, count: 2 }
    const bs = browserHarness({
      rotate,
      onEvent: async () => hang ? new Promise(() => {}) : speedPlan
    })
    await bs.activate()
    bs.images[0].onload()
    bs.images[1].onload()
    assert.equal(bs.shown().length, 1)
    // Normal heartbeat removes it in <= 2s (well under 10s).
    speedPlan = { key: K2, count: 1 }
    await bs.heartbeat(2000)
    await bs.until(() => bs.images.some(img => img.src && img.src.startsWith('/photos/' + K2 + '/')))
    assert.equal(bs.images[0].src, undefined, `rotate=${rotate}: old photo cleared on key change`)
    bs.images.at(-1).onload()
    assert.equal(bs.shown().length, 1)
    // Even if heartbeats hang completely, lease clears within 8s (never waiting 60s!).
    hang = true
    bs.advance(8000)
    assert.equal(bs.layers.length, 0, `rotate=${rotate}: cleared by 8s lease even when heartbeat hangs`)
  }

  // 4. Malformed reply body never applies X-Hafa-Photos headers.
  const bBad = browserHarness({
    onEvent: async () => ({ key: K1, count: 3, rawReply: { state: 'active' } }) // missing challenge
  })
  await bBad.until(() => bBad.events.includes('focus') && bBad.hasTimerAt(500))
  bBad.advance(500)
  await bBad.until(() => bBad.elements.status.textContent?.includes('unconfirmed'))
  assert.equal(bBad.images.length, 0, 'invalid heartbeat body must not grant photos')
})

test('home.cjs and grid.cjs keep ES5 style for the older TV browser', () => {
  for (const [name, source] of [['home.cjs', homeJs], ['grid.cjs', gridJs]]) {
    const code = source.replace(/\/\/[^\n]*/g, '')
    assert.doesNotMatch(code, /\b(?:const|let|class)\b/, name + ' must stay ES5')
    assert.doesNotMatch(code, /=>|`/, name + ' must not use arrows or template literals')
  }
})

// --- 6. favorites-operator.mjs end-to-end integration test ---

test('unattended favorites-operator with publishedDir ignores legacy photosDir, updates live, and writes/clears now.json', async t => {
  const dir = tempDir(t)
  const legacyPhotos = join(dir, 'legacy-photos')
  mkdirSync(legacyPhotos, { mode: 0o700 })
  writeFileSync(join(legacyPhotos, 'a000000000000000.jpg'), syntheticJpeg('legacy'), { mode: 0o600 })
  writeFileSync(join(dir, 'cert.pem'), 'synthetic cert')
  writeFileSync(join(dir, 'key.pem'), 'synthetic key')

  const fx = createPublishedFixture({ photos: [], withStatus: true })
  t.after(() => fx.cleanup())
  // Remove manifest initially so no published set exists yet.
  rmSync(fx.manifestPath)

  const LOCAL = '10.0.0.10', TV = '10.0.0.20', JELLYFIN = '10.0.0.30', NAME = 'launcher.example.test'
  const host = NAME + ':8754', origin = 'https://' + host, TV_A = 'a'.repeat(64)
  const review = {
    launcherHost: NAME, frontendAddress: LOCAL, serverAddress: JELLYFIN, operatorApproved: true,
    trustedLan: true, storageReviewed: true, provenanceVerified: true, licenseCompatible: true,
    browserCompatible: true, tvLayoutVerified: true, approvedVersion: '10.11.6'
  }
  const runtime = [{ appId: '17', namespace: 4 }]
  const services = { YouTube: [{ appId: 'syn-1', namespace: 5 }] }

  const input = new PassThrough(), output = new PassThrough()
  const lines = []
  let time = 0, tick = null, handler = null, exit = null, pending = ''
  output.on('data', chunk => {
    pending += chunk.toString()
    let end
    while ((end = pending.indexOf('\n')) !== -1) {
      const frame = pending.slice(0, end)
      pending = pending.slice(end + 1)
      const body = JSON.parse(frame.slice(1))
      if (frame[0] === 'O') lines.push(body)
      else if (body.op === 'stop') input.write('N' + JSON.stringify({ op: 'stopped', seq: body.seq, generation: body.generation }) + '\n')
    }
  })
  input.write('N' + JSON.stringify({ op: 'ready', generation: 1, binding: TV_A, firmware: 'syn-fw', runtime, services }) + '\n')

  const makeListener = () => {
    const srv = new EventEmitter()
    srv.listening = false
    srv.listen = (_, __, done) => { srv.listening = true; done() }
    srv.close = done => { srv.listening = false; done?.() }
    srv.closeAllConnections = () => {}
    return srv
  }
  const operator = favoritesOperator({
    env: {
      LOCAL, TV, NAME, CERT: join(dir, 'cert.pem'), KEY: join(dir, 'key.pem'), HOME: dir,
      JELLYFIN, JELLYFIN_REVIEW: JSON.stringify(review), TV_BINDING: TV_A,
      PHOTOS: legacyPhotos,
      PUBLISHED_PHOTOS: fx.dir,
      PUBLISHED_UID: String(fx.ownerUid),
      SHARED_GID: String(fx.groupGid),
      STATUS_DIR: fx.statusDir
    },
    input, output, unattended: true, readTLS: () => ({}), now: () => time, handshakeTimeoutMs: 1000,
    schedule(fn) { tick = fn; return 1 }, cancel() { tick = null },
    openJournal: binding => supervisedJournal(dir, binding),
    fetchVersion: () => APPROVED_VERSION,
    quickConnectEnabled: () => true,
    createFrontend: makeListener,
    createLauncher: (_, serve) => { handler = serve; return makeListener() }
  })
  operator.done.then(code => { exit = code })
  t.after(() => { if (exit === null) input.end() })

  const until = async pred => {
    const end = Date.now() + 3000
    while (!pred()) { assert(Date.now() < end, 'operator timed out'); await new Promise(r => setImmediate(r)) }
  }
  await until(() => lines.length > 0)
  const send = action => {
    const count = lines.length
    input.write('O' + JSON.stringify({ action, revision: lines.at(-1).revision }) + '\n')
    return until(() => lines.length > count).then(() => lines.at(-1))
  }
  const http = async (path, { method = 'POST', body = null, signal, photoKey } = {}) => {
    const res = new EventEmitter()
    let code = 200, data
    const headers = {}
    res.setHeader = (k, v) => { headers[k.toLowerCase()] = v }
    res.statusCode = 200
    res.writeHead = v => { code = res.statusCode = v }
    res.end = v => { data = v }
    signal?.addEventListener('abort', () => res.emit('close'), { once: true })
    await handler({
      method, url: path, socket: { remoteAddress: TV, encrypted: true },
      headers: { host, origin, 'content-type': 'application/json', ...(photoKey ? { 'x-hafa-photos': photoKey } : {}) },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) }
    }, res)
    return { code, data, headers }
  }

  assert.equal((await send('start')).state, 'launchPending')
  assert.equal((await send('launchAccepted')).state, 'waiting')
  const f = { origin, http, unattended: true, now: () => time, elapse(ms) { time += ms } }
  const page = await vmGrid(f)
  await until(() => page.comparing)
  assert.equal((await send('match')).state, 'matchSaved')
  const count0 = page.replies.length
  page.advance(100)
  await until(() => page.replies.length >= count0 + 2)
  assert.equal(lines.at(-1).state, 'active')

  // No published manifest yet: legacy photosDir is ignored, no key issued, count is 0, launcher still works.
  assert.equal(page.replies.at(-1).headers['x-hafa-photos'], undefined)
  assert.equal(page.replies.at(-1).headers['x-hafa-photo-count'], '0')
  page.press('ArrowRight')
  assert.equal(page.focused, 'YouTube')

  // Publish 2 photos live without restarting the host!
  fx.publish([ID1, ID2])
  const count1 = page.replies.length
  page.advance(2000)
  await until(() => page.replies.length > count1)
  const key1 = page.replies.at(-1).headers['x-hafa-photos']
  assert.match(key1, /^[0-9a-f]{32}$/)
  assert.equal(page.replies.at(-1).headers['x-hafa-photo-count'], '2')

  const img = await http('/photos/' + key1 + '/0', { method: 'GET' })
  assert.equal(img.code, 200)
  const nowPath = join(fx.statusDir, NOW_FILENAME)
  assert.deepEqual(parseNowStatus(readFileSync(nowPath)).photos, [ID1])

  // Remove the photo live -> old key fails immediately, next heartbeat gets new key and count 1.
  fx.publish([ID2], { prune: true })
  assert.equal((await http('/photos/' + key1 + '/0', { method: 'GET' })).code, 404)
  const count2 = page.replies.length
  page.advance(2000)
  await until(() => page.replies.length > count2)
  const key2 = page.replies.at(-1).headers['x-hafa-photos']
  assert.notEqual(key2, key1)
  assert.equal(page.replies.at(-1).headers['x-hafa-photo-count'], '1')
  assert.equal((await http('/photos/' + key2 + '/0', { method: 'GET' })).code, 200)
  assert.deepEqual(parseNowStatus(readFileSync(nowPath)).photos, [ID2])

  // Stopping the operator clears status/now.json before exit.
  assert.equal((await send('stop')).state, 'ended')
  await until(() => exit !== null)
  assert.equal(exit, 0)
  assert.equal(existsSync(nowPath), false, 'now.json cleared on operator stop')
  assert.ok(tick === null || typeof tick === 'function')
})
