import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { webcrypto } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import {
  DEFAULT_SECONDS, isValidSeconds, MANIFEST_FILENAME, MAX_MANIFEST_BYTES,
  MAX_MESSAGE_AHEAD_MS, MAX_MESSAGE_LENGTH, MAX_PHOTO_BYTES, MAX_PHOTOS,
  MAX_SECONDS, MIN_SECONDS, NOW_FILENAME, manifestPhotosId, manifestSetId,
  normalizeMessageText, parseManifest, parseNowStatus,
  serializeManifest, serializeNowStatus, SHARED_DIR_MODE, SHARED_FILE_MODE, SHOW_FRESH_MS, SHOW_LIFE_MS,
  SHOW_MISSED_MS, SHOW_MS
} from './published-manifest.mjs'
import { createNowStatusWriter, createPhotoOrder, createPublishedReader, PHOTO_ORDER_FILENAME } from './published.mjs'
import { createPublishedFixture, syntheticJpeg, syntheticPhotoId } from './published.fixture.mjs'
import { ORDER } from './destination.mjs'
import { gridHandler, PHOTO_GRACE, SHOW_FRESH_MS as HOST_SHOW_FRESH_MS, SHOW_MS as HOST_SHOW_MS } from './proof.mjs'

const MANIFEST_READ_TIMEOUT = 2000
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
  assert.deepEqual(parsedEmpty, {
    v: 1, revision: 0, photos: [], seconds: DEFAULT_SECONDS, message: null, theme: 'auto', show: null, taken: null,
    setId: manifestSetId(empty), photosId: manifestPhotosId([])
  })

  const bytes1 = serializeManifest({ revision: 42, photos: [ID1, ID2] })
  const bytes2 = serializeManifest({ revision: 42, photos: [ID2, ID1] })
  assert.notEqual(manifestSetId(bytes1), manifestSetId(bytes2), 'same revision with different photos has a different setId')
  assert.notEqual(parseManifest(bytes1).photosId, parseManifest(bytes2).photosId, 'reordered photos have a different photosId')

  // Unknown top-level fields are ignored by readers; invalid message does not cost photos.
  const future = Buffer.from(JSON.stringify({ v: 1, revision: 42, photos: [ID1], speed: 12, message: { text: 'Hi' } }))
  const parsedFuture = parseManifest(future)
  assert.equal(parsedFuture.revision, 42)
  assert.deepEqual(parsedFuture.photos, [ID1])
  assert.equal(parsedFuture.seconds, DEFAULT_SECONDS)
  assert.equal(parsedFuture.message, null)
  assert.equal(parsedFuture.setId, manifestSetId(future))
  assert.equal(parsedFuture.photosId, manifestPhotosId([ID1]))

  // The most photos allowed succeeds, with room for the longest message. One more fails.
  const maxIds = Array.from({ length: MAX_PHOTOS }, (_, i) => syntheticPhotoId(i + 1))
  assert.equal(MAX_PHOTOS, 5000)
  const fullest = { revision: Number.MAX_SAFE_INTEGER, photos: maxIds, seconds: 60,
    message: { text: '\u{1f384}'.repeat(MAX_MESSAGE_LENGTH), until: Number.MAX_SAFE_INTEGER } }
  assert.equal(parseManifest(serializeManifest(fullest)).photos.length, MAX_PHOTOS)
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
    Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: [...maxIds, syntheticPhotoId(MAX_PHOTOS + 1)] })),
    Buffer.concat([Buffer.from(JSON.stringify({ v: 1, revision: 1, photos: [] })), Buffer.alloc(MAX_MANIFEST_BYTES, 0x20)])
  ]
  for (const bad of badInputs) assert.equal(parseManifest(bad), null)
})

test('manifest seconds and message enforce limits, normalize text, keep photosId stable, and honor size ceiling', async t => {
  const until = 1766480400000
  const baseBytes = serializeManifest({ revision: 1, photos: [ID1, ID2] })
  const withSettings = serializeManifest({
    revision: 2, photos: [ID1, ID2], seconds: 12,
    message: { text: '  Dinner\r\n  at   6  ', until }
  })
  const parsed = parseManifest(withSettings)
  assert.equal(parsed.seconds, 12)
  assert.deepEqual(parsed.message, { text: 'Dinner at 6', until })
  assert.equal(parsed.photosId, parseManifest(baseBytes).photosId, 'same photos keep the same photosId')
  assert.notEqual(parsed.setId, parseManifest(baseBytes).setId, 'settings change produces a new setId')

  // Boundary speeds 5 and 60 succeed; 4, 61, 5.5, "12" are rejected by serialize and fall back to 8 on parse.
  for (const ok of [MIN_SECONDS, DEFAULT_SECONDS, MAX_SECONDS]) {
    assert.equal(isValidSeconds(ok), true)
    assert.equal(parseManifest(serializeManifest({ revision: 1, photos: [ID1], seconds: ok })).seconds, ok)
  }
  for (const badSpeed of [4, 61, 5.5, '12', 0, -5, null, true, {}, NaN, Infinity]) {
    assert.equal(isValidSeconds(badSpeed), false)
    assert.throws(() => serializeManifest({ revision: 1, photos: [ID1], seconds: badSpeed }))
    const raw = Buffer.from(JSON.stringify({
      v: 1, revision: 3, photos: [ID1, ID2], seconds: badSpeed, message: { text: 'Still here', until }
    }))
    const p = parseManifest(raw)
    assert.ok(p, `bad speed ${String(badSpeed)} never costs the photos`)
    assert.deepEqual(p.photos, [ID1, ID2])
    assert.equal(p.seconds, DEFAULT_SECONDS)
    assert.deepEqual(p.message, { text: 'Still here', until }, 'bad speed does not drop a valid message')
  }

  // Message normalization: 120 emoji (code points, not UTF-16 units), NFC normalization, markup as plain text.
  const emoji120 = '😀'.repeat(MAX_MESSAGE_LENGTH)
  assert.equal(emoji120.length, 240)
  assert.equal(normalizeMessageText(emoji120), emoji120)
  const nfd120 = 'a\u030a'.repeat(MAX_MESSAGE_LENGTH)
  const nfc120 = 'å'.repeat(MAX_MESSAGE_LENGTH)
  assert.equal(normalizeMessageText(nfd120), nfc120, 'NFD normalizes to NFC before counting code points')
  const markup = '<b>Dinner</b><script>alert(1)</script>'
  assert.equal(parseManifest(serializeManifest({
    revision: 4, photos: [ID1], seconds: 15, message: { text: markup, until }
  })).message.text, markup)

  // Invalid messages never cost the photos or a valid speed.
  const badMessages = [
    'not-an-object',
    [],
    null,
    { text: '', until },
    { text: '   \r\n   ', until },
    { text: 'W'.repeat(MAX_MESSAGE_LENGTH + 1), until },
    { text: '😀'.repeat(MAX_MESSAGE_LENGTH + 1), until },
    { text: 'hi\u0000there', until },
    { text: 'hi\tthere', until },
    { text: 'hi\u001b[31m', until },
    { text: 'hi\u007fthere', until },
    { text: 'hi\u0085there', until },
    { text: '\u202eReversed', until },
    { text: 'bi\u2066di\u2069', until },
    { text: 'mark\u200fhere', until },
    { text: 'alm\u061chere', until },
    { text: 'valid text' },
    { text: 'valid text', until: -1 },
    { text: 'valid text', until: 1.5 },
    { text: 'valid text', until: String(until) }
  ]
  for (const badMsg of badMessages) {
    if (badMsg !== null) {
      assert.throws(() => serializeManifest({ revision: 1, photos: [ID1], message: badMsg }))
    }
    const raw = Buffer.from(JSON.stringify({ v: 1, revision: 5, photos: [ID1, ID2], seconds: 20, message: badMsg }))
    const p = parseManifest(raw)
    assert.ok(p, 'bad message never costs the photos')
    assert.deepEqual(p.photos, [ID1, ID2])
    assert.equal(p.seconds, 20, 'bad message does not drop a valid speed')
    assert.equal(p.message, null)
  }

  // Manifest at its exact 64 KiB size limit parses and reads cleanly; 64 KiB + 1 is rejected.
  const fx = createPublishedFixture({ photos: [ID1, ID2] })
  t.after(() => fx.cleanup())
  const reader = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid })
  const baseObj = { v: 1, revision: 9, photos: [ID1, ID2], seconds: 15, message: { text: emoji120, until } }
  const core = Buffer.from(JSON.stringify(baseObj), 'utf8')
  const exact = Buffer.concat([core, Buffer.alloc(MAX_MANIFEST_BYTES - core.byteLength, 0x20)])
  assert.equal(exact.byteLength, MAX_MANIFEST_BYTES)
  writeFileSync(fx.manifestPath, exact)
  chmodSync(fx.manifestPath, SHARED_FILE_MODE)
  const parsedExact = await reader.readManifest()
  assert.ok(parsedExact, 'manifest at exact MAX_MANIFEST_BYTES is accepted')
  assert.equal(parsedExact.seconds, 15)
  assert.equal(parsedExact.message.text, emoji120)
  assert.deepEqual(parsedExact.photos, [ID1, ID2])

  const over = Buffer.concat([exact, Buffer.from(' ')])
  assert.equal(over.byteLength, MAX_MANIFEST_BYTES + 1)
  writeFileSync(fx.manifestPath, over)
  chmodSync(fx.manifestPath, SHARED_FILE_MODE)
  assert.equal(await reader.readManifest(), null, 'manifest 1 byte over MAX_MANIFEST_BYTES is rejected')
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

test('status now.json may say which of its photos is in front, and anything else there is refused', () => {
  const report = { v: 1, setId: 'a'.repeat(64), photos: [ID1, ID2], updatedAt: 1700000001000 }
  const parse = more => parseNowStatus(Buffer.from(JSON.stringify({ ...report, ...more })))
  for (const front of [ID1, ID2]) assert.deepEqual(parse({ front }), { ...report, front })
  assert.deepEqual(parse({}), report)
  assert.equal(Object.hasOwn(parse({}), 'front'), false)
  for (const front of [ID3, null, '', 0, true, [ID1], { id: ID1 }, ID1.toUpperCase() + ' ']) assert.equal(parse({ front }), null, JSON.stringify(front))
  assert.equal(parse({ front: ID1, extra: true }), null)
  assert.equal(parse({ front: ID1, photos: [ID1, ID1] }), null)
  for (const odd of [null, [], 'front', 1]) assert.equal(parseNowStatus(Buffer.from(JSON.stringify(odd))), null)
  for (const bytes of [Buffer.from('{'), Buffer.from([0xff]), Buffer.alloc(0), Buffer.alloc(5000, ' '), undefined, '{}']) assert.equal(parseNowStatus(bytes), null)
  const { updatedAt, ...four } = report
  assert.equal(parseNowStatus(Buffer.from(JSON.stringify({ ...four, front: ID1 }))), null, 'front is no replacement for another key')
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

  // Wrong owner UID and wrong group GID on directories (injectable so they run on Ubuntu and macOS without root).
  const wrongOwner = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid + 1, groupGid: fx.groupGid })
  assert.equal(await wrongOwner.readManifest(), null)
  assert.equal(await wrongOwner.readPhoto(ID1), null)
  const wrongGroup = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid + 1 })
  assert.equal(await wrongGroup.readManifest(), null)
  assert.equal(await wrongGroup.readPhoto(ID1), null)

  // Wrong owner UID and wrong group GID reaching the FILE check (directories match expected UID/GID, file mismatches).
  for (const field of ['uid', 'gid']) {
    let fileStatCalls = 0
    const targetPaths = new Set([fx.manifestPath, join(fx.photosDir, ID1 + '.jpg')])
    const expectedUid = fx.ownerUid + 10
    const expectedGid = fx.groupGid + 20
    const fakeStat = (st, path) => {
      const isTarget = targetPaths.has(path)
      if (isTarget) fileStatCalls++
      return {
        isDirectory: () => st.isDirectory(),
        isFile: () => st.isFile(),
        dev: st.dev,
        ino: st.ino,
        mode: st.mode,
        nlink: st.nlink,
        size: st.size,
        uid: isTarget && field === 'uid' ? expectedUid + 1 : expectedUid,
        gid: isTarget && field === 'gid' ? expectedGid + 1 : expectedGid
      }
    }
    const fileMismatchFs = {
      ...fsPromises,
      async open(path, flags) {
        const fh = await fsPromises.open(path, flags)
        const origStat = fh.stat.bind(fh)
        fh.stat = async () => fakeStat(await origStat(), path)
        return fh
      },
      async lstat(path) {
        return fakeStat(await fsPromises.lstat(path), path)
      }
    }
    const r = createPublishedReader({ dir: fx.dir, ownerUid: expectedUid, groupGid: expectedGid, fs: fileMismatchFs })
    assert.equal(await r.readManifest(), null, `file wrong ${field} rejects manifest`)
    assert.ok(fileStatCalls >= 1, `wrong ${field} test reached manifest file stat check`)
    const beforePhoto = fileStatCalls
    assert.equal(await r.readPhoto(ID1), null, `file wrong ${field} rejects photo`)
    assert.ok(fileStatCalls > beforePhoto, `wrong ${field} test reached photo file stat check`)
  }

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

  // Oversized manifest (> 256 KiB) and oversized photo (> 4 MiB) and non-JPEG rejected.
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

  // Swap published/ directory during readManifest().
  let swappedRootDuringManifest = false
  const swapRootManifestFs = {
    ...fsPromises,
    async open(path, flags) {
      const fh = await fsPromises.open(path, flags)
      if (path === fx.manifestPath && !swappedRootDuringManifest) {
        swappedRootDuringManifest = true
        const origRead = fh.read.bind(fh)
        fh.read = async (...args) => {
          const result = await origRead(...args)
          const replacement = join(fx.root, 'published-replacement-m')
          mkdirSync(replacement, { mode: SHARED_DIR_MODE })
          chmodSync(replacement, SHARED_DIR_MODE)
          const backup = join(fx.root, 'published-old-m')
          renameSync(fx.dir, backup)
          renameSync(replacement, fx.dir)
          return result
        }
      }
      return fh
    }
  }
  const reader4 = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid, fs: swapRootManifestFs })
  assert.equal(await reader4.readManifest(), null, 'published/ directory swapped during readManifest is rejected')
  assert.equal(swappedRootDuringManifest, true)
  rmSync(fx.dir, { recursive: true, force: true })
  renameSync(join(fx.root, 'published-old-m'), fx.dir)

  // Swap published/photos/ directory during readPhoto().
  let swappedPhotosDir = false
  const swapPhotosDirFs = {
    ...fsPromises,
    async open(path, flags) {
      const fh = await fsPromises.open(path, flags)
      if (path === photoPath && !swappedPhotosDir) {
        swappedPhotosDir = true
        const origRead = fh.read.bind(fh)
        fh.read = async (...args) => {
          const result = await origRead(...args)
          const replacement = join(fx.dir, 'photos-replacement')
          mkdirSync(replacement, { mode: SHARED_DIR_MODE })
          chmodSync(replacement, SHARED_DIR_MODE)
          const backup = join(fx.dir, 'photos-old')
          renameSync(fx.photosDir, backup)
          renameSync(replacement, fx.photosDir)
          return result
        }
      }
      return fh
    }
  }
  const reader5 = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid, fs: swapPhotosDirFs })
  assert.equal(await reader5.readPhoto(ID2), null, 'photos/ directory swapped during readPhoto is rejected')
  assert.equal(swappedPhotosDir, true)
  rmSync(fx.photosDir, { recursive: true, force: true })
  renameSync(join(fx.dir, 'photos-old'), fx.photosDir)

  // Swap parent published/ directory during readPhoto().
  let swappedRootDuringPhoto = false
  const swapRootPhotoFs = {
    ...fsPromises,
    async open(path, flags) {
      const fh = await fsPromises.open(path, flags)
      if (path === photoPath && !swappedRootDuringPhoto) {
        swappedRootDuringPhoto = true
        const origRead = fh.read.bind(fh)
        fh.read = async (...args) => {
          const result = await origRead(...args)
          const replacement = join(fx.root, 'published-replacement-p')
          mkdirSync(replacement, { mode: SHARED_DIR_MODE })
          chmodSync(replacement, SHARED_DIR_MODE)
          const backup = join(fx.root, 'published-old-p')
          renameSync(fx.dir, backup)
          renameSync(replacement, fx.dir)
          return result
        }
      }
      return fh
    }
  }
  const reader6 = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid, fs: swapRootPhotoFs })
  assert.equal(await reader6.readPhoto(ID2), null, 'published/ directory swapped during readPhoto is rejected')
  assert.equal(swappedRootDuringPhoto, true)
})

// --- 3. Status writer ("On TV now") tests ---

test('now status writer creates 0640 file atomically under umask 077, serializes clear, and refuses unsafe dirs', async t => {
  const fx = createPublishedFixture({ photos: [ID1, ID2], withStatus: true })
  t.after(() => fx.cleanup())
  const nowPath = join(fx.statusDir, NOW_FILENAME)

  const prevUmask = process.umask(0o077)
  t.after(() => process.umask(prevUmask))

  const writer = createNowStatusWriter({ dir: fx.statusDir, ownerUid: fx.ownerUid, groupGid: fx.groupGid })
  writer.update(fx.setId, [ID1, ID2], 1700000005000)
  await writer.flush()
  const st = statSync(nowPath)
  assert.equal(st.mode & 0o7777, SHARED_FILE_MODE, 'explicit mode 0640 despite umask 077')
  assert.equal(st.gid, fx.groupGid)
  assert.equal(st.nlink, 1)
  assert.deepEqual(parseNowStatus(readFileSync(nowPath)), {
    v: 1, setId: fx.setId, photos: [ID1, ID2], updatedAt: 1700000005000
  })

  // Rapid update followed by clear never leaves a stale file behind.
  writer.update(fx.setId, [ID1], 1700000006000)
  writer.clear()
  await writer.flush()
  assert.equal(existsSync(nowPath), false)

  // Unsafe status directory (wrong mode) is refused cleanly without throwing.
  chmodSync(fx.statusDir, 0o755)
  writer.update(fx.setId, [ID1], 1700000007000)
  await writer.flush()
  assert.equal(existsSync(nowPath), false)
  chmodSync(fx.statusDir, SHARED_DIR_MODE)

  // Symlinked now.json is refused on clear.
  const target = join(fx.root, 'outside.txt')
  writeFileSync(target, 'keep')
  symlinkSync(target, nowPath)
  writer.clear()
  await writer.flush()
  assert.equal(readFileSync(target, 'utf8'), 'keep')
})

test('status writer keeps at most one write in progress and one pending and never blocks requests or shutdown', async t => {
  const fx = createPublishedFixture({ photos: [ID1, ID2], withStatus: true })
  t.after(() => fx.cleanup())
  const nowPath = join(fx.statusDir, NOW_FILENAME)

  // 1. Coalescing: stall first write, queue 8 updates + 1 clear -> only 1 in flight and 1 pending (latest wins).
  let opens = 0, releaseFirst = null
  const slowFs = {
    ...fsPromises,
    async open(path, flags, mode) {
      opens++
      if (opens === 1) await new Promise(resolve => { releaseFirst = resolve })
      return fsPromises.open(path, flags, mode)
    }
  }
  const writer = createNowStatusWriter({ dir: fx.statusDir, ownerUid: fx.ownerUid, groupGid: fx.groupGid, fs: slowFs })
  writer.update(fx.setId, [ID1], 1)
  const wait = async pred => {
    const end = Date.now() + 2000
    while (!pred()) { assert(Date.now() < end, 'wait timed out'); await new Promise(r => setImmediate(r)) }
  }
  await wait(() => opens === 1)
  assert.equal(opens, 1, 'first write started')
  for (let i = 2; i <= 8; i++) writer.update(fx.setId, [ID1, ID2], i)
  writer.clear()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(opens, 1, 'at most one write in progress while stalled')
  releaseFirst()
  await writer.flush()
  // writeSharedFile opens dir + tmp (2 opens) + removeSharedFile opens dir (1 open) = 3 opens total,
  // NOT 9 separate operations!
  assert.equal(opens, 3, 'coalesced intermediate writes down to one pending clear')
  assert.equal(existsSync(nowPath), false, 'latest pending clear won')

  // 2. Completely hung status I/O never holds up photo requests, heartbeats, choices, or serve.close().
  const hungFs = {
    ...fsPromises,
    open: () => new Promise(() => {}),
    unlink: () => new Promise(() => {})
  }
  const hungStatus = createNowStatusWriter({ dir: fx.statusDir, ownerUid: fx.ownerUid, groupGid: fx.groupGid, fs: hungFs })
  const h = hostHarness(t, { photos: [ID1, ID2], customStatus: hungStatus })
  const r1 = await h.event('pulse')
  assert.match(r1.key, /^[0-9a-f]{32}$/)
  const p0 = await h.photo(r1.key, 0)
  assert.equal(p0.status, 200, 'photo request returns without waiting for status I/O')
  const r2 = await h.event('pulse', r1.key)
  assert.equal(r2.key, r1.key, 'heartbeat returns without waiting for status I/O')
  const choice = await h.event('YouTube', r1.key)
  assert.equal(choice.status, 200, 'choice returns without waiting for status I/O')
  h.serve.close()
})

// --- 4. TV host (proof.mjs) tests in published mode with fake clocks ---

function hostHarness(t, {
  photos = [ID1, ID2], wrapReader, withStatus = true, customStatus,
  onSubmit, manifestTimeoutMs, photoTimeoutMs, schedule, cancel, order
} = {}) {
  const fx = createPublishedFixture({ photos, withStatus })
  t.after(() => fx.cleanup())
  const host = 'tv.example.test:8754', tv = '192.0.2.10'
  let now = 0, wall = 1700000000000, live = true, session = 'sess-1'
  const replies = {}
  const tiles = ORDER.map(name => ({ name, enabled: true, reason: '' }))
  const trial = {
    live: () => live ? session : null,
    begin: () => live ? { id: 'syn', challenge: 'c', tiles } : null,
    submit: async (packet, signal, release) => {
      if (onSubmit) return onSubmit(packet, signal, release)
      return packet[0] in replies ? replies[packet[0]] : { state: 'active', challenge: 'next' }
    },
    comparison: () => 'abcdabcdabcd'
  }
  const baseReader = createPublishedReader({ dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid })
  const reader = wrapReader ? wrapReader(baseReader, fx) : baseReader
  const published = order ? { ...reader, order } : reader
  const nowStatus = customStatus !== undefined
    ? customStatus
    : withStatus
      ? createNowStatusWriter({ dir: fx.statusDir, ownerUid: fx.ownerUid, groupGid: fx.groupGid })
      : undefined
  // Provide a non-empty legacy photos map to prove published mode NEVER reads it.
  const legacy = { assets: new Map([['/photos/0', ['image/jpeg', syntheticJpeg('legacy')]]]) }
  const serve = gridHandler(host, tv, trial, () => {}, {
    photos: legacy, published, nowStatus, clock: () => now, wallClock: () => wall,
    ...(manifestTimeoutMs !== undefined ? { manifestTimeoutMs } : {}),
    ...(photoTimeoutMs !== undefined ? { photoTimeoutMs } : {}),
    ...(schedule ? { schedule } : {}),
    ...(cancel ? { cancel } : {})
  })

  async function get(url) {
    const headers = {}
    let status = 200, body
    await serve({ url, method: 'GET', headers: { host }, socket: { encrypted: true, remoteAddress: tv } }, {
      setHeader(k, v) { headers[k.toLowerCase()] = v }, writeHead(code) { status = code }, end(data) { body = data }
    })
    return { status, headers, body }
  }
  async function post(url, value, key, front) {
    const headers = {}
    let status = 200, body
    const req = {
      url, method: 'POST', socket: { encrypted: true, remoteAddress: tv },
      headers: { host, origin: 'https://' + host, 'content-type': 'application/json', ...(key ? { 'x-hafa-photos': key } : {}), ...(front !== undefined ? { 'x-hafa-front': front } : {}) },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(value)) }
    }
    await serve(req, {
      setHeader(k, v) { headers[k.toLowerCase()] = v }, writeHead(code) { status = code }, end(d) { body = d },
      writable: true, socket: { writable: true }
    })
    return { status, headers, body, key: headers['x-hafa-photos'], count: headers['x-hafa-photo-count'] }
  }
  const flushNow = () => nowStatus ? nowStatus.flush() : Promise.resolve()
  const readNow = async () => {
    await flushNow()
    const p = join(fx.statusDir, NOW_FILENAME)
    if (!existsSync(p)) return null
    const bytes = readFileSync(p), report = parseNowStatus(bytes)
    assert.deepEqual(report, JSON.parse(bytes), 'the control page can read it')
    return report
  }
  return {
    fx, serve, replies, get, post, readNow, flushNow,
    event: (name, key, front) => post('/event', [name, null, 'c2ln'], key, front),
    photo: (key, i = 0) => get('/photos/' + key + '/' + i),
    get now() { return now }, set now(v) { now = v },
    get wall() { return wall }, set wall(v) { wall = v },
    get live() { return live }, set live(v) { live = v },
    get session() { return session }, set session(v) { session = v }
  }
}

test('host reads manifest live, ignores legacy photos, signals published mode, retires keys on set change, handles missing/bad files and now.json', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2] })

  // GET / signals published mode explicitly and does not inject legacy photo count.
  const html = (await h.get('/')).body
  assert.doesNotMatch(html, /data-photos=/)
  assert.match(html, /data-published-photos="true"/)

  // First heartbeat gets key bound to set 1.
  const r1 = await h.event('pulse')
  assert.equal(r1.count, '2')
  assert.match(r1.key, /^[0-9a-f]{32}$/)
  assert.equal(await h.readNow(), null, 'no status before a photo is served')

  // Serving photo 0 and 1 updates now.json with last two IDs.
  const p0 = await h.photo(r1.key, 0)
  assert.equal(p0.status, 200)
  assert.deepEqual(await h.readNow(), { v: 1, setId: h.fx.setId, photos: [ID1], updatedAt: h.wall })

  h.wall += 2000
  const p1 = await h.photo(r1.key, 1)
  assert.equal(p1.status, 200)
  assert.deepEqual(await h.readNow(), { v: 1, setId: h.fx.setId, photos: [ID1, ID2], updatedAt: h.wall })

  // Valid heartbeat with unchanged set refreshes now.json updatedAt (keeps single/steady photo fresh).
  h.now += 2000
  h.wall += 2000
  const r1b = await h.event('pulse', r1.key)
  assert.equal(r1b.key, r1.key)
  assert.equal((await h.readNow()).updatedAt, h.wall)

  // Publish new manifest removing ID1 and adding ID3 -> old key immediately returns 404!
  h.fx.publish([ID2, ID3], { prune: true })
  assert.equal((await h.photo(r1.key, 0)).status, 404, 'old key refused as soon as manifest changes')
  assert.equal(await h.readNow(), null, 'now.json cleared when set ID changes')

  // Next heartbeat gets a new key and serves the new set.
  const r2 = await h.event('pulse', r1.key)
  assert.notEqual(r2.key, r1.key)
  assert.equal(r2.count, '2')
  assert.equal((await h.photo(r2.key, 1)).status, 200)
  assert.deepEqual((await h.readNow()).photos, [ID3])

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
  assert.equal(await h.readNow(), null)
  assert.equal((await h.photo(r2.key, 1)).status, 404)

  h.fx.publish([ID1])
  const restored = await h.event('pulse', r2.key)
  assert.match(restored.key, /^[0-9a-f]{32}$/)
  assert.equal(restored.count, '1')
  assert.equal((await h.photo(restored.key, 0)).status, 200)
  assert.deepEqual((await h.readNow()).photos, [ID1])

  // Session expiry via sync() clears now.json and retires grant.
  h.now += PHOTO_GRACE
  h.serve.sync()
  assert.equal(await h.readNow(), null)
  assert.equal((await h.photo(restored.key, 0)).status, 404)
})

