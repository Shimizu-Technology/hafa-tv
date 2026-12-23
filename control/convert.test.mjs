import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkJpegOutput,
  createConverter,
  hasOnlyAllowedMetadata,
  inspectJpeg,
  MAX_PHOTO_BYTES
} from './convert.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')

// Minimal real 16x16 baseline JPEG (same synthetic source as photos.test.mjs) with APP1 + APP13.
const JPEG_WITH_EXIF_AND_IPTC = Buffer.from(
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAEKADAAQAAAABAAAAEAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAEAAQAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMABAQEBAQEBgQEBgkGBgYJDAkJCQkMDwwMDAwMDxIPDw8PDw8SEhISEhISEhUVFRUVFRkZGRkZHBwcHBwcHBwcHP/bAEMBBAUFBwcHDAcHDB0UEBQdHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHf/dAAQAAf/aAAwDAQACEQMRAD8A7G38V9Pnret/FfT5/wBa+S7fxX0+et238V9PnqeBeGPg906MTwd/dP/Z',
  'base64'
)

function stripSegmentsForFixture(buf) {
  const out = [buf.subarray(0, 2)]
  let i = 2
  while (i + 2 <= buf.length) {
    const marker = buf[i + 1]
    if (marker === 0xd9) { out.push(buf.subarray(i, i + 2)); break }
    const len = buf.readUInt16BE(i + 2)
    if (marker === 0xda) { out.push(buf.subarray(i)); break }
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) {
      out.push(buf.subarray(i, i + 2 + len))
    }
    i += 2 + len
  }
  return Buffer.concat(out)
}

const CLEAN_JPEG = stripSegmentsForFixture(JPEG_WITH_EXIF_AND_IPTC)

function insertSegment(jpeg, markerByte, payload) {
  const header = Buffer.alloc(4)
  header[0] = 0xff
  header[1] = markerByte
  header.writeUInt16BE(payload.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), header, payload, jpeg.subarray(2)])
}

function withDimensions(jpeg, width, height) {
  const copy = Buffer.from(jpeg)
  const sof = copy.indexOf(Buffer.from([0xff, 0xc0]))
  assert.ok(sof > 0)
  copy.writeUInt16BE(height, sof + 5)
  copy.writeUInt16BE(width, sof + 7)
  return copy
}

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa-convert-node-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/**
 * Writes an executable fake converter script using `process.execPath` directly
 * in the shebang so it runs even when spawned with an empty environment (`env: {}`).
 */
function makeFakeTool(dir, body) {
  const toolPath = join(dir, 'fake-converter.mjs')
  const script = `#!${process.execPath}\n${body}\n`
  writeFileSync(toolPath, script, { mode: 0o700 })
  chmodSync(toolPath, 0o700)
  return toolPath
}

