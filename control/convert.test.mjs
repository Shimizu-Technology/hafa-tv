import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  checkJpegOutput,
  createConverter,
  inspectConverterJpeg,
  isCleanConverterJpeg,
  MAX_PHOTO_BYTES
} from './convert.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const CONVERT_MODULE_URL = pathToFileURL(join(HERE, 'convert.mjs')).href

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
function makeFakeTool(dir, body, name = 'fake-converter.mjs') {
  const toolPath = join(dir, name)
  const script = `#!${process.execPath}\n${body}\n`
  writeFileSync(toolPath, script, { mode: 0o700 })
  chmodSync(toolPath, 0o700)
  return toolPath
}

function waitForFile(filePath, timeoutMs = 10_000) {
  const tryRead = () => {
    if (!existsSync(filePath)) return null
    try {
      const content = readFileSync(filePath, 'utf8').trim()
      return content || null
    } catch {
      return null
    }
  }
  const immediate = tryRead()
  if (immediate) return Promise.resolve(immediate)

  return new Promise((resolveFile, reject) => {
    const started = Date.now()
    let settled = false
    let watcher
    let poll

    const finish = (err, value) => {
      if (settled) return
      settled = true
      if (watcher) {
        try { watcher.close() } catch {}
      }
      if (poll) clearInterval(poll)
      if (err) reject(err)
      else resolveFile(value)
    }

    const check = () => {
      const content = tryRead()
      if (content) {
        finish(null, content)
      } else if (Date.now() - started >= timeoutMs) {
        finish(new Error(`Timed out waiting for ${filePath}`))
      }
    }

    try {
      watcher = watch(dirname(filePath), () => check())
      watcher.on('error', () => {})
    } catch {
      // Fallback to interval check below if directory watching is unavailable.
    }
    poll = setInterval(check, 25)
    check()
  })
}

function waitForExit(child, timeoutMs = 5000) {
  return new Promise((resolveExit, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for child exit')), timeoutMs)
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      resolveExit({ code, signal })
    })
  })
}