test('photos past the first thousand reach the screen through the real host and page', async t => {
  const ids = Array.from({ length: 1200 }, (_, i) => syntheticPhotoId(i + 1))
  const h = hostHarness(t, { photos: ids })
  const b = browserHarness({
    random: () => 0.9999,
    onEvent: (name, key) => {
      h.now = b.time
      h.wall = b.wall
      return h.event(name, key)
    }
  })
  await b.activate()
  const [, , key, index] = b.images[0].src.split('/')
  assert.equal(index, '1199')
  const reply = await h.photo(key, index)
  assert.equal(reply.status, 200)
  assert.ok(reply.body.equals(syntheticJpeg(ids[1199])))
  assert.deepEqual((await h.readNow()).photos, [ids[1199]])
  b.images[0].onload()
  assert.equal(b.shown().length, 1)
  for (const wrong of [1200, 4999, '0999', 10000]) assert.equal((await h.photo(key, wrong)).status, 404)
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
  assert.equal(await h.readNow(), null)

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
  let pausedCount = 0
  const h = hostHarness(t, {
    photos: [ID1, ID2],
    wrapReader: base => ({
      readPhoto: id => base.readPhoto(id),
      async readManifest() {
        const manifest = await base.readManifest()
        if (waiters.length) {
          const gate = waiters.shift()
          pausedCount++
          await gate
        }
        return manifest
      }
    })
  })
  const waitFor = async pred => {
    const end = Date.now() + 2000
    while (!pred()) { assert(Date.now() < end, 'gate wait timed out'); await new Promise(r => setImmediate(r)) }
  }

  // Establish session 1 grant.
  const r1 = await h.event('pulse')
  assert.equal((await h.photo(r1.key, 0)).status, 200)

  // Start a heartbeat for session 1 that stalls in readManifest.
  let releaseLate
  waiters.push(new Promise(resolve => { releaseLate = resolve }))
  const latePulse = h.event('pulse', r1.key)
  await waitFor(() => pausedCount === 1)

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
  assert.deepEqual((await h.readNow()).photos, [ID2], 'successor now.json stays intact')

  // Same session: overlapping slower heartbeat with stale manifest cannot overwrite newer heartbeat grant.
  let releaseStale
  waiters.push(new Promise(resolve => { releaseStale = resolve }))
  const stalePulse = h.event('pulse', r2.key)
  await waitFor(() => pausedCount === 2)

  h.fx.publish([ID3])
  const freshPulse = await h.event('pulse', r2.key)
  assert.notEqual(freshPulse.key, r2.key)
  assert.equal(freshPulse.count, '1')

  releaseStale()
  const staleRes = await stalePulse
  assert.equal(staleRes.key, undefined, 'stale overlapping heartbeat gets no key')
  assert.equal((await h.photo(freshPulse.key, 0)).status, 200, 'newer manifest grant stays intact')
})

test('old request finishing after a successor grant is installed cannot revoke the successor (rejected, simulated, error, choice)', async t => {
  const gates = []
  const h = hostHarness(t, {
    photos: [ID1, ID2],
    onSubmit: async packet => {
      if (gates.length) {
        const next = gates.shift()
        return await next(packet)
      }
      return { state: 'active', challenge: 'next' }
    }
  })

  for (const [label, outcome] of [
    ['rejected heartbeat', () => null],
    ['simulated reply', () => ({ state: 'simulated' })],
    ['handler error', () => { throw new Error('synthetic failure') }],
    ['late choice', () => ({ state: 'nativeChoice' })]
  ]) {
    h.session = 'old-' + label
    const oldPulse = await h.event('pulse')
    assert.match(oldPulse.key, /^[0-9a-f]{32}$/)

    let releaseOld
    gates.push(() => new Promise((resolve, reject) => {
      releaseOld = () => {
        try { resolve(outcome()) } catch (err) { reject(err) }
      }
    }))
    const inFlightOld = h.event(label === 'late choice' ? 'YouTube' : 'pulse', oldPulse.key)
    await new Promise(resolve => setImmediate(resolve))

    // Successor session installs its own grant while the old request is awaiting trial.submit.
    h.session = 'new-' + label
    const successor = await h.event('pulse')
    assert.match(successor.key, /^[0-9a-f]{32}$/)
    assert.notEqual(successor.key, oldPulse.key)
    assert.equal((await h.photo(successor.key, 0)).status, 200)

    // Old request finishes with rejection / simulated / error / choice -> must NOT retire successor grant!
    releaseOld()
    await inFlightOld
    assert.equal((await h.photo(successor.key, 0)).status, 200, `${label} must not revoke successor grant`)
    assert.deepEqual((await h.readNow()).photos, [ID1], `${label} must not clear successor status`)
  }
})

test('a photo request that finishes after a successor grant exists cannot revoke it', async t => {
  let gate = null
  const pause = () => gate ? gate() : undefined
  const h = hostHarness(t, {
    photos: [ID1, ID2],
    wrapReader: base => ({
      async readManifest() { const value = await base.readManifest(); await pause(); return value },
      async readPhoto(id) { const value = await base.readPhoto(id); return value }
    })
  })
  // The first pause holds the read before the photo bytes, the second the recheck after them.
  for (const pausedRead of [1, 2]) {
    h.session = 'old-' + pausedRead
    const old = await h.event('pulse')
    let reads = 0, release
    gate = () => ++reads === pausedRead ? new Promise(resolve => { release = resolve }) : undefined
    const late = h.photo(old.key, 0)
    const end = Date.now() + 3000
    while (!release) { assert(Date.now() < end); await new Promise(resolve => setImmediate(resolve)) }
    gate = null
    h.session = 'new-' + pausedRead
    const successor = await h.event('pulse')
    assert.notEqual(successor.key, old.key)
    release()
    assert.equal((await late).status, 404, 'the old session gets no photo')
    assert.equal((await h.photo(successor.key, 0)).status, 200, `read ${pausedRead} must not revoke the successor`)
  }
})

test('stalled manifest and photo reads time out without piling up, ignore late results, and Enter still dispatches a choice', async t => {
  // 1. Reader-level timeout (2s default for manifest) and anti-pileup with fake scheduler.
  const fx = createPublishedFixture({ photos: [ID1, ID2] })
  t.after(() => fx.cleanup())
  const scheduled = []
  let seq = 0
  const fakeSchedule = (fn, ms) => {
    const entry = { id: ++seq, fn, ms, cancelled: false }
    scheduled.push(entry)
    return entry
  }
  const fakeCancel = entry => { if (entry) entry.cancelled = true }
  let openManifestCalls = 0, releaseStuckManifest = null
  let openPhotoCalls = 0, releaseStuckPhoto = null
  const stallFs = {
    ...fsPromises,
    open(path, flags) {
      if (path === fx.manifestPath) {
        openManifestCalls++
        if (openManifestCalls === 1) return new Promise(resolve => { releaseStuckManifest = () => resolve(fsPromises.open(path, flags)) })
      }
      if (path === join(fx.photosDir, ID1 + '.jpg')) {
        openPhotoCalls++
        if (openPhotoCalls === 1) return new Promise(resolve => { releaseStuckPhoto = () => resolve(fsPromises.open(path, flags)) })
      }
      return fsPromises.open(path, flags)
    }
  }
  const reader = createPublishedReader({
    dir: fx.dir, ownerUid: fx.ownerUid, groupGid: fx.groupGid,
    fs: stallFs, schedule: fakeSchedule, cancel: fakeCancel
  })

  const waitCond = async pred => {
    const end = Date.now() + 2000
    while (!pred()) { assert(Date.now() < end, 'stall wait timed out'); await new Promise(r => setImmediate(r)) }
  }
  const stalledManifest = reader.readManifest()
  await waitCond(() => releaseStuckManifest !== null)
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].ms, MANIFEST_READ_TIMEOUT, 'manifest timeout defaults to 2000ms')
  // Fire 2s timeout.
  scheduled[0].fn()
  assert.equal(await stalledManifest, null, 'stalled manifest resolves null on timeout')
  // Subsequent reads while stuck must not pile up more fs.open calls!
  assert.equal(await reader.readManifest(), null)
  assert.equal(await reader.readManifest(), null)
  assert.equal(openManifestCalls, 1, 'stuck manifest read did not pile up more reads')
  // Release late read -> late result is ignored, then the next read succeeds.
  releaseStuckManifest()
  const recovers = async read => {
    const end = Date.now() + 3000
    for (;;) {
      const value = await read()
      if (value) return value
      assert(Date.now() < end, 'reads did not resume')
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  const recovered = await recovers(() => reader.readManifest())
  assert.equal(recovered.setId, fx.setId)
  assert.equal(openManifestCalls, 2, 'recovery reads the file again, never the timed-out result')

  // Stalled photo read times out and does not pile up.
  const beforePhotoTimers = scheduled.length
  const stalledPhoto = reader.readPhoto(ID1)
  await waitCond(() => releaseStuckPhoto !== null)
  assert.equal(scheduled.length, beforePhotoTimers + 1)
  scheduled.at(-1).fn()
  assert.equal(await stalledPhoto, null, 'stalled photo resolves null on timeout')
  assert.equal(await reader.readPhoto(ID1), null)
  assert.equal(openPhotoCalls, 1, 'stuck photo read did not pile up more reads')
  releaseStuckPhoto()
  assert.ok(Buffer.isBuffer(await recovers(() => reader.readPhoto(ID1))), 'photo reads resume once stuck read clears')
  assert.equal(openPhotoCalls, 2, 'recovery reads the photo again')

  // 2. Host + page integration: stalled manifest times out at 2s, heartbeat returns valid active reply
  //    with count 0 and no key, no pileup on subsequent heartbeats, late result ignored, Enter dispatches a choice!
  const hostTimers = []
  let hostTimerSeq = 0
  const hostSchedule = (fn, ms) => {
    const entry = { id: ++hostTimerSeq, fn, ms, cancelled: false }
    hostTimers.push(entry)
    return entry
  }
  const hostCancel = entry => { if (entry) entry.cancelled = true }
  let manifestCalls = 0, stallManifest = false, releaseLateManifest = null
  const dispatched = []
  const h = hostHarness(t, {
    photos: [ID1, ID2],
    schedule: hostSchedule,
    cancel: hostCancel,
    onSubmit: async packet => {
      if (packet[0] === 'YouTube') {
        dispatched.push(packet[0])
        return { state: 'simulated' }
      }
      return { state: 'active', challenge: 'next-' + manifestCalls }
    },
    wrapReader: base => ({
      readPhoto: id => base.readPhoto(id),
      async readManifest() {
        manifestCalls++
        if (stallManifest) {
          const m = await base.readManifest()
          await new Promise(resolve => { releaseLateManifest = resolve })
          return m
        }
        return base.readManifest()
      }
    })
  })

  // Establish initial photos grant.
  const r1 = await h.event('pulse')
  assert.match(r1.key, /^[0-9a-f]{32}$/)
  assert.equal(r1.count, '2')

  // Now stall manifest reads!
  stallManifest = true
  const callsBeforeStall = manifestCalls
  const hb1 = h.event('pulse', r1.key)
  await waitCond(() => releaseLateManifest !== null)
  const activeTimeout = hostTimers.find(tm => !tm.cancelled && tm.ms === MANIFEST_READ_TIMEOUT)
  assert.ok(activeTimeout, 'host arms a 2s manifest read timeout')
  activeTimeout.fn()
  const res1 = await hb1
  assert.equal(res1.status, 200, 'heartbeat still returns valid 200 on manifest timeout')
  assert.equal(JSON.parse(res1.body).state, 'active')
  assert.equal(res1.key, undefined, 'no key on manifest timeout')
  assert.equal(res1.count, '0', 'count 0 on manifest timeout')
  assert.equal((await h.photo(r1.key, 0)).status, 404, 'old photo key retired on timeout')

  // Three more heartbeats while still stuck must NOT pile up more readManifest calls!
  for (let i = 0; i < 3; i++) {
    const r = await h.event('pulse')
    assert.equal(r.status, 200)
    assert.equal(JSON.parse(r.body).state, 'active')
    assert.equal(r.key, undefined)
    assert.equal(r.count, '0')
  }
  assert.equal(manifestCalls, callsBeforeStall + 1, 'stuck manifest read never piles up more reads')

  // Late manifest resolves -> ignored (does not reinstate key).
  releaseLateManifest()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await h.photo(r1.key, 0)).status, 404, 'late manifest result is ignored')

  // Verify with real served grid page (vmGrid) that stalled manifest clears photos while Enter dispatches a choice!
  stallManifest = true
  let releasePageStall = null
  const pageTimers = []
  const hPage = hostHarness(t, {
    photos: [ID1, ID2],
    schedule: (fn, ms) => { const e = { fn, ms, cancelled: false }; pageTimers.push(e); return e },
    cancel: e => { if (e) e.cancelled = true },
    onSubmit: async packet => {
      if (packet[0] === 'focus') return { state: 'comparing', challenge: 'c1' }
      if (packet[0] === 'YouTube') {
        dispatched.push('page-YouTube')
        return { state: 'simulated' }
      }
      return { state: 'active', challenge: 'c-' + Date.now() + '-' + Math.random() }
    },
    wrapReader: base => ({
      readPhoto: id => base.readPhoto(id),
      async readManifest() {
        await new Promise(resolve => { releasePageStall = resolve })
        return base.readManifest()
      }
    })
  })
  let pageTime = 0
  const pageHttp = async (path, { method = 'POST', body = null, photoKey } = {}) => {
    const r = method === 'GET' ? await hPage.get(path) : await hPage.post(path, body, photoKey)
    return { code: r.status, data: r.body, headers: r.headers }
  }
  const f = {
    origin: 'https://tv.example.test:8754',
    http: pageHttp,
    now: () => pageTime,
    elapse(ms) { pageTime += ms }
  }
  const page = await vmGrid(f)
  const waitPage = async pred => {
    const end = Date.now() + 3000
    while (!pred()) { assert(Date.now() < end, 'page timed out'); await new Promise(r => setImmediate(r)) }
  }
  await waitPage(() => page.comparing)
  page.advance(500) // triggers first active pulse -> stalls in readManifest
  await waitPage(() => releasePageStall !== null)
  const pendingTimer = pageTimers.find(tm => !tm.cancelled && tm.ms === MANIFEST_READ_TIMEOUT)
  assert.ok(pendingTimer)
  pendingTimer.fn()
  await waitPage(() => page.replies.length >= 3)
  assert.equal(page.replies.at(-1).headers['x-hafa-photos'], undefined)
  assert.equal(page.replies.at(-1).headers['x-hafa-photo-count'], '0')
  // Press ArrowRight and Enter while manifest is stuck -> choice MUST dispatch!
  page.press('ArrowRight')
  assert.equal(page.focused, 'YouTube')
  page.press('Enter')
  await waitPage(() => dispatched.includes('page-YouTube'))
  assert.match(page.status, /YouTube choice verified/)
  releasePageStall()
})

// --- 5. Page (home.cjs + grid.cjs) fake-clock lease and rotation tests ---

function browserHarness({ rotate = 8000, decode = null, onEvent = null, onChoice = null, published = true, comesBack = false, games = false, random = () => 0, start = 1700000000000, calm = false, signing = 0 } = {}) {
  const names = ORDER
  const tiles = names.map(name => ({ name, enabled: true, reason: '' }))
  const origin = 'https://tv.example.test:8754'
  const id = 'syn-session'
  const handlers = {}, timers = new Map(), layers = [], images = [], events = []
  let mono = 0, wall = start, timerClock = 0, seq = 0, busy = 0, challenge = 'c0', pubKey = null, errors = []

  const backdropHost = {
    appendChild(node) { node.parentNode = backdropHost; layers.push(node) },
    removeChild(node) { const i = layers.indexOf(node); if (i >= 0) layers.splice(i, 1); node.parentNode = null },
    replaceChild(node, old) { const i = layers.indexOf(old); if (i >= 0) layers[i] = node; node.parentNode = backdropHost }
  }
  const rootAttrs = {
    ...(published ? { 'data-published-photos': 'true' } : {}),
    ...(comesBack ? { 'data-comes-back': 'true' } : {}),
    ...(games ? { 'data-jellyfin-local': '10.0.0.10', 'data-combined-trial': 'true', 'data-games-host': 'games.example.test' } : {})
  }
  const trial = games ? {
    combinedTrial: true, unattended: true, jellyfinDestination: 'http://10.0.0.10:8753/web/index.html',
    gamesDestination: 'https://games.example.test:8757/'
  } : {}
  const navigation = []
  const elements = {
    clock: {}, status: {}, check: {}, focused: {}, message: { textContent: '' },
    'rest-clock': {}, 'rest-date': {}, date: {}, greeting: {}, theme: { querySelectorAll: () => [] },
    taken: { children: [0, 1].map(() => ({ className: '', style: {}, children: [{ textContent: '' }, { textContent: '' }] })) },
    rest: { className: '' }, back: { className: '', children: [{}, { textContent: '' }, {}] },
    'proof-trial': { getAttribute: name => rootAttrs[name] ?? null },
    backdrop: backdropHost
  }
  const on = (name, fn, capture) => {
    const list = handlers[name] ||= []
    if (capture) list.unshift(fn)
    else list.push(fn)
  }
  const button = name => ({
    textContent: name,
    setAttribute(k, v) { this[k] = v },
    addEventListener(k, fn) { this[k + 'Listener'] = fn },
    focus() { document.activeElement = this; this.onfocus(); this.focusListener?.() }
  })
  const buttons = names.map(button)
  if (games) elements.games = button('Games')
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
        return { ok: true, headers: { get: () => null }, json: async () => ({ id, challenge, tiles, ...trial }) }
      }
      const [event, pub] = body
      if (event === 'focus') pubKey = pub
      events.push(event)
      challenge = 'c' + events.length
      if (names.includes(event)) {
        await onChoice?.()
        return { ok: true, headers: { get: () => null }, json: async () => ({ state: 'simulated' }) }
      }
      if (event === 'focus') {
        return { ok: true, headers: { get: () => null }, json: async () => ({ state: 'comparing', challenge }) }
      }
      const plan = onEvent ? await onEvent(event, options.headers['X-Hafa-Photos'] ?? null, options.headers['X-Hafa-Front']) : responsePlan(event)
      if (plan.refused) return { ok: false, status: plan.refused, headers: { get: () => null }, json: async () => ({}) }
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
            : n === 'X-Hafa-Time' ? (plan.time === undefined ? null : String(plan.time))
            : null
        },
        json: async () => ({
          state: 'active', challenge,
          ...(plan.home !== undefined ? { home: plan.home } : {}),
          ...(games ? { games: plan.games ?? (event === 'Games' ? 'opening' : 'ready') } : {})
        })
      }
    } catch (e) { errors.push(e); throw e }
  }
  // Real signatures take real time, which this page's own clock knows nothing of. `busy` says one is on its way.
  const subtle = Object.fromEntries(['generateKey', 'exportKey', 'digest', 'sign'].map(name => [name, async (...args) => {
    busy += 1
    try {
      if (signing && name === 'sign') await new Promise(resolve => setTimeout(resolve, signing))
      return await webcrypto.subtle[name](...args)
    } finally { busy -= 1 }
  }]))
  const win = {
    isSecureContext: true, crypto: { subtle, getRandomValues: array => webcrypto.getRandomValues(array) }, addEventListener: on,
    hafaPhotoTiming: { rotate },
    matchMedia: () => ({ matches: calm })
  }
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [wall])) }
    static now() { return wall }
  }
  const ctx = {
    window: win, document, Image: FakeImage, location: { origin, replace: url => navigation.push(url) }, Date: FakeDate,
    AbortController, btoa, TextEncoder, fetch, performance: { now: () => mono },
    Math: Object.assign(Object.create(Math), { random }),
    setTimeout(fn, ms) { timers.set(++seq, { fn, at: timerClock + ms }); return seq },
    clearTimeout(n) { timers.delete(n) }, setInterval() {}
  }
  runInNewContext(homeJs, ctx)
  runInNewContext(gridJs, ctx)

  function advance(ms, { freezeMono = false, freezeWall = false } = {}) {
    const end = timerClock + ms
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > end) break
      timers.delete(next[0])
      const delta = next[1].at - timerClock
      timerClock = next[1].at
      if (!freezeMono) mono += delta
      if (!freezeWall) wall += delta
      next[1].fn()
    }
    const rem = end - timerClock
    timerClock = end
    if (!freezeMono) mono += rem
    if (!freezeWall) wall += rem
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
    let stopped = false, prevented = false
    const ev = { ...props, preventDefault() { prevented = true }, stopImmediatePropagation() { stopped = true } }
    for (const fn of handlers[type] || []) { fn(ev); if (stopped) break }
    return stopped || prevented
  }
  return {
    window: win, images, layers, events, buttons, document, elements, timers, navigation,
    get time() { return mono },
    get wall() { return wall },
    timerAt: at => [...timers.values()].find(tm => tm.at === at)?.fn,
    hasTimerAt: at => [...timers.values()].some(tm => tm.at === at),
    jump(ms) { mono += ms; wall += ms },
    stepMono(delta) { mono += delta },
    stepWall(delta) { wall += delta },
    advance,
    advanceWithFrozenMono(ms) { advance(ms, { freezeMono: true }) },
    // A sleeping device: timers and performance.now() stop, wall time does not.
    sleep(ms) { wall += ms },
    until, emit,
    // Until the page has nothing under way but its timers.
    async settle() {
      for (let quiet = 0; quiet < 6; quiet++) {
        await new Promise(resolve => setImmediate(resolve))
        if (busy) quiet = -1
      }
    },
    setPlan(fn) { responsePlan = fn },
    // What the page says about when the photo is from, and how fast it changed to that.
    date() {
      const on = elements.taken.children.filter(slot => slot.className === 'on')
      assert.ok(on.length <= 1, 'one date at a time')
      return on.length ? on[0].children.map(line => line.textContent).join(' / ') : null
    },
    // Every date that may still be seen, also one that's on its way out.
    datesLeft: () => elements.taken.children.filter(slot => slot.style.visibility !== 'hidden' && slot.children[0].textContent &&
      (slot.className === 'on' || slot.style.transitionDuration !== '0ms')).map(slot => slot.children[0].textContent),
    dateFade: () => elements.taken.children.map(slot => slot.style.transitionDuration),
    shown: () => layers.filter(n => n.className === 'on'),
    press(key) { emit('keydown', { key }); emit('keyup', { key }) },
    async heartbeat(ms = 2000, next = 2000) {
      advance(ms)
      await until(() => [...timers.values()].some(tm => tm.at === timerClock + next))
    },
    async activate() {
      const first = games ? 100 : 500 // The TV service's page asks sooner.
      await until(() => events.includes('focus') && [...timers.values()].some(tm => tm.at === first))
      advance(first)
      await until(() => (games ? elements.focused.textContent : elements.check.textContent?.includes('Test only')) &&
        [...timers.values()].some(tm => tm.at === timerClock + 2000))
    }
  }
}