test('inspectJpeg and hasOnlyAllowedMetadata allow only JFIF APP0, ICC APP2, and Adobe APP14', () => {
  const clean = inspectJpeg(CLEAN_JPEG)
  assert.equal(clean.ok, true)
  assert.equal(clean.clean, true)
  assert.equal(clean.width, 16)
  assert.equal(clean.height, 16)
  assert.deepEqual(clean.disallowed, [])
  assert.equal(hasOnlyAllowedMetadata(CLEAN_JPEG), true)

  // ICC profile in APP2 is allowed
  const iccPayload = Buffer.concat([Buffer.from('ICC_PROFILE\0', 'ascii'), Buffer.from([1, 1, 0xaa, 0xbb])])
  const withIcc = insertSegment(CLEAN_JPEG, 0xe2, iccPayload)
  assert.equal(inspectJpeg(withIcc).ok, true)
  assert.equal(hasOnlyAllowedMetadata(withIcc), true)

  // Adobe APP14 is allowed
  const adobePayload = Buffer.concat([Buffer.from('Adobe', 'ascii'), Buffer.alloc(7)])
  const withAdobe = insertSegment(CLEAN_JPEG, 0xee, adobePayload)
  assert.equal(inspectJpeg(withAdobe).ok, true)

  // APP1 (EXIF) and APP13 (IPTC) are rejected
  const dirty = inspectJpeg(JPEG_WITH_EXIF_AND_IPTC)
  assert.equal(dirty.ok, false)
  assert.equal(dirty.clean, false)
  assert.equal(dirty.reason, 'metadata')
  assert.deepEqual(dirty.disallowed, ['APP1', 'APP13'])
  assert.equal(hasOnlyAllowedMetadata(JPEG_WITH_EXIF_AND_IPTC), false)

  // XMP in APP1 is rejected
  const withXmp = insertSegment(CLEAN_JPEG, 0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<xmp/>', 'ascii'))
  assert.equal(inspectJpeg(withXmp).reason, 'metadata')
  assert.deepEqual(inspectJpeg(withXmp).disallowed, ['APP1'])

  // Comment (COM 0xFFFE) is rejected
  const withComment = insertSegment(CLEAN_JPEG, 0xfe, Buffer.from('secret comment', 'ascii'))
  assert.equal(inspectJpeg(withComment).reason, 'metadata')
  assert.deepEqual(inspectJpeg(withComment).disallowed, ['COM'])

  // Non-ICC APP2 (e.g. MPF Multi-Picture Format) is rejected
  const withMpf = insertSegment(CLEAN_JPEG, 0xe2, Buffer.from('MPF\0extra-hidden-data', 'ascii'))
  assert.equal(inspectJpeg(withMpf).reason, 'metadata')
  assert.deepEqual(inspectJpeg(withMpf).disallowed, ['APP2'])

  // APP0 JFXX (embedded thumbnail) or JFIF with non-zero thumbnail dims is rejected
  const withJfxx = insertSegment(CLEAN_JPEG, 0xe0, Buffer.from('JFXX\0\x10extra', 'latin1'))
  assert.equal(inspectJpeg(withJfxx).reason, 'metadata')
  assert.deepEqual(inspectJpeg(withJfxx).disallowed, ['APP0'])

  const jfifWithThumb = Buffer.from(CLEAN_JPEG)
  const app0 = jfifWithThumb.indexOf(Buffer.from([0xff, 0xe0]))
  jfifWithThumb[app0 + 16] = 1 // Xthumbnail = 1
  assert.equal(inspectJpeg(jfifWithThumb).reason, 'metadata')

  // Disallowed segment hidden between two scans in a progressive JPEG is caught
  const sos = CLEAN_JPEG.indexOf(Buffer.from([0xff, 0xda]))
  const hiddenCom = Buffer.from([0xff, 0xfe, 0x00, 0x06, 0x68, 0x69, 0x21, 0x21])
  const progressiveWithHidden = Buffer.concat([CLEAN_JPEG.subarray(0, -2), hiddenCom, CLEAN_JPEG.subarray(sos)])
  assert.equal(inspectJpeg(progressiveWithHidden).reason, 'metadata')
  assert.deepEqual(inspectJpeg(progressiveWithHidden).disallowed, ['COM'])

  // Invalid / truncated JPEG
  assert.equal(inspectJpeg(CLEAN_JPEG.subarray(0, -2)).reason, 'invalid_jpeg')
  assert.equal(inspectJpeg(Buffer.from('not a jpeg')).reason, 'invalid_jpeg')

  // Dimensions & size checks
  assert.equal(checkJpegOutput(withDimensions(CLEAN_JPEG, 1920, 1080), { maxDimension: 1920 }).ok, true)
  assert.equal(checkJpegOutput(withDimensions(CLEAN_JPEG, 1921, 1080), { maxDimension: 1920 }).reason, 'invalid_output')
  assert.equal(checkJpegOutput(withDimensions(CLEAN_JPEG, 481, 300), { maxDimension: 480 }).reason, 'invalid_output')
  assert.equal(checkJpegOutput(CLEAN_JPEG, { maxBytes: 100 }).reason, 'too_large')
})

test('converter isolates environment, generates its own argument paths, and cleans up temp folders', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const recordPath = join(dir, 'observed.json')
  const tool = makeFakeTool(dir, `
    import { readFileSync, writeFileSync } from 'node:fs'
    const [inp, photo, thumb] = process.argv.slice(2)
    writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
      envKeys: Object.keys(process.env),
      args: [inp, photo, thumb],
      inputBytes: readFileSync(inp, 'utf8')
    }))
    const clean = Buffer.from(${JSON.stringify(CLEAN_JPEG.toString('base64'))}, 'base64')
    writeFileSync(photo, clean, { mode: 0o600 })
    writeFileSync(thumb, clean, { mode: 0o600 })
  `)

  const inputFile = join(dir, 'user-supplied-name-with spaces.heic')
  writeFileSync(inputFile, 'synthetic-payload')

  process.env.HAFA_TEST_SENTINEL = 'must-not-leak'
  t.after(() => { delete process.env.HAFA_TEST_SENTINEL })

  const converter = createConverter({ toolPath: tool, workDir })
  const res = await converter.convert(inputFile)
  assert.equal(res.ok, true)
  assert.equal(res.width, 16)
  assert.equal(res.height, 16)
  assert.equal(res.thumbWidth, 16)
  assert.equal(res.thumbHeight, 16)
  assert.ok(res.photo.equals(CLEAN_JPEG))
  assert.ok(res.thumbnail.equals(CLEAN_JPEG))

  const observed = JSON.parse(readFileSync(recordPath, 'utf8'))
  // macOS CoreFoundation injects __CF_USER_TEXT_ENCODING inside the child process itself;
  // nothing from the parent environment (PATH, HOME, USER, secrets) may be passed.
  const leaked = observed.envKeys.filter(k => k !== '__CF_USER_TEXT_ENCODING')
  assert.deepEqual(leaked, [], 'child must run with an empty environment')
  assert.equal(observed.inputBytes, 'synthetic-payload')
  for (const arg of observed.args) {
    assert.ok(arg.startsWith(workDir), `arg must be inside workDir: ${arg}`)
    assert.equal(arg.includes('user-supplied-name'), false, 'child must never see caller filename')
  }
  assert.deepEqual(readdirSync(workDir), [], 'per-job temp directory must be removed')
})