test('inspectConverterJpeg and isCleanConverterJpeg allow only exact converter segments and reject hidden text', () => {
  const clean = inspectConverterJpeg(CLEAN_JPEG)
  assert.equal(clean.ok, true)
  assert.equal(clean.clean, true)
  assert.equal(clean.width, 16)
  assert.equal(clean.height, 16)
  assert.deepEqual(clean.disallowed, [])
  assert.equal(isCleanConverterJpeg(CLEAN_JPEG), true)

  // ICC profile (APP2) and Adobe (APP14) are refused on converter output.
  const iccPayload = Buffer.concat([Buffer.from('ICC_PROFILE\0', 'ascii'), Buffer.from([1, 1, 0xaa, 0xbb, 0xcc, 0xdd])])
  const withIcc = insertSegment(CLEAN_JPEG, 0xe2, iccPayload)
  assert.equal(inspectConverterJpeg(withIcc).reason, 'disallowed_segment')
  assert.deepEqual(inspectConverterJpeg(withIcc).disallowed, ['APP2'])
  assert.equal(isCleanConverterJpeg(withIcc), false)

  const adobePayload = Buffer.concat([Buffer.from('Adobe', 'ascii'), Buffer.alloc(7)])
  const withAdobe = insertSegment(CLEAN_JPEG, 0xee, adobePayload)
  assert.equal(inspectConverterJpeg(withAdobe).reason, 'disallowed_segment')
  assert.deepEqual(inspectConverterJpeg(withAdobe).disallowed, ['APP14'])

  // DHP, EXP, DNL, DAC, COM, APP1 (EXIF/XMP), APP13 (IPTC), other APP segments are all refused.
  const disallowedSegments = [
    [0xde, Buffer.from([8, 0, 16, 0, 16, 1, 1, 0x11, 0]), 'DHP'],
    [0xdf, Buffer.from([0x10]), 'EXP'],
    [0xdc, Buffer.from([0, 16]), 'DNL'],
    [0xcc, Buffer.from([0, 1]), 'DAC'],
    [0xfe, Buffer.from('secret comment', 'ascii'), 'COM'],
    [0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<xmp/>', 'ascii'), 'APP1'],
    [0xe3, Buffer.from('custom app3', 'ascii'), 'APP3'],
    [0xed, Buffer.from('Photoshop 3.0\0', 'ascii'), 'APP13']
  ]
  for (const [marker, payload, expectedLabel] of disallowedSegments) {
    const withSeg = insertSegment(CLEAN_JPEG, marker, payload)
    const res = inspectConverterJpeg(withSeg)
    assert.equal(res.ok, false, `expected ${expectedLabel} to be rejected`)
    assert.equal(res.reason, 'disallowed_segment')
    assert.deepEqual(res.disallowed, [expectedLabel])
  }

  // Original fixture with APP1 + APP13
  const dirty = inspectConverterJpeg(JPEG_WITH_EXIF_AND_IPTC)
  assert.equal(dirty.ok, false)
  assert.equal(dirty.reason, 'disallowed_segment')
  assert.deepEqual(dirty.disallowed, ['APP1', 'APP13'])

  // APP0 JFXX, JFIF with non-zero thumbnail, or JFIF with extra trailing bytes are refused.
  const withJfxx = insertSegment(CLEAN_JPEG, 0xe0, Buffer.from('JFXX\0\x10extra', 'latin1'))
  assert.equal(inspectConverterJpeg(withJfxx).reason, 'disallowed_segment')

  const jfifWithThumb = Buffer.from(CLEAN_JPEG)
  const app0 = jfifWithThumb.indexOf(Buffer.from([0xff, 0xe0]))
  jfifWithThumb[app0 + 16] = 1
  assert.equal(inspectConverterJpeg(jfifWithThumb).reason, 'disallowed_segment')

  const paddedJfif = Buffer.concat([
    CLEAN_JPEG.subarray(0, 2),
    Buffer.from([0xff, 0xe0, 0x00, 0x16]),
    Buffer.from('JFIF\0\x01\x01\x00\x00\x48\x00\x48\x00\x00HIDDEN', 'latin1'),
    CLEAN_JPEG.subarray(20)
  ])
  assert.equal(inspectConverterJpeg(paddedJfif).ok, false)

  // Second valid 16-byte JFIF APP0 segment is refused (at most one JFIF APP0 before scans).
  const validJfifPayload = Buffer.from('JFIF\0\x01\x01\x00\x00\x48\x00\x48\x00\x00', 'latin1')
  const withSecondJfif = insertSegment(CLEAN_JPEG, 0xe0, validJfifPayload)
  const secondJfifRes = inspectConverterJpeg(withSecondJfif)
  assert.equal(secondJfifRes.ok, false)
  assert.equal(secondJfifRes.reason, 'disallowed_segment')
  assert.deepEqual(secondJfifRes.disallowed, ['APP0'])
  assert.equal(isCleanConverterJpeg(withSecondJfif), false)

  // Baseline-only rule: non-SOF0 frames (e.g. progressive SOF2, extended sequential SOF1) are refused.
  const sof0Pos = CLEAN_JPEG.indexOf(Buffer.from([0xff, 0xc0]))
  assert.ok(sof0Pos > 0)
  for (const nonBaselineMarker of [0xc1, 0xc2]) {
    const nonBaseline = Buffer.from(CLEAN_JPEG)
    nonBaseline[sof0Pos + 1] = nonBaselineMarker
    assert.equal(inspectConverterJpeg(nonBaseline).ok, false, `expected SOF 0x${nonBaselineMarker.toString(16)} to be refused`)
    assert.equal(isCleanConverterJpeg(nonBaseline), false)
    assert.equal(checkJpegOutput(nonBaseline).ok, false)
  }

  // Hidden text stuffed into allowed structural segments (DQT, DHT, DRI) is refused!
  const paddedDqt = insertSegment(CLEAN_JPEG, 0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 16), Buffer.from('HIDDEN-IN-DQT')]))
  assert.equal(inspectConverterJpeg(paddedDqt).ok, false)
  assert.equal(inspectConverterJpeg(paddedDqt).reason, 'invalid_jpeg')

  const paddedDht = insertSegment(CLEAN_JPEG, 0xc4, Buffer.concat([Buffer.from([0]), Buffer.alloc(16, 0), Buffer.from('HIDDEN-IN-DHT')]))
  assert.equal(inspectConverterJpeg(paddedDht).ok, false)
  assert.equal(inspectConverterJpeg(paddedDht).reason, 'invalid_jpeg')

  const paddedDri = insertSegment(CLEAN_JPEG, 0xdd, Buffer.from([0x00, 0x01, 0x48, 0x49]))
  assert.equal(inspectConverterJpeg(paddedDri).ok, false)
  assert.equal(inspectConverterJpeg(paddedDri).reason, 'invalid_jpeg')

  // Anything after EOI — including a single trailing zero byte — is refused.
  assert.equal(inspectConverterJpeg(Buffer.concat([CLEAN_JPEG, Buffer.from('TRAILER')])).ok, false)
  assert.equal(inspectConverterJpeg(Buffer.concat([CLEAN_JPEG, Buffer.from([0x00])])).ok, false)

  // Disallowed segment hidden between two scans is caught, as is a JFIF APP0 after the first scan.
  const sos = CLEAN_JPEG.indexOf(Buffer.from([0xff, 0xda]))
  const hiddenCom = Buffer.from([0xff, 0xfe, 0x00, 0x06, 0x68, 0x69, 0x21, 0x21])
  const progressiveWithHidden = Buffer.concat([CLEAN_JPEG.subarray(0, -2), hiddenCom, CLEAN_JPEG.subarray(sos)])
  assert.equal(inspectConverterJpeg(progressiveWithHidden).reason, 'disallowed_segment')
  assert.deepEqual(inspectConverterJpeg(progressiveWithHidden).disallowed, ['COM'])

  const jfifAfterScan = Buffer.concat([
    CLEAN_JPEG.subarray(0, -2),
    Buffer.from([0xff, 0xe0, 0x00, 0x10]),
    validJfifPayload,
    CLEAN_JPEG.subarray(sos)
  ])
  const jfifAfterScanRes = inspectConverterJpeg(jfifAfterScan)
  assert.equal(jfifAfterScanRes.ok, false)
  assert.equal(jfifAfterScanRes.reason, 'disallowed_segment')
  assert.deepEqual(jfifAfterScanRes.disallowed, ['APP0'])

  // Invalid / truncated JPEG
  assert.equal(inspectConverterJpeg(CLEAN_JPEG.subarray(0, -2)).reason, 'invalid_jpeg')
  assert.equal(inspectConverterJpeg(Buffer.from('not a jpeg')).reason, 'invalid_jpeg')

  // Dimensions & size checks (result_too_big is distinct)
  assert.equal(checkJpegOutput(withDimensions(CLEAN_JPEG, 1920, 1080), { maxDimension: 1920 }).ok, true)
  assert.equal(checkJpegOutput(withDimensions(CLEAN_JPEG, 1921, 1080), { maxDimension: 1920 }).reason, 'invalid_output')
  assert.equal(checkJpegOutput(withDimensions(CLEAN_JPEG, 481, 300), { maxDimension: 480 }).reason, 'invalid_output')
  assert.equal(checkJpegOutput(CLEAN_JPEG, { maxBytes: 100 }).reason, 'result_too_big')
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
  const leaked = observed.envKeys.filter(k => k !== '__CF_USER_TEXT_ENCODING')
  assert.deepEqual(leaked, [], 'child must run with an empty environment')
  assert.equal(observed.inputBytes, 'synthetic-payload')
  for (const arg of observed.args) {
    assert.ok(arg.startsWith(workDir), `arg must be inside workDir: ${arg}`)
    assert.equal(arg.includes('user-supplied-name'), false, 'child must never see caller filename')
  }
  assert.deepEqual(readdirSync(workDir), [], 'per-job temp directory must be removed')
})