test('page enforces 8s photo lease from heartbeat send time: late reply, hanging heartbeat, and Enter dispatches a choice', async () => {
  const K1 = '1'.repeat(32)
  const K2 = '2'.repeat(32)
  let mode = 'normal', releaseHang = null, releaseLate = null
  const b = browserHarness({
    onEvent: async () => {
      if (mode === 'delay-5s') {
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

  // Tiles remain usable after photo lease lapse: move AND dispatch choice on Enter!
  b.press('ArrowRight')
  assert.equal(b.document.activeElement, b.buttons[1], 'tiles stay usable after photos clear')
  b.press('Enter')
  // In-flight heartbeat owns the current challenge; releasing it sends the queued choice!
  releaseHang()
  releaseHang = null
  await b.until(() => b.events.includes('YouTube') && b.elements.status.textContent?.includes('YouTube choice verified'))

  // 2. Reply arriving 8.1s after send time (before 9s launcher watchdog) is refused for photos before reaching backdrop,
  //    and tiles still dispatch a choice!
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
  // Next timely heartbeat restores photos, then Enter dispatches a choice!
  mode2 = 'normal'
  b2.advance(2000)
  await b2.until(() => b2.images.length === 1)
  assert.ok(b2.images[0].src.startsWith('/photos/' + K2 + '/'))
  b2.press('ArrowRight')
  b2.press('Enter')
  await b2.until(() => b2.events.includes('YouTube') && b2.elements.status.textContent?.includes('YouTube choice verified'))
})

test('paused performance.now(), backwards clocks, hidden/suspended/resume events clear photos and restore on next heartbeat', async () => {
  const K1 = '1'.repeat(32)
  const K2 = '2'.repeat(32)

  // 1. Frozen performance.now() while wall clock advances -> lease MUST expire at 8s wall time (no infinite rearming!).
  let hang = false
  const b1 = browserHarness({
    onEvent: async () => hang ? new Promise(() => {}) : { key: K1, count: 2 }
  })
  await b1.activate()
  b1.images[0].onload()
  assert.equal(b1.shown().length, 1)
  hang = true
  b1.advanceWithFrozenMono(7999)
  assert.equal(b1.shown().length, 1, 'still shown just before 8s wall time')
  b1.advanceWithFrozenMono(1)
  assert.equal(b1.layers.length, 0, 'cleared at 8s wall time even with performance.now() frozen')
  assert.equal(b1.shown().length, 0)

  // 1b. The device sleeps and wakes with no hidden, freeze or resume event.
  let asleep = false
  const b1b = browserHarness({
    onEvent: async () => asleep ? new Promise(() => {}) : { key: K1, count: 2 }
  })
  await b1b.activate()
  b1b.images[0].onload()
  assert.equal(b1b.shown().length, 1)
  asleep = true
  b1b.sleep(60000)
  b1b.advance(250)
  assert.equal(b1b.layers.length, 0, 'cleared within 250 ms of waking')

  // 2. Wall clock going backwards OR performance.now() going backwards clears photos immediately.
  for (const which of ['wall', 'mono']) {
    let plan = { key: K1, count: 2 }
    const bb = browserHarness({ onEvent: async () => plan })
    await bb.activate()
    bb.images[0].onload()
    bb.images[1].onload()
    assert.equal(bb.shown().length, 1)
    // Step back by less than the time since the lease began, well before it ends.
    bb.advance(1000)
    assert.equal(bb.shown().length, 1)
    if (which === 'wall') bb.stepWall(-600)
    else bb.stepMono(-600)
    bb.advance(250)
    assert.equal(bb.layers.length, 0, `backwards ${which} clock clears photos`)
  }

  // 3. Reply arriving after wall clock stepped backwards since send is refused for photos.
  let releaseBack = null
  const bBack = browserHarness({
    onEvent: async () => {
      await new Promise(resolve => { releaseBack = resolve })
      return { key: K1, count: 2 }
    }
  })
  await bBack.until(() => bBack.events.includes('focus') && bBack.hasTimerAt(500))
  bBack.advance(500)
  await bBack.until(() => releaseBack !== null)
  bBack.stepWall(-500)
  releaseBack()
  await bBack.until(() => bBack.elements.check.textContent?.includes('Test only'))
  assert.equal(bBack.images.length, 0, 'reply with backwards wall clock refused')

  // 4. Freeze clears photos immediately; resume + next valid heartbeat brings photos back!
  let plan4 = { key: K1, count: 2 }
  const b4 = browserHarness({ onEvent: async () => plan4 })
  await b4.activate()
  b4.images[0].onload()
  assert.equal(b4.shown().length, 1)
  b4.emit('freeze')
  assert.equal(b4.layers.length, 0, 'freeze clears photos immediately')
  assert.equal(b4.images[0].src, undefined)
  // Next valid heartbeat after resume restores photos!
  b4.emit('resume')
  plan4 = { key: K2, count: 2 }
  await b4.heartbeat(2000)
  await b4.until(() => b4.images.some(img => img.src && img.src.startsWith('/photos/' + K2 + '/')))
  b4.images.at(-1).onload()
  assert.equal(b4.shown().length, 1, 'photos return on next valid heartbeat after freeze')

  // 5. Standalone published home.cjs: visibilitychange (hidden), pagehide, and resume with expired lease clear right away,
  //    and a subsequent valid heartbeat restores photos!
  const handlers = {}, timers = new Map(), layers = [], images = []
  let mono = 1000, wall = 1700000000000, tSeq = 0
  const host = {
    appendChild(n) { n.parentNode = host; layers.push(n) },
    removeChild(n) { const i = layers.indexOf(n); if (i >= 0) layers.splice(i, 1); n.parentNode = null },
    replaceChild(n, o) { const i = layers.indexOf(o); if (i >= 0) layers[i] = n; n.parentNode = host }
  }
  const on = (name, fn) => { (handlers[name] ||= []).push(fn) }
  const emit = name => { for (const fn of handlers[name] || []) fn({}) }
  const msgEl = { textContent: '' }
  const doc = {
    hidden: false, body: { className: '' }, addEventListener: on,
    getElementById: id => id === 'backdrop' ? host : id === 'message' ? msgEl : { textContent: '' },
    querySelector: () => ({ getAttribute: n => n === 'data-published-photos' ? 'true' : null }),
    querySelectorAll: () => Array.from({ length: 7 }, () => ({ setAttribute() {}, focus() {} })),
    createElement: () => ({ style: {}, appendChild() {}, getContext: () => ({ drawImage() {} }) })
  }
  const win = { isSecureContext: true, crypto: {}, addEventListener: on, matchMedia: () => ({ matches: false }) }
  class Img { constructor() { this.style = {}; this.className = ''; images.push(this) } removeAttribute(n) { delete this[n] } }
  class D extends Date { constructor(...a) { super(...(a.length ? a : [wall])) } static now() { return wall } }
  runInNewContext(homeJs, {
    window: win, document: doc, Image: Img, Date: D, performance: { now: () => mono },
    Math: Object.assign(Object.create(Math), { random: () => 0 }),
    setTimeout(fn, ms) { timers.set(++tSeq, { fn, ms }); return tSeq },
    clearTimeout(id) { timers.delete(id) }, setInterval() {}
  })
  const grantLease = () => ({ monoFrom: mono, monoUntil: mono + 8000, wallFrom: wall, wallUntil: wall + 8000 })

  const shownCount = () => layers.filter(n => n.className === 'on').length
  win.hafaBackdrop.key(K1, 2, grantLease())
  win.hafaBackdrop.message('Standalone note', grantLease())
  images.at(-1).onload()
  assert.equal(shownCount(), 1)
  assert.equal(msgEl.textContent, 'Standalone note')
  // Hidden clears photos and message right away.
  doc.hidden = true
  emit('visibilitychange')
  assert.equal(layers.length, 0, 'visibilitychange hidden clears photos immediately in published mode')
  assert.equal(msgEl.textContent, '', 'visibilitychange hidden clears message immediately in published mode')
  // Visible + next valid heartbeat restores photos and message.
  doc.hidden = false
  emit('visibilitychange')
  win.hafaBackdrop.key(K1, 2, grantLease())
  win.hafaBackdrop.message('Standalone note', grantLease())
  images.at(-1).onload()
  assert.equal(shownCount(), 1, 'next valid heartbeat restores photos after visibilitychange')
  assert.equal(msgEl.textContent, 'Standalone note')
  // pagehide clears photos and message right away.
  emit('pagehide')
  assert.equal(layers.length, 0, 'pagehide clears photos immediately in published mode')
  assert.equal(msgEl.textContent, '', 'pagehide clears message immediately in published mode')
  // Next valid heartbeat restores photos and message.
  win.hafaBackdrop.key(K2, 2, grantLease())
  win.hafaBackdrop.message('Before sleep', grantLease())
  images.at(-1).onload()
  assert.equal(shownCount(), 1)
  assert.equal(msgEl.textContent, 'Before sleep')
  // Resume with expired lease (clock jumped past 8s without timer firing) clears photos and message right away!
  wall += 9000
  emit('resume')
  assert.equal(layers.length, 0, 'resume with expired lease clears photos immediately')
  assert.equal(msgEl.textContent, '', 'resume with expired lease clears message immediately')
  // Next valid heartbeat brings photos and message back!
  win.hafaBackdrop.key(K2, 2, grantLease())
  win.hafaBackdrop.message('After wake', grantLease())
  images.at(-1).onload()
  assert.equal(shownCount(), 1, 'next valid heartbeat restores photos after expired resume')
  assert.equal(msgEl.textContent, 'After wake')
})

test('without publishedDir legacy timing is unchanged: 5-second heartbeat delay keeps photos past 8s from send time', async t => {
  // Host without published does NOT set data-published-photos.
  const legacyServe = gridHandler('tv.example.test:8754', '192.0.2.10', {
    live: () => 's1', begin: () => ({ id: 'syn', challenge: 'c' }), submit: async () => ({ state: 'active', challenge: 'n' }),
    comparison: () => 'abcdabcdabcd'
  }, () => {}, { photos: { assets: new Map([['/photos/0', ['image/jpeg', syntheticJpeg('legacy')]]]) } })
  let legacyHtml
  await legacyServe(
    { url: '/', method: 'GET', headers: { host: 'tv.example.test:8754' }, socket: { encrypted: true, remoteAddress: '192.0.2.10' } },
    { setHeader() {}, writeHead() {}, end(d) { legacyHtml = d } }
  )
  assert.doesNotMatch(legacyHtml, /data-published-photos/)
  assert.match(legacyHtml, /data-photos="1"/)

  // Page without data-published-photos keeps photos across a 5-second heartbeat delay (past 8s from send time!).
  const K1 = '1'.repeat(32)
  let releaseDelay = null
  const b = browserHarness({
    published: false,
    onEvent: async () => {
      await new Promise(resolve => { releaseDelay = resolve })
      return { key: K1, count: 2 }
    }
  })
  await b.until(() => b.events.includes('focus') && b.hasTimerAt(500))
  b.advance(500) // sends first pulse at t=500
  await b.until(() => releaseDelay !== null)
  b.advance(5000) // 5s heartbeat delay -> arrives at t=5500
  releaseDelay()
  releaseDelay = null
  await b.until(() => b.images.length === 1 && b.hasTimerAt(7500))
  b.images[0].onload()
  assert.equal(b.shown().length, 1)

  // Next heartbeat fires at t=7500 and is ALSO delayed 5s (arrives at t=12500, within 9s watchdog of contact=5500).
  b.advance(2000) // t=7500
  await b.until(() => releaseDelay !== null)
  // At t=8500 (8s after first heartbeat send time 500!): published mode would clear here, legacy mode MUST keep photos!
  b.advance(1000) // t=8500
  assert.equal(b.shown().length, 1, 'legacy mode keeps photos past 8s from send time')
  b.advance(4000) // t=12500 (5s delay on heartbeat 2)
  releaseDelay()
  releaseDelay = null
  await b.until(() => b.hasTimerAt(14500))
  assert.equal(b.shown().length, 1, 'legacy mode keeps photos uninterrupted across 5s heartbeat delays')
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
  assert.equal(b1.shown().length, 0, 'decode finishing past lease never shows')
  assert.equal(b1.layers.length, 0)

  // 2. Hiding during a fade AND during a preload drops retiring, front, and next immediately.
  plan = { key: K1, count: 3 }
  const b2 = browserHarness({ rotate: 5000, onEvent: async () => plan })
  await b2.activate()
  b2.images[0].onload()
  b2.images[1].onload()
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
  // Adding photos back restores backdrop without restart!
  plan = { key: '4'.repeat(32), count: 2 }
  await b2.heartbeat(2000)
  await b2.until(() => b2.images.some(img => img.src && img.src.startsWith('/photos/' + '4'.repeat(32) + '/')))
  b2.images.at(-1).onload()
  assert.equal(b2.shown().length, 1)
  // Drop back to 0 photos and verify tiles dispatch a choice on Enter!
  plan = { key: K3, count: 0 }
  await b2.heartbeat(2000)
  await b2.until(() => b2.layers.length === 0)
  b2.press('ArrowRight')
  assert.equal(b2.document.activeElement, b2.buttons[1])
  b2.press('Enter')
  await b2.until(() => b2.events.includes('YouTube') && b2.elements.status.textContent?.includes('YouTube choice verified'))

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
    assert.doesNotMatch(code, /\b(?:const|let|class)\b(?!=)/, name + ' must stay ES5')
    assert.doesNotMatch(code, /=>|`/, name + ' must not use arrows or template literals')
  }
})

// --- 6. Supervised Mac app packaging + favorites-operator.mjs integration tests ---

test('supervised Mac Favorites bundle imports favorites-operator.mjs without published.mjs', async t => {
  const script = readFileSync(new URL('./MacPairing/build-operator.sh', import.meta.url), 'utf8')
  const baseMatch = script.match(/resources=\(([\s\S]*?)\)/)
  const favMatch = script.match(/elif \[\[ \$favorites == true \]\]; then\s+resources\+=\(([\s\S]*?)\)/)
  assert.ok(baseMatch && favMatch, 'build-operator.sh defines base and favorites resource lists')
  const resources = [
    ...baseMatch[1].trim().split(/\s+/),
    ...favMatch[1].trim().split(/\s+/)
  ]
  assert.ok(resources.includes('favorites-operator.mjs'))
  assert.equal(resources.includes('published.mjs'), false, 'Favorites bundle does not ship published.mjs')
  assert.equal(resources.includes('published-manifest.mjs'), false, 'Favorites bundle does not ship published-manifest.mjs')

  const staged = tempDir(t)
  for (const name of resources) {
    copyFileSync(new URL('./' + name, import.meta.url), join(staged, name))
  }
  const mod = await import(pathToFileURL(join(staged, 'favorites-operator.mjs')).href)
  assert.equal(typeof mod.favoritesOperator, 'function')
  assert.equal(typeof mod.favoritesSettings, 'function')
})

test('unattended favorites-operator with publishedDir ignores legacy photosDir, updates live, writes/clears now.json, and dispatches choices', async t => {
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
  const lines = [], nativeOps = []
  let time = 0, tick = null, handler = null, exit = null, pending = '', launched = false
  output.on('data', chunk => {
    pending += chunk.toString()
    let end
    while ((end = pending.indexOf('\n')) !== -1) {
      const frame = pending.slice(0, end)
      pending = pending.slice(end + 1)
      const body = JSON.parse(frame.slice(1))
      if (frame[0] === 'O') lines.push(body)
      else {
        nativeOps.push(body)
        if (body.op === 'stop') input.write('N' + JSON.stringify({ op: 'stopped', seq: body.seq, generation: body.generation }) + '\n')
        else if (body.op === 'current') input.write('N' + JSON.stringify({
          op: 'currentResult', seq: body.seq, generation: body.generation, status: 'app',
          appId: launched ? 'syn-1' : '17', namespace: launched ? 5 : 4, ended: false
        }) + '\n')
        else if (body.op === 'launch') {
          launched = true
          input.write('N' + JSON.stringify({ op: 'launchResult', seq: body.seq, generation: body.generation, status: 'accepted', ended: false }) + '\n')
        }
      }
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

  // No published manifest yet: legacy photosDir is ignored, no key issued, count is 0.
  assert.equal(page.replies.at(-1).headers['x-hafa-photos'], undefined)
  assert.equal(page.replies.at(-1).headers['x-hafa-photo-count'], '0')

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
  const first = [ID1, ID2].find(id => img.data.equals(syntheticJpeg(id)))
  assert.ok(first, 'one of the two photos was served')
  await until(() => existsSync(nowPath) && parseNowStatus(readFileSync(nowPath))?.photos?.[0] === first)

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
  await until(() => existsSync(nowPath) && parseNowStatus(readFileSync(nowPath))?.photos?.[0] === ID2)

  // Remove manifest again -> count drops to 0, no key, AND pressing Enter still dispatches a tile choice!
  rmSync(fx.manifestPath)
  const count3 = page.replies.length
  page.advance(2000)
  await until(() => page.replies.length > count3)
  assert.equal(page.replies.at(-1).headers['x-hafa-photos'], undefined)
  assert.equal(page.replies.at(-1).headers['x-hafa-photo-count'], '0')
  page.press('ArrowRight')
  assert.equal(page.focused, 'YouTube')
  page.press('Enter')
  await until(() => nativeOps.some(op => op.op === 'launch' && op.app === 'YouTube'))
  for (let i = 0; i < 200 && lines.at(-1).state !== 'nativeVerified'; i++) {
    time += 20
    tick?.()
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(lines.at(-1).state, 'nativeVerified')

  // Stopping the operator clears status/now.json cleanly and exits 0.
  assert.equal((await send('stop')).state, 'ended')
  await until(() => exit !== null)
  assert.equal(exit, 0)
  await until(() => !existsSync(nowPath))
  assert.ok(tick === null || typeof tick === 'function')

  // The round is kept for the next child, in the private state directory.
  // It is on disk before the child reports its end, so nothing needs to wait for it here.
  const orderPath = join(dir, PHOTO_ORDER_FILENAME)
  assert.deepEqual(JSON.parse(readFileSync(orderPath)).shown, [...new Set([first, ID2])])
  assert.equal(statSync(orderPath).mode & 0o7777, 0o600)
})

// --- 7. Speed and message (p4.08 part 1) host, page, clock-jump and mixed-version tests ---

test('host sends home only on active signed heartbeats, ties photo key to photosId, keeps full setId in now.json, and enforces 8-day and expiry limits', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2] })
  const t0 = h.wall

  // Non-heartbeat and non-active replies NEVER carry home.
  const beginRes = await h.post('/begin', null)
  assert.equal(beginRes.status, 200)
  assert.equal('home' in JSON.parse(beginRes.body), false, '/begin never carries home')

  h.replies.focus = { state: 'comparing', challenge: 'c1' }
  const focusRes = await h.event('focus')
  assert.equal('home' in JSON.parse(focusRes.body), false, 'focus/comparing never carries home')

  h.replies.pulse = { state: 'comparing', challenge: 'c2' }
  const comparingPulse = await h.event('pulse')
  assert.equal('home' in JSON.parse(comparingPulse.body), false, 'comparing pulse never carries home')
  delete h.replies.pulse

  // Older manifest without seconds/message gives today's defaults (8s, null message).
  const r0 = await h.event('pulse')
  assert.deepEqual(JSON.parse(r0.body).home, { seconds: 8, message: null })
  // The Mac's time comes with the same answers, and with no other.
  assert.deepEqual([beginRes, focusRes, comparingPulse, r0].map(answer => answer.headers['x-hafa-time']), [undefined, undefined, undefined, String(t0)])
  assert.equal((await h.photo(r0.key, 0)).status, 200)
  const initialSetId = h.fx.setId
  assert.equal((await h.readNow()).setId, initialSetId)

  // Posting a message and changing speed keeps the SAME photo key (photosId unchanged) and updates now.json setId!
  h.now += 2000
  h.wall += 2000
  const until = h.wall + 60_000
  h.fx.publish([ID1, ID2], { seconds: 15, message: { text: 'Dinner at 6', until } })
  assert.notEqual(h.fx.setId, initialSetId)
  // Photo request before next heartbeat still succeeds with the SAME key and updates now.json to new setId!
  assert.equal((await h.photo(r0.key, 1)).status, 200, 'same photosId keeps photo key valid across message/speed change')
  assert.equal((await h.readNow()).setId, h.fx.setId, 'now.json records the new full setId')

  const r1 = await h.event('pulse', r0.key)
  assert.equal(r1.key, r0.key, 'heartbeat keeps the same photo key when only settings change')
  assert.deepEqual(JSON.parse(r1.body).home, { seconds: 15, message: { text: 'Dinner at 6', left: 60_000 } })
  assert.equal((await h.readNow()).setId, h.fx.setId)

  // Move heartbeat also carries home.
  h.now += 2000
  h.wall += 2000
  const rMove = await h.event('move', r1.key)
  assert.equal(rMove.key, r1.key)
  assert.deepEqual(JSON.parse(rMove.body).home, { seconds: 15, message: { text: 'Dinner at 6', left: 58_000 } })

  // Choice reply NEVER carries home and retires the photo grant.
  h.replies.YouTube = { state: 'simulated' }
  const choiceRes = await h.event('YouTube', r1.key)
  assert.equal('home' in JSON.parse(choiceRes.body), false, 'choice reply never carries home')
  delete h.replies.YouTube

  // Control server killed before expiry (no republish): host stops sending message once wall >= until.
  h.now += 58_000
  h.wall += 58_000
  const atExpiry = await h.event('pulse')
  assert.deepEqual(JSON.parse(atExpiry.body).home, { seconds: 15, message: null }, 'expired message is not sent even without republish')

  // Host ignores message with until > 8 days ahead, keeping photos and speed intact; exact 8 days is allowed.
  h.now += 2000
  h.wall += 2000
  h.fx.publish([ID1, ID2], { seconds: 20, message: { text: 'Too far', until: h.wall + MAX_MESSAGE_AHEAD_MS + 1 } })
  const tooFar = await h.event('pulse', atExpiry.key)
  assert.equal(tooFar.key, atExpiry.key)
  assert.deepEqual(JSON.parse(tooFar.body).home, { seconds: 20, message: null }, 'until > 8 days ahead is ignored')

  h.fx.publish([ID1, ID2], { seconds: 20, message: { text: 'Exactly 8 days', until: h.wall + MAX_MESSAGE_AHEAD_MS } })
  const exact8 = await h.event('pulse', tooFar.key)
  assert.deepEqual(JSON.parse(exact8.body).home, {
    seconds: 20, message: { text: 'Exactly 8 days', left: MAX_MESSAGE_AHEAD_MS }
  })

  // Unreadable/missing manifest omits home completely and clears photos.
  rmSync(h.fx.manifestPath)
  h.now += 2000
  h.wall += 2000
  const missing = await h.event('pulse', exact8.key)
  assert.equal(missing.key, undefined)
  assert.equal(missing.count, '0')
  assert.equal('home' in JSON.parse(missing.body), false, 'unreadable manifest omits home')

  // Zero photos + message still sends home with the message.
  h.fx.publish([], { seconds: 12, message: { text: 'No photos today', until: h.wall + 30_000 } })
  const emptyPhotos = await h.event('pulse')
  assert.equal(emptyPhotos.count, '0')
  assert.deepEqual(JSON.parse(emptyPhotos.body).home, {
    seconds: 12, message: { text: 'No photos today', left: 30_000 }
  })

  // Older publisher dropping seconds and message clears the message and returns to 8s without blinking photos!
  h.fx.publish([ID1, ID2], { seconds: 25, message: { text: 'Active msg', until: h.wall + 30_000 } })
  const beforeDrop = await h.event('pulse')
  assert.equal(JSON.parse(beforeDrop.body).home.seconds, 25)
  assert.equal(JSON.parse(beforeDrop.body).home.message.text, 'Active msg')
  h.fx.publish([ID1, ID2]) // no seconds, no message
  h.now += 2000
  h.wall += 2000
  const afterDrop = await h.event('pulse', beforeDrop.key)
  assert.equal(afterDrop.key, beforeDrop.key, 'dropping settings keeps same photo key when photos unchanged')
  assert.deepEqual(JSON.parse(afterDrop.body).home, { seconds: 8, message: null })

  // Unsigned / wrong-host / wrong-TV request gets 404 with no body/home.
  let badStatus = 0, badBody = ''
  await h.serve(
    { url: '/event', method: 'POST', headers: { host: 'other.test:8754' }, socket: { encrypted: true, remoteAddress: '192.0.2.10' } },
    { setHeader() {}, writeHead(c) { badStatus = c }, end(b) { badBody = b ?? '' } }
  )
  assert.equal(badStatus, 404)
  assert.equal(badBody, '')

  // Non-published (legacy) host never sends home.
  const legacyServe = gridHandler('tv.example.test:8754', '192.0.2.10', {
    live: () => 's1', begin: () => ({ id: 'syn', challenge: 'c' }), submit: async () => ({ state: 'active', challenge: 'n' }),
    comparison: () => 'abcdabcdabcd'
  }, () => {}, { photos: { assets: new Map([['/photos/0', ['image/jpeg', syntheticJpeg('legacy')]]]) } })
  let legacyBody = ''
  await legacyServe({
    url: '/event', method: 'POST', socket: { encrypted: true, remoteAddress: '192.0.2.10' },
    headers: { host: 'tv.example.test:8754', origin: 'https://tv.example.test:8754', 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(['pulse', null, 'sig'])) }
  }, { setHeader() {}, writeHead() {}, end(d) { legacyBody = d }, writable: true, socket: { writable: true } })
  assert.equal('home' in JSON.parse(legacyBody), false, 'legacy mode never sends home')
  assert.ok(t0 > 0)
})

test('host rejects hidden photo on both pre-read and post-read checks even when a message changes in the same second, and late stale-session heartbeat never sends home', async t => {
  let pausePhoto = null
  let readPhotoCalls = 0
  const manifestGates = []
  let pausedManifests = 0
  const h = hostHarness(t, {
    photos: [ID1, ID2],
    wrapReader: base => ({
      async readManifest() {
        const m = await base.readManifest()
        if (manifestGates.length) {
          pausedManifests++
          await manifestGates.shift()
        }
        return m
      },
      async readPhoto(id) {
        readPhotoCalls++
        const bytes = await base.readPhoto(id)
        if (pausePhoto) await new Promise(resolve => { pausePhoto = resolve })
        return bytes
      }
    })
  })
  const wait = async pred => {
    const end = Date.now() + 2000
    while (!pred()) { assert(Date.now() < end, 'wait timed out'); await new Promise(r => setImmediate(r)) }
  }

  // Establish grant on [ID1, ID2] with a message.
  const r1 = await h.event('pulse')
  assert.equal((await h.photo(r1.key, 0)).status, 200)

  // Hide ID1 AND post a message in the same second -> pre-read check rejects old key BEFORE touching photo bytes on disk!
  const callsBeforeHide = readPhotoCalls
  h.fx.publish([ID2], { message: { text: 'Dinner at 6', until: h.wall + 60_000 }, prune: true })
  assert.equal((await h.photo(r1.key, 0)).status, 404, 'pre-read check refuses hidden photo even alongside message')
  assert.equal(readPhotoCalls, callsBeforeHide, 'pre-read photosId check stops request before readPhoto')
  assert.equal(await h.readNow(), null)

  // New heartbeat gets new key AND the message.
  h.now += 2000
  h.wall += 2000
  const r2 = await h.event('pulse', r1.key)
  assert.notEqual(r2.key, r1.key)
  assert.equal(r2.count, '1')
  assert.equal(JSON.parse(r2.body).home.message.text, 'Dinner at 6')

  // Hide ID2 mid-read (after readPhoto, before post-read check) while updating message -> post-read check rejects!
  pausePhoto = true
  const inFlight = h.photo(r2.key, 0)
  await wait(() => typeof pausePhoto === 'function')
  h.fx.publish([ID3], { message: { text: 'Updated note', until: h.wall + 60_000 }, prune: true })
  pausePhoto()
  pausePhoto = null
  const midRes = await inFlight
  assert.equal(midRes.status, 404, 'post-read check refuses hidden photo even alongside message update')
  assert.equal(midRes.body, undefined)

  // Late heartbeat from retired session whose manifest read finishes after session changed NEVER carries home!
  let releaseLate
  manifestGates.push(new Promise(resolve => { releaseLate = resolve }))
  const latePulse = h.event('pulse', r2.key)
  await wait(() => pausedManifests === 1)
  h.session = 'sess-2'
  const successor = await h.event('pulse')
  assert.equal(JSON.parse(successor.body).home.message.text, 'Updated note')
  releaseLate()
  const lateRes = await latePulse
  assert.equal(lateRes.key, undefined)
  assert.equal('home' in JSON.parse(lateRes.body), false, 'late retired-session heartbeat never carries home')
})

test('host backward clock jump compared with monotonic clock treats earlier messages as expired until a new manifest arrives', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2] })
  const until1 = h.wall + 60_000
  h.fx.publish([ID1, ID2], { seconds: 12, message: { text: 'Earlier message', until: until1 } })

  // 1. Message is live initially, then expires naturally at +62s.
  const r1 = await h.event('pulse')
  assert.deepEqual(JSON.parse(r1.body).home, { seconds: 12, message: { text: 'Earlier message', left: 60_000 } })
  h.now += 62_000
  h.wall += 62_000
  const r2 = await h.event('pulse', r1.key)
  assert.deepEqual(JSON.parse(r2.body).home, { seconds: 12, message: null })

  // 2. Mac's wall clock jumps backward 30 seconds (back before until1!) -> earlier message MUST NOT come back!
  h.now += 2000
  h.wall -= 30_000
  const rJump1 = await h.event('pulse', r2.key)
  assert.deepEqual(JSON.parse(rJump1.body).home, { seconds: 12, message: null }, 'backward wall jump must not resurrect expired message')

  // Subsequent heartbeats with the same manifest STILL treat it as expired!
  h.now += 2000
  h.wall += 2000
  const rJump2 = await h.event('pulse', rJump1.key)
  assert.deepEqual(JSON.parse(rJump2.body).home, { seconds: 12, message: null }, 'stays expired on later heartbeats until new manifest')

  // 3. A NEW manifest arrives after the jump -> new message is shown!
  const until2 = h.wall + 60_000
  h.fx.publish([ID1, ID2], { seconds: 12, message: { text: 'Fresh message', until: until2 } })
  h.now += 2000
  h.wall += 2000
  const rFresh = await h.event('pulse', rJump2.key)
  assert.deepEqual(JSON.parse(rFresh.body).home, { seconds: 12, message: { text: 'Fresh message', left: 58_000 } })

  // 4. Backward clock jump during a gap where wall > lastWall, but wall fell behind monotonic time by 10s!
  //    mono advances +30s, wall advances only +20s (net -10s backward jump relative to monotonic clock).
  h.now += 30_000
  h.wall += 20_000
  const rDrift = await h.event('pulse', rFresh.key)
  assert.deepEqual(JSON.parse(rDrift.body).home, { seconds: 12, message: null }, 'monotonic comparison catches backward jump across a gap')

  // Still expired on next normal heartbeat until another new manifest arrives.
  h.now += 2000
  h.wall += 2000
  const rDrift2 = await h.event('pulse', rDrift.key)
  assert.deepEqual(JSON.parse(rDrift2.body).home, { seconds: 12, message: null })

  const until3 = h.wall + 60_000
  h.fx.publish([ID1, ID2], { seconds: 10, message: { text: 'Third message', until: until3 } })
  h.now += 2000
  h.wall += 2000
  const rThird = await h.event('pulse', rDrift2.key)
  assert.deepEqual(JSON.parse(rThird.body).home, { seconds: 10, message: { text: 'Third message', left: 58_000 } })
})

test('ordinary drift between the two clocks never takes a message down', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2] })
  const DAY = 24 * 60 * 60 * 1000
  h.fx.publish([ID1, ID2], { message: { text: 'All week', until: h.wall + 7 * DAY } })
  let key
  // The monotonic clock runs 20 parts per million fast for five days of heartbeats.
  for (let minute = 0; minute < 5 * 24 * 60; minute += 10) {
    h.now += 600_000
    h.wall += 600_000 - 12
    const reply = await h.event('pulse', key)
    key = reply.key
    assert.equal(JSON.parse(reply.body).home.message?.text, 'All week')
  }
  // The same drift over one long gap, and a small step back by the time service.
  h.now += DAY
  h.wall += DAY - 1728
  const gap = await h.event('pulse', key)
  assert.equal(JSON.parse(gap.body).home.message?.text, 'All week')
  h.now += 5
  h.wall -= 200
  const step = await h.event('move', gap.key)
  assert.equal(JSON.parse(step.body).home.message?.text, 'All week')
})

test('page applies speed to current photo (60s to 5s halfway and 5s to 60s) without reset, reshuffle or reload', async () => {
  const K1 = '1'.repeat(32)
  let home = { seconds: 60, message: null }
  const b = browserHarness({ onEvent: async () => ({ key: K1, count: 3, home }) })

  await b.activate() // t=500, preload image 0
  assert.equal(b.images.length, 1)
  b.images[0].onload() // shownAt = 500, schedules rotation at 60500, preloads image 1
  assert.equal(b.shown().length, 1)
  assert.equal(b.shown()[0], b.images[0])
  assert.equal(b.images.length, 2)
  b.images[1].onload() // image 1 is ready

  // Advance 30s (halfway through the 60s photo) via normal heartbeats -> still showing image 0!
  for (let i = 0; i < 15; i++) await b.heartbeat(2000)
  assert.equal(b.time, 30500)
  assert.equal(b.shown()[0], b.images[0], 'still showing image 0 at 30s of 60s')
  assert.equal(b.images.length, 2, 'no extra image loads during 60s wait')

  // Change speed from 60s to 5s at t=32500 (past 500 + 5000 = 5500 -> delay = 0)!
  home = { seconds: 5, message: null }
  await b.heartbeat(2000) // t=32500, reschedules rotation to max(0, 500 + 5000 - 32500) = 0
  b.advance(0)
  assert.equal(b.shown()[0], b.images[1], 'switched immediately to preloaded next photo when 60s dropped to 5s')
  assert.equal(b.images.length, 2, 'no reset, reshuffle or reload')

  // Finish fade cleanup (1200ms) -> preloads image 2.
  b.advance(1200)
  assert.equal(b.images.length, 3)
  b.images[2].onload()

  // Now change speed from 5s to 60s halfway through image 1 (shownAt=32500; heartbeat at t=34500 -> delay=58000 -> fires at 92500)!
  home = { seconds: 60, message: null }
  b.advance(800) // t=34500 -> triggers heartbeat
  await b.until(() => b.hasTimerAt(36500))
  // At t=37500 (5s after image 1 appeared), it MUST NOT switch because speed is now 60s!
  await b.heartbeat(2000) // t=36500
  await b.heartbeat(2000) // t=38500
  assert.equal(b.shown()[0], b.images[1], 'did not switch at old 5s deadline after extending to 60s')
  // Advance to 92500 (60s after shownAt=32500) -> switches to image 2!
  for (let i = 0; i < 27; i++) await b.heartbeat(2000) // t=92500
  assert.equal(b.shown()[0], b.images[2], 'switched at rescheduled 60s deadline')
})

test('page message lifecycle: expiry, host down, late reply, fade continuity, hide+message, suspend/wake, markup, and mixed versions', async () => {
  const K1 = '1'.repeat(32)
  const K2 = '2'.repeat(32)

  // 1. Message posted during a fade does NOT change photo key or interrupt the fade;
  //    markup is assigned strictly via textContent; expiry (left < 8s) and host hang (8s lease) both clear it!
  let plan = { key: K1, count: 3, home: { seconds: 5, message: null } }
  let hang = false
  const b1 = browserHarness({
    onEvent: async () => hang ? new Promise(() => {}) : plan
  })
  await b1.activate() // t=500
  b1.images[0].onload()
  b1.images[1].onload()
  await b1.heartbeat(2000) // t=2500
  await b1.heartbeat(2000) // t=4500
  b1.advance(1000) // t=5500 -> fade in progress (5500..6700)
  assert.equal(b1.layers.length, 2, 'fade in progress')
  assert.equal(b1.shown()[0], b1.images[1])

  // Post a message with HTML markup RIGHT IN THE MIDDLE OF THE FADE (same key K1)!
  plan = { key: K1, count: 3, home: { seconds: 5, message: { text: '<b>Dinner</b> at 6', left: 3500 } } }
  await b1.heartbeat(1000) // t=6500 -> sent at 6500, expires at 6500 + 3500 = 10000
  assert.equal(b1.layers.length, 2, 'fade was NOT interrupted by posting a message')
  assert.equal(b1.shown()[0], b1.images[1], 'photo did NOT blink when message posted during fade')
  assert.equal(b1.elements.message.textContent, '<b>Dinner</b> at 6')
  assert.equal(b1.elements.message.innerHTML, undefined, 'markup never uses innerHTML')

  // Control server / host stops renewing: page deadline ends message right at sendTime + left (t=10000),
  // even while photos remain alive until 8s lease (t=14500)!
  hang = true
  b1.advance(3499) // t=9999
  assert.equal(b1.elements.message.textContent, '<b>Dinner</b> at 6', 'message visible 1ms before left deadline')
  b1.advance(1) // t=10000
  assert.equal(b1.elements.message.textContent, '', 'message cleared right at sendTime + left')
  assert.equal(b1.shown().length, 1, 'photos still alive until their own 8s lease')

  // 2. Host killed / heartbeat hanging with long left (60s) -> 8s lease ends message AND photos, tiles stay usable!
  let hang2 = false
  const b2 = browserHarness({
    onEvent: async () => hang2
      ? new Promise(() => {})
      : { key: K1, count: 2, home: { seconds: 8, message: { text: 'Host will die', left: 60_000 } } }
  })
  await b2.activate() // t=500 -> lease ends at t=8500
  b2.images[0].onload()
  assert.equal(b2.elements.message.textContent, 'Host will die')
  hang2 = true
  b2.advance(7999) // t=8499
  assert.equal(b2.elements.message.textContent, 'Host will die')
  b2.advance(1) // t=8500
  assert.equal(b2.elements.message.textContent, '', 'message cleared at 8s lease when host hangs')
  assert.equal(b2.layers.length, 0, 'photos cleared at 8s lease too')

  // 3. Late reply arriving after message's `left` expired (still within 8s photo lease) refuses message
  //    in grid.cjs BEFORE it ever reaches backdrop.message!
  let releaseLate = null
  let step3 = 0
  const b3 = browserHarness({
    onEvent: async () => {
      step3++
      if (step3 === 1) {
        await new Promise(resolve => { releaseLate = resolve })
        return { key: K1, count: 2, home: { seconds: 8, message: { text: 'Already expired', left: 2000 } } }
      }
      return { key: K1, count: 2, home: { seconds: 8, message: null } }
    }
  })
  let backdropMsgCalls = 0
  const origMsg = b3.window.hafaBackdrop.message
  b3.window.hafaBackdrop.message = (...args) => { backdropMsgCalls++; return origMsg(...args) }
  await b3.until(() => b3.events.includes('focus') && b3.hasTimerAt(500))
  b3.advance(500) // sends pulse at t=500 -> message deadline is 2500
  await b3.until(() => releaseLate !== null)
  b3.advance(2500) // t=3000 (> 2500 message deadline, < 8500 photo lease)
  releaseLate()
  releaseLate = null
  await b3.until(() => b3.images.length === 1)
  assert.equal(backdropMsgCalls, 0, 'grid.cjs refuses late message reply before calling backdrop.message')
  assert.equal(b3.elements.message.textContent, '', 'late reply after message expiry never displays message')

  // 4. Hide and message in the same second: hidden photo leaves immediately, new key loads, message shows,
  //    and subsequent message-only update does NOT blink the photos!
  let plan4 = { key: K1, count: 2, home: { seconds: 8, message: null } }
  const b4 = browserHarness({ onEvent: async () => plan4 })
  await b4.activate()
  b4.images[0].onload()
  b4.images[1].onload()
  assert.equal(b4.shown().length, 1)
  // Hide photo (K1 -> K2, count 2 -> 1) AND post message in the same second!
  plan4 = { key: K2, count: 1, home: { seconds: 8, message: { text: 'Photo hidden + note', left: 30_000 } } }
  await b4.heartbeat(2000)
  await b4.until(() => b4.images.some(img => img.src && img.src.startsWith('/photos/' + K2 + '/')))
  assert.equal(b4.images[0].src, undefined, 'hidden photo set cleared immediately')
  assert.equal(b4.elements.message.textContent, 'Photo hidden + note')
  const imgK2 = b4.images.at(-1)
  imgK2.onload()
  assert.equal(b4.shown()[0], imgK2)
  // Now update ONLY the message (same key K2) -> photo does NOT blink!
  const countBeforeEdit = b4.images.length
  plan4 = { key: K2, count: 1, home: { seconds: 8, message: { text: 'Second note', left: 30_000 } } }
  await b4.heartbeat(2000)
  assert.equal(b4.shown()[0], imgK2, 'message update does not blink photo')
  assert.equal(b4.images.length, countBeforeEdit)
  assert.equal(b4.elements.message.textContent, 'Second note')
  // Clearing message (message: null) hides it at once without blinking photo!
  plan4 = { key: K2, count: 1, home: { seconds: 8, message: null } }
  await b4.heartbeat(2000)
  assert.equal(b4.elements.message.textContent, '')
  assert.equal(b4.shown()[0], imgK2)

  // 5. Suspend and wake past expiry: freeze, hidden, pagehide, silent sleep + 250ms wake, backward clocks, and page end!
  let hang5 = false
  let plan5 = { key: K1, count: 2, home: { seconds: 8, message: { text: 'Suspend test', left: 60_000 } } }
  const b5 = browserHarness({ onEvent: async () => hang5 ? new Promise(() => {}) : plan5 })
  await b5.activate()
  b5.images[0].onload()
  assert.equal(b5.elements.message.textContent, 'Suspend test')
  // Freeze clears message and photos immediately; resume + next heartbeat brings both back.
  b5.emit('freeze')
  assert.equal(b5.elements.message.textContent, '', 'freeze clears message immediately')
  assert.equal(b5.layers.length, 0)
  b5.emit('resume')
  await b5.heartbeat(2000)
  assert.equal(b5.elements.message.textContent, 'Suspend test')
  // Silent sleep past expiry (no hidden/freeze/resume event, wall jumps 60s, mono frozen) -> cleared within 250ms!
  hang5 = true
  b5.sleep(60_000)
  b5.advance(250)
  assert.equal(b5.elements.message.textContent, '', 'silent sleep past expiry clears message within 250ms')
  assert.equal(b5.layers.length, 0)

  // Backward wall clock clears message; hidden and pagehide clear message; resume past expiry clears message!
  for (const trigger of ['wall-back', 'mono-back', 'hidden', 'pagehide', 'resume-expired', 'end']) {
    let p = { key: K1, count: 2, home: { seconds: 8, message: { text: 'Case ' + trigger, left: 60_000 } } }
    const bt = browserHarness({ onEvent: async () => p })
    await bt.activate()
    assert.equal(bt.elements.message.textContent, 'Case ' + trigger)
    if (trigger === 'wall-back') { bt.advance(1000); bt.stepWall(-600); bt.advance(250) }
    else if (trigger === 'mono-back') { bt.advance(1000); bt.stepMono(-600); bt.advance(250) }
    else if (trigger === 'hidden') { bt.document.hidden = true; bt.emit('visibilitychange') }
    else if (trigger === 'pagehide') { bt.emit('pagehide') }
    else if (trigger === 'resume-expired') { bt.sleep(60_000); bt.emit('resume') }
    else if (trigger === 'end') { bt.window.hafaBackdrop.end() }
    assert.equal(bt.elements.message.textContent, '', `${trigger} clears message`)
  }

  // 6. Mixed version: older host omitting `home` works cleanly with new page (photos show at default 8s, no message).
  const bOldHost = browserHarness({ onEvent: async () => ({ key: K1, count: 2 }) })
  await bOldHost.activate()
  bOldHost.images[0].onload()
  assert.equal(bOldHost.shown().length, 1)
  assert.equal(bOldHost.elements.message.textContent, '')

  // 7. Mixed version: page loaded before the update (no applyHome) ignores `reply.home` cleanly and dispatches choices!
  //    Simulate the pre-update grid.cjs by stripping the new applyHome hook from gridJs.
  const preUpdateGridJs = gridJs.replace('if (publishedPhotos) applyHome(reply, result.sentMono, result.sentWall)', '')
  const handlers = {}, timers = new Map(), events = []
  let mono = 0, wall = 1700000000000, seq = 0, challenge = 'c0'
  const els = {
    clock: {}, status: {}, check: {}, focused: {},
    'proof-trial': { getAttribute: n => n === 'data-published-photos' ? 'true' : null }
  }
  const on = (n, fn, cap) => { const l = handlers[n] ||= []; cap ? l.unshift(fn) : l.push(fn) }
  const btns = ORDER.map(name => ({
    textContent: name, setAttribute() {}, addEventListener() {},
    focus() { doc.activeElement = this; this.onfocus?.() }
  }))
  const doc = { hidden: false, body: { className: '' }, addEventListener: on, getElementById: n => els[n], querySelectorAll: () => btns }
  btns[0].focus()
  const keyCalls = []
  runInNewContext(preUpdateGridJs, {
    window: { isSecureContext: true, crypto: webcrypto, addEventListener: on, hafaBackdrop: { key: (k, c) => keyCalls.push([k, c]), clear() {}, end() {} } },
    document: doc, location: { origin: 'https://tv.example.test:8754' }, btoa, TextEncoder,
    performance: { now: () => mono }, Date: class extends Date { static now() { return wall } },
    setTimeout(fn, ms) { timers.set(++seq, { fn, at: mono + ms }); return seq },
    clearTimeout(id) { timers.delete(id) }, setInterval() {},
    async fetch(path, opts) {
      const body = JSON.parse(opts.body)
      if (path === '/begin') {
        return {
          ok: true, headers: { get: () => null },
          json: async () => ({ id: 'syn', challenge, tiles: btns.map(b => ({ name: b.textContent, enabled: true, reason: '' })) })
        }
      }
      events.push(body[0])
      challenge = 'c' + events.length
      if (body[0] === 'focus') return { ok: true, headers: { get: () => null }, json: async () => ({ state: 'comparing', challenge }) }
      if (body[0] === 'YouTube') return { ok: true, headers: { get: () => null }, json: async () => ({ state: 'simulated' }) }
      return {
        ok: true,
        headers: { get: n => n === 'X-Hafa-Photos' ? K1 : n === 'X-Hafa-Photo-Count' ? '2' : null },
        json: async () => ({ state: 'active', challenge, home: { seconds: 20, message: { text: 'Ignored by old page', left: 30_000 } } })
      }
    }
  })
  const waitOld = async pred => {
    const end = Date.now() + 2000
    while (!pred()) { assert(Date.now() < end, 'old page timed out'); await new Promise(r => setImmediate(r)) }
  }
  await waitOld(() => events.includes('focus') && [...timers.values()].some(t => t.at === 500))
  mono = 500; wall += 500
  for (const [id, tm] of [...timers]) if (tm.at <= mono && timers.delete(id)) tm.fn()
  await waitOld(() => keyCalls.length === 1)
  assert.deepEqual(keyCalls[0], [K1, 2], 'pre-update page accepts active reply with home field and keeps showing photos')
})

// --- 8. Every photo before any repeats ---

const idsOf = (count, from = 1) => Array.from({ length: count }, (_, i) => syntheticPhotoId(from + i))
const sorted = ids => [...ids].sort()

// One page load through the real page and host. Returns the photos that reached the screen, in
// order. `loaded` also collects the ones the page only loaded ahead. Photos change about every 8
// seconds, so visits end 4 seconds into one: a photo counts once it has finished fading in.
async function visit(h, ms, { loaded = [], session = 'sess-' + Math.random(), during } = {}) {
  h.session = session
  const base = h.now
  const b = browserHarness({
    // Never in step with the two-second heartbeat, which the harness finds by its timer.
    rotate: 8050,
    random: Math.random,
    onEvent: (name, key, front) => { h.now = base + b.time; return h.event(name, key, front) }
  })
  const screen = []
  let done = 0
  const settle = async () => {
    for (; done < b.images.length; done++) {
      const image = b.images[done]
      const [, , key, index] = image.src.split('/')
      const reply = await h.photo(key, index)
      if (reply.status !== 200) { image.onerror(); continue }
      image.id = h.fx.photos.find(id => reply.body.equals(syntheticJpeg(id)))
      loaded.push(image.id)
      image.onload()
    }
    const front = b.shown().at(-1)
    if (front && front !== screen.last) { screen.last = front; front.at = b.time; screen.push(front.id) }
  }
  await b.activate()
  await settle()
  for (let at = 0; at < ms; at += 2000) {
    await during?.(at, b)
    await b.heartbeat()
    await settle()
  }
  h.now = base + b.time + PHOTO_GRACE + 1000
  return [...screen]
}

test('many short sessions show every photo once before any repeats', async t => {
  const ids = idsOf(40)
  const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
  const screen = [], loaded = []
  while (screen.length < ids.length) screen.push(...await visit(h, 4000 + 8000 * (screen.length % 4), { loaded }))
  assert.deepEqual(sorted(screen.slice(0, 40)), sorted(ids))
  // A photo that was only loaded ahead when the app opened is not lost. It shows later in the round.
  assert.ok(loaded.length > screen.length)
})

test('a new round starts inside one session and the photos just shown wait their turn', async t => {
  const ids = idsOf(12)
  const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
  const screen = await visit(h, 8000 * 26)
  assert.ok(screen.length >= 24)
  assert.deepEqual(sorted(screen.slice(0, 12)), sorted(ids))
  assert.deepEqual(sorted(screen.slice(12, 24)), sorted(ids))
  assert.notDeepEqual(screen.slice(0, 12), screen.slice(12, 24))
  for (let i = 0; i < screen.length; i++) {
    assert.equal(screen.slice(i + 1, i + 7).includes(screen[i]), false, 'at least six others come between repeats')
  }
})

test('a lapsed photo lease continues the round, with or without a new key', async t => {
  const ids = idsOf(30)
  const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
  const loaded = []
  let lapsed
  const screen = await visit(h, 8000 * 20, {
    loaded,
    during: (at, b) => {
      // The page's lease runs out a little before the host's own ten seconds.
      if (at === 30000) { b.jump(6500); lapsed = loaded.at(-1) }
      // The page is frozen and drops its key.
      if (at === 60000) { b.emit('freeze'); assert.equal(b.layers.length, 0) }
      // The host lets the key go.
      if (at === 90000) h.serve.close()
    }
  })
  assert.ok(screen.length > 15)
  assert.equal(new Set(screen).size, screen.length)
  // The photo loaded ahead was dropped by the page, so it stays in the round.
  while (screen.length < ids.length) screen.push(...await visit(h, 20000, { loaded }))
  assert.deepEqual(sorted(screen.slice(0, ids.length)), sorted(ids))
  assert.ok(loaded.filter(id => id === lapsed).length >= 2)
})

test('added photos join the round, removed ones are never picked, and shown ones stay shown', async t => {
  const ids = idsOf(20), added = idsOf(5, 100)
  const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
  const before = await visit(h, 8000 * 8 + 4000)
  const gone = [before[0], ids.find(id => !before.includes(id))]
  const next = [...ids.filter(id => !gone.includes(id)), ...added]
  h.fx.publish(next, { prune: true })
  const after = []
  const rest = next.filter(id => !before.includes(id))
  while (after.length < rest.length) after.push(...await visit(h, 8000 * 3 + 4000))
  assert.deepEqual(sorted(after.slice(0, rest.length)), sorted(rest))

  // A removed photo that comes back mid-round was already shown.
  const order = createPhotoOrder()
  order.shown(ID1)
  assert.equal(order.next([ID2]), ID2)
  for (let i = 0; i < 20; i++) assert.equal(order.next([ID1, ID2]), ID2)
})

test('two overlapping sessions share one round', async t => {
  const ids = idsOf(24)
  const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
  const served = []
  const take = async (key, i) => {
    const reply = await h.photo(key, i)
    if (reply.status === 200) served.push(ids.find(id => reply.body.equals(syntheticJpeg(id))))
    return reply.status
  }
  h.session = 'a'
  const a = await h.event('pulse')
  assert.equal(await take(a.key, 0), 200)
  assert.equal(await take(a.key, 1), 200)
  assert.equal(await take(a.key, 2), 200)
  const ahead = served.pop()
  h.session = 'b'
  const b = await h.event('pulse')
  for (let i = 0; i < 22; i++) {
    assert.equal(await take(a.key, i), 404, 'the replaced page gets nothing')
    assert.equal(await take(b.key, i), 200)
  }
  assert.deepEqual(sorted(served), sorted(ids))
  assert.ok(served.includes(ahead), 'the photo the first page never showed is still in the round')
})

test('an unreadable photo gets one more try and never holds up the round', async t => {
  const ids = idsOf(8)
  const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
  const path = join(h.fx.photosDir, ids[3] + '.jpg')
  writeFileSync(path, 'damaged')
  const screen = []
  while (screen.length < 7) screen.push(...await visit(h, 20000))
  assert.deepEqual(sorted(screen.slice(0, 7)), sorted(ids.filter(id => id !== ids[3])))
  h.fx.publish(ids)
  while (screen.length < 15) screen.push(...await visit(h, 20000))
  assert.ok(screen.includes(ids[3]), 'shown once it can be read')
})

test('the first photos of a new round are not the last ones of the old round', () => {
  for (const [count, rest] of [[1000, 50], [60, 30], [5, 2], [2, 1], [1, 0]]) {
    const ids = idsOf(count), order = createPhotoOrder()
    const picks = []
    for (let i = 0; i < 3 * count; i++) { picks.push(order.next(ids)); order.shown(picks.at(-1)) }
    for (let round = 0; round < 3; round++) {
      assert.equal(new Set(picks.slice(round * count, (round + 1) * count)).size, count)
    }
    const last = new Map()
    picks.forEach((id, i) => {
      if (last.has(id)) assert.ok(i - last.get(id) > rest, `${count} photos: ${i - last.get(id)} apart`)
      last.set(id, i)
    })
  }
})

test('the round survives a restart in a private, bounded file of photo IDs', async t => {
  const dir = tempDir(t), ids = idsOf(30), path = join(dir, PHOTO_ORDER_FILENAME)
  const screen = []
  for (let restart = 0; screen.length < 30; restart++) {
    const order = createPhotoOrder({ dir })
    await order.flush(30000)
    for (let i = 0; i < 7; i++) { const id = order.next(ids); order.shown(id); screen.push(id); await order.flush(30000) }
  }
  assert.deepEqual(sorted(screen.slice(0, 30)), sorted(ids))
  assert.equal(statSync(path).mode & 0o7777, 0o600)
  const saved = JSON.parse(readFileSync(path))
  assert.deepEqual(Object.keys(saved), ['v', 'shown', 'resting'])
  assert.ok([...saved.shown, ...saved.resting].every(id => ids.includes(id)))

  // The photos resting from the last round still rest after a restart.
  assert.ok(saved.resting.length === 15 && saved.shown.length === 5)
  const order = createPhotoOrder({ dir })
  await order.flush(30000)
  const held = saved.resting.slice(5)
  for (let i = 0; i < 200; i++) assert.equal(held.includes(order.next(ids)), false)
})

test('a missing, damaged, unsafe, stalled or unwritable order file never stops photos', async t => {
  const ids = idsOf(6)
  const plays = async order => {
    const picks = []
    for (let i = 0; i < 6; i++) { picks.push(order.next(ids)); order.shown(picks.at(-1)) }
    assert.deepEqual(sorted(picks), sorted(ids))
  }
  const good = JSON.stringify({ v: 1, shown: ids.slice(0, 5), resting: [] })
  const cases = {
    damaged: path => writeFileSync(path, '{"v":1,"shown":[', { mode: 0o600 }),
    wrongIds: path => writeFileSync(path, JSON.stringify({ v: 1, shown: ['../x'], resting: [] }), { mode: 0o600 }),
    huge: path => writeFileSync(path, ' '.repeat(300 * 1024) + good, { mode: 0o600 }),
    readable: path => { writeFileSync(path, good); chmodSync(path, 0o644) },
    symlink: path => { writeFileSync(path + '.real', good, { mode: 0o600 }); symlinkSync(path + '.real', path) },
    hardLink: path => { writeFileSync(path + '.real', good, { mode: 0o600 }); linkSync(path + '.real', path) },
    otherVersion: path => writeFileSync(path, good.replace('"v":1', '"v":2'), { mode: 0o600 })
  }
  for (const [name, prepare] of Object.entries(cases)) {
    const dir = tempDir(t), path = join(dir, PHOTO_ORDER_FILENAME)
    prepare(path)
    const order = createPhotoOrder({ dir })
    await order.flush(30000)
    await plays(order)
    await order.flush(30000)
    assert.deepEqual(sorted(JSON.parse(readFileSync(path)).shown), sorted(ids), name + ' is replaced')
    assert.equal(statSync(path).mode & 0o7777, 0o600, name)
  }

  // Directories it must not or cannot use. Photos play and nothing is written.
  const open = tempDir(t)
  chmodSync(open, 0o755)
  const taken = tempDir(t)
  mkdirSync(join(taken, PHOTO_ORDER_FILENAME))
  for (const dir of [open, taken, join(open, 'missing'), 'relative', undefined]) {
    const order = createPhotoOrder({ dir })
    await plays(order)
    await order.flush(30000)
  }
  assert.equal(existsSync(join(open, PHOTO_ORDER_FILENAME)), false)

  // A disk that never answers.
  await plays(createPhotoOrder({ dir: tempDir(t), fs: { ...fsPromises, realpath: () => new Promise(() => {}) } }))

  // Marks reach the disk in batches, not once per photo.
  const timers = []
  let writes = 0
  const batched = createPhotoOrder({
    dir: tempDir(t), schedule: fn => { timers.push(fn); return timers.length }, cancel() {},
    fs: { ...fsPromises, rename: (...args) => { writes++; return fsPromises.rename(...args) } }
  })
  await plays(batched)
  assert.equal(timers.length, 1)
  await timers[0]()
  assert.equal(writes, 1)
})

test('what is remembered stays bounded and keeps the current photos', async t => {
  const dir = tempDir(t), path = join(dir, PHOTO_ORDER_FILENAME)
  const current = idsOf(MAX_PHOTOS), removed = idsOf(MAX_PHOTOS, 100000)
  // The largest file it accepts, mostly photos since removed.
  writeFileSync(path, JSON.stringify({ v: 1, shown: [...idsOf(2000, 200000), ...current.slice(0, 10), ...removed.slice(10)], resting: idsOf(400, 300000) }), { mode: 0o600 })
  const order = createPhotoOrder({ dir })
  await order.flush(30000)
  order.shown(current[10])
  await order.flush(30000)
  let saved = JSON.parse(readFileSync(path))
  assert.equal(saved.shown.length, MAX_PHOTOS)
  assert.equal(saved.resting.length, 50)

  // Choosing forgets the removed ones, never the current ones shown this round.
  const picked = order.next(current)
  assert.equal(current.indexOf(picked) > 10, true)
  order.shown(picked)
  await order.flush(30000)
  saved = JSON.parse(readFileSync(path))
  assert.deepEqual(saved.shown, [...current.slice(1, 11), picked])
  assert.ok(statSync(path).size <= 256 * 1024)
})

test('an empty set leaves the round alone', () => {
  const order = createPhotoOrder()
  order.shown(ID1)
  assert.equal(order.next([]), undefined)
  for (let i = 0; i < 20; i++) assert.equal(order.next([ID1, ID2]), ID2)
})

test('the same address asked again gives the same photo, and two at once never share one', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2, ID3], order: createPhotoOrder() })
  const idOf = reply => h.fx.photos.find(id => reply.body?.equals(syntheticJpeg(id)))
  const { key } = await h.event('pulse')
  const first = idOf(await h.photo(key, 0))
  const second = idOf(await h.photo(key, 1))
  assert.notEqual(second, first)
  assert.equal(idOf(await h.photo(key, 1)), second)
  assert.deepEqual((await h.readNow()).photos, [first, second], 'the photo on screen is still listed')
  const third = idOf(await h.photo(key, 2))
  assert.deepEqual(sorted([first, second, third]), sorted([ID1, ID2, ID3]))

  // An address whose photo could not be read gets another one.
  const bad = hostHarness(t, { photos: [ID1, ID2], order: createPhotoOrder({ random: () => 0 }) })
  writeFileSync(join(bad.fx.photosDir, ID1 + '.jpg'), 'damaged')
  const retry = await bad.event('pulse')
  assert.equal((await bad.photo(retry.key, 0)).status, 404)
  assert.equal(idOf(await bad.photo(retry.key, 0)), ID2)

  for (let i = 0; i < 30; i++) {
    const two = hostHarness(t, { photos: [ID1, ID2], order: createPhotoOrder() })
    const grant = await two.event('pulse')
    const both = await Promise.all([two.photo(grant.key, 0), two.photo(grant.key, 1)])
    assert.deepEqual(both.map(reply => reply.status), [200, 200])
    assert.equal(both[0].body.equals(both[1].body), false)
  }
})

test('overlapping, failed and stuck saves never damage the order file or hold up a stop', async t => {
  const dir = tempDir(t), path = join(dir, PHOTO_ORDER_FILENAME)
  const read = () => JSON.parse(readFileSync(path)).shown

  // One writer pauses just before its rename while another saves.
  let resume, paused
  const reached = new Promise(resolve => { paused = resolve })
  const slow = createPhotoOrder({ dir, fs: { ...fsPromises, async rename(...args) {
    paused()
    await new Promise(resolve => { resume = resolve })
    return fsPromises.rename(...args)
  } } })
  slow.shown(ID1)
  const saving = slow.flush(30000)
  await reached
  const other = createPhotoOrder({ dir })
  other.shown(ID2)
  await other.flush(30000)
  assert.deepEqual(read(), [ID2])
  resume()
  await saving
  assert.deepEqual(read(), [ID1])
  assert.deepEqual(readdirSync(dir), [PHOTO_ORDER_FILENAME])

  // A full disk leaves nothing behind, keeps the old file and is tried again later.
  const timers = []
  let full = true
  const order = createPhotoOrder({
    dir, schedule: fn => { timers.push(fn); return timers.length }, cancel() {},
    fs: { ...fsPromises, async rename(...args) {
      if (full) throw Object.assign(Error(), { code: 'ENOSPC' })
      return fsPromises.rename(...args)
    } }
  })
  await order.flush(30000)
  order.shown(ID3)
  await timers[0]()
  assert.deepEqual(read(), [ID1])
  assert.deepEqual(readdirSync(dir), [PHOTO_ORDER_FILENAME])
  assert.equal(timers.length, 2, 'one later try')
  full = false
  await timers[1]()
  assert.deepEqual(read(), [ID1, ID3])

  // Two stops at once write once and leave no timer.
  order.shown(ID2)
  const before = timers.length
  await Promise.all([order.flush(30000), order.flush(30000)])
  assert.deepEqual(read(), [ID1, ID3, ID2])
  assert.equal(timers.length, before)

  // Keep rename blocked until Stop's flush returns, then let the save close its directory handle.
  const enteredRename = Promise.withResolvers(), releaseRename = Promise.withResolvers()
  let save
  const stuck = createPhotoOrder({
    dir, schedule: fn => { save = fn; return fn }, cancel() {},
    fs: { ...fsPromises, async rename(...args) {
      enteredRename.resolve()
      await releaseRename.promise
      return fsPromises.rename(...args)
    } }
  })
  const last = syntheticPhotoId(4)
  stuck.shown(last)
  const savingWhileStuck = save()
  try {
    assert.equal(await Promise.race([enteredRename.promise.then(() => true), savingWhileStuck.then(() => false)]),
      true, 'the save reached the blocked rename')
    const began = performance.now()
    await stuck.flush()
    assert.ok(performance.now() - began >= 990)
    assert.deepEqual(read(), [ID1, ID3, ID2], 'Stop returned while the rename was still blocked')
  } finally {
    releaseRename.resolve()
    await savingWhileStuck
  }
  assert.deepEqual(read(), [ID1, ID3, ID2, last])
  assert.deepEqual(readdirSync(dir), [PHOTO_ORDER_FILENAME])
})

test('the order file is used only when the account owns it and its real directory', async t => {
  const dir = tempDir(t), path = join(dir, PHOTO_ORDER_FILENAME)
  writeFileSync(path, JSON.stringify({ v: 1, shown: [ID1, ID2], resting: [] }), { mode: 0o600 })
  // With the saved round only ID3 is left. Without it any of the three can come first.
  const firsts = async options => {
    const order = createPhotoOrder({ dir, random: () => 0, ...options })
    await order.flush(30000)
    return order.next([ID1, ID2, ID3])
  }
  assert.equal(await firsts(), ID3)

  const foreign = kind => ({ ...fsPromises, async open(...args) {
    const handle = await fsPromises.open(...args)
    const stat = await handle.stat()
    if (kind === (stat.isDirectory() ? 'directory' : 'file')) {
      stat.uid++
      handle.stat = async () => stat
    }
    return handle
  } })
  assert.equal(await firsts({ fs: foreign('directory') }), ID1)
  assert.equal(await firsts({ fs: foreign('file') }), ID1)

  const link = join(tempDir(t), 'state')
  symlinkSync(dir, link)
  assert.equal(await firsts({ dir: link }), ID1)
})

test('photos shown before a slow read of the order file count, as the most recent', async t => {
  const dir = tempDir(t), path = join(dir, PHOTO_ORDER_FILENAME)
  const ids = idsOf(4)
  writeFileSync(path, JSON.stringify({ v: 1, shown: ids.slice(0, 3), resting: [] }), { mode: 0o600 })
  let answer
  const order = createPhotoOrder({ dir, random: () => 0, fs: { ...fsPromises, async realpath(value) {
    if (!answer) await new Promise(resolve => { answer = resolve })
    return fsPromises.realpath(value)
  } } })
  assert.equal(order.next(ids), ids[0], 'photos do not wait')
  order.shown(ids[0])
  order.shown(ids[3])
  answer()
  await order.flush(30000)
  assert.deepEqual(JSON.parse(readFileSync(path)).shown, [ids[1], ids[2], ids[0], ids[3]])
  // The two shown last rest at the start of the next round.
  assert.equal(order.next(ids), ids[1])
})

// The TV service opens a lost page again by itself, so the page waits for it with its photos on.
async function reconnecting(options = {}) {
  const net = { answer: async () => ({ key: '1'.repeat(32), count: 3 }) }
  const b = browserHarness({ comesBack: true, onEvent: () => net.answer(), ...options })
  await b.activate()
  b.images[0].onload()
  assert.equal(b.shown().length, 1)
  return {
    b, net,
    says: () => [b.elements.check.textContent, b.elements.focused.textContent, b.elements.status.textContent].join(' | '),
    fails() { net.answer = async () => { throw null } },
    hangs() { net.answer = () => new Promise(() => {}) }
  }
}
const WAITING = ' | Reconnecting… | Hafa TV comes back by itself'

test('a lost page says Reconnecting and keeps the photos it has, and asks for Home only after three minutes', async () => {
  const { b, says, hangs } = await reconnecting()
  b.images[1].onload() // the next photo is ready too
  const loaded = b.images.length
  hangs()
  b.advance(8900) // past the 8 s photo lease, before the page gives up
  assert.equal(b.shown().length, 1, 'no black gap before the page gives up')
  b.advance(700)
  assert.equal(says(), WAITING)
  assert.match(b.document.body.className, /reconnecting/)
  assert.doesNotMatch(b.document.body.className, /ended/)
  b.advance(10000)
  assert.equal(b.shown()[0], b.images[1], 'the photo that was ready still gets its turn')
  b.advance(150000)
  assert.equal(b.shown().length, 1)
  assert.equal(b.images.length, loaded, 'nothing is asked of a server that is gone')
  assert.equal(says(), WAITING)
  b.advance(20000)
  assert.match(b.elements.status.textContent, /couldn’t reconnect\. Press Home on the remote for the photos and apps\./)
  assert.equal(b.elements.check.textContent, '')
  assert.equal(b.layers.length, 0)
  assert.match(b.document.body.className, /ended/)
})

test('a request that fails at once keeps the photo, and the page still counts from its last contact', async () => {
  const { b, net, says } = await reconnecting()
  net.answer = async () => ({ rawReply: null })
  b.advance(2000)
  await b.until(() => b.elements.focused.textContent === 'Reconnecting…')
  assert.equal(says(), WAITING)
  assert.equal(b.shown().length, 1)
  assert.equal(b.layers.length, 1, 'the photo that was still loading is dropped')
  b.advance(177000)
  assert.equal(b.shown().length, 1)
  b.advance(2000)
  assert.equal(b.layers.length, 0)
  assert.match(b.elements.status.textContent, /Press Home/)
})

test('a page that the Mac refuses drops its photos at once, also while it waits to come back', async () => {
  for (const refused of [403, 409, 500]) {
    const { b, net, says } = await reconnecting()
    b.images[1].onload()
    net.answer = async () => ({ refused })
    b.advance(2000)
    await b.until(() => b.elements.focused.textContent === 'Reconnecting…')
    assert.equal(b.layers.length, 0, 'a photo that was just hidden is gone')
    assert.equal(says(), WAITING)
    b.advance(60000)
    assert.equal(b.layers.length, 0)
  }
  // The refusal comes in after the page gave up waiting for it.
  const { b, net, says } = await reconnecting()
  let answer
  net.answer = () => new Promise(resolve => { answer = resolve })
  b.advance(2000)
  await b.until(() => answer)
  b.advance(9000)
  assert.equal(says(), WAITING)
  assert.equal(b.shown().length, 1)
  answer({ refused: 403 })
  await b.until(() => b.layers.length === 0)
  assert.equal(says(), WAITING)
})

test('a slow answer just before the page gives up goes on as if nothing happened', async () => {
  const { b, net, says } = await reconnecting()
  let answer
  net.answer = () => new Promise(resolve => { answer = resolve })
  b.advance(2000)
  await b.until(() => answer)
  b.advance(6500) // 8.5 s: past the last photo lease
  assert.equal(b.shown().length, 1)
  const loaded = b.images.length
  net.answer = async () => ({ key: '1'.repeat(32), count: 3 })
  answer({ key: '1'.repeat(32), count: 3 })
  await b.until(() => b.hasTimerAt(b.time + 2000))
  assert.doesNotMatch(says(), /Reconnecting/)
  assert.equal(b.images.length, loaded + 1, 'loading goes on')
  b.images.at(-1).onload()
  assert.equal(b.shown()[0], b.images.at(-1))
})

test('a photo that was dropped while it was decoding never counts as ready', async () => {
  const decoders = []
  const b = browserHarness({
    comesBack: true, decode: () => new Promise(resolve => decoders.push(resolve)),
    onEvent: async () => ({ key: '1'.repeat(32), count: 3 })
  })
  await b.activate()
  b.images[0].onload()
  decoders.shift()()
  await b.until(() => b.shown().length === 1)
  await b.heartbeat(2000)
  b.images[1].onload()
  b.advance(1800)
  b.jump(6500) // Past the photo lease with no timer in between, and before the page gives up.
  decoders.shift()()
  await Promise.resolve()
  assert.equal(b.layers.length, 1, 'the page keeps only what it shows')
  await b.heartbeat(200)
  await b.until(() => b.images.length === 3)
  for (let i = 0; i < 6; i++) await b.heartbeat(2000)
  assert.equal(b.shown()[0], b.images[0], 'the photo stays until the next one is really there')
  b.images[2].onload()
  decoders.shift()()
  await b.until(() => b.shown()[0] === b.images[2])
})

test('kept photos still go at once when the page is hidden, frozen, asleep for long or the clock steps back', async () => {
  const ways = {
    hidden(b) { b.document.hidden = true; b.emit('visibilitychange') },
    left(b) { b.emit('pagehide') },
    frozen(b) { b.emit('freeze') },
    asleep(b) { b.sleep(200000); b.advance(250) },
    'clock back'(b) { b.stepWall(-20000); b.advance(250) }
  }
  for (const [name, go] of Object.entries(ways)) {
    for (const already of [false, true]) {
      const { b, hangs } = await reconnecting()
      hangs()
      if (already) b.advance(12000)
      go(b)
      assert.equal(b.layers.length, 0, `${name}, ${already ? 'while reconnecting' : 'while connected'}`)
    }
  }
})

test('a choice that worked never says that the connection was lost', async () => {
  const { b, says } = await reconnecting()
  b.press('ArrowRight')
  b.press('Enter')
  await b.until(() => b.elements.status.textContent.includes('choice verified'))
  assert.doesNotMatch(says(), /Connection lost|Reconnecting|ended/)
})

test('only the TV service page waits, and an unconfirmed Jellyfin still asks for Home', async () => {
  const plain = await reconnecting({ comesBack: false })
  plain.hangs()
  plain.b.advance(8100)
  assert.equal(plain.b.layers.length, 0)
  plain.b.advance(1500)
  assert.match(plain.says(), /ended.*Press Home/)

  for (const [presses, expected] of [[0, /Jellyfin may not have opened\. Press Home on the remote/],
    [1, /YouTube may not have opened\. We can’t tell\. The photos and apps come back by themselves/]]) {
    const { b, hangs, says } = await reconnecting()
    hangs()
    b.advance(2000) // this heartbeat never comes back, so the choice behind it isn't sent
    for (let i = 0; i < presses; i++) b.press('ArrowRight')
    b.press('Enter')
    b.advance(9000)
    assert.match(says(), expected)
    assert.equal(b.shown().length, 1, 'over the photo')
    b.advance(180000)
    assert.match(says(), /Press Home on the remote\./)
    assert.equal(b.layers.length, 0, 'which doesn’t stay for good')
  }
})

test('a theme is published only when it is not the usual one, and never costs the photos', () => {
  const base = { revision: 1, photos: [ID1] }
  assert.deepEqual(serializeManifest({ ...base, theme: 'auto' }), serializeManifest(base))
  assert.equal(parseManifest(serializeManifest({ ...base, theme: 'none' })).theme, 'none')
  assert.throws(() => serializeManifest({ ...base, theme: 'snow' }), TypeError)
  for (const theme of ['snow', null, 1, {}, ['none']]) {
    const parsed = parseManifest(Buffer.from(JSON.stringify({ v: 1, ...base, theme })))
    assert.deepEqual([parsed.theme, parsed.photos], ['auto', [ID1]])
  }
})

test('the page hands the host\'s theme to the home screen, with no word meaning the usual one', async () => {
  let home = { seconds: 8, message: null, theme: 'none' }
  const b = browserHarness({ onEvent: () => ({ key: 'a'.repeat(32), count: 2, home }) })
  const themes = []
  b.window.hafaBackdrop.theme = value => themes.push(value)
  await b.activate()
  assert.equal(themes.at(-1), 'none')
  home = { seconds: 8, message: null }
  await b.heartbeat(2000)
  assert.equal(themes.at(-1), undefined)
})

test('a theme that fails costs nothing else: the session, the message and the photos go on', async () => {
  const home = { seconds: 8, message: { text: 'Hello', left: 60 }, theme: 'christmas' }
  const b = browserHarness({ onEvent: () => ({ key: 'a'.repeat(32), count: 2, home }) })
  let asked = 0
  b.window.hafaBackdrop.theme = () => { asked += 1; throw new Error('synthetic') }
  await b.activate()
  await b.heartbeat(2000)
  assert(asked >= 2)
  assert.equal(b.elements.message.textContent, 'Hello')
  assert.equal(b.images.length, 1)
})

// --- New Year at midnight ---

// A page with photos on screen, `at` this time in Guam. `next` lets time pass and notes every change of the clock.
// `wrong` is how far the TV's own clock is ahead. Then the Mac says its time with every answer.
async function newYearPage(at, { theme, photos = true, calm = false, message = null, signing = 0, wrong = null, says } = {}) {
  const home = { seconds: 8, message, ...(theme && { theme }) }
  const page = { home, photos, wrong, says }
  const b = page.b = browserHarness({ start: Date.parse(at + '+10:00') - 500 + wrong, calm, signing, onEvent: () => ({ ...(wrong !== null && { time: page.says ?? b.wall - page.wrong }), ...(page.photos && { key: 'a'.repeat(32), count: 2 }), home }) })
  const load = () => b.images.forEach(image => image.onload?.())
  page.clock = () => b.elements.clock.textContent
  page.seen = []
  page.next = async seconds => {
    for (let i = 0; i < seconds * 4; i++) {
      b.advance(250)
      await b.settle()
      load()
      if (page.clock() !== page.seen.at(-1)?.[0]) page.seen.push([page.clock(), b.wall, b.elements.theme.className, b.time])
      assert.equal(b.elements['rest-clock'].textContent, page.clock(), 'the small clock says the same')
    }
  }
  await b.activate()
  load()
  page.seen.push([page.clock(), b.wall, b.elements.theme.className, b.time])
  page.said = () => page.seen.map(([text]) => text)
  return page
}
const COUNT = ['10', '9', '8', '7', '6', '5', '4', '3', '2', '1']
const GREETING = 'Happy New Year 2027'

test('the last ten seconds of the year are counted, the new one is greeted for a minute, and then the clock goes on', async () => {
  for (const options of [{}, { theme: 'newyear' }, { signing: 5 }]) {
    const page = await newYearPage('2026-12-31T23:59:45', options)
    await page.next(5)
    assert.equal(page.b.elements.greeting.textContent, 'Happy New Year')
    await page.next(85)
    assert.deepEqual(page.said(), ['11:59 PM', ...COUNT, GREETING, '12:01 AM'])
    const midnight = Date.parse('2027-01-01T00:00:00+10:00')
    for (const [text, at] of page.seen.slice(1)) {
      const due = midnight + (text === GREETING ? 0 : text === '12:01 AM' ? 60000 : -1000 * text)
      assert.ok(at >= due && at - due <= 300, `${text} ${at - due} ms late`)
    }
    assert.deepEqual(page.seen.slice(-3).map(([, , look]) => look), ['', 'rich', 'rich over'], 'more fireworks for that minute, which then fade')
    assert.equal(page.b.elements.theme.className, '')
    assert.deepEqual([page.b.elements.greeting.textContent, page.b.elements.date.textContent], ['Happy New Year', 'Friday, January 1'])
    assert.equal(page.b.elements.clock.className, '')
  }
})

test('with a TV clock that is wrong, midnight and the clock on the screen still go by the Mac', async () => {
  const midnight = Date.parse('2027-01-01T00:00:00+10:00')
  for (const wrong of [-26 * 3600000, -95000, -3700, 0, 3700, 30000, 130000, 26 * 3600000]) {
    const page = await newYearPage('2026-12-31T23:59:45', { wrong })
    await page.next(90)
    const from = page.said().indexOf('11:59 PM')
    assert.ok(from >= 0 && from <= 1, `${wrong} ${page.said()}`)
    assert.deepEqual(page.said().slice(from), ['11:59 PM', ...COUNT, GREETING, '12:01 AM'], String(wrong))
    for (const [text, at] of page.seen.slice(from + 1)) {
      const due = midnight + (text === GREETING ? 0 : text === '12:01 AM' ? 60000 : -1000 * text)
      assert.ok(at - wrong >= due && at - wrong - due <= 300, `${wrong}: ${text} ${at - wrong - due} ms late`)
    }
    assert.equal(page.b.elements.date.textContent, 'Friday, January 1')
  }
  // Set in the middle of the count, either way: the Mac's next answer puts it right, and nothing is told twice.
  for (const step of [-7000, 7000, 3600000]) {
    const page = await newYearPage('2026-12-31T23:59:45', { wrong: 0 })
    await page.next(8)
    page.b.stepWall(step)
    page.wrong += step
    await page.next(90)
    // (The photos leave for a moment when the clock is set back.)
    assert.deepEqual(page.said(), ['11:59 PM', ...COUNT, GREETING, '12:01 AM'], String(step))
    assert.ok(page.seen.find(([text]) => text === GREETING)[1] - page.wrong - midnight <= 300)
  }
})

test('a TV clock that crosses midnight early takes nothing from the real one', async () => {
  const midnight = Date.parse('2027-01-01T00:00:00+10:00')
  // Set forward between two answers, two seconds before midnight.
  let page = await newYearPage('2026-12-31T23:59:45', { wrong: 0 })
  await page.next(12.5)
  page.b.stepWall(4000)
  page.wrong += 4000
  await page.next(80)
  assert.deepEqual(page.said(), ['11:59 PM', ...COUNT, GREETING, '12:01 AM'])
  assert.ok(Math.abs(page.seen.find(([text]) => text === GREETING)[1] - 4000 - midnight - 150) <= 150)

  // Nothing from the Mac that makes sense for a while: greeted by the TV's clock, and then again when it's true.
  page = await newYearPage('2026-12-31T23:59:30', { wrong: 35000, says: 'garbage' })
  assert.equal(page.clock(), GREETING)
  await page.next(5)
  page.says = undefined
  await page.next(90)
  assert.deepEqual(page.said(), [GREETING, '11:59 PM', ...COUNT, GREETING, '12:01 AM'])

  // The first word from the Mac comes when the TV is a little ahead and has greeted already, down to the last second.
  for (const wrong of [1800, 4500]) {
    let again = 0
    for (const start of ['44', '44.5', '45', '45.5']) {
      page = await newYearPage('2026-12-31T23:59:' + start, { wrong, says: 'garbage' })
      while (page.clock() !== GREETING) await page.next(0.25)
      assert.ok(page.b.wall - wrong < midnight)
      page.says = undefined
      await page.next(80)
      const after = page.said().slice(page.said().indexOf(GREETING) + 1)
      if (after.length === 1) continue // The first answer came after midnight, and it has been the new year since.
      again += 1
      assert.deepEqual(after, [...COUNT.slice(-(after.length - 2)), GREETING, '12:01 AM'], `${wrong} ${start}`)
      assert.ok(after.length > 2)
      assert.ok(page.seen.at(-2)[1] - wrong >= midnight && page.seen.at(-2)[1] - wrong - midnight <= 300)
    }
    assert.ok(again >= 2, `${wrong}: ${again}`)
  }

  // Nothing from the Mac for longer than a page would show photos, and just then the TV's clock is set.
  for (const step of [8000, -8000]) {
    page = await newYearPage('2026-12-31T23:59:33', { wrong: 0 })
    await page.next(3)
    page.says = 'garbage'
    await page.next(17)
    page.b.stepWall(step)
    page.wrong += step
    await page.next(6)
    page.says = undefined
    await page.next(75)
    assert.deepEqual(page.said(), ['11:59 PM', ...COUNT, GREETING, '12:01 AM'], String(step))
  }
})

test('a Mac clock that is set back after midnight brings no second one, and a clock that stands still no storm', async () => {
  let page = await newYearPage('2026-12-31T23:59:58', { wrong: 0 })
  await page.next(8)
  page.wrong += 16000
  await page.next(100)
  assert.deepEqual(page.said().filter(text => text === GREETING).length, 1)
  assert.ok(!page.said().slice(page.said().indexOf(GREETING)).some(text => /^\d+$/.test(text)))

  page = await newYearPage('2026-12-31T23:59:50.500')
  let writes = 0, text = page.clock()
  Object.defineProperty(page.b.elements.clock, 'textContent', { get: () => text, set(value) { writes += 1; text = value } })
  page.b.stepWall(1000 - page.b.wall % 1000) // On the full second, where the next look would be five milliseconds away.
  for (let i = 0; i < 300; i++) { page.b.stepWall(-5); page.b.advance(5) }
  assert.ok(writes > 0 && writes <= 30, `${writes} times in a second and a half`)
})

test('a better answer at the end of the greeting never brings 12:00 back', async () => {
  const page = await newYearPage('2027-01-01T00:00:30', { theme: 'newyear' })
  const { hafaBackdrop } = page.b.window
  const midnight = Date.parse('2027-01-01T00:00:00+10:00')
  // The Mac wrote its time at the very end of a slow answer, so the page is 940 ms ahead.
  hafaBackdrop.clock(page.b.wall, page.b.wall, 1880)
  while (page.clock() !== '12:01 AM') await page.next(0.25)
  assert.ok(page.b.wall - midnight < 59500)
  hafaBackdrop.clock(page.b.wall, page.b.wall, 20)
  assert.equal(page.clock(), '12:01 AM')
  await page.next(20)
  assert.deepEqual(page.said(), [GREETING, '12:01 AM'])
})

test('the theme by date goes by the Mac, and an answer that was on its way while a clock was set says nothing', async () => {
  const page = await newYearPage('2026-12-30T10:00:00', { wrong: -2 * 86400000 })
  await page.next(16)
  assert.equal(page.b.elements.greeting.textContent, 'Happy New Year')

  let skew = 0
  const start = Date.parse('2026-12-30T10:00:20+10:00')
  const b = browserHarness({ start, onEvent: () => {
    b.stepWall(skew)
    const time = b.wall + (skew ? 180000 : 0)
    skew = 0
    return { key: 'a'.repeat(32), count: 2, home: { seconds: 8, message: null }, time }
  } })
  await b.activate()
  skew = 3400
  await b.heartbeat(2000)
  assert.equal(skew, 0)
  assert.equal(b.elements.clock.textContent, '10:00 AM')
})

test('the quickest answer sets the clock, one it cannot be true with replaces it, and rubbish changes nothing', async () => {
  const start = Date.parse('2026-12-29T08:30:20+10:00')
  const b = browserHarness({ start })
  const says = (host, trip, wall = b.wall) => { b.window.hafaBackdrop.clock(host, wall, trip); return b.elements.clock.textContent }
  const minute = 60000
  assert.equal(b.elements.clock.textContent, '8:30 AM')
  for (const [host, trip, wall] of [[NaN, 10], [0, 10], [Infinity, 10], ['1800000000000', 10], [start + 9 * minute, -1], [start + 9 * minute, 2001],
    [start + 9 * minute, NaN], [start + 9 * minute, 10, NaN]]) assert.equal(says(host, trip, wall), '8:30 AM', `${host} ${trip} ${wall}`)
  // `at` is what follows from an answer: the seconds after 8:35.
  const answer = (at, trip) => says(b.wall + 5 * minute + (at - 20) * 1000 - trip / 2, trip)
  assert.equal(answer(59.5, 1000), '8:35 AM')
  assert.equal(answer(60.4, 1200), '8:35 AM', 'a slower one that may well agree changes nothing')
  assert.equal(answer(60.05, 40), '8:36 AM', 'a quicker one knows better')
  assert.equal(answer(59.98, 30), '8:36 AM', 'and the clock waits rather than go back a little')
  assert.equal(answer(170, 1900), '8:37 AM', 'not to be reconciled, so a clock was set')
  assert.equal(answer(30, 1900), '8:35 AM', 'also back')
  assert.equal(answer(59.5, 40), '8:35 AM')
  b.advance(60_000)
  assert.equal(answer(60.3, 1900), '8:35 AM', 'nothing new, so nothing is written anew either')
  b.advance(599_000)
  assert.equal(answer(60.1, 1900), '8:46 AM', 'slower, and the one before is ten minutes old')
})

test('a page that loads during the count or the minute joins in at the right place, and after it there is nothing', async () => {
  let page = await newYearPage('2026-12-31T23:59:56.500')
  assert.equal(page.clock(), '4')
  page = await newYearPage('2027-01-01T00:00:40')
  assert.deepEqual([page.clock(), page.b.elements['rest-date'].textContent], [GREETING, '12:00 AM · Friday, January 1'])
  await page.next(19)
  assert.equal(page.clock(), GREETING)
  await page.next(2)
  assert.deepEqual(page.said(), [GREETING, '12:01 AM'])
  page = await newYearPage('2027-01-01T00:01:01')
  await page.next(20)
  assert.deepEqual(page.said(), ['12:01 AM'])
})

test('midnight is only for the theme, with photos on screen, and without movement there is no count', async () => {
  for (const options of [{ theme: 'none' }, { theme: 'christmas' }, { photos: false }]) {
    const page = await newYearPage('2026-12-31T23:59:48', options)
    await page.next(20)
    assert.ok(page.said().every(text => /^1[12]:\d\d [AP]M$/.test(text)), `${JSON.stringify(options)} ${page.said()}`)
    assert.equal(page.b.elements.theme.className, '')
  }
  const calm = await newYearPage('2026-12-31T23:59:48', { calm: true })
  await calm.next(20)
  assert.deepEqual(calm.said(), ['11:59 PM', GREETING])

  // It begins with the photos, and then lasts: a photo that leaves for a moment never brings 12:00 back.
  const late = await newYearPage('2027-01-01T00:00:05', { photos: false })
  await late.next(3)
  assert.equal(late.clock(), '12:00 AM')
  late.photos = true
  await late.next(3)
  assert.equal(late.clock(), GREETING)
  late.photos = false
  await late.next(60)
  assert.deepEqual(late.said(), ['12:00 AM', GREETING, '12:01 AM'])
})

test('whatever the clock does, nothing is counted upwards, greeted twice or stuck', async () => {
  // Set back a little during the count.
  let page = await newYearPage('2026-12-31T23:59:49')
  await page.next(6)
  assert.match(page.clock(), /^[56]$/)
  page.b.stepWall(-3000)
  await page.next(80)
  // (Photos leave for a moment when the clock is set back, and the count with them.)
  const numbers = page.said().filter(text => /^\d+$/.test(text)).map(Number)
  assert.ok(numbers.every((number, i) => !i || number <= numbers[i - 1]), numbers.join())
  assert.deepEqual([numbers.at(-1), page.said().at(-2), page.said().at(-1)], [1, GREETING, '12:01 AM'])

  // Set back to before the count: it doesn't start from ten again.
  page = await newYearPage('2026-12-31T23:59:49')
  await page.next(7)
  assert.equal(page.clock(), '5')
  page.b.stepWall(-12000)
  await page.next(100)
  const after = page.said().slice(page.said().indexOf('5') + 1)
  assert.deepEqual(after.filter(text => /^\d+$/.test(text)), ['5', '4', '3', '2', '1'])
  assert.deepEqual(after.slice(-2), [GREETING, '12:01 AM'])

  // Set back over midnight during the minute: it goes on until the clock says 12:01, and never says 12:00.
  page = await newYearPage('2026-12-31T23:59:58')
  await page.next(10)
  page.b.stepWall(-20000)
  await page.next(150)
  assert.deepEqual(page.said(), ['2', '1', GREETING, '12:01 AM'])
  // Set back twice, so that it all takes longer than two minutes: 12:00 still never shows.
  page = await newYearPage('2026-12-31T23:59:58')
  await page.next(52)
  page.b.stepWall(-45000)
  await page.next(45)
  page.b.stepWall(-45000)
  await page.next(110)
  assert.deepEqual(page.said(), ['2', '1', GREETING, '12:01 AM'])
  // Set back further, a minute is enough, and the second midnight is like any other.
  page = await newYearPage('2026-12-31T23:59:58')
  await page.next(52)
  page.b.stepWall(-75000)
  await page.next(150)
  assert.deepEqual(page.said(), ['2', '1', GREETING, '11:59 PM', '12:00 AM', '12:01 AM'])
  assert.ok(page.seen[3][3] - page.seen[2][3] <= 61000)

  // The two clocks of a device never run quite alike, and one may be corrected during the minute.
  for (const step of [-1500, -40, 40, 1500]) {
    page = await newYearPage('2026-12-31T23:59:58')
    await page.next(30)
    page.b.stepMono(step)
    await page.next(40)
    assert.deepEqual(page.said(), ['2', '1', GREETING, '12:01 AM'], `${step} ms apart`)
  }
  for (const step of [-3000, 3000]) {
    page = await newYearPage('2026-12-31T23:59:58')
    await page.next(30)
    page.b.stepWall(step)
    await page.next(40)
    assert.deepEqual(page.said(), ['2', '1', GREETING, '12:01 AM'], `corrected by ${step} ms`)
  }

  // A clock that was wrong by hours, or jumps over midnight.
  page = await newYearPage('2027-01-01T00:00:10')
  page.b.stepWall(-15 * 3600000)
  await page.next(3)
  assert.equal(page.clock(), '9:00 AM')
  page = await newYearPage('2026-12-31T23:59:52')
  await page.next(1)
  page.b.stepWall(30000)
  await page.next(2)
  assert.equal(page.clock(), GREETING)
  page = await newYearPage('2026-12-31T23:59:52')
  await page.next(1)
  page.b.stepWall(86400000)
  await page.next(2)
  assert.equal(page.clock(), '11:59 PM')
  assert.equal(page.b.elements.theme.className, '')
})

test('the fireworks under a message wait until it is gone, and a theme that cannot be drawn costs nothing', async () => {
  const page = await newYearPage('2026-12-30T20:00:00', { message: { text: 'Hello', left: 60000 } })
  assert.equal(page.b.elements.message.textContent, 'Hello')
  assert.equal(page.b.elements.theme.className, 'beside ')
  page.home.message = null
  await page.next(3)
  assert.equal(page.b.elements.theme.className, '')
  Object.defineProperty(page.b.elements.theme, 'className', { get() { throw Error('broken') }, set() { throw Error('broken') } })
  page.home.message = { text: 'Again', left: 60000 }
  const loaded = page.b.images.length
  await page.next(20)
  assert.equal(page.b.elements.message.textContent, 'Again')
  assert.ok(page.b.images.length > loaded, 'the photos go on')
})

// --- The tiles fade off the photo when nobody uses the remote ---

const HOME_WAY = 'To come back to the photos, press Home on the remote.'
const resting = b => b.elements['proof-trial'].className === 'resting'
async function pass(b, ms) { for (let t = 0; t < ms; t += 2000) await b.heartbeat(2000) }
// A matched session with its first photo on screen, `idle` milliseconds after that photo appeared.
async function withPhoto(options = {}, idle = 0) {
  const b = browserHarness({ onEvent: () => ({ key: 'a'.repeat(32), count: 1 }), ...options })
  await b.activate()
  b.images[0].onload()
  await pass(b, idle)
  return b
}

test('ten seconds without a key fade the tiles while a photo shows, and any key brings them back', async () => {
  const home = { seconds: 8, message: { text: 'Dinner at 6', left: 60000 } }
  const b = await withPhoto({ onEvent: () => ({ key: 'a'.repeat(32), count: 3, home }) }, 8000)
  assert.equal(resting(b), false)
  assert.equal(b.emit('keydown', { key: 'AudioVolumeUp' }), false)
  await pass(b, 8000)
  assert.equal(resting(b), false, 'a key starts the ten seconds again')
  await pass(b, 2000)
  assert.equal(resting(b), true)
  const next = b.images.at(-1)
  next.onload()
  assert.equal(b.shown()[0], next)
  assert.equal(resting(b), true, 'the next photo leaves them away')
  assert.equal(b.elements.message.textContent, 'Dinner at 6')
  assert.equal(b.document.activeElement, b.buttons[0], 'focus stays where it was')
  assert.match(b.elements['rest-clock'].textContent, /^\d+:\d\d [AP]M$/)
  assert.equal(b.elements['rest-clock'].textContent, b.elements.clock.textContent)
  assert.equal(b.elements['rest-date'].textContent, b.elements.date.textContent)

  // Keys the page has nothing to do with wake it and go on to the TV as always.
  for (const key of ['Home', 'Backspace', 'AudioVolumeUp', 'BrowserHome']) {
    assert.equal(resting(b), true)
    assert.equal(b.emit('keydown', { key }), false, key + ' stays untouched')
    assert.equal(resting(b), false, key + ' wakes it')
    await pass(b, 10000)
  }
})

test('the first key only wakes: no move, no choice, also while it is held down', async () => {
  const b = await withPhoto({}, 10000)
  for (const repeat of [false, true, true]) assert.equal(b.emit('keydown', { key: 'ArrowRight', repeat }), true)
  b.emit('keyup', { key: 'ArrowRight' })
  assert.equal(resting(b), false)
  assert.equal(b.document.activeElement, b.buttons[0])
  b.press('ArrowRight')
  assert.equal(b.document.activeElement, b.buttons[1], 'the next arrow moves')
  b.emit('keydown', { key: 'ArrowRight', repeat: true })
  assert.equal(b.document.activeElement, b.buttons[2], 'and a held one keeps moving')

  await pass(b, 10000)
  assert.equal(resting(b), true)
  b.buttons[4].onclick()
  assert.equal(resting(b), false, 'a click on a tile nobody sees only wakes too')
  assert.equal(b.document.activeElement, b.buttons[2])

  await pass(b, 10000)
  assert.equal(resting(b), true)
  // Some remotes repeat a held OK without marking it as a repeat.
  for (let i = 0; i < 3; i++) assert.equal(b.emit('keydown', { key: 'Enter' }), true)
  b.emit('keyup', { key: 'Enter' })
  assert.equal(resting(b), false)
  assert.equal(b.elements.status.textContent, 'Press OK to test Disney+.')
  await pass(b, 4000)
  assert.deepEqual(b.events.filter(event => !['focus', 'pulse', 'move'].includes(event)), [])
  b.press('Enter')
  await b.until(() => b.events.at(-1) === 'Disney+')
})

test('a key from the phone wakes the tiles like one from the remote, and the next one works at once', async () => {
  // The TV gives its page a press from the phone as a key that is already up again.
  const tap = (b, key, keyCode) => { b.emit('keydown', { key, keyCode }); b.emit('keyup', { key, keyCode }) }
  const arrows = [['ArrowRight', 39, 1], ['ArrowLeft', 37, 8], ['ArrowUp', 38, 0], ['ArrowDown', 40, 0]]
  for (const [key, code, to] of arrows) {
    const b = await withPhoto({}, 10000)
    assert.equal(resting(b), true)
    tap(b, key, code)
    // Left asks the host first for a photo before this one, and here there was none.
    if (key === 'ArrowLeft') await b.until(() => !resting(b))
    assert.equal(resting(b), false, key + ' wakes')
    assert.equal(b.document.activeElement, b.buttons[0], key + ' moves nothing yet')
    b.advance(150) // As soon as the phone lets go of the button again.
    tap(b, key, code)
    assert.equal(b.document.activeElement, b.buttons[to], key + ' works')
  }
  const b = await withPhoto({}, 10000)
  tap(b, 'Backspace', 8)
  assert.equal(resting(b), false, 'Back wakes')
  await pass(b, 10000)
  tap(b, 'Enter', 13)
  assert.equal(resting(b), false, 'OK wakes')
  await pass(b, 4000)
  assert.equal(b.events.includes('Jellyfin'), false, 'and opens nothing, so the host hears of no choice')
  await pass(b, 6000)
  assert.equal(resting(b), true)
  tap(b, 'Enter', 13)
  b.advance(150)
  tap(b, 'Enter', 13)
  await b.until(() => b.events.at(-1) === 'Jellyfin')
})

test('Space, Tab or a click made from the waking key never choose or move', async () => {
  for (const [key, keyCode] of [[' ', 32], ['Tab', 9]]) {
    const b = await withPhoto({}, 10000)
    assert.equal(b.emit('keydown', { key, keyCode }), true, 'the browser does nothing with a waking ' + key)
    assert.equal(b.emit('keydown', { key, keyCode }), true, 'nor with its repeats')
    b.emit('keyup', { key, keyCode })
    assert.equal(b.emit('keydown', { key, keyCode }), false, 'the next one is the browser\'s again')
  }
  // Whatever key the browser makes a click from: with the key, or right after its keyup.
  for (const early of [false, true]) {
    const b = await withPhoto({}, 10000)
    b.emit('keydown', { key: 'Select', keyCode: 41 })
    if (early) b.buttons[0].onclick()
    b.emit('keyup', { key: 'Select', keyCode: 41 })
    if (!early) b.buttons[0].onclick()
    await b.heartbeat(2000)
    assert.equal(b.events.includes('Jellyfin'), false)
    b.emit('keydown', { key: 'Select', keyCode: 41 })
    b.emit('keyup', { key: 'Select', keyCode: 41 })
    b.buttons[0].onclick()
    await b.until(() => b.events.at(-1) === 'Jellyfin')
  }
  // A quick second press counts, also when the first made no click at all.
  const b = await withPhoto({}, 10000)
  for (let i = 0; i < 2; i++) {
    b.emit('keydown', { key: 'Select', keyCode: 41 })
    b.emit('keyup', { key: 'Select', keyCode: 41 })
  }
  b.buttons[0].onclick()
  await b.until(() => b.events.at(-1) === 'Jellyfin')
})

test('a waking key held down stays one key, also on a remote that never marks repeats or sends no keyup', async () => {
  const right = { key: 'ArrowRight', keyCode: 39 }
  const held = async () => {
    const b = await withPhoto({}, 10000)
    for (let i = 0; i < 4; i++) {
      b.emit('keydown', right)
      assert.equal(b.document.activeElement, b.buttons[0], 'held down it moves nothing')
      b.advance(i ? 100 : 700) // The first repeat takes longer.
    }
    return b
  }
  const lets = {
    keyup: b => b.emit('keyup', right),
    blur: b => b.emit('blur'),
    pause: b => b.advance(1000)
  }
  for (const [name, letGo] of Object.entries(lets)) {
    const b = await held()
    letGo(b)
    b.emit('keydown', right)
    assert.equal(b.document.activeElement, b.buttons[1], 'after a ' + name + ' the same key works again')
  }
  const b = await held()
  b.emit('keyup', { key: 'ArrowLeft', keyCode: 37 })
  b.emit('keydown', right)
  assert.equal(b.document.activeElement, b.buttons[0], 'the keyup of another key changes nothing')
  b.emit('keydown', { key: 'ArrowLeft', keyCode: 37 })
  assert.equal(b.document.activeElement, b.buttons[8], 'another key works at once')
  b.emit('keydown', right)
  assert.equal(b.document.activeElement, b.buttons[0])

  // OK without any keyup: it wakes, and after the pause it opens.
  const c = await withPhoto({}, 10000)
  c.emit('keydown', { key: 'Enter', keyCode: 13 })
  c.advance(1000)
  c.emit('keydown', { key: 'Enter', keyCode: 13 })
  await c.until(() => c.events.at(-1) === 'Jellyfin')
})

test('a countdown that runs late looks again before it fades, and a fault in it stays there', async () => {
  const late = async options => {
    const b = await withPhoto(options)
    const fade = b.timerAt(b.time + 10000)
    assert.equal(typeof fade, 'function')
    return { b, fade }
  }
  const changes = {
    stopped: b => b.window.hafaBackdrop.end(),
    ended: b => { b.document.body.className = 'ended' },
    choosing: b => b.window.hafaBackdrop.hold(),
    hidden: b => { b.document.hidden = true },
    'without a photo': b => b.window.hafaBackdrop.clear(),
    'past its photo lease': b => b.jump(8000)
  }
  for (const [name, change] of Object.entries(changes)) {
    const { b, fade } = await late({ published: name === 'past its photo lease' })
    change(b)
    fade()
    assert.equal(resting(b), false, name)
  }
  // A new photo key is in, its photo is still loading.
  const { b, fade } = await late()
  b.window.hafaBackdrop.key('b'.repeat(32), 1, { monoFrom: b.time, monoUntil: b.time + 8000, wallFrom: b.wall, wallUntil: b.wall + 8000 })
  assert.equal(b.shown().length, 0)
  fade()
  assert.equal(resting(b), false, 'photo still loading')

  const c = await late()
  Object.defineProperty(c.b.elements['proof-trial'], 'className', { get: () => '', set() { throw new Error('synthetic') } })
  c.fade()
  c.b.press('ArrowRight')
  assert.equal(c.b.document.activeElement, c.b.buttons[1], 'nothing faded, so the first key works')
})

test('the tiles stay while there is something to say or do', async () => {
  // No photos at all, then a photo, then none again.
  let count = 0
  const b = browserHarness({ onEvent: () => ({ key: 'a'.repeat(32), count }) })
  await b.activate()
  await pass(b, 30000)
  assert.equal(resting(b), false, 'nothing to uncover without a photo')
  count = 1
  await b.heartbeat(2000)
  await pass(b, 12000)
  assert.equal(resting(b), false, 'a photo still loading is no photo')
  b.images[0].onload()
  await pass(b, 8000)
  assert.equal(resting(b), false, 'the ten seconds start with the photo')
  await pass(b, 2000)
  assert.equal(resting(b), true)
  count = 0
  await b.heartbeat(2000)
  assert.equal(b.shown().length, 0)
  assert.equal(resting(b), false, 'they come back when the photo goes')

  // Leaving for an app, a sleeping TV and an ended session all show "press Home".
  for (const leave of [c => c.emit('pagehide'), c => { c.document.hidden = true; c.emit('visibilitychange') }, c => c.jump(9000)]) {
    const c = await withPhoto({}, 10000)
    assert.equal(resting(c), true)
    leave(c)
    c.advance(2000)
    assert.equal(resting(c), false)
    assert.match(c.elements.status.textContent, /Press Home/)
    c.document.hidden = false
    c.emit('pageshow')
    c.advance(20000)
    assert.equal(resting(c), false)
  }
})

test('the tiles stay while a choice is under way', async () => {
  // Without photo leases a photo can stay up longer than ten seconds after OK: a slow heartbeat first, then the choice.
  let slow = false, answer
  const wait = () => new Promise(resolve => { answer = resolve })
  const b = await withPhoto({ published: false, onChoice: wait, onEvent: async () => {
    if (slow) await wait()
    return { key: 'a'.repeat(32), count: 1 }
  } }, 2000)
  slow = true
  b.advance(2000)
  await b.until(() => answer)
  b.press('Enter')
  b.advance(6000)
  answer()
  await b.until(() => b.events.at(-1) === 'Jellyfin')
  b.advance(7000)
  assert.equal(b.shown().length, 1, 'the photo is still there')
  assert.equal(b.elements.status.textContent, 'Checking Jellyfin…')
  assert.equal(resting(b), false)
})

test('the tiles come back with Reconnecting… and stay for as long as it says so', async () => {
  // Already faded, or about to fade; the page notices by itself, or a key makes it look.
  for (const idle of [10000, 6000]) {
    for (const byKey of [false, true]) {
      const { b, says, hangs } = await reconnecting()
      await pass(b, idle)
      assert.equal(resting(b), idle === 10000)
      const ready = b.images.at(-1)
      if (ready !== b.shown()[0]) ready.onload()
      hangs()
      if (byKey) {
        b.jump(9600)
        b.emit('keydown', { key: 'Enter', keyCode: 13 })
        b.emit('keyup', { key: 'Enter', keyCode: 13 })
        b.press('Enter')
      } else b.advance(9600)
      assert.equal(says(), WAITING)
      assert.equal(resting(b), false, 'the line can be read')
      b.advance(12000) // the photo that was ready still comes in
      assert.equal(resting(b), false, 'another photo does not start the countdown')
      b.press('ArrowRight')
      b.advance(60000)
      assert.equal(says(), WAITING)
      assert.equal(b.shown().length, 1, 'over the photo it kept')
      assert.equal(resting(b), false, 'and a key does not either')
    }
  }
  // Also when the class itself got stuck, as an ended page does.
  const html = readFileSync(new URL('./home.html', import.meta.url), 'utf8')
  for (const part of [':before', ' header', ' .clock', ' .caption']) {
    assert.match(html, new RegExp('\\.reconnecting \\.resting' + part.replace('.', '\\.') + '[,{][^}]*opacity:1;transition:none'))
  }
  assert.match(html, /\.reconnecting \.resting nav\{opacity:\.45;transition:none\}/)
  assert.match(html, /\.reconnecting \.resting #rest\{opacity:0;transition:none\}/)
})

test('fading sends nothing, and the session ends exactly when it would have', async () => {
  // An attended session ends five minutes after the last arrow. That is counted from the start here.
  async function lasts(key, limit) {
    const b = await withPhoto({}, 100000)
    assert.equal(resting(b), true)
    const before = b.events.length
    if (key) b.press(key)
    await pass(b, 4000)
    const sent = b.events.slice(before)
    while (b.time + 2000 < limit) await b.heartbeat(2000)
    b.advance(limit - b.time - 1)
    assert.match(b.elements.status.textContent, /Press OK/)
    b.advance(1)
    assert.match(b.elements.status.textContent, /expired/)
    return sent
  }
  assert.deepEqual(await lasts(null, 300000), ['pulse', 'pulse'])
  assert.deepEqual(await lasts('Enter', 300000), ['pulse', 'pulse'], 'a waking OK tells the host nothing')
  assert.deepEqual(await lasts('ArrowRight', 100500 + 300000), ['move', 'pulse'], 'a waking arrow is input as before')
})

test('a fade that fails costs nothing else: the photos, the keys, the choice and the ending go on', async () => {
  // The page itself fails when the tiles should come back.
  const b = browserHarness({ onEvent: () => ({ key: 'a'.repeat(32), count: 3 }) })
  let name = '', failed = 0
  Object.defineProperty(b.elements['proof-trial'], 'className', {
    get: () => name, set(value) { if (!value) { failed += 1; throw new Error('synthetic') } name = value }
  })
  await b.activate()
  b.images[0].onload()
  await pass(b, 10000)
  assert.equal(name, 'resting')
  b.press('ArrowRight')
  b.press('ArrowRight')
  assert.equal(b.document.activeElement, b.buttons[1], 'the first key wakes, the next one moves')
  const next = b.images.at(-1)
  next.onload()
  assert.equal(b.shown()[0], next, 'the next photo still comes')
  await pass(b, 10000)
  b.emit('pagehide')
  assert.equal(failed, 2)
  assert.equal(b.layers.length, 0, 'the ending still takes the photo away')
  assert.match(b.elements.status.textContent, /Press Home/)

  // The home screen fails when the grid asks it.
  const c = await withPhoto()
  c.window.hafaBackdrop.wake = c.window.hafaBackdrop.hold = () => { throw new Error('synthetic') }
  c.press('ArrowRight')
  assert.equal(c.document.activeElement, c.buttons[1])
  c.press('Enter')
  await c.until(() => c.elements.status.textContent.includes('YouTube choice verified'))
})

test('the fade moves only opacity and brings no CSS filter with it', () => {
  const html = readFileSync(new URL('./home.html', import.meta.url), 'utf8')
  assert.doesNotMatch(html, /backdrop-filter|blur\(/)
  const rules = [...html.matchAll(/([^{}]*(?:\.resting|#rest|#taken)[^{}]*)\{([^{}]*)\}/g)]
  assert.ok(rules.length >= 5)
  for (const [, selector, body] of rules) {
    assert.doesNotMatch(body, /filter|will-change/)
    // Only midnight itself moves: the count and the greeting, for some seconds once a year.
    if (!/^\s*#rest \.(?:counts|greets)$/.test(selector) && body !== 'animation:none') assert.doesNotMatch(body, /animation/)
    for (const [, value] of body.matchAll(/transition:([^;}]*)/g)) assert.match(value, /^(?:opacity [\d.]+s ease|none)$/)
  }
})

// --- The Games button on the page with photos ---

test('with the tiles faded, one arrow brings them back and the next one reaches Games', async () => {
  const b = await withPhoto({ games: true }, 10000)
  assert.equal(resting(b), true)
  b.press('ArrowUp')
  assert.equal(resting(b), false)
  assert.equal(b.document.activeElement, b.buttons[0], 'the first arrow only wakes')
  b.press('ArrowUp')
  assert.equal(b.document.activeElement, b.elements.games)
  await pass(b, 10000)
  assert.equal(resting(b), true, 'they fade from here too')
  b.press('Enter')
  assert.equal(resting(b), false)
  await pass(b, 4000)
  assert.equal(b.events.includes('Games'), false, 'OK on a button nobody sees only wakes too')
  await pass(b, 6000)
  b.elements.games.onclick()
  await pass(b, 4000)
  assert.equal(b.events.includes('Games'), false, 'so does a click')
  b.press('Enter')
  await b.until(() => b.events.at(-1) === 'Games')
  assert.equal(b.elements.status.textContent, 'Opening Games… ' + HOME_WAY)
})

test('games that stay away for two minutes are no longer said to be starting', async () => {
  let games = 'down'
  const b = await withPhoto({ games: true, onEvent: () => ({ key: 'a'.repeat(32), count: 1, games }) }, 2000)
  b.press('ArrowUp')
  const says = () => b.elements.status.textContent
  for (let i = 0; i < 56; i++) await b.heartbeat(2000)
  assert.equal(says(), 'Games are starting. This turns green when you can play.')
  for (let i = 0; i < 6; i++) await b.heartbeat(2000)
  assert.equal(says(), 'Games aren’t working right now. The photos and apps still work.')
  games = 'ready'
  await b.heartbeat(2000)
  assert.equal(says(), 'OK to open')
  games = 'down'
  await b.heartbeat(2000)
  assert.equal(says(), 'Games are starting. This turns green when you can play.')
})

test('a game started from a phone wakes the page to say so, and one that fails lets it fade again', async () => {
  let games = 'ready'
  const b = await withPhoto({ games: true, onEvent: () => ({ key: 'a'.repeat(32), count: 1, games }) }, 10000)
  assert.equal(resting(b), true)
  games = 'opening'
  await b.heartbeat(2000, 500)
  assert.equal(resting(b), false)
  assert.equal(b.elements.status.textContent, 'Opening Games… ' + HOME_WAY)
  // The line has to stay in sight however long opening takes.
  for (let i = 0; i < 19; i++) await b.heartbeat(500, 500)
  assert.equal(b.elements.status.textContent, 'Opening Games… ' + HOME_WAY)
  games = 'ready'
  await b.heartbeat(500, 2000)
  assert.equal(b.elements.status.textContent, 'Games didn’t open.')
  assert.equal(resting(b), false)
  await pass(b, 8000)
  assert.equal(resting(b), false)
  await pass(b, 2000)
  assert.equal(resting(b), true)
})

test('nothing of the page goes on working once it moves to a game', async () => {
  let rawReply
  const home = { seconds: 8, message: { text: 'Dinner at 6', left: 60000 } }
  const b = await withPhoto({ games: true, comesBack: true, onEvent: () => ({ key: 'a'.repeat(32), count: 3, home, rawReply }) }, 4000)
  assert.ok(b.timers.size > 2, 'photos, their lease, the message, the fade and the heartbeat')
  rawReply = { state: 'gameHandoff', destination: 'https://games.example.test:8757/' }
  b.advance(2000)
  await b.until(() => b.navigation.length)
  assert.deepEqual(b.navigation, ['https://games.example.test:8757/'])
  assert.equal(b.timers.size, 1, 'only the one that says so if nothing comes')
  assert.equal(b.layers.length, 1, 'the photo stays under the words')
  assert.ok(b.images.every(image => !image.onload), 'no photo is still loading')
  assert.equal(b.document.body.className.trim(), 'opening', 'which also stops the snow and the lights')
  // The browser closing the page is no lost connection.
  b.emit('pagehide')
  assert.match(b.elements.status.textContent, /^Opening Games…/)
  assert.equal(b.timers.size, 0)
})

// --- 9. Show on the TV now ---

const ASK = 'a5'.repeat(16)
const ASK2 = 'b6'.repeat(16)
const homeOf = reply => JSON.parse(reply.body).home

test('a request in the manifest is checked like everything else there, and a bad one never costs the photos', () => {
  assert.deepEqual([HOST_SHOW_MS, HOST_SHOW_FRESH_MS], [SHOW_MS, SHOW_FRESH_MS], 'the TV host keeps its own copy of the times')
  const show = { photo: ID3, request: ASK, at: 1700000000000 }
  const plain = serializeManifest({ revision: 7, photos: [ID1, ID2], seconds: 12 })
  const asked = serializeManifest({ revision: 7, photos: [ID1, ID2], seconds: 12, show })
  assert.deepEqual(parseManifest(asked).show, show)
  assert.equal(parseManifest(plain).show, null)
  assert.equal(parseManifest(asked).photosId, parseManifest(plain).photosId, 'asking changes no key')
  assert.notEqual(parseManifest(asked).setId, parseManifest(plain).setId)
  // An older reader keeps only what it knows, so it sees the same photos and settings.
  const { show: _, setId, ...rest } = parseManifest(asked)
  const { show: __, setId: ___, ...before } = parseManifest(plain)
  assert.deepEqual(rest, before)
  for (const bad of [
    null, 'x', [], {}, { ...show, photo: 'A'.repeat(32) }, { ...show, request: '../' + ID1 }, { ...show, at: -1 },
    { ...show, at: 1.5 }, { ...show, at: String(show.at) }, { ...show, extra: true }, { photo: ID3, request: ASK }
  ]) {
    const raw = Buffer.from(JSON.stringify({ v: 1, revision: 3, photos: [ID1, ID2], seconds: 20, show: bad }))
    const parsed = parseManifest(raw)
    assert.deepEqual([parsed.photos, parsed.seconds, parsed.show], [[ID1, ID2], 20, null], JSON.stringify(bad))
    if (bad !== null) assert.throws(() => serializeManifest({ revision: 1, photos: [ID1], show: bad }))
  }
})

test('the host gives a fresh request once, to the page holding the key, and serves only that photo for it', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2], order: createPhotoOrder() })
  h.now = 60_000
  const r1 = await h.event('pulse')
  assert.equal(homeOf(r1).show, undefined)
  const first = await h.photo(r1.key, 0)
  const on = [ID1, ID2].find(id => first.body.equals(syntheticJpeg(id)))
  h.wall += 1000
  h.fx.publish([ID1, ID2], { show: { photo: ID3, request: ASK, at: h.wall - 1000 }, extra: [ID3] })
  const r2 = await h.event('pulse', r1.key)
  assert.equal(r2.key, r1.key, 'the same photos keep their key')
  assert.deepEqual(homeOf(r2).show, { ticket: ASK, left: SHOW_MS })
  for (const url of [
    `/photos/${r1.key}/show/${ASK2}/0`, `/photos/${'d'.repeat(32)}/show/${ASK}/0`, `/photos/${r1.key}/show/${ASK}/2`,
    `/photos/${r1.key}/show/${ASK}`, `/photos/${r1.key}/show/${ASK.toUpperCase()}/0`
  ]) assert.equal((await h.get(url)).status, 404, url)
  const asked = await h.get(`/photos/${r1.key}/show/${ASK}/0`)
  assert.equal(asked.status, 200)
  assert.ok(asked.body.equals(syntheticJpeg(ID3)))
  assert.equal(asked.headers['cache-control'], 'no-store')
  assert.deepEqual((await h.readNow()).photos, [on, ID3], 'the TV reports it beside the one it shows now')
  // The host keeps asking for it while it shows, and a little longer for the fade.
  for (let i = 0; i < 16; i++) {
    h.now += 2000
    h.wall += 2000
    assert.deepEqual(homeOf(await h.event('pulse', r1.key)).show, { ticket: ASK, left: SHOW_MS })
  }
  h.now += 1001
  h.wall += 1001
  assert.equal(homeOf(await h.event('pulse', r1.key)).show, undefined, 'over 33 seconds after the TV got it')
  assert.equal((await h.get(`/photos/${r1.key}/show/${ASK}/0`)).status, 404)
  // The normal photos go on, and the asked one is never part of them.
  const next = await h.photo(r1.key, 1)
  assert.equal(next.status, 200)
  assert.ok(!next.body.equals(syntheticJpeg(ID3)))
})

test('the photo stays as long as the others when they stay longer than its usual time, and never over a minute', async t => {
  for (const [seconds, stays] of [[8, SHOW_MS], [30, SHOW_MS], [45, 45_000], [60, 60_000]]) {
    const h = hostHarness(t, { photos: [ID1, ID2] })
    h.now = 60_000
    h.fx.publish([ID1, ID2], { seconds, show: { photo: ID2, request: ASK, at: h.wall } })
    const { key } = await h.event('pulse')
    assert.equal((await h.get(`/photos/${key}/show/${ASK}/0`)).status, 200)
    for (let left = stays; left > 0; left -= 2000) {
      assert.deepEqual(homeOf(await h.event('pulse', key)).show, { ticket: ASK, left: stays }, `at ${seconds} s a photo`)
      h.now += 2000
      h.wall += 2000
    }
    h.now += 3001
    h.wall += 3001
    assert.equal(homeOf(await h.event('pulse', key)).show, undefined)
    assert.ok(stays + SHOW_MISSED_MS < SHOW_LIFE_MS, 'the control server asks for longer than it can last')
  }
})

test('a request counts only while fresh, only once, never from before the host started, and never across a clock jump', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2] })
  const ask = async (request, at, extra = {}) => {
    h.fx.publish([ID1, ID2], { show: { photo: ID2, request, at }, ...extra })
  }
  // The host started just now, so a request from a moment ago was made before it: a restarted TV.
  await ask(ASK, h.wall - 500)
  const r0 = await h.event('pulse')
  assert.equal(homeOf(r0).show, undefined, 'a restarted host never shows an earlier request')
  h.now += 1000
  h.wall += 1000
  assert.equal(homeOf(await h.event('pulse', r0.key)).show, undefined, 'not later either')

  h.now = 60_000
  await ask(ASK2, h.wall - SHOW_FRESH_MS - 1)
  assert.equal(homeOf(await h.event('pulse', r0.key)).show, undefined, 'too old')
  await ask(ASK2, h.wall + 1)
  assert.equal(homeOf(await h.event('pulse', r0.key)).show, undefined, 'from the future')
  await ask(ASK2, h.wall - SHOW_FRESH_MS)
  const r1 = await h.event('pulse', r0.key)
  assert.deepEqual(homeOf(r1).show, { ticket: ASK2, left: SHOW_MS })

  // A new page (reloaded, or after a lapse) never gets it again, nor does the old one.
  h.session = 'sess-2'
  const r2 = await h.event('pulse', r1.key)
  assert.notEqual(r2.key, r1.key)
  assert.equal(homeOf(r2).show, undefined)
  assert.equal((await h.get(`/photos/${r1.key}/show/${ASK2}/0`)).status, 404)
  assert.equal((await h.get(`/photos/${r2.key}/show/${ASK2}/0`)).status, 404)

  // The wall clock steps back a minute. A request it made before looks new once the clock gets
  // there again, but the host knows the manifest from before the step.
  const later = 'c7'.repeat(16)
  await ask(later, h.wall + 1000)
  h.now += 2000
  h.wall += 2000 - 60_000
  assert.equal(homeOf(await h.event('pulse', r2.key)).show, undefined)
  h.now += 59_000
  h.wall += 59_000
  assert.equal(homeOf(await h.event('pulse', r2.key)).show, undefined, 'blocked until a new manifest')
  const fresh = 'd8'.repeat(16)
  await ask(fresh, h.wall)
  assert.deepEqual(homeOf(await h.event('pulse', r2.key)).show, { ticket: fresh, left: SHOW_MS }, 'a new request after the step counts')

  // A step forward makes a request old at once.
  const ahead = 'e9'.repeat(16)
  await ask(ahead, h.wall)
  h.now += 2000
  h.wall += 2000 + 10_000
  assert.equal(homeOf(await h.event('pulse', r2.key)).show, undefined)
})

test('the photo leaves as fast as any other when the request goes, and a missing file costs only the request', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2] })
  h.now = 60_000
  h.fx.publish([ID1, ID2], { show: { photo: ID3, request: ASK, at: h.wall }, extra: [ID3] })
  const r1 = await h.event('pulse')
  assert.deepEqual(homeOf(r1).show, { ticket: ASK, left: SHOW_MS })
  assert.equal((await h.get(`/photos/${r1.key}/show/${ASK}/0`)).status, 200)
  // Hidden or deleted: the control server writes the manifest without the request. Even with its
  // file still there, the TV no longer gets it.
  h.fx.publish([ID1, ID2], { extra: [ID3] })
  assert.equal((await h.get(`/photos/${r1.key}/show/${ASK}/0`)).status, 404)
  h.fx.publish([ID1, ID2], { prune: true })
  const r2 = await h.event('pulse', r1.key)
  assert.equal(r2.key, r1.key)
  assert.equal(homeOf(r2).show, undefined, 'the next answer no longer asks for it')
  assert.equal((await h.photo(r2.key, 0)).status, 200, 'the photos go on')

  // Asked for, but its file is gone: the photos go on and nothing waits.
  h.fx.publish([ID1, ID2], { show: { photo: ID3, request: ASK2, at: h.wall } })
  const r3 = await h.event('pulse', r2.key)
  assert.deepEqual(homeOf(r3).show, { ticket: ASK2, left: SHOW_MS })
  assert.equal((await h.get(`/photos/${r3.key}/show/${ASK2}/0`)).status, 404)
  assert.equal((await h.photo(r3.key, 1)).status, 200)
  // In the set, and hidden: the set changes, so the key does too, as for any hidden photo.
  h.fx.publish([ID1, ID2], { show: { photo: ID2, request: 'f0'.repeat(16), at: h.wall } })
  const r4 = await h.event('pulse', r3.key)
  h.fx.publish([ID1], { prune: true })
  assert.equal((await h.get(`/photos/${r4.key}/show/${'f0'.repeat(16)}/0`)).status, 404)
  assert.notEqual((await h.event('pulse', r4.key)).key, r4.key)
})

// The real page and host, with the photo order. Returns what reached the screen and when.
async function showSession(h, ms, { during, ids = h.fx.photos, strip = false, spoil, look } = {}) {
  const answers = []
  const b = browserHarness({
    rotate: 8050,
    random: Math.random,
    // The page gets the host's whole answer, settings and request included.
    onEvent: async (name, key, front) => {
      h.now = 60_000 + b.time
      h.wall = b.wall
      answers.push(b.time)
      const reply = await h.event(name, key, front)
      return { ...reply, ...(reply.body && { home: JSON.parse(reply.body).home }) }
    }
  })
  if (strip) delete b.window.hafaBackdrop.show
  const screen = [], loaded = []
  let done = 0
  const settle = async () => {
    for (; done < b.images.length; done++) {
      const image = b.images[done]
      if (!image.src) continue // Dropped before it got here.
      const reply = await h.get(image.src)
      if (reply.status !== 200) { image.onerror(); continue }
      if (spoil?.()) { image.onerror(); continue }
      image.id = ids.find(id => reply.body.equals(syntheticJpeg(id)))
      image.at = Infinity
      loaded.push(image.id)
      image.onload()
    }
    const front = b.shown().at(-1)
    if (front && front !== screen.last) { screen.last = front; front.at = b.time; screen.push({ id: front.id, at: b.time }) }
  }
  await b.activate()
  await settle()
  for (let at = 0; at < ms; at += 2000) {
    await during?.(at, b, screen, loaded)
    await b.heartbeat()
    await settle()
    look?.(b)
  }
  return { screen: screen.map(({ id }) => id), times: [...screen], loaded, answers, b }
}

test('a photo asked for comes in within a heartbeat, stays its time, and the round goes on with nothing skipped or repeated', async t => {
  for (const outside of [false, true]) {
    const ids = idsOf(10)
    const X = outside ? syntheticPhotoId(900) : null
    const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
    let asked = null, target = X, dropped = null
    const run = await showSession(h, 8050 * 16 + SHOW_MS, {
      ids: [...ids, syntheticPhotoId(900)],
      during: async (at, b, screen, loaded) => {
        // Between two changes of photo, so the one loaded ahead is still waiting when the answer comes.
        if (at !== 10000) return
        // One that hasn't been on yet, and not the one loaded ahead.
        dropped = loaded.at(-1)
        target ??= ids.find(id => !loaded.includes(id))
        asked = b.time
        h.fx.publish(ids, { show: { photo: target, request: ASK, at: b.wall }, extra: outside ? [X] : [] })
      }
    })
    const at = run.times.findIndex(({ id }) => id === target)
    assert.ok(at > 0, 'it reached the screen')
    // The harness's heartbeats drift a little, so measure from the first one after the request.
    const answer = run.answers.find(time => time > asked)
    assert.ok(answer - asked <= 4000)
    assert.equal(run.times[at].at, answer, 'on screen with the first answer after it was asked for')
    const stayed = run.times[at + 1].at - run.times[at].at
    assert.ok(stayed >= SHOW_MS - 2000 && stayed <= SHOW_MS + 2000, `stayed ${stayed} ms`)
    // Every photo of the set once before any repeats, the asked one counting as its turn.
    const round = run.screen.filter(id => id !== X).slice(0, ids.length)
    assert.deepEqual(sorted(round), sorted(ids), outside ? 'outside the set' : 'inside the set')
    assert.ok(run.screen.includes(dropped), 'the photo loaded ahead when it was asked for still comes round')
    if (outside) assert.equal(run.screen.filter(id => id === X).length, 1, 'and the one from outside only once')
  }
})

test('mixed versions: an older TV ignores the request and an older page ignores the answer, and both play as now', async t => {
  const ids = idsOf(8)
  for (const [label, options] of [
    // A TV from before reads no request in the manifest.
    ['older TV', { wrapReader: base => ({ ...base, readManifest: async () => {
      const manifest = await base.readManifest()
      return manifest && { ...manifest, show: null }
    } }) }],
    ['older page', {}]
  ]) {
    const h = hostHarness(t, { photos: ids, order: createPhotoOrder(), ...options })
    const run = await showSession(h, 8050 * 10, {
      strip: label === 'older page',
      during: async (at, b) => {
        if (at === 10000) h.fx.publish(ids, { show: { photo: ids[0], request: ASK, at: b.wall } })
      }
    })
    assert.deepEqual(sorted(run.screen.slice(0, ids.length)), sorted(ids), label)
    assert.ok(run.b.images.every(image => !image.src?.includes('/show/')), label + ' never asks for it')
    for (let i = 1; i < run.times.length - 1; i++) {
      const stayed = run.times[i + 1].at - run.times[i].at
      assert.ok(stayed <= 8050 + 2000, `${label}: every photo keeps its normal time (${stayed} ms)`)
    }
  }
})

test('the page brings the photo in at once, keeps it its time, lets it go when the host stops asking, and never twice', async () => {
  const K = '1'.repeat(32)
  let show
  const b = browserHarness({ onEvent: async () => ({ key: K, count: 3, home: { seconds: 8, message: null, ...(show && { show }) } }) })
  // A heartbeat is due every two seconds from the first one at t=500.
  const beat = async at => {
    b.advance(at - b.time)
    await b.until(() => b.hasTimerAt(at + 2000))
  }
  await b.activate()
  b.images[0].onload()
  b.images[1].onload() // Loaded ahead.
  assert.equal(b.images[1].src, '/photos/' + K + '/1')

  show = { ticket: ASK, left: SHOW_MS }
  await beat(2500)
  assert.equal(b.images[1].src, undefined, 'the photo loaded ahead is dropped')
  assert.equal(b.images[2].src, `/photos/${K}/show/${ASK}/1`, 'and the host is told so')
  assert.equal(b.layers.length, 2, 'never more than two photos')
  b.images[2].onload()
  assert.deepEqual(b.shown(), [b.images[2]], 'it comes in at once, with the usual fade')
  assert.equal(b.images[2].style.transitionDuration, '1200ms')
  b.advance(1200)
  assert.equal(b.images[3].src, '/photos/' + K + '/2', 'the next one loads behind it')
  b.images[3].onload()
  for (let at = 4500; at <= 30500; at += 2000) await beat(at)
  assert.equal(b.images.length, 4, 'the same request again loads nothing')
  b.advance(1999) // t=32499
  assert.deepEqual(b.shown(), [b.images[2]])
  b.advance(1) // t=32500: its 30 seconds are over.
  assert.deepEqual(b.shown(), [b.images[3]])
  await b.until(() => b.hasTimerAt(34500))

  // A second request, which the host stops asking for while it shows: it leaves at once.
  b.advance(1200)
  b.images[4].onload()
  show = { ticket: ASK2, left: SHOW_MS }
  await beat(34500)
  assert.equal(b.images[4].src, undefined)
  assert.equal(b.images[5].src, `/photos/${K}/show/${ASK2}/1`)
  b.images[5].onload()
  assert.deepEqual(b.shown(), [b.images[5]])
  b.advance(1200)
  b.images[6].onload()
  show = undefined
  await beat(36500)
  assert.deepEqual(b.shown(), [b.images[6]], 'gone with the first answer that no longer asks for it')
  // Asked for again after that, the same request is never shown again.
  show = { ticket: ASK2, left: SHOW_MS }
  const before = b.images.length
  await beat(38500)
  await beat(40500)
  assert.ok(b.images.slice(before).every(image => !image.src?.includes('/show/')))
})

test('anything odd about a request leaves the photos as they are, and a new key never brings an old request back', async () => {
  const K1 = '1'.repeat(32), K2 = '2'.repeat(32)
  let show, key = K1
  const b = browserHarness({ onEvent: async () => ({ key, count: 3, home: { seconds: 60, message: null, ...(show !== undefined && { show }) } }) })
  await b.activate()
  b.images[0].onload()
  b.images[1].onload()
  for (const odd of [
    null, 'x', [], { ticket: 'zz', left: SHOW_MS }, { ticket: ASK }, { ticket: ASK, left: 0 }, { ticket: ASK, left: 999 },
    { ticket: ASK, left: 60001 }, { ticket: ASK, left: NaN }, { ticket: ASK, left: '30000' }, { ticket: ASK.toUpperCase(), left: SHOW_MS }
  ]) {
    show = odd
    await b.heartbeat()
    assert.equal(b.images.length, 2, JSON.stringify(odd))
    assert.equal(b.images[1].src, '/photos/' + K1 + '/1', 'the photo loaded ahead stays')
  }
  // A fault in the request handling never reaches the photos.
  const real = b.window.hafaBackdrop.show
  b.window.hafaBackdrop.show = () => { throw Error('broken') }
  show = { ticket: ASK, left: SHOW_MS }
  await b.heartbeat()
  assert.equal(b.layers.length, 2)
  b.window.hafaBackdrop.show = real
  await b.heartbeat()
  assert.equal(b.images[2].src, `/photos/${K1}/show/${ASK}/1`)
  // The key changes before it is there: everything goes, and the request doesn't come back.
  key = K2
  await b.heartbeat()
  assert.ok(b.images.slice(3).every(image => !image.src?.includes('/show/')))
  assert.equal(b.images[2].src, undefined)
})

test('a photo asked for that the host cannot give costs the round nothing', async t => {
  const ids = idsOf(10)
  const X = syntheticPhotoId(900) // Its file isn't there.
  for (let turn = 0; turn < 4; turn++) {
    const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
    const run = await showSession(h, 8050 * 14, {
      ids: [...ids, X],
      during: async (at, b) => {
        if (at === 10000) h.fx.publish(ids, { show: { photo: X, request: ASK, at: b.wall } })
      }
    })
    assert.deepEqual(sorted(run.screen.slice(0, ids.length)), sorted(ids), 'every photo once before any repeats')
  }
})

async function askedPage() {
  const K = '1'.repeat(32)
  const page = { show: undefined }
  const b = browserHarness({
    onEvent: async () => ({ key: K, count: 3, home: { seconds: 8, message: null, ...(page.show && { show: page.show }) } })
  })
  page.b = b
  page.beat = async at => { b.advance(at - b.time); await b.until(() => b.hasTimerAt(at + 2000)) }
  page.load = () => { for (const image of b.images) if (image.src && !image.src.includes('/show/')) image.onload?.() }
  await b.activate()
  b.images[0].onload()
  b.images[1].onload()
  page.show = { ticket: ASK, left: SHOW_MS }
  await page.beat(2500)
  page.first = b.images[2]
  page.first.onload()
  assert.deepEqual(b.shown(), [page.first])
  b.advance(1200)
  return page
}

test('when the photo that replaces another cannot be had, the one before leaves at once', async () => {
  const page = await askedPage()
  const { b, beat, load, first } = page
  page.show = { ticket: ASK2, left: SHOW_MS }
  await beat(4500)
  b.images.find(image => image.src?.includes(ASK2)).onerror()
  b.advance(1001)
  load()
  assert.notEqual(b.shown().at(-1), first)
})

test('a photo taken back leaves within seconds even while no other photo loads, and the show goes on after it', async () => {
  const page = await askedPage()
  const { b, beat, load, first } = page
  page.show = undefined
  await beat(4500)
  assert.deepEqual(b.shown(), [first], 'a moment for the next one to come in')
  await beat(6600)
  assert.deepEqual(b.shown(), [])
  load()
  assert.equal(b.shown().length, 1)
  assert.notEqual(b.shown()[0], first)
})

test('a photo whose time is over stays while no other photo loads', async () => {
  const page = await askedPage()
  const { b, beat, first } = page
  let at = 4500
  for (; at < 2500 + SHOW_MS + 3000; at += 2000) await beat(at)
  page.show = undefined
  for (const end = at + 8000; at < end; at += 2000) await beat(at)
  assert.deepEqual(b.shown(), [first])
})

test('once its time is over a photo asked for is no longer reported, also with only one other photo', async t => {
  const h = hostHarness(t, { photos: [ID1], order: createPhotoOrder() })
  h.now = 60_000
  const { key } = await h.event('pulse')
  await h.photo(key, 0)
  h.fx.publish([ID1], { show: { photo: ID3, request: ASK, at: h.wall }, extra: [ID3] })
  await h.event('pulse', key)
  assert.equal((await h.get(`/photos/${key}/show/${ASK}/0`)).status, 200)
  assert.deepEqual((await h.readNow()).photos, [ID1, ID3])
  await h.photo(key, 0) // The one to go back to, loaded meanwhile.
  assert.deepEqual((await h.readNow()).photos, [ID3, ID1])
  for (let at = 0; at <= SHOW_MS + 5000; at += 2000) { h.now += 2000; h.wall += 2000; await h.event('pulse', key) }
  assert.deepEqual((await h.readNow()).photos, [ID1])
})

// --- When a photo is from. FakeDate starts on November 15, 2023 in Guam. ---

test('the host tells the page only when the photos it was given are from, a day at most, and anew with every answer', async t => {
  const h = hostHarness(t, { photos: [ID1, ID2, ID3], order: createPhotoOrder({ random: () => 0 }) })
  const taken = new Map([[ID1, '2019-06-14'], [ID2, '2019-06'], [ID3, '1994']])
  h.fx.publish([ID1, ID2, ID3], { taken })
  const r1 = await h.event('pulse')
  assert.equal(homeOf(r1).taken, undefined, 'nothing yet')
  assert.equal((await h.photo(r1.key, 0)).status, 200)
  const r2 = await h.event('pulse', r1.key)
  assert.deepEqual(homeOf(r2).taken, { 0: '2019-06-14' })
  await h.photo(r1.key, 1)
  assert.deepEqual(homeOf(await h.event('pulse', r1.key)).taken, { 0: '2019-06-14', 1: '2019-06' })

  // Somebody changes one and takes the other away: the same key, so no photo is loaded again.
  h.fx.publish([ID1, ID2, ID3], { taken: new Map([[ID1, '2018']]) })
  const r3 = await h.event('pulse', r1.key)
  assert.equal(r3.key, r1.key)
  assert.deepEqual(homeOf(r3).taken, { 0: '2018' })
  h.fx.publish([ID1, ID2, ID3])
  const r4 = await h.event('pulse', r1.key)
  assert.deepEqual([r4.key, 'taken' in homeOf(r4)], [r1.key, false], 'as an older control server leaves it')

  // One somebody asked for comes with its date, also from outside the set.
  const X = syntheticPhotoId(900)
  h.fx.publish([ID1, ID2, ID3], { show: { photo: X, request: ASK, at: h.wall }, extra: [X], taken: new Map([[X, '2001-02-03']]) })
  assert.deepEqual(homeOf(await h.event('pulse', r1.key)).taken, { [ASK]: '2001-02-03' })
})

test('an answer has the dates of the last 16 photos at most, however long the page is open', async t => {
  const ids = idsOf(20)
  const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
  h.fx.publish(ids, { taken: new Map(ids.map(id => [id, '1994'])) })
  const { key } = await h.event('pulse')
  for (let number = 0; number < 20; number++) assert.equal((await h.photo(key, number)).status, 200)
  assert.deepEqual(Object.keys(homeOf(await h.event('pulse', key)).taken).map(Number), Array.from({ length: 16 }, (_, i) => i + 4))
})

test('every photo is on the TV with its own date and never with another’s, through rounds, a photo asked for and broken files', async t => {
  for (const [count, broken] of [[2, false], [3, false], [7, false], [3, true], [7, true]]) {
    const ids = idsOf(count), X = syntheticPhotoId(900)
    const taken = new Map([...ids, X].map((id, index) => [id, String(1950 + index)]))
    taken.delete(ids[1])
    const h = hostHarness(t, { photos: ids, order: createPhotoOrder() })
    h.fx.publish(ids, { taken })
    let withDate = 0, checked = 0
    const look = b => {
      const front = b.shown().at(-1)
      if (!front) return
      checked++
      const said = b.date()
      if (said) withDate++
      if (said !== null) assert.equal(said.split(' / ')[0], taken.get(front.id), `${count} photos`)
      const since = b.time - front.at
      if (since > 4500) assert.equal(said?.split(' / ')[0], taken.get(front.id), 'said within two heartbeats')
    }
    // Every photo's bytes arrive, but now and then the browser can't use them.
    let served = 0
    const run = await showSession(h, 8050 * 16, {
      ids: [...ids, X],
      spoil: () => broken && ++served % 3 === 0,
      during: async (at, b) => {
        look(b)
        if (at === 30000) h.fx.publish(ids, { show: { photo: X, request: ASK, at: b.wall }, extra: [X], taken })
      },
      look
    })
    assert.ok(checked > 20 && withDate > 10, `${withDate} of ${checked}`)
    assert.ok(run.screen.includes(X))
  }
})

async function datedPage(taken = { 0: '2019-06-14', 1: '2019-06', 2: '1994' }, more) {
  const page = { home: { taken }, key: '1'.repeat(32) }
  const b = page.b = browserHarness({ ...more, onEvent: async () => ({ key: page.key, count: 3, home: { seconds: 8, message: null, ...page.home } }) })
  page.beat = async at => { b.advance(at - b.time); await b.until(() => b.hasTimerAt(at + 2000)) }
  await b.activate()
  b.images[0].onload()
  b.images[1].onload()
  return page
}

test('the date fades with its photo, changes on its own when somebody corrects it, and goes when there is none', async () => {
  const page = await datedPage()
  const { b, beat } = page
  assert.equal(b.date(), null, 'an answer from before the photo was here says nothing about it')
  await beat(2500)
  assert.equal(b.date(), 'June 14, 2019 / 4 years ago')
  assert.deepEqual(b.dateFade(), ['1200ms', '1200ms'])
  await beat(4500)
  await beat(6500)
  await beat(8500)
  assert.deepEqual(b.shown(), [b.images[1]])
  assert.equal(b.date(), 'June 2019 / 4 years ago', 'together with the photo')
  const loaded = b.images.length
  page.home = { taken: { 0: '2019-06-14', 1: '2023-11-15' } }
  await beat(10500)
  assert.equal(b.date(), 'November 15, 2023 / Today')
  assert.deepEqual([b.shown()[0], b.images.length], [b.images[1], loaded + 1], 'the same photo, and only the next one is loaded')
  page.home = {}
  await beat(12500)
  assert.equal(b.date(), null)

  // A photo without a date takes the place of one with a date.
  page.home = { taken: { 1: '1994' } }
  await beat(14500)
  await b.until(() => b.date() === '1994 / 29 years ago') // The next photo is due when the next heartbeat is.
  b.images[2].onload()
  await beat(16500)
  b.advance(200)
  assert.deepEqual(b.shown(), [b.images[2]])
  assert.equal(b.date(), null)
})

test('no date outlives its photo, and a photo asked for comes in with its own', async () => {
  const page = await datedPage()
  const { b, beat } = page
  await beat(2500)
  page.home = { taken: { 0: '2019-06-14', [ASK]: '1994' }, show: { ticket: ASK, left: SHOW_MS } }
  await beat(4500)
  assert.equal(b.date(), 'June 14, 2019 / 4 years ago', 'until the other photo is there')
  b.images[2].onload()
  assert.equal(b.date(), '1994 / 29 years ago')
  page.key = '2'.repeat(32)
  page.home = { taken: { 0: '2019-06-14' } }
  await beat(6500)
  assert.deepEqual([b.shown(), b.date()], [[], null], 'new photos')
  b.images.at(-1).onload()
  assert.equal(b.date(), null)
  await beat(8500)
  assert.equal(b.date(), 'June 14, 2019 / 4 years ago')
  b.document.hidden = true
  b.emit('visibilitychange')
  assert.equal(b.date(), null)
})

test('a photo that goes in the middle of its fade takes its date along', async () => {
  // The photo on its way out has a date. The one after it and the one asked for have one, the same one, or none.
  for (const [then, asked, left] of [
    ['2019-06', undefined, ['June 2019']], [undefined, undefined, []], ['2019-06', '2019-06', ['June 2019']],
    [undefined, '1994', ['1994']], ['2019-06', '1994', ['1994', 'June 2019']]
  ]) {
    const page = await datedPage({ 0: '2019-06-14', 1: then, [ASK]: asked })
    const { b, beat } = page
    for (const at of [2500, 4500, 6500, 8500]) await beat(at)
    assert.deepEqual(b.shown(), [b.images[1]]) // Just now, so the one before is still fading.
    b.window.hafaBackdrop.show(ASK, SHOW_MS)
    const image = b.images.at(-1)
    assert.match(image.src, /\/show\//)
    assert.ok(b.datesLeft().includes('June 14, 2019'), 'still fading with its photo')
    b.advance(300)
    image.onload()
    assert.deepEqual(b.shown(), [image])
    assert.deepEqual(b.datesLeft().sort(), left, `${then}, ${asked}`)
    assert.equal(b.date()?.split(' / ')[0], asked && left[0])
    // Every photo leaves at once, whatever was still fading.
    page.key = '2'.repeat(32)
    page.home = { taken: {} }
    await beat(10500)
    assert.deepEqual([b.shown(), b.date()], [[], null])
  }
  const { b, beat } = await datedPage({ 0: '2019-06-14' })
  for (const at of [2500, 4500, 6500, 8500]) await beat(at)
  assert.deepEqual(b.datesLeft(), ['June 14, 2019'])
  b.document.hidden = true
  b.emit('visibilitychange')
  assert.deepEqual(b.datesLeft(), [], 'nor when all photos go')

  // Nor does the one before come back when the date of the photo that took its place is taken away.
  const third = await datedPage()
  for (const at of [2500, 4500, 6500, 8500]) await third.beat(at)
  assert.deepEqual(third.b.datesLeft().sort(), ['June 14, 2019', 'June 2019'])
  third.b.window.hafaBackdrop.dates({}, third.b.time)
  assert.deepEqual(third.b.datesLeft(), ['June 2019'])

  // Somebody takes the date away, and before it has faded the photo goes too.
  const other = await datedPage()
  for (const at of [2500, 4500]) await other.beat(at)
  other.b.window.hafaBackdrop.dates({}, other.b.time)
  assert.deepEqual(other.b.datesLeft(), ['June 14, 2019'])
  other.b.document.hidden = true
  other.b.emit('visibilitychange')
  assert.deepEqual(other.b.datesLeft(), [])
})

test('the photos go on whatever the backdrop is told about dates', async () => {
  for (const odd of [null, undefined, 'x', 3, ['2019-06-14', '2019-06-14']]) {
    const { b, beat } = await datedPage()
    await beat(2500)
    b.window.hafaBackdrop.dates(odd, b.time)
    assert.equal(b.date(), null, String(odd))
    // Also a photo asked for right after it, before another answer says anything better.
    b.window.hafaBackdrop.show(ASK, SHOW_MS)
    b.images.at(-1).onload()
    assert.deepEqual(b.shown(), [b.images.at(-1)])
  }
})

test('only names with dates reach the backdrop, whatever the answer has', async () => {
  for (const odd of [['2019-06-14'], null, 'x', 3]) {
    const { b, beat } = await datedPage(odd)
    const told = []
    b.window.hafaBackdrop.dates = taken => told.push(taken)
    await beat(2500)
    assert.deepEqual(told.map(taken => [Array.isArray(taken), JSON.stringify(taken)]), [[false, '{}']], String(odd))
  }
})

test('while photos fail to load, the number of the one on screen is never asked for again', async () => {
  const b = browserHarness({ onEvent: async () => ({ key: '1'.repeat(32), count: 3, home: { seconds: 8, message: null, taken: { 0: '2019-06-14' } } }) })
  await b.activate()
  b.images[0].onload()
  const front = b.images[0].src
  const asked = []
  for (let at = 2500; at <= 60500; at += 2000) {
    if (b.images.length > asked.length + 1) {
      const image = b.images[asked.length + 1]
      asked.push(image.src) // It loses its address when it fails.
      image.onerror()
    }
    b.advance(at - b.time)
    await b.until(() => b.hasTimerAt(at + 2000))
  }
  assert.ok(asked.length > 4, `${asked.length} tries`)
  assert.deepEqual(b.shown(), [b.images[0]])
  assert.equal(asked.includes(front), false)
  assert.equal(b.date(), 'June 14, 2019 / 4 years ago')
})

test('anything odd about the dates, or a fault in showing them, costs nothing else', async () => {
  for (const odd of [null, 'x', [], ['2019-06-14', '2019-06-14'], 3, { 0: 5 }, { 0: '2019-13' }, { 0: '<b>' }, { 0: '2031-01-01' }, { 0: null }]) {
    const { b, beat } = await datedPage(odd)
    await beat(2500)
    assert.equal(b.date(), null, JSON.stringify(odd))
    assert.equal(b.shown().length, 1)
  }
  for (const spoil of [
    b => { b.elements.taken.children = null },
    b => { b.window.hafaBackdrop.dates = () => { throw Error('broken') } },
    b => { delete b.window.hafaBackdrop.dates }
  ]) {
    const { b, beat } = await datedPage()
    spoil(b)
    for (const at of [2500, 4500, 6500, 8500]) await beat(at)
    assert.deepEqual(b.shown(), [b.images[1]], 'the photos go on')
  }
})

test('the date is there only while the page rests, and not while it reconnects or has ended', () => {
  const html = readFileSync(new URL('./home.html', import.meta.url), 'utf8')
  assert.match(html, /\n#taken\{[^}]*opacity:0/)
  assert.match(html, /\.resting #taken\{opacity:1;transition:opacity 1\.5s ease\}/)
  assert.match(html, /\.ended \.resting #taken,\.reconnecting \.resting #taken,\.ended \.resting #rest,\.reconnecting \.resting #rest\{opacity:0;transition:none\}/)
})

// --- 10. Left and Right on the remote go back and forward ---

// What the page does, without the page: photos one after the other, always one loaded ahead.
async function viewer(t, options = {}) {
  const h = hostHarness(t, { photos: idsOf(10), order: createPhotoOrder(), ...options })
  h.now = 60_000
  const v = {
    h, key: (await h.event('pulse', undefined, 'none')).key, n: 0, ahead: null, front: null, ticket: null,
    names: new Map(), // The name each photo was asked for with last.
    which: reply => [...h.fx.photos, ID3].find(id => reply.body?.equals(syntheticJpeg(id))) ?? null,
    async load() {
      const name = v.n++ % h.fx.photos.length, reply = await h.photo(v.key, name)
      if (reply.status !== 200) return null
      v.names.set(v.which(reply), String(name))
      return v.which(reply)
    },
    pass(ms) { h.now += ms; h.wall += ms },
    // The photo loaded ahead comes in, and the next one loads behind it.
    async next(ms = 8000) {
      for (let left = ms; left > 0; left -= 2000) {
        v.pass(2000)
        await v.pulse()
      }
      v.front = v.ahead ?? await v.load()
      v.ahead = await v.load()
      return v.front
    },
    async pulse(name = 'pulse') {
      const reply = await h.event(name, v.key, v.names.get(v.front) ?? 'none')
      v.key = reply.key
      return homeOf(reply).show
    },
    // One press: the answer, the photo for its ticket, and that photo in front.
    async press(name) {
      const show = await v.pulse(name)
      if (!show?.back || show.ticket === v.ticket) return show
      const reply = await h.get(`/photos/${v.key}/show/${show.ticket}/${v.ahead ? 1 : 0}`)
      v.ahead = null
      v.ticket = show.ticket
      v.front = v.which(reply)
      v.names.set(v.front, show.ticket)
      return show
    }
  }
  return v
}

test('Left goes back photo by photo to the first one, Right forward again and past the newest to the show', async t => {
  const v = await viewer(t, { photos: idsOf(70) }), seen = []
  for (let i = 0; i < 60; i++) seen.push(await v.next())
  assert.equal(new Set(seen).size, 60)
  for (let i = 58; i >= 0; i--) {
    const show = await v.press('back')
    assert.equal(v.front, seen[i])
    assert.equal(show.back.older, i > 0)
    assert.equal(show.left, SHOW_MS)
    assert.deepEqual((await v.h.readNow()).photos, [seen[i]], 'the phones hear of the one in front and no other')
  }
  assert.equal((await v.press('back')).ticket, v.ticket, 'before the first one there is nothing')
  assert.equal(v.front, seen[0])
  for (let i = 1; i < 60; i++) {
    await v.press('forward')
    assert.equal(v.front, seen[i])
  }
  assert.equal(await v.press('forward'), undefined, 'the show goes on')
  assert.equal(await v.press('forward'), undefined, 'and Right means nothing there')
})

test('the photo loaded ahead is never told, and one that has just come in counts as in front', async t => {
  const v = await viewer(t)
  const a = await v.next(), b = await v.next()
  assert.equal((await v.press('back')).back.have, '0', 'the page is told that it may still have it')
  assert.equal(v.front, a)
  const w = await viewer(t)
  const c = await w.next()
  await w.pulse()
  w.front = w.ahead // It fades in, and nothing is loaded behind it yet.
  w.ahead = null
  await w.press('back')
  assert.equal(w.front, c)
  await w.press('forward')
  assert.notEqual(w.front, c)
  assert.ok(b)
})

test('going back costs the round nothing: every photo once, also those called back and those dropped', async t => {
  const v = await viewer(t, { photos: idsOf(12) }), round = []
  for (let i = 0; i < 12; i++) {
    round.push(await v.next())
    if (i % 3 !== 2) continue
    for (let n = 0; n < 2; n++) {
      await v.press('back')
      v.ahead = await v.load()
    }
  }
  assert.deepEqual(sorted(round), sorted(idsOf(12)))
  // A new round begins, and somebody calls back photos of the old one. They still get their turn in the new one.
  const second = [await v.next()]
  for (let n = 0; n < 5; n++) await v.press('back')
  const called = v.front
  assert.ok(round.includes(called))
  v.ahead = await v.load()
  while (second.length < 12) second.push(await v.next())
  assert.deepEqual(sorted(second), sorted(idsOf(12)))
})

test('a photo called back does not come right after itself in the show', async t => {
  const order = createPhotoOrder({ random: () => 0 })
  const ids = idsOf(4)
  for (const id of ids.slice(0, 2)) order.shown(id)
  assert.equal(order.next(ids, new Set(), ids[2]), ids[3])
  order.shown(ids[3])
  assert.equal(order.next(ids, new Set(), ids[2]), ids[2], 'unless it is the only one left, so the round loses none')
})

test('a photo called back keeps its time, and is over when the show goes on', async t => {
  for (const [seconds, stays] of [[8, SHOW_MS], [45, 45_000], [60, 60_000]]) {
    const v = await viewer(t)
    v.h.fx.publish(idsOf(10), { seconds })
    await v.next()
    await v.next()
    assert.equal((await v.press('back')).left, stays)
    for (let left = stays; left > 0; left -= 2000) {
      v.pass(2000)
      assert.equal((await v.pulse())?.ticket, v.ticket)
    }
    const called = v.front
    v.ahead = await v.load()
    assert.equal((await v.h.readNow()).photos[0], called)
    await v.next(0)
    assert.equal(await v.pulse(), undefined)
    assert.equal((await v.h.readNow()).photos.includes(called), false)
    await v.press('back')
    assert.equal(v.front, called, 'it was the one before this one')
  }
})

test('the line gets how long ago the photo was on, and nothing for one from before the service started', async t => {
  const ids = idsOf(6), order = createPhotoOrder()
  order.shown(ids[0])
  order.shown(ids[1])
  const v = await viewer(t, { photos: ids, order })
  await v.next()
  await v.next()
  await v.next(120_000)
  assert.equal((await v.press('back')).back.ago, 0, 'it was on until now')
  const { ago } = (await v.press('back')).back
  assert.ok(ago > 117_000 && ago <= 120_000, 'as exact as the page says it, every two seconds')
  const show = await v.press('back')
  assert.equal(v.front, ids[1])
  assert.equal('ago' in show.back, false)
  await v.press('back')
  assert.equal(v.front, ids[0])
})

test('what was on survives an app and a new page, and an empty list leaves Left alone', async t => {
  const v = await viewer(t)
  assert.equal(await v.press('back'), undefined, 'nothing is on yet')
  const a = await v.next()
  assert.equal(await v.press('back'), undefined, 'nothing was on before it')
  const b = await v.next()
  v.h.replies.YouTube = { state: 'simulated' }
  await v.h.event('YouTube', v.key, v.names.get(v.front))
  v.h.session = 'sess-2'
  v.pass(3_600_000)
  v.key = (await v.h.event('pulse', undefined, 'none')).key
  v.ahead = null
  await v.next()
  assert.ok((await v.press('back')).back.ago >= 3_600_000)
  assert.equal(v.front, b)
  await v.press('back')
  assert.equal(v.front, a)
})

test('one hidden, deleted or unreadable meanwhile is skipped, both ways', async t => {
  const ids = idsOf(9)
  const v = await viewer(t, { photos: ids }), seen = []
  for (let i = 0; i < 6; i++) seen.push(await v.next())
  rmSync(join(v.h.fx.photosDir, seen[3] + '.jpg'))
  await v.press('back')
  assert.equal(v.front, seen[4])
  await v.press('back')
  assert.equal(v.front, seen[2], 'the one without a file is skipped')
  const left = ids.filter(id => id !== seen[1])
  v.h.fx.publish(left.filter(id => id !== seen[3]), { extra: [seen[1]] }) // Its file is still there.
  await v.press('back')
  assert.equal(v.front, seen[0], 'and the hidden one')
  await v.press('forward')
  assert.equal(v.front, seen[2])
  // Hidden between the press and the request for it: never served.
  const show = await v.pulse('back')
  v.h.fx.publish(v.h.fx.photos.filter(id => id !== seen[0]), { extra: [seen[0]] })
  assert.equal((await v.h.get(`/photos/${v.key}/show/${show.ticket}/0`)).status, 404)
})

test('three new lists in ten seconds, five photos back: the photo stays its time and the walk stays in place', async t => {
  const ids = idsOf(20)
  const v = await viewer(t, { photos: ids }), seen = []
  for (let i = 0; i < 8; i++) seen.push(await v.next())
  for (let i = 0; i < 5; i++) await v.press('back')
  assert.equal(v.front, seen[2])
  const keys = new Set([v.key])
  for (let i = 0; i < 3; i++) {
    v.pass(3000)
    v.h.fx.publish([...v.h.fx.photos, syntheticPhotoId(500 + i)])
    // The page asks for the next one meanwhile, and that retires the old key first.
    if (i === 1) assert.equal((await v.h.photo(v.key, 1)).status, 404)
    const show = await v.pulse()
    assert.equal(show.ticket, v.ticket, 'the same photo is still asked for')
    assert.equal('have' in show.back, false, 'the page keeps nothing else for the new list')
    keys.add(v.key)
    assert.deepEqual((await v.h.readNow()).photos, [seen[2]])
  }
  assert.equal(keys.size, 4, 'every list has its own key')
  await v.press('back')
  assert.equal(v.front, seen[1], 'the next Left goes on from there')
  await v.press('forward')
  // It is in no list any more: gone at once.
  v.h.fx.publish(v.h.fx.photos.filter(id => id !== seen[2]), { prune: true })
  assert.equal(await v.pulse(), undefined)
  assert.equal((await v.h.get(`/photos/${v.key}/show/${v.ticket}/0`)).status, 404)
  // Another page never gets it, whatever the old one had.
  await v.next()
  await v.next()
  await v.press('back')
  v.h.session = 'sess-2'
  assert.equal(homeOf(await v.h.event('pulse', v.key)).show, undefined)
})

test('a step waits two seconds for everything it reads, and what comes later changes nothing', async t => {
  for (const [step, ...each] of [['back', 1900, 4900, 1900], ['back', 1000, 900, 1500], ['back', 100, 4900], ['forward', 1900, 4900, 1900],
    ['forward', 500, 1000, 600], ['back', 600, 600, 600]]) {
    const timers = new Set(), at = (run, ms) => { const timer = { run, at: v ? v.h.now + ms : Infinity }; timers.add(timer); return timer }
    let v = null, costs = [], busy = 0
    const read = async run => {
      const cost = costs.shift()
      if (cost) await new Promise(resolve => at(resolve, cost))
      busy++
      try { return await run() } finally { busy-- }
    }
    // The time goes by, but not while the disk is really at work.
    const pass = async ms => {
      for (let gone = 0; gone < ms; gone += 50) {
        v.pass(50)
        for (const timer of timers) if (timer.at <= v.h.now) { timers.delete(timer); timer.run() }
        for (let i = 0; i < 10 || busy; i++) await new Promise(resolve => setImmediate(resolve))
      }
    }
    v = await viewer(t, { schedule: at, cancel: timer => timers.delete(timer), wrapReader: reader => ({ ...reader,
      readManifest: () => read(() => reader.readManifest()), readPhoto: id => read(() => reader.readPhoto(id)) }) })
    for (let i = 0; i < 5; i++) await v.next()
    await v.press('back')
    await v.press('back')
    await v.pulse()
    const { ticket, front } = v, fits = each.every(cost => cost === 600)
    costs = [...each]
    const began = v.h.now
    let show, took = null
    void v.pulse(step).then(answer => { show = answer; took = v.h.now - began })
    for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve))
    while (took === null && v.h.now - began < 9000) await pass(50)
    assert.ok(took <= 2000, `${step} with ${each} took ${took} ms`)
    assert.equal(show.ticket === ticket, !fits, 'too late, and it is the ordinary answer: the photo from before stays')
    if (fits) continue
    await pass(5000) // What was still being read is there by now.
    costs = []
    assert.equal((await v.pulse()).ticket, ticket)
    assert.equal((await v.h.readNow()).front, front)
    await v.press(step)
    assert.notEqual(v.ticket, ticket, 'and the next press goes the way it always did')
  }
})

test('a phone wins over going back, also at the same moment, and a key after it wins again', async t => {
  const v = await viewer(t), seen = []
  for (let i = 0; i < 7; i++) seen.push(await v.next())
  for (let i = 0; i < 5; i++) await v.press('back')
  const ask = request => v.h.fx.publish(idsOf(10), { show: { photo: ID3, request, at: v.h.wall } })
  ask(ASK)
  const show = await v.pulse('back')
  assert.deepEqual(show, { ticket: ASK, left: SHOW_MS })
  assert.equal((await v.h.get(`/photos/${v.key}/show/${ASK}/0`)).status, 200)
  v.front = ID3
  v.names.set(ID3, ASK)
  await v.press('back')
  assert.notEqual(v.front, ID3)
  assert.equal((await v.pulse()).ticket, v.ticket, 'the request from before does not come back')
  v.pass(1000)
  ask(ASK2)
  assert.equal((await v.pulse()).ticket, ASK2)
  // Two answers under way at once.
  const [one, two] = await Promise.all([v.h.event('back', v.key, v.names.get(v.front)), v.h.event('pulse', v.key)])
  assert.equal(one.status, 200)
  assert.equal(two.status, 200)
})

test('a ticket works only with its own key, for its own page, and there is no other way to ask', async t => {
  const v = await viewer(t)
  await v.next()
  await v.next()
  const { ticket } = await v.pulse('back')
  for (const url of ['/back', `/photos/${v.key}/back`, `/photos/${v.key}/back/1`, `/photos/${v.key}/show/back/0`,
    `/photos/${'d'.repeat(32)}/show/${ticket}/0`]) assert.equal((await v.h.get(url)).status, 404, url)
  const old = v.key
  v.h.session = 'sess-2'
  const reply = await v.h.event('back', old, 'none')
  assert.equal(homeOf(reply).show, undefined, 'a page that has shown nothing yet has nothing before it')
  for (const key of [old, reply.key]) assert.equal((await v.h.get(`/photos/${key}/show/${ticket}/0`)).status, 404)
})

// The page alone, five photos back in its own eyes: resting, with a called back photo in front.
async function wentBack(options = {}) {
  const T = 'c3'.repeat(16)
  const state = { key: '1'.repeat(32), show: undefined, home: {}, gone: false, T }
  const b = browserHarness({ onEvent: async event => {
    if (state.gone) return { key: null, count: 0 }
    if (event === 'back') state.show = { ticket: state.T, left: SHOW_MS, back: { older: true, ago: 65_000 } }
    if (event === 'forward') state.show = undefined
    return { key: state.key, count: 3, games: state.games, home: { seconds: 8, message: null, ...state.home, ...(state.show && { show: state.show }) } }
  }, ...options })
  const load = () => { for (const image of b.images) if (image.onload && image.src) image.onload() }
  await b.activate()
  load()
  for (let i = 0; i < 6; i++) { await b.heartbeat(); load() }
  assert.equal(resting(b), true)
  b.press('ArrowLeft')
  await b.until(() => b.images.at(-1).src?.includes('/show/' + T))
  load()
  b.photo = b.images.at(-1)
  assert.deepEqual(b.shown(), [b.photo])
  assert.equal(b.photo.style.transitionDuration, '250ms')
  return { b, state, load, line: () => b.elements.rest.className === 'back' ? b.elements.back.children[1].textContent : null }
}

test('a photo called back says when it was on, keeps the tiles away and only its file is kept of the one before', async () => {
  const { b, load, line } = await wentBack()
  assert.equal(line(), 'A minute ago')
  assert.equal(resting(b), true)
  b.advance(250)
  assert.equal(b.layers.length, 1, 'one picture is on the page, and the one before is out of it')
  b.advance(1500)
  assert.equal(b.layers.length, 2, 'then the next one of the show loads, and there are never more than two')
  load()
  b.press('ArrowRight')
  await b.until(() => line() === null)
  assert.notEqual(b.shown()[0], b.photo)
  assert.equal(resting(b), true)
  // Past the newest one, and the next photo takes its time: the one in front stays until then.
  const slow = await wentBack()
  slow.b.advance(300)
  slow.b.press('ArrowRight')
  await slow.b.until(() => slow.b.events.at(-1) === 'forward')
  await slow.b.settle()
  slow.b.advance(4000)
  assert.deepEqual(slow.b.shown(), [slow.b.photo])
  slow.load()
  assert.notEqual(slow.b.shown()[0], slow.b.photo)
})

test('Left and Right pressed while an answer is still out are both sent, in their order, and no more than two', async () => {
  const { b } = await wentBack()
  b.advance(300)
  const before = b.events.length
  for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowRight', 'ArrowLeft']) b.press(key)
  await b.until(() => b.events.at(-1) === 'forward')
  await b.settle()
  assert.deepEqual(b.events.slice(before), ['back', 'back', 'forward'])
})

test('a new list keeps the photo called back only when the host still asks for it', async () => {
  for (const still of [true, false]) {
    const { b, state, load, line } = await wentBack()
    state.key = '2'.repeat(32)
    if (!still) state.show = undefined
    await b.heartbeat()
    assert.equal(b.shown()[0] === b.photo, still)
    assert.equal(b.photo.src !== undefined, still)
    assert.equal(line(), still ? 'A minute ago' : null)
    assert.equal(resting(b), still, 'and nothing else on the screen moves')
    assert.ok(b.images.every(image => image === b.photo || !image.src || image.src.startsWith('/photos/' + state.key)), 'nothing of the old list is left')
    load()
    for (let i = 0; i < 16; i++) { await b.heartbeat(); load() }
    assert.equal(line(), null, 'and it goes after its time')
  }
})

test('photos that go while one is called back come back with that one, and the clock goes on over midnight', async () => {
  const { b, state, load, line } = await wentBack()
  state.gone = true
  await b.heartbeat()
  assert.deepEqual([b.shown().length, line(), resting(b)], [0, null, false], 'no list, no photo')
  state.gone = false
  state.key = '3'.repeat(32)
  await b.heartbeat()
  assert.equal(b.images.at(-1).src, `/photos/${state.key}/show/${state.T}/0`)
  load()
  assert.equal(line(), 'A minute ago')

  // Its lease runs out: nobody answers for eight seconds.
  const c = await wentBack({ comesBack: false })
  c.b.advance(1) // No answer is let through from here on.
  c.b.sleep(60_000)
  c.b.advance(300)
  assert.deepEqual([c.b.shown().length, c.line()], [0, null])
  assert.equal(c.b.photo.src, undefined)

  // The last seconds of the year.
  const start = Date.UTC(2026, 11, 31, 14) - 25_000
  const y = await wentBack({ start })
  y.state.home = { theme: 'newyear' }
  let greeted = false, counted = false
  for (let i = 0; i < 14; i++) {
    await y.b.heartbeat()
    y.load()
    const text = y.b.elements['rest-clock'].textContent
    counted ||= /^\d$/.test(text)
    greeted ||= text === 'Happy New Year 2027'
    if (i < 13) assert.equal(y.line(), 'A minute ago')
    assert.equal(y.b.shown().length, 1)
  }
  assert.deepEqual([counted, greeted], [true, true])
})

test('the same answer again changes nothing, a photo that does not come leaves the one before, and a hidden page has none', async () => {
  const { b, state } = await wentBack()
  const again = async () => {
    const before = b.events.length
    b.advance(300)
    b.press('ArrowLeft')
    await b.until(() => b.events.length > before)
    await b.settle()
  }
  await again()
  assert.deepEqual(b.shown(), [b.photo], 'at the oldest one the host has no other ticket')
  const images = b.images.length
  state.T = 'd4'.repeat(16)
  await again()
  assert.equal(b.images.length, images + 1)
  b.images.at(-1).onerror()
  assert.deepEqual(b.shown(), [b.photo])
  b.document.hidden = true
  b.emit('visibilitychange')
  assert.equal(b.shown().length, 0)
})

test('a game that opens meanwhile brings its words, and the arrows ask for no photo', async () => {
  const { b, state } = await wentBack({ games: true })
  state.games = 'opening'
  await b.heartbeat(2000, 500)
  assert.equal(resting(b), false)
  assert.equal(b.document.body.className.trim(), 'opening')
  assert.deepEqual(b.shown(), [b.photo])
  const before = b.events.filter(event => event === 'back').length
  b.press('ArrowLeft')
  await b.settle()
  assert.equal(b.events.filter(event => event === 'back').length, before)
})

test('the photo that just left the screen comes back without loading, also in the middle of its fade, and under its own number only', async () => {
  for (const [count, fading] of [[3, false], [3, true], [2, false]]) {
    const K = '1'.repeat(32), T = 'c3'.repeat(16)
    let show, release
    const b = browserHarness({ onEvent: async event => {
      if (event === 'back') {
        await new Promise(resolve => { release = resolve })
        show = { ticket: T, left: SHOW_MS, back: { older: true, ago: 0, have: b.have } }
      }
      return { key: K, count, home: { seconds: 8, message: null, ...(show && { show }) } }
    } })
    const load = () => { for (const image of b.images) if (image.onload && image.src) image.onload() }
    await b.activate()
    load()
    for (let i = 0; i < 5; i++) { await b.heartbeat(); load() }
    // Up to the next change of photo, and no further than its fade if that is what this is about.
    const before = b.shown()[0]
    b.have = before.src.split('/').at(-1)
    while (b.shown().at(-1) === before) b.advance(50)
    b.advance(fading ? 300 : 1300)
    const front = b.shown()[0], images = b.images.length
    b.press('ArrowLeft')
    await b.until(() => release)
    if (!fading) {
      load() // The next one of the show arrives just now.
      b.advance(7000)
    }
    assert.deepEqual(b.shown(), [front], 'no other photo comes in between the key and its answer')
    release()
    await b.until(() => b.elements.rest.className === 'back' || b.images.at(-1).src?.includes(T))
    if (count === 2) {
      assert.ok(b.images.at(-1).src.includes(T), 'its number belongs to the one loaded ahead by now, so it is loaded')
      continue
    }
    assert.deepEqual(b.shown(), [before])
    assert.equal(b.images.length, images, 'and nothing was loaded for it')
  }
})

// --- 11. The page says which photo is on its screen ---

test('the report has the photo in front as one of its photos, and nothing else fits there', () => {
  const setId = 'a'.repeat(64)
  const bytes = serializeNowStatus({ setId, photos: [ID1, ID2], updatedAt: 1, front: ID2 })
  assert.deepEqual(JSON.parse(bytes), { v: 1, setId, photos: [ID1, ID2], updatedAt: 1, front: ID2 })
  for (const front of [ID3, '', null, 5]) assert.throws(() => serializeNowStatus({ setId, photos: [ID1, ID2], updatedAt: 1, front }))
})

test('the report follows what the page says at every step, and stands where it was for any odd word', async t => {
  const h = hostHarness(t, { photos: idsOf(8), order: createPhotoOrder() })
  h.now = 60_000
  const which = reply => idsOf(8).find(id => reply.body.equals(syntheticJpeg(id)))
  const { key } = await h.event('pulse', undefined, 'none')
  assert.equal(await h.readNow(), null)
  const a = which(await h.photo(key, 0))
  assert.equal(await h.readNow(), null, 'sent, and nobody has said yet that it is up')
  const b = which(await h.photo(key, 1))
  assert.equal(await h.readNow(), null)
  await h.event('pulse', key, '0')
  assert.deepEqual([(await h.readNow()).front, (await h.readNow()).photos], [a, [a, b]], 'the other one is only loaded')
  for (const odd of ['', '7', '00', '1/2', 'NONE', 'd'.repeat(32), a, '../1', '9'.repeat(400)]) {
    const reply = await h.event('pulse', key, odd)
    assert.deepEqual([reply.status, reply.key, (await h.readNow()).front], [200, key, a], odd)
  }
  await h.event('pulse', key, '1')
  assert.deepEqual([(await h.readNow()).front, (await h.readNow()).photos], [b, [a, b]], 'it has come in')
  // Two more are loaded, and neither can be drawn. The one in front stays, in the report as on the screen.
  const c = which(await h.photo(key, 2)), d = which(await h.photo(key, 3))
  await h.event('pulse', key, '1')
  assert.deepEqual([(await h.readNow()).front, (await h.readNow()).photos], [b, [b, d]])
  assert.notEqual(c, d)
  await h.event('pulse', key, 'none')
  assert.equal(await h.readNow(), null, 'nothing on the screen, nothing in the report')
  await h.photo(key, 4)
  assert.equal(await h.readNow(), null, 'and one that is only sent changes nothing about that')
  await h.event('pulse', key, '4')
  assert.ok((await h.readNow()).front)
})

// `words` are what the page says before its first photo is up, and `early` whether the next one is loaded by then.
for (const [words, early] of [[1, false], [3, false], [1, true]]) {
  test(`a TV that is slow with its first photo: ${words} times nothing on the screen, the next photo ${early ? 'loaded already' : 'not loaded yet'}`, async t => {
    const h = hostHarness(t, { photos: idsOf(8), order: createPhotoOrder() })
    h.now = 60_000
    const which = reply => idsOf(8).find(id => reply.body.equals(syntheticJpeg(id)))
    const { key } = await h.event('pulse', undefined, 'none')
    const sent = [which(await h.photo(key, 0))]
    if (early) sent.push(which(await h.photo(key, 1)))
    for (let i = 0; i < words; i++) await h.event('pulse', key, 'none')
    assert.equal(await h.readNow(), null)
    // From here on the next photo is always loaded while one is on the screen.
    for (let n = 0; n < 8; n++) {
      if (sent.length < n + 2) sent.push(which(await h.photo(key, (n + 1) % 8)))
      for (let i = 0; i < 2; i++) {
        h.now += 2000
        await h.event('pulse', key, String(n))
        const { front, photos } = await h.readNow()
        assert.deepEqual([front, photos], [sent[n], [sent[n], sent[n + 1]]], `photo ${n}`)
      }
    }
    assert.equal(new Set(sent.slice(0, 8)).size, 8, 'each photo once in the round')
  })
}

test('a first photo that is broken is never in the report', async t => {
  const h = hostHarness(t, { photos: idsOf(8), order: createPhotoOrder() })
  h.now = 60_000
  const which = reply => idsOf(8).find(id => reply.body.equals(syntheticJpeg(id)))
  const { key } = await h.event('pulse', undefined, 'none')
  const broken = which(await h.photo(key, 0))
  assert.equal(await h.readNow(), null)
  const good = which(await h.photo(key, 1))
  assert.equal(await h.readNow(), null)
  await h.event('pulse', key, '1')
  assert.notEqual(good, broken)
  assert.equal((await h.readNow()).front, good)
})

test('a page from before says nothing about its screen, and gets the report as before', async t => {
  const h = hostHarness(t, { photos: idsOf(8), order: createPhotoOrder() })
  const { key } = await h.event('pulse')
  for (const i of [0, 1, 2]) {
    await h.photo(key, i)
    await h.event('pulse', key)
  }
  assert.deepEqual(Object.keys(await h.readNow()), ['v', 'setId', 'photos', 'updatedAt'])
  assert.ok(parseNowStatus(readFileSync(join(h.fx.statusDir, NOW_FILENAME))))
})

test('a photo that is loaded and never comes up keeps its turn, gets one more try, and is not among those Left goes back to', async t => {
  const ids = idsOf(6), v = await viewer(t, { photos: ids }), seen = [], tried = new Set(), broken = ids[2]
  const load = async () => {
    for (let id; ;) {
      id = await v.load()
      if (id !== broken) return id
      tried.add(seen.length)
      await v.pulse()
    }
  }
  for (let i = 0; i < 10; i++) {
    for (let n = 0; n < 4; n++) { v.pass(2000); await v.pulse() }
    v.front = v.ahead ?? await load()
    for (const last of [false, true]) { // As it comes in, and with the next one loaded behind it.
      if (last) v.ahead = await load()
      await v.pulse()
      const report = await v.h.readNow()
      assert.equal(report.front, v.front)
      assert.ok(!report.photos.includes(broken), 'nobody has seen it')
    }
    seen.push(v.front)
  }
  assert.equal(new Set(seen.slice(0, 5)).size, 5, 'the others each once: ' + seen)
  assert.ok(tried.has(4) && tried.has(9), 'and its other try is at the end of each round')
  for (let i = 0; i < 6; i++) {
    await v.press('back')
    assert.notEqual(v.front, broken)
  }
})

test('with a new list the report goes on with the photo called back, and otherwise begins with the next one', async t => {
  const v = await viewer(t), seen = []
  for (let i = 0; i < 4; i++) seen.push(await v.next())
  await v.press('back')
  assert.equal((await v.h.readNow()).front, v.front)
  for (let i = 0; i < 3; i++) {
    v.pass(2000)
    v.h.fx.publish([...v.h.fx.photos, syntheticPhotoId(600 + i)])
    if (i === 1) await v.h.photo(v.key, 1) // Which retires the key before the page hears of it.
    await v.pulse()
    const report = await v.h.readNow()
    assert.deepEqual([report.front, report.photos, report.setId], [v.front, [v.front], v.h.fx.setId])
  }
  v.h.fx.publish(v.h.fx.photos.filter(id => id !== v.front), { prune: true })
  await v.pulse()
  assert.equal(await v.h.readNow(), null)
  v.front = v.ahead = null
  await v.next(0)
  assert.equal((await v.h.readNow()).front, undefined, 'and never the one from before')
  await v.pulse()
  assert.equal((await v.h.readNow()).front, v.front)
})

test('the page names its photo with every message, also the one still fading in', async () => {
  const said = [], K = '1'.repeat(32), T = 'c3'.repeat(16)
  let show
  const b = browserHarness({ onEvent: async (event, key, front) => {
    said.push(front)
    return { key: K, count: 3, home: { seconds: 8, message: null, ...(show && { show }) } }
  } })
  await b.activate()
  b.images[0].onload()
  await b.heartbeat()
  b.images[1].onload()
  for (let i = 0; i < 2; i++) await b.heartbeat()
  show = { ticket: T, left: SHOW_MS }
  await b.heartbeat()
  await b.heartbeat()
  b.images.at(-1).onload()
  assert.equal(b.window.hafaBackdrop.front(), T, 'from the first moment of its fade')
  await b.heartbeat()
  assert.deepEqual(said, ['none', '0', '0', '1', T])
  // Without it, or with a fault in it, everything goes on.
  b.window.hafaBackdrop.front = () => { throw Error('broken') }
  await b.heartbeat()
  assert.equal(said.at(-1), undefined)
  assert.equal(b.shown().length, 1)
})