test('converter enforces timeout with hard SIGKILL and continues to next item', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const pidFile = join(dir, 'hung.pid')
  const tool = makeFakeTool(dir, `
    import { readFileSync, writeFileSync } from 'node:fs'
    const [inp, photo, thumb] = process.argv.slice(2)
    const mode = readFileSync(inp, 'utf8').trim()
    if (mode === 'hang') {
      // Ignore SIGTERM to prove the converter uses a hard SIGKILL.
      process.on('SIGTERM', () => {})
      writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
      setInterval(() => {}, 1000)
    } else {
      const clean = Buffer.from(${JSON.stringify(CLEAN_JPEG.toString('base64'))}, 'base64')
      writeFileSync(photo, clean, { mode: 0o600 })
      writeFileSync(thumb, clean, { mode: 0o600 })
    }
  `)

  const hangFile = join(dir, 'hang.bin')
  const okFile = join(dir, 'ok.bin')
  writeFileSync(hangFile, 'hang')
  writeFileSync(okFile, 'ok')

  const converter = createConverter({ toolPath: tool, workDir, timeoutMs: 1200 })
  const [r1, r2] = await Promise.all([converter.convert(hangFile), converter.convert(okFile)])

  assert.equal(r1.ok, false)
  assert.equal(r1.reason, 'timeout')
  assert.equal(r2.ok, true, 'a timed-out file must never block the next file')

  const killedPid = Number(readFileSync(pidFile, 'utf8'))
  assert.throws(() => process.kill(killedPid, 0), { code: 'ESRCH' }, 'timed-out child must be dead')
  assert.deepEqual(readdirSync(workDir), [])
})

test('converter reports converter_failed when tool binary is missing', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const inputFile = join(dir, 'in.bin')
  writeFileSync(inputFile, 'hello')

  const converter = createConverter({ toolPath: join(dir, 'does-not-exist'), workDir })
  const res = await converter.convert(inputFile)
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'converter_failed')
  assert.deepEqual(readdirSync(workDir), [])
})