test('the camera’s date comes back in a file of its own, and anything odd about it only costs the date', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const tool = makeFakeTool(dir, `
    import { readFileSync, symlinkSync, writeFileSync } from 'node:fs'
    const [input, photo, thumb] = process.argv.slice(2)
    const clean = Buffer.from(${JSON.stringify(CLEAN_JPEG.toString('base64'))}, 'base64')
    for (const path of [photo, thumb]) writeFileSync(path, clean, { mode: 0o600 })
    const note = readFileSync(input, 'utf8')
    if (note === 'link') symlinkSync(input, photo + '.taken')
    else if (note !== 'none') writeFileSync(photo + '.taken', note, { mode: note === 'open to all' ? 0o644 : 0o600 })
  `)
  const converter = createConverter({ toolPath: tool, workDir })
  t.after(() => converter.close())
  const input = join(dir, 'in.jpg')
  for (const [note, taken] of [['2019-06-14T15:42', '2019-06-14T15:42'], ['none', undefined], ['2019-06-14T15:42:10', undefined],
    ['2019-06-14', undefined], ['link', undefined], ['open to all', undefined], ['x'.repeat(5000), undefined]]) {
    writeFileSync(input, note)
    const result = await converter.convert(input)
    assert.deepEqual([result.ok, result.taken], [true, taken], note.slice(0, 30))
  }
  assert.deepEqual(readdirSync(workDir), [])
})

test('pictures for the games come back smallest first, and one bad file refuses them all', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const recordPath = join(dir, 'observed.json')
  const tool = makeFakeTool(dir, `
    import { readFileSync, symlinkSync, writeFileSync } from 'node:fs'
    const args = process.argv.slice(2)
    writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify(args))
    const [games, input, ...outputs] = args
    const mode = readFileSync(input, 'utf8')
    for (const [index, path] of outputs.entries()) {
      if (index === 3 && mode === 'missing') continue
      if (index === 3 && mode === 'link') symlinkSync(input, path)
      else writeFileSync(path, 'picture ' + index, { mode: 0o600 })
    }
  `)
  const converter = createConverter({ toolPath: tool, workDir })
  t.after(() => converter.close())
  const input = join(dir, 'a name to keep.jpg')
  writeFileSync(input, 'good')
  const result = await converter.convertForGames(input)
  assert.equal(result.ok, true)
  assert.deepEqual(result.pictures.map(String), [0, 1, 2, 3, 4].map(index => 'picture ' + index))
  const [flag, ...paths] = JSON.parse(readFileSync(recordPath, 'utf8'))
  assert.equal(flag, '--games')
  assert.equal(new Set(paths).size, 6)
  assert.ok(paths.every(path => path.startsWith(workDir) && !path.includes('a name to keep')))

  for (const mode of ['missing', 'link']) {
    writeFileSync(input, mode)
    assert.equal((await converter.convertForGames(input)).ok, false)
  }
  assert.equal((await converter.convertForGames(input, { signal: AbortSignal.abort() })).reason, 'closed')
  assert.deepEqual(readdirSync(workDir), [])
})