test('converter handles crashes, exit codes, garbage, EXIF leaks, huge outputs, bad dimensions, and unsafe modes', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const tool = makeFakeTool(dir, `
    import { readFileSync, symlinkSync, writeFileSync } from 'node:fs'
    const [inp, photo, thumb] = process.argv.slice(2)
    const mode = readFileSync(inp, 'utf8').trim()
    const clean = Buffer.from(${JSON.stringify(CLEAN_JPEG.toString('base64'))}, 'base64')
    const dirty = Buffer.from(${JSON.stringify(JPEG_WITH_EXIF_AND_IPTC.toString('base64'))}, 'base64')
    if (mode === 'exit2') process.exit(2)
    if (mode === 'exit3') process.exit(3)
    if (mode === 'exit4') process.exit(4)
    if (mode === 'exit5') process.exit(5)
    if (mode === 'exit99') process.exit(99)
    if (mode === 'crash') process.kill(process.pid, 'SIGSEGV')
    if (mode === 'garbage') {
      writeFileSync(photo, Buffer.from('not a jpeg at all'), { mode: 0o600 })
      writeFileSync(thumb, clean, { mode: 0o600 })
    } else if (mode === 'exif') {
      writeFileSync(photo, dirty, { mode: 0o600 })
      writeFileSync(thumb, clean, { mode: 0o600 })
    } else if (mode === 'exif-thumb') {
      writeFileSync(photo, clean, { mode: 0o600 })
      writeFileSync(thumb, dirty, { mode: 0o600 })
    } else if (mode === 'huge') {
      writeFileSync(photo, Buffer.alloc(${MAX_PHOTO_BYTES + 1024}, 0xff), { mode: 0o600 })
      writeFileSync(thumb, clean, { mode: 0o600 })
    } else if (mode === 'big-thumb') {
      const bigThumb = Buffer.from(clean)
      const sof = bigThumb.indexOf(Buffer.from([0xff, 0xc0]))
      bigThumb.writeUInt16BE(500, sof + 7)
      writeFileSync(photo, clean, { mode: 0o600 })
      writeFileSync(thumb, bigThumb, { mode: 0o600 })
    } else if (mode === 'world-readable') {
      writeFileSync(photo, clean, { mode: 0o644 })
      writeFileSync(thumb, clean, { mode: 0o600 })
    } else if (mode === 'symlink-out') {
      symlinkSync('/etc/hosts', photo)
      writeFileSync(thumb, clean, { mode: 0o600 })
    } else if (mode === 'ok') {
      writeFileSync(photo, clean, { mode: 0o600 })
      writeFileSync(thumb, clean, { mode: 0o600 })
    }
  `)

  const converter = createConverter({ toolPath: tool, workDir, maxInputBytes: 1024 })
  const cases = [
    ['exit2', 'unsupported'],
    ['exit3', 'too_large'],
    ['exit4', 'damaged'],
    ['exit5', 'cannot_write'],
    ['exit99', 'converter_failed'],
    ['crash', 'converter_failed'],
    ['garbage', 'invalid_output'],
    ['exif', 'metadata_present'],
    ['exif-thumb', 'metadata_present'],
    ['huge', 'too_large'],
    ['big-thumb', 'invalid_output'],
    ['world-readable', 'invalid_output'],
    ['symlink-out', 'invalid_output']
  ]

  for (const [mode, expectedReason] of cases) {
    const f = join(dir, `${mode}.bin`)
    writeFileSync(f, mode)
    const res = await converter.convert(f)
    assert.equal(res.ok, false, `expected failure for ${mode}`)
    assert.equal(res.reason, expectedReason, `reason mismatch for ${mode}`)
  }

  // Oversized input is rejected before spawning
  const oversizedInput = join(dir, 'oversized.bin')
  writeFileSync(oversizedInput, Buffer.alloc(2048, 0x41))
  assert.equal((await converter.convert(oversizedInput)).reason, 'too_large')

  // Symlink input is rejected before spawning
  const realFile = join(dir, 'real.bin')
  writeFileSync(realFile, 'ok')
  const symInput = join(dir, 'link.bin')
  symlinkSync(realFile, symInput)
  assert.equal((await converter.convert(symInput)).reason, 'damaged')

  // After all failures, a good file still succeeds!
  const good = await converter.convert(realFile)
  assert.equal(good.ok, true)
  assert.deepEqual(readdirSync(workDir), [])
})