test('converter enforces timeout with hard SIGKILL and continues to next item', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const pidFile = join(dir, 'hung.pid')
  const pidTmp = join(dir, 'hung.pid.tmp')
  const tool = makeFakeTool(dir, `
    import { readFileSync, renameSync, writeFileSync } from 'node:fs'
    const [inp, photo, thumb] = process.argv.slice(2)
    const mode = readFileSync(inp, 'utf8').trim()
    if (mode === 'hang') {
      process.on('SIGTERM', () => {})
      writeFileSync(${JSON.stringify(pidTmp)}, String(process.pid))
      renameSync(${JSON.stringify(pidTmp)}, ${JSON.stringify(pidFile)})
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

  // Mock only setTimeout so we wait for the child-ready event instead of racing a wall clock.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const timeoutMs = 30_000
  const converter = createConverter({ toolPath: tool, workDir, timeoutMs })
  const p1 = converter.convert(hangFile)
  const p2 = converter.convert(okFile)

  const killedPid = Number(await waitForFile(pidFile))
  t.after(() => { try { process.kill(killedPid, 'SIGKILL') } catch {} })
  process.kill(killedPid, 0) // confirm child is live and armed before timeout fires

  t.mock.timers.tick(timeoutMs)

  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1.ok, false)
  assert.equal(r1.reason, 'timeout')
  assert.equal(r2.ok, true, 'a timed-out file must never block the next file')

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

test('converter reports distinct failure reasons for exit codes, unreadable sources, unwritable workDir, size limits, and bad outputs', async t => {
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
    if (mode === 'exit6') process.exit(6)
    if (mode === 'exit7') process.exit(7)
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
    ['exit3', 'too_many_pixels'],
    ['exit4', 'damaged'],
    ['exit5', 'cannot_write'],
    ['exit6', 'cannot_read'],
    ['exit7', 'result_too_big'],
    ['exit99', 'converter_failed'],
    ['crash', 'converter_failed'],
    ['garbage', 'invalid_output'],
    ['exif', 'disallowed_segment'],
    ['exif-thumb', 'disallowed_segment'],
    ['huge', 'result_too_big'],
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

  // Oversized input file -> file_too_big
  const oversizedInput = join(dir, 'oversized.bin')
  writeFileSync(oversizedInput, Buffer.alloc(2048, 0x41))
  assert.equal((await converter.convert(oversizedInput)).reason, 'file_too_big')

  // Empty source file -> damaged
  const emptyInput = join(dir, 'empty.bin')
  writeFileSync(emptyInput, Buffer.alloc(0))
  assert.equal((await converter.convert(emptyInput)).reason, 'damaged')

  // Missing, unreadable, symlink, and directory sources -> cannot_read
  assert.equal((await converter.convert(join(dir, 'missing.bin'))).reason, 'cannot_read')
  assert.equal((await converter.convert(dir)).reason, 'cannot_read')

  const realFile = join(dir, 'real.bin')
  writeFileSync(realFile, 'ok')
  const symInput = join(dir, 'link.bin')
  symlinkSync(realFile, symInput)
  assert.equal((await converter.convert(symInput)).reason, 'cannot_read')

  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    const unreadable = join(dir, 'unreadable.bin')
    writeFileSync(unreadable, 'ok', { mode: 0o000 })
    chmodSync(unreadable, 0o000)
    t.after(() => { try { chmodSync(unreadable, 0o600) } catch {} })
    assert.equal((await converter.convert(unreadable)).reason, 'cannot_read')

    // Unwritable work folder -> cannot_write (not converter_failed or damaged)
    const lockedWork = join(dir, 'locked-work')
    mkdirSync(lockedWork, { mode: 0o500 })
    chmodSync(lockedWork, 0o500)
    t.after(() => { try { chmodSync(lockedWork, 0o700) } catch {} })
    const lockedConverter = createConverter({ toolPath: tool, workDir: lockedWork })
    assert.equal((await lockedConverter.convert(realFile)).reason, 'cannot_write')
  }

  // Work path that is a file instead of a directory -> cannot_write
  const badWorkFile = join(dir, 'not-a-dir')
  writeFileSync(badWorkFile, 'x')
  const badWorkConverter = createConverter({ toolPath: tool, workDir: badWorkFile })
  assert.equal((await badWorkConverter.convert(realFile)).reason, 'cannot_write')

  // After all failures, a good file still succeeds!
  const good = await converter.convert(realFile)
  assert.equal(good.ok, true)
  assert.deepEqual(readdirSync(workDir), [])
})

test('converter runs strictly one at a time in FIFO order with a bounded queue and supports maxQueue: 0', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const logFile = join(dir, 'order.log')
  const tool = makeFakeTool(dir, `
    import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
    const [inp, photo, thumb] = process.argv.slice(2)
    const id = readFileSync(inp, 'utf8').trim()
    appendFileSync(${JSON.stringify(logFile)}, 'start:' + id + '\\n')
    await new Promise(r => setTimeout(r, 40))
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

  // maxQueue: 0 works for sequential one-at-a-time calls, while refusing concurrent calls.
  const single = createConverter({ toolPath: tool, workDir, maxQueue: 0 })
  const s1 = await single.convert(files[0])
  assert.equal(s1.ok, true, 'first sequential call with maxQueue: 0 must succeed')
  const s2 = await single.convert(files[2])
  assert.equal(s2.ok, true, 'immediate second sequential call with maxQueue: 0 must succeed')

  const [c1, c2] = await Promise.all([single.convert(files[0]), single.convert(files[2])])
  assert.equal(c1.ok, true)
  assert.equal(c2.ok, false)
  assert.equal(c2.reason, 'queue_full')
})

test('SIGTERM wired to close() kills child, rejects queued and new work, removes folder, and resolves only when done', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const toolPidFile = join(dir, 'tool.pid')
  const resultFile = join(dir, 'caller-result.json')

  const hangTool = makeFakeTool(dir, `
    import { writeFileSync } from 'node:fs'
    process.on('SIGTERM', () => {})
    writeFileSync(${JSON.stringify(toolPidFile)}, String(process.pid))
    setTimeout(() => process.exit(0), 15_000)
  `)

  const in1 = join(dir, 'in1.bin')
  const in2 = join(dir, 'in2.bin')
  writeFileSync(in1, 'secret-original-1')
  writeFileSync(in2, 'secret-original-2')

  const callerScript = join(dir, 'caller-sigterm.mjs')
  writeFileSync(callerScript, `
    import { readdirSync, writeFileSync } from 'node:fs'
    import { createConverter } from ${JSON.stringify(CONVERT_MODULE_URL)}
    const converter = createConverter({ toolPath: ${JSON.stringify(hangTool)}, workDir: ${JSON.stringify(workDir)}, timeoutMs: 20_000 })
    const p1 = converter.convert(${JSON.stringify(in1)})
    const p2 = converter.convert(${JSON.stringify(in2)})

    process.on('SIGTERM', async () => {
      const closeStart = Date.now()
      const closing = converter.close()
      const pAfter = converter.convert(${JSON.stringify(in1)})
      await closing
      const entriesAfterClose = readdirSync(${JSON.stringify(workDir)})
      const [r1, r2, rAfter] = await Promise.all([p1, p2, pAfter])
      writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({
        elapsedMs: Date.now() - closeStart,
        entriesAfterClose,
        stats: converter.stats(),
        r1, r2, rAfter
      }))
      process.exit(0)
    })
  `)

  const caller = spawn(process.execPath, [callerScript], { stdio: 'ignore' })
  t.after(() => { try { caller.kill('SIGKILL') } catch {} })

  const toolPid = Number(await waitForFile(toolPidFile))
  t.after(() => { try { process.kill(toolPid, 'SIGKILL') } catch {} })

  // Confirm active conv-* folder and child exist before SIGTERM.
  const beforeEntries = readdirSync(workDir)
  assert.equal(beforeEntries.length, 1)
  assert.ok(beforeEntries[0].startsWith('conv-'))
  process.kill(toolPid, 0) // throws if not alive

  caller.kill('SIGTERM')
  const exit = await waitForExit(caller)
  assert.equal(exit.code, 0)
  assert.equal(exit.signal, null)

  // Child tool must be dead and workDir must be empty.
  assert.throws(() => process.kill(toolPid, 0), { code: 'ESRCH' })
  assert.deepEqual(readdirSync(workDir), [])

  const summary = JSON.parse(readFileSync(resultFile, 'utf8'))
  assert.deepEqual(summary.entriesAfterClose, [], 'close() must resolve only after folder removal')
  assert.equal(summary.stats.closed, true)
  assert.equal(summary.stats.running, false)
  assert.equal(summary.stats.queued, 0)
  assert.equal(summary.r1.ok, false)
  assert.equal(summary.r1.reason, 'closed')
  assert.equal(summary.r2.ok, false)
  assert.equal(summary.r2.reason, 'closed')
  assert.equal(summary.rAfter.ok, false)
  assert.equal(summary.rAfter.reason, 'closed')
})