test('converter runs strictly one at a time in FIFO order with a bounded queue', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const logFile = join(dir, 'order.log')
  const tool = makeFakeTool(dir, `
    import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
    const [inp, photo, thumb] = process.argv.slice(2)
    const id = readFileSync(inp, 'utf8').trim()
    appendFileSync(${JSON.stringify(logFile)}, 'start:' + id + '\\n')
    await new Promise(r => setTimeout(r, 60))
    appendFileSync(${JSON.stringify(logFile)}, 'end:' + id + '\\n')
    if (id === '2') process.exit(4)
    const clean = Buffer.from(${JSON.stringify(CLEAN_JPEG.toString('base64'))}, 'base64')
    writeFileSync(photo, clean, { mode: 0o600 })
    writeFileSync(thumb, clean, { mode: 0o600 })
  `)

  const files = ['1', '2', '3', '4'].map(id => {
    const p = join(dir, `item-${id}.bin`)
    writeFileSync(p, id)
    return p
  })

  // maxQueue: 2 allows 1 running + 2 queued = 3 accepted; 4th is rejected immediately with queue_full.
  const converter = createConverter({ toolPath: tool, workDir, maxQueue: 2 })
  const promises = files.map(f => converter.convert(f))
  assert.equal(converter.stats().running, true)
  assert.equal(converter.stats().queued, 2)

  const [r1, r2, r3, r4] = await Promise.all(promises)
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, false)
  assert.equal(r2.reason, 'damaged')
  assert.equal(r3.ok, true)
  assert.equal(r4.ok, false)
  assert.equal(r4.reason, 'queue_full')

  const events = readFileSync(logFile, 'utf8').trim().split('\n')
  assert.deepEqual(events, [
    'start:1', 'end:1',
    'start:2', 'end:2',
    'start:3', 'end:3'
  ], 'conversions must run strictly sequentially in FIFO order')
})

function findMacTool() {
  if (process.env.HAFATV_PHOTO_CONVERT && existsSync(process.env.HAFATV_PHOTO_CONVERT)) {
    return process.env.HAFATV_PHOTO_CONVERT
  }
  const candidates = [
    join(REPO_ROOT, 'MacPairing/.build/release/hafa-photo-convert'),
    join(REPO_ROOT, 'MacPairing/.build/debug/hafa-photo-convert')
  ]
  return candidates.find(p => existsSync(p)) ?? null
}

test('end-to-end with real Swift hafa-photo-convert on macOS', { skip: process.platform !== 'darwin' }, async t => {
  const toolPath = findMacTool()
  assert.ok(toolPath, 'Expected compiled hafa-photo-convert binary on macOS (run swift build/test first)')

  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const converter = createConverter({ toolPath, workDir })

  // 1. Dirty JPEG with EXIF & IPTC comes out clean and verified.
  const dirtyJpg = join(dir, 'dirty-source.jpg')
  writeFileSync(dirtyJpg, JPEG_WITH_EXIF_AND_IPTC)
  assert.equal(hasOnlyAllowedMetadata(JPEG_WITH_EXIF_AND_IPTC), false)

  const jpgRes = await converter.convert(dirtyJpg)
  assert.equal(jpgRes.ok, true)
  assert.equal(jpgRes.width, 16)
  assert.equal(jpgRes.height, 16)
  assert.equal(hasOnlyAllowedMetadata(jpgRes.photo), true)
  assert.equal(hasOnlyAllowedMetadata(jpgRes.thumbnail), true)

  // 2. Committed synthetic WebP fixture (with EXIF, GPS, XMP) converts cleanly with zero metadata.
  const webpFixture = join(REPO_ROOT, 'MacPairing/Tests/HafaPhotoConvertTests/Fixtures/synthetic.webp')
  const webpRes = await converter.convert(webpFixture)
  assert.equal(webpRes.ok, true)
  assert.equal(webpRes.width, 32)
  assert.equal(webpRes.height, 24)
  assert.equal(webpRes.photo.includes(Buffer.from('SyntheticCamCorp')), false)
  assert.equal(webpRes.photo.includes(Buffer.from('SYNTHETIC-XMP-SECRET')), false)
  assert.equal(webpRes.photo.includes(Buffer.from('SYNTHETIC-GPS-AREA')), false)
  assert.equal(hasOnlyAllowedMetadata(webpRes.photo), true)
  assert.equal(hasOnlyAllowedMetadata(webpRes.thumbnail), true)

  // 3. Unsupported text file named .jpg fails cleanly, and a subsequent good file still succeeds.
  const textAsJpg = join(dir, 'fake.jpg')
  writeFileSync(textAsJpg, 'this is plain text, not an image')
  const badRes = await converter.convert(textAsJpg)
  assert.equal(badRes.ok, false)
  assert.equal(badRes.reason, 'unsupported')

  const afterBad = await converter.convert(dirtyJpg)
  assert.equal(afterBad.ok, true)
  assert.deepEqual(readdirSync(workDir), [])
})