test('SIGKILL leaves leftover folder which a new converter removes at creation without following links', async t => {
  const dir = makeTempDir(t)
  const workDir = join(dir, 'work')
  const toolPidFile = join(dir, 'kill-tool.pid')
  const toolPidTmp = join(dir, 'kill-tool.pid.tmp')

  const tool = makeFakeTool(dir, `
    import { readFileSync, renameSync, writeFileSync } from 'node:fs'
    const [inp, photo, thumb] = process.argv.slice(2)
    const mode = readFileSync(inp, 'utf8').trim()
    if (mode === 'hang') {
      writeFileSync(${JSON.stringify(toolPidTmp)}, String(process.pid))
      renameSync(${JSON.stringify(toolPidTmp)}, ${JSON.stringify(toolPidFile)})
      setTimeout(() => process.exit(0), 15_000)
    } else {
      const clean = Buffer.from(${JSON.stringify(CLEAN_JPEG.toString('base64'))}, 'base64')
      writeFileSync(photo, clean, { mode: 0o600 })
      writeFileSync(thumb, clean, { mode: 0o600 })
    }
  `)

  const hangInput = join(dir, 'hang.bin')
  const okInput = join(dir, 'ok.bin')
  writeFileSync(hangInput, 'hang')
  writeFileSync(okInput, 'ok')

  const callerScript = join(dir, 'caller-sigkill.mjs')
  writeFileSync(callerScript, `
    import { createConverter } from ${JSON.stringify(CONVERT_MODULE_URL)}
    const converter = createConverter({ toolPath: ${JSON.stringify(tool)}, workDir: ${JSON.stringify(workDir)}, timeoutMs: 20_000 })
    converter.convert(${JSON.stringify(hangInput)})
  `)

  const victim = spawn(process.execPath, [callerScript], { stdio: 'ignore' })
  t.after(() => { try { victim.kill('SIGKILL') } catch {} })

  const orphanToolPid = Number(await waitForFile(toolPidFile))
  t.after(() => { try { process.kill(orphanToolPid, 'SIGKILL') } catch {} })

  const liveEntries = readdirSync(workDir)
  assert.equal(liveEntries.length, 1)
  const victimFolder = liveEntries[0]
  assert.ok(victimFolder.startsWith('conv-'))

  // SIGKILL the victim process: its conv-* folder stays on disk.
  victim.kill('SIGKILL')
  const exit = await waitForExit(victim)
  assert.equal(exit.signal, 'SIGKILL')
  assert.deepEqual(readdirSync(workDir), [victimFolder], 'SIGKILL leaves the leftover folder behind')

  // Kill the orphaned fake tool cleanly for test hygiene.
  try { process.kill(orphanToolPid, 'SIGKILL') } catch {}

  // Add extra leftovers: a conv-* regular file, a conv-* symlink to an external dir,
  // a symlink inside a conv-* dir pointing outside, and a non-conv-* file that must be kept.
  const externalDir = join(dir, 'external-target')
  const externalFile = join(externalDir, 'keep.txt')
  mkdirSync(externalDir)
  writeFileSync(externalFile, 'must-survive')

  writeFileSync(join(workDir, 'conv-stale-file'), 'leftover')
  symlinkSync(externalDir, join(workDir, 'conv-symlink-dir'))
  symlinkSync(externalFile, join(workDir, victimFolder, 'nested-link'))
  const unrelatedFile = join(workDir, 'keep-me.txt')
  writeFileSync(unrelatedFile, 'unrelated')

  // Creating a new converter removes every conv-* entry without following symlinks, and leaves unrelated entries intact.
  const fresh = createConverter({ toolPath: tool, workDir })
  assert.deepEqual(readdirSync(workDir), ['keep-me.txt'], 'new converter must remove every conv-* entry at creation')
  assert.equal(existsSync(externalDir), true, 'symlink target directory must not be deleted')
  assert.equal(readFileSync(externalFile, 'utf8'), 'must-survive', 'symlink target file must not be touched')
  assert.equal(lstatSync(unrelatedFile).isFile(), true)

  const good = await fresh.convert(okInput)
  assert.equal(good.ok, true)
  assert.deepEqual(readdirSync(workDir), ['keep-me.txt'])
  await fresh.close()
})

function findMacTool() {
  if (process.env.HAFATV_PHOTO_CONVERT) {
    return existsSync(process.env.HAFATV_PHOTO_CONVERT) ? process.env.HAFATV_PHOTO_CONVERT : null
  }
  const candidates = [
    join(REPO_ROOT, 'MacPairing/.build/release/hafa-photo-convert'),
    join(REPO_ROOT, 'MacPairing/.build/debug/hafa-photo-convert')
  ]
  return candidates.find(p => existsSync(p)) ?? null
}

test(
  'end-to-end with real Swift hafa-photo-convert on macOS',
  { skip: process.platform !== 'darwin' && !process.env.HAFATV_PHOTO_CONVERT },
  async t => {
    const toolPath = findMacTool()
    assert.ok(
      toolPath,
      process.env.HAFATV_PHOTO_CONVERT
        ? `HAFATV_PHOTO_CONVERT points to missing binary: ${process.env.HAFATV_PHOTO_CONVERT}`
        : 'Expected compiled hafa-photo-convert binary on macOS (run swift build first)'
    )

    const dir = makeTempDir(t)
    const workDir = join(dir, 'work')
    const converter = createConverter({ toolPath, workDir })
    t.after(() => converter.close())

    // 1. Dirty JPEG with EXIF & IPTC comes out clean and verified.
    const dirtyJpg = join(dir, 'dirty-source.jpg')
    writeFileSync(dirtyJpg, JPEG_WITH_EXIF_AND_IPTC)
    assert.equal(isCleanConverterJpeg(JPEG_WITH_EXIF_AND_IPTC), false)

    const jpgRes = await converter.convert(dirtyJpg)
    assert.equal(jpgRes.ok, true)
    assert.equal(jpgRes.width, 16)
    assert.equal(jpgRes.height, 16)
    assert.equal(isCleanConverterJpeg(jpgRes.photo), true)
    assert.equal(isCleanConverterJpeg(jpgRes.thumbnail), true)

    // 2. Valid JPEG with trailing maker data after EOI succeeds and drops the trailer.
    const trailer = Buffer.from('SYNTHETIC-NODE-E2E-TRAILER-DATA')
    const trailerJpg = join(dir, 'with-trailer.jpg')
    writeFileSync(trailerJpg, Buffer.concat([JPEG_WITH_EXIF_AND_IPTC, trailer]))
    const trailerRes = await converter.convert(trailerJpg)
    assert.equal(trailerRes.ok, true)
    assert.equal(trailerRes.photo.includes(trailer), false)
    assert.equal(trailerRes.thumbnail.includes(trailer), false)
    assert.equal(isCleanConverterJpeg(trailerRes.photo), true)
    assert.equal(isCleanConverterJpeg(trailerRes.thumbnail), true)

    // 3. Committed synthetic WebP fixture (with EXIF, GPS, XMP) converts cleanly with zero metadata.
    const webpFixture = join(REPO_ROOT, 'MacPairing/Tests/HafaPhotoConvertTests/Fixtures/synthetic.webp')
    const webpRes = await converter.convert(webpFixture)
    assert.equal(webpRes.ok, true)
    assert.equal(webpRes.width, 32)
    assert.equal(webpRes.height, 24)
    assert.equal(webpRes.photo.includes(Buffer.from('SyntheticCamCorp')), false)
    assert.equal(webpRes.photo.includes(Buffer.from('SYNTHETIC-XMP-SECRET')), false)
    assert.equal(webpRes.photo.includes(Buffer.from('SYNTHETIC-GPS-AREA')), false)
    assert.equal(isCleanConverterJpeg(webpRes.photo), true)
    assert.equal(isCleanConverterJpeg(webpRes.thumbnail), true)

    // 4. Unsupported text file named .jpg fails cleanly, missing file reports cannot_read, and next good file succeeds.
    const textAsJpg = join(dir, 'fake.jpg')
    writeFileSync(textAsJpg, 'this is plain text, not an image')
    const badRes = await converter.convert(textAsJpg)
    assert.equal(badRes.ok, false)
    assert.equal(badRes.reason, 'unsupported')

    const missingRes = await converter.convert(join(dir, 'does-not-exist.jpg'))
    assert.equal(missingRes.ok, false)
    assert.equal(missingRes.reason, 'cannot_read')

    const afterBad = await converter.convert(dirtyJpg)
    assert.equal(afterBad.ok, true)

    // The camera's date comes along, and stays out of the pictures.
    assert.equal(jpgRes.taken, undefined)
    const exif = Buffer.concat([
      Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01\x87\x69\0\x04\0\0\0\x01\0\0\0\x1a\0\0\0\0', 'latin1'),
      Buffer.from('\0\x01\x90\x03\0\x02\0\0\0\x14\0\0\0\x2c\0\0\0\0' + '2019:06:14 15:42:10\0', 'latin1')
    ])
    const datedJpg = join(dir, 'dated.jpg')
    writeFileSync(datedJpg, insertSegment(CLEAN_JPEG, 0xe1, exif))
    const datedRes = await converter.convert(datedJpg)
    assert.deepEqual([datedRes.ok, datedRes.taken], [true, '2019-06-14T15:42'])
    assert.equal(datedRes.photo.includes('2019:06:14'), false)

    // 5. The games get five clean pictures, never larger than the photo.
    for (const [path, widths] of [[dirtyJpg, [1, 1, 2, 5, 16]], [webpFixture, [1, 2, 5, 10, 32]]]) {
      const games = await converter.convertForGames(path)
      assert.equal(games.ok, true)
      assert.deepEqual(games.pictures.map(picture => checkJpegOutput(picture).width), widths)
      for (const picture of games.pictures) {
        assert.equal(isCleanConverterJpeg(picture), true)
        for (const hidden of ['SyntheticCamCorp', 'SYNTHETIC-XMP-SECRET', 'SYNTHETIC-GPS-AREA']) {
          assert.equal(picture.includes(Buffer.from(hidden)), false)
        }
      }
    }
    assert.deepEqual(readdirSync(workDir), [])
  }
)
