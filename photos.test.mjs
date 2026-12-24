import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, linkSync, mkdtempSync, realpathSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { addPhotos, isJpeg, listPhotos, loadIcons, loadPhotos, photoFolder, photoSource, removePhoto, withPhotos, MAX_PHOTOS } from './photos.mjs'
import { screen } from './screen.mjs'
import { gridHandler, PHOTO_GRACE } from './proof.mjs'
import move from './home.cjs'

// A real 16x16 JPEG made by sips from a generated gradient. It has no camera data.
// Each copy carries a tag in a comment segment, so tests can tell copies apart while every copy
// still decodes. Bytes above 0x7f check binary transfer.
const base = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAEKADAAQAAAABAAAAEAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAEAAQAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMABAQEBAQEBgQEBgkGBgYJDAkJCQkMDwwMDAwMDxIPDw8PDw8SEhISEhISEhUVFRUVFRkZGRkZHBwcHBwcHBwcHP/bAEMBBAUFBwcHDAcHDB0UEBQdHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHf/dAAQAAf/aAAwDAQACEQMRAD8A7G38V9Pnret/FfT5/wBa+S7fxX0+et238V9PnqeBeGPg906MTwd/dP/Z', 'base64')
const jpeg = text => {
  const body = Buffer.from(text, 'latin1')
  const comment = Buffer.alloc(4)
  comment.writeUInt16BE(0xfffe, 0)
  comment.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([base.subarray(0, 2), comment, body, base.subarray(2)])
}
const html = readFileSync(new URL('./home.html', import.meta.url), 'utf8')
const js = readFileSync(new URL('./home.cjs', import.meta.url), 'utf8')

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa photos test '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const tag = data => data.subarray(6, 4 + data.readUInt16BE(4)).toString('latin1')

test('photo folder lives outside protected user folders', () => {
  assert.equal(photoFolder('/Users/example'), '/Users/example/Library/Application Support/Hafa TV/Photos')
})

test('only structurally complete JPEGs pass the byte check', () => {
  const good = jpeg('ok')
  assert.ok(isJpeg(base))
  assert.ok(isJpeg(good))
  assert.ok(isJpeg(Buffer.concat([good, Buffer.alloc(3)])), 'trailing padding is allowed')
  assert.equal(isJpeg(good.subarray(0, -2)), false, 'truncated')
  assert.equal(isJpeg(good.subarray(0, 300)), false, 'cut inside the headers')
  assert.equal(isJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), false, 'too small')
  assert.equal(isJpeg(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xd9]), Buffer.alloc(124)])), false, 'padding does not count toward size')
  assert.equal(isJpeg(Buffer.concat([Buffer.from('GIF89a'), good.subarray(6)])), false)
  // SOI, filler and EOI with no tables, frame or scan: the old byte check accepted this.
  const shell = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 0x9c), Buffer.from([0xff, 0xd9])])
  assert.equal(isJpeg(shell), false, 'no segments')
  const sof = good.indexOf(Buffer.from([0xff, 0xc0]))
  assert.ok(sof > 0)
  const zero = Buffer.from(good)
  zero.writeUInt16BE(0, sof + 5)
  assert.equal(isJpeg(zero), false, 'zero height')
  const noFrame = Buffer.from(good)
  noFrame[sof + 1] = 0xe5
  assert.equal(isJpeg(noFrame), false, 'scan without a frame header')
  const sos = good.indexOf(Buffer.from([0xff, 0xda]))
  assert.equal(isJpeg(Buffer.concat([good.subarray(0, sos), Buffer.from([0xff, 0xda, 0x00, 0x02, 0xff, 0xd9])])), false, 'scan header with no components')
  assert.equal(isJpeg(Buffer.concat([good.subarray(0, sos), Buffer.from([0xff, 0xd9])])), false, 'headers without scan data')
  for (const [offset, value, label] of [[3, 2, 'scan header shorter than its fields'], [4, 0, 'scan with no components'], [4, 5, 'scan with more components than allowed'], [3, 14, 'scan length not matching its components']]) {
    const bad = Buffer.from(good)
    if (offset === 3) bad.writeUInt16BE(value, sos + 2)
    else bad[sos + offset] = value
    assert.equal(isJpeg(bad), false, label)
  }
  const header = good.subarray(sos, sos + 2 + good.readUInt16BE(sos + 2))
  const comment = Buffer.from([0xff, 0xfe, 0x00, 0x04, 0x61, 0x62])
  assert.equal(isJpeg(Buffer.concat([good.subarray(0, sos), header, comment, Buffer.from([0xff, 0xd9])])), false, 'empty scan before a comment')
  assert.equal(isJpeg(Buffer.concat([good.subarray(0, sos), comment, Buffer.alloc(200, 0x11), Buffer.from([0xff, 0xd9])])), false, 'no scan header at all')
  assert.equal(isJpeg(Buffer.concat([good, Buffer.from([0x12, 0x34])])), false, 'data after EOI')
  // A second scan, as in progressive files, is still accepted.
  const twoScans = Buffer.concat([good.subarray(0, -2), good.subarray(sos)])
  assert.ok(isJpeg(twoScans))
  // Scan headers must name distinct components that the frame declares.
  const scanId = sos + 5
  const unknown = Buffer.from(good)
  unknown[scanId] = 0x7f
  assert.equal(isJpeg(unknown), false, 'scan names a component the frame lacks')
  const frameCount = good[sof + 9]
  if (good[sos + 4] >= 2) {
    const duplicate = Buffer.from(good)
    duplicate[scanId + 2] = duplicate[scanId]
    assert.equal(isJpeg(duplicate), false, 'scan names a component twice')
  }
  const sameIds = Buffer.from(good)
  if (frameCount >= 2) {
    sameIds[sof + 13] = sameIds[sof + 10]
    assert.equal(isJpeg(sameIds), false, 'frame declares a component twice')
  }
  // An arithmetic refinement scan can hold only restart markers.
  const restartOnly = Buffer.concat([good.subarray(0, -2), header, Buffer.from([0xff, 0xd0, 0xff, 0xd1, 0xff, 0xd9])])
  assert.ok(isJpeg(restartOnly))
  const gray = Buffer.from(good)
  gray[sof + 9] = 1
  assert.equal(isJpeg(gray), false, 'frame length must match its component count')
  assert.equal(isJpeg('not a buffer'), false)
})

test('loads only prepared JPEGs, in name order, and counts everything else as skipped', async t => {
  const dir = folder(t)
  writeFileSync(join(dir, 'b000000000000000.jpg'), jpeg('second'))
  writeFileSync(join(dir, 'a000000000000000.jpg'), jpeg('first'))
  writeFileSync(join(dir, 'c000000000000000.jpg'), Buffer.from('<svg/>'))
  writeFileSync(join(dir, 'e000000000000000.jpg'), jpeg('cut').subarray(0, -2))
  writeFileSync(join(dir, 'f000000000000000.jpg'), Buffer.concat([jpeg('big'), Buffer.alloc(4 * 1024 * 1024)]))
  writeFileSync(join(dir, 'holiday.jpg'), jpeg('wrong name'))
  writeFileSync(join(dir, '.DS_Store'), 'x')
  symlinkSync('/etc/hosts', join(dir, 'd000000000000000.jpg'))
  const { assets, skipped } = await loadPhotos(dir)
  assert.deepEqual([...assets.keys()], ['/photos/0', '/photos/1'])
  assert.equal(tag(assets.get('/photos/0')[1]), 'first')
  assert.equal(assets.get('/photos/1')[0], 'image/jpeg')
  assert.equal(skipped, 5, 'svg, truncated, oversized, misnamed and symlinked')
})

test('caps the backdrop at the photo limit and tolerates a missing folder', async t => {
  const dir = folder(t)
  assert.equal(MAX_PHOTOS, 150)
  for (let i = 0; i < MAX_PHOTOS + 2; i++) writeFileSync(join(dir, i.toString(16).padStart(16, '0') + '.jpg'), jpeg(String(i)))
  const loaded = await loadPhotos(dir)
  assert.equal(loaded.assets.size, MAX_PHOTOS)
  assert.equal(loaded.skipped, 2)
  assert.equal((await loadPhotos(join(dir, 'missing'))).assets.size, 0)
})

test('a slow disk keeps validated photos but cannot add a JPEG that finished after the deadline', async () => {
  let clock = 0, read = 0
  const fs = {
    readdir: async () => ['a', 'b', 'c'].map(c => c.repeat(16) + '.jpg'),
    lstat: async () => ({ isFile: () => true, size: base.length }),
    readFile: async () => { clock += 3000; return jpeg(String(++read)) }
  }
  const loaded = await loadPhotos('synthetic', { now: () => clock, fs })
  assert.equal(loaded.expired, true)
  assert.equal(loaded.assets.size, 2)
  assert.equal(loaded.skipped, 1)
  assert.equal(tag(loaded.assets.get('/photos/1')[1]), '2')
})

test('a stalled file system call cannot hold the load past its deadline', async t => {
  const dir = folder(t)
  const stalled = () => new Promise(() => {})
  for (const fs of [
    { readdir: stalled },
    { readdir: async () => ['a000000000000000.jpg'], lstat: stalled },
    { readdir: async () => ['a000000000000000.jpg'], lstat: async () => ({ isFile: () => true, size: 10 }), readFile: stalled }
  ]) {
    const started = Date.now()
    const loaded = await loadPhotos(dir, { deadline: 30, fs })
    assert.ok(Date.now() - started < 1000)
    assert.equal(loaded.expired, true)
    assert.equal(loaded.assets.size, 0)
  }
  // A read that finishes after the deadline is never published.
  let release
  const slow = { readdir: async () => ['a000000000000000.jpg', 'b000000000000000.jpg'], lstat: async () => ({ isFile: () => true, size: 10 }),
    readFile: path => path.endsWith('a000000000000000.jpg') ? jpeg('ready') : new Promise(done => { release = () => done(jpeg('late')) }) }
  const loaded = await loadPhotos(dir, { deadline: 20, fs: slow })
  assert.equal(loaded.expired, true)
  assert.equal(loaded.assets.size, 1)
  release()
  await new Promise(done => setImmediate(done))
  assert.equal(loaded.assets.size, 1)
  assert.equal(tag(loaded.assets.get('/photos/0')[1]), 'ready')
})

test('a photo source starts empty, then fills in one step from the given home', async t => {
  const home = folder(t)
  const seen = []
  const source = photoSource(home, async path => {
    seen.push(path)
    return { assets: new Map([['/photos/0', ['image/jpeg', jpeg('x')]], ['/photos/1', ['image/jpeg', jpeg('y')]]]) }
  })
  assert.equal(source.assets.size, 0, 'nothing is read before the launcher starts')
  await source.ready
  assert.deepEqual(seen, [photoFolder(home)])
  assert.equal(source.assets.size, 2)
  const failing = photoSource(home, async () => { throw Error('disk') })
  await failing.ready
  assert.equal(failing.assets.size, 0)
  assert.equal(photoSource(undefined).assets.size, 0)
})

test('injects only a bounded count and keeps the served root attributes in place', () => {
  const proof = html.replace('<main>', '<main id="proof-trial">')
  assert.match(withPhotos(proof, 3), /<main id="proof-trial" data-photos="3">/)
  assert.match(withPhotos(html, 1), /<main data-photos="1">/)
  assert.match(withPhotos(html, MAX_PHOTOS), /data-photos="150"/)
  for (const bad of [0, -1, 1.5, MAX_PHOTOS + 1, '2', NaN]) assert.equal(withPhotos(html, bad), html)
})

test('adding converts through the injected converter, names by content and rejects bad output', t => {
  const dir = folder(t), source = folder(t)
  writeFileSync(join(source, 'IMG_0001.HEIC'), 'heic')
  writeFileSync(join(source, 'notes.txt'), 'text')
  const convert = (from, out) => {
    if (from.endsWith('.txt')) return writeFileSync(out, 'not an image')
    writeFileSync(out, jpeg('converted'))
  }
  const results = addPhotos([join(source, 'IMG_0001.HEIC'), join(source, 'notes.txt'), join(source, 'missing.jpg')],
    { folder: dir, convert })
  assert.deepEqual(results, [true, false, false])
  const names = listPhotos(dir)
  assert.equal(names.length, 1)
  assert.match(names[0], /^[0-9a-f]{16}\.jpg$/)
  assert.ok(isJpeg(readFileSync(join(dir, names[0]))))
  assert.deepEqual(addPhotos([join(source, 'IMG_0001.HEIC')], { folder: dir, convert }), [true])
  assert.equal(listPhotos(dir).length, 1, 'the same picture is stored once')
})

test('remove accepts only prepared photo names', t => {
  const dir = folder(t)
  writeFileSync(join(dir, 'a000000000000000.jpg'), jpeg('x'))
  writeFileSync(join(dir, 'keep.txt'), 'x')
  for (const name of ['../keep.txt', 'keep.txt', '/etc/hosts', 'A000000000000000.jpg']) assert.equal(removePhoto(name, dir), false)
  assert.equal(removePhoto('a000000000000000.jpg', dir), true)
  assert.deepEqual(readdirSync(dir), ['keep.txt'])
})

test('photos need a key that only an active, signed heartbeat of the live session receives', async () => {
  const host = 'tv.example.test:8754', tv = '192.0.2.10'
  const picture = jpeg('p')
  const photos = { assets: new Map() }
  const icons = new Map([['youtube', picture], ['extra', picture]])
  let now = 0, live = true, session = 'first'
  const replies = {}
  const trial = { live: () => live ? session : null, begin: () => live ? { id: 'synthetic', challenge: 'c' } : null,
    submit: async packet => packet[0] in replies ? replies[packet[0]] : { state: 'active' }, comparison: () => 'abcdabcdabcd' }
  const serve = gridHandler(host, tv, trial, () => {}, { photos, icons, clock: () => now })
  async function get(url, { encrypted = true, remoteAddress = tv, hostHeader = host } = {}) {
    const headers = {}
    let status = 200, body
    await serve({ url, method: 'GET', headers: { host: hostHeader }, socket: { encrypted, remoteAddress } }, {
      setHeader(k, v) { headers[k.toLowerCase()] = v }, writeHead(code) { status = code }, end(data) { body = data }
    })
    return { status, headers, body }
  }
  // Returns the key the reply hands out, if any.
  async function post(url, value, key) {
    const headers = {}
    let status = 200
    const req = { url, method: 'POST', socket: { encrypted: true, remoteAddress: tv },
      headers: { host, origin: 'https://' + host, 'content-type': 'application/json', ...(key ? { 'x-hafa-photos': key } : {}) },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(value)) } }
    await serve(req, { setHeader(k, v) { headers[k.toLowerCase()] = v }, writeHead(code) { status = code }, end() {},
      writable: true, socket: { writable: true } })
    return { status, key: headers['x-hafa-photos'], count: headers['x-hafa-photo-count'], icons: headers['x-hafa-icons'] }
  }
  const event = (name, key) => post('/event', [name, null, 'c2ln'], key)
  const photo = (key, i = 0) => get('/photos/' + key + '/' + i)

  assert.match((await get('/')).body, /<main id="proof-trial">/)
  photos.assets.set('/photos/0', ['image/jpeg', picture])
  const page = await get('/')
  assert.match(page.body, /<main id="proof-trial" data-photos="1">/)
  assert.match(page.headers['content-security-policy'], /img-src 'self'/)
  assert.equal((await get('/photos/0')).status, 404, 'the bare path is never served')

  // Unsigned enrollment and pre-Match replies grant nothing.
  assert.equal((await post('/begin', null)).key, undefined)
  replies.pulse = { state: 'comparing' }
  assert.equal((await event('pulse')).key, undefined)
  assert.equal((await event('focus')).key, undefined)
  delete replies.pulse

  const { key, count, icons: offered } = await event('pulse')
  assert.equal(count, '1', 'the owner learns the count even if the HTML arrived before the scan')
  assert.match(key, /^[0-9a-f]{32}$/)
  assert.equal(offered, 'youtube')
  const icon = '/icons/' + key + '/youtube.jpg'
  const artwork = await get(icon)
  assert.equal(artwork.status, 200)
  assert.equal(artwork.headers['content-type'], 'image/jpeg')
  assert.match(artwork.headers['cache-control'], /^private, max-age=/)
  assert.ok(artwork.body.equals(picture))
  for (const path of ['/icons/youtube.jpg', '/icons/' + 'b'.repeat(32) + '/youtube.jpg', icon + '?v=1',
    icon.replace('youtube', 'hulu'), icon.replace('youtube', 'extra'), icon.replace('youtube', '../youtube'),
    icon.replace('youtube', '%79outube'), icon.replace('.jpg', '.png')]) {
    assert.equal((await get(path)).status, 404)
  }
  for (const wrong of [{ encrypted: false }, { remoteAddress: '192.0.2.11' }, { hostHeader: 'wrong' }]) {
    assert.equal((await get(icon, wrong)).status, 404)
  }
  const served = await photo(key)
  assert.equal(served.headers['content-type'], 'image/jpeg')
  assert.equal(served.headers['cache-control'], 'no-store')
  assert.ok(served.body.equals(picture))
  assert.equal((await photo(key, 1)).status, 404, 'only loaded photos')
  for (let i = 1; i < MAX_PHOTOS; i++) photos.assets.set('/photos/' + i, ['image/jpeg', picture])
  assert.equal((await event('pulse', key)).count, String(MAX_PHOTOS))
  for (const index of [99, 100, 109, 149]) assert.equal((await photo(key, index)).status, 200)
  for (const index of ['001', '019', '149?x', 150, 1000]) assert.equal((await photo(key, index)).status, 404)
  assert.equal((await photo('b'.repeat(32))).status, 404, 'another requester at the TV address has no key')
  for (const wrong of [{ encrypted: false }, { remoteAddress: '192.0.2.11' }, { hostHeader: 'other.test:8754' }]) {
    assert.equal((await get('/photos/' + key + '/0', wrong)).status, 404)
  }

  // The owner renews its key. The grace runs from the last heartbeat.
  now += PHOTO_GRACE - 1
  assert.equal((await event('move', key)).key, key)
  now += PHOTO_GRACE - 1
  assert.equal((await photo(key)).status, 200)
  now += 1
  assert.equal((await photo(key)).status, 404, 'a session that stops answering loses photos')
  const second = (await event('pulse', key)).key
  assert.notEqual(second, key, 'an expired key is replaced, never revived')
  assert.equal((await photo(key)).status, 404)

  // A late request without the current key cannot disturb the owner, even a choice or a rejection.
  replies.YouTube = null
  await event('YouTube', key)
  replies.pulse = null
  await event('pulse')
  delete replies.pulse
  assert.equal((await photo(second)).status, 200, 'a stranger cannot revoke the owner')

  // The owner's own choice closes photos before it is processed, even while storage is slow,
  // and a heartbeat that finishes afterwards cannot reopen them.
  let finishChoice, finishPulse
  replies.pulse = new Promise(done => { finishPulse = done })
  replies.Jellyfin = new Promise(done => { finishChoice = done })
  const pending = event('pulse', second)
  await new Promise(done => setImmediate(done))
  const chosen = event('Jellyfin', second)
  await new Promise(done => setImmediate(done))
  assert.equal((await photo(second)).status, 404, 'closed while the choice waits on storage')
  finishPulse({ state: 'active' })
  assert.equal((await pending).key, undefined, 'a late heartbeat cannot reopen photos')
  finishChoice({ state: 'active' })
  await chosen
  delete replies.pulse
  delete replies.Jellyfin

  // A simulated choice or a rejected heartbeat from the owner ends its photos.
  let third = (await event('pulse')).key
  replies.Netflix = { state: 'simulated' }
  await event('Netflix', third)
  assert.equal((await photo(third)).status, 404, 'a simulated choice ends photos')
  third = (await event('pulse')).key
  replies.pulse = null
  await event('pulse', third)
  delete replies.pulse
  assert.equal((await photo(third)).status, 404, 'a rejected heartbeat ends photos')

  // An operator Relaunch or Stop retires the session with no request from the page.
  const fourth = (await event('pulse')).key
  assert.equal((await photo(fourth)).status, 200)
  session = 'relaunched'
  assert.equal((await get('/icons/' + fourth + '/youtube.jpg')).status, 404, 'a retired grant cannot fetch icons')
  assert.equal((await photo(fourth)).status, 404, 'a replaced session loses photos at once')
  session = 'first'
  assert.equal((await photo(fourth)).status, 404, 'a revoked key does not come back')
  const fifth = (await event('pulse')).key
  live = false
  assert.equal((await photo(fifth)).status, 404, 'a stopped session loses photos at once')
  assert.equal((await event('pulse', fifth)).key, undefined, 'no live session, no key')
})

test('greeting follows the Guam hour and the page accepts only a sane photo count', () => {
  assert.deepEqual([4, 11, 12, 17, 18, 23, 0, 3].map(move.greet), [
    'Buenas dias', 'Buenas dias', 'Buenas tatdes', 'Buenas tatdes',
    'Buenas noches', 'Buenas noches', 'Buenas noches', 'Buenas noches'
  ])
  const root = value => ({ getAttribute: () => value })
  assert.deepEqual(['3', '5000', '0', '5001', '2.5', 'x', null].map(v => move.photoCount(root(v))), [3, 5000, 0, 0, 0, 0, 0])
  assert.equal(move.photoCount(null), 0)
})

// Run the real page script with a fake DOM and image loader.
const KEY = 'a'.repeat(32)
const at = i => '/photos/' + KEY + '/' + i
function page(count, { key = KEY, reduced = false, hidden = false, decode, random = () => 0 } = {}) {
  const timers = new Map(), images = [], layers = [], listeners = {}
  let now = 0, id = 0
  const host = {
    appendChild(image) { image.parentNode = host; layers.push(image) },
    removeChild(image) { layers.splice(layers.indexOf(image), 1); image.parentNode = null },
    replaceChild(node, image) { layers[layers.indexOf(image)] = node; node.parentNode = host }
  }
  const document = {
    createElement(tag) {
      return { tag, children: [], style: {}, appendChild(child) { this.children.push(child); child.parentNode = this },
        getContext() { const context = { drawImage: (...args) => { this.crop = args; this.blur = context.filter } }; return context } }
    },
    hidden, body: { className: '' },
    querySelectorAll: () => Array.from({ length: 7 }, () => ({ setAttribute() {}, focus() {}, offsetTop: 0 })),
    querySelector: () => ({ getAttribute: () => String(count) }),
    getElementById: id => id === 'backdrop' ? host : { textContent: '' },
    addEventListener(name, fn) { listeners[name] = fn }
  }
  class Image {
    constructor() { this.style = {}; this.className = ''; this.decode = decode; images.push(this) }
    removeAttribute(name) { delete this[name] }
  }
  const window = { location: {}, isSecureContext: true, crypto: {}, matchMedia(query) {
    assert.equal(query, '(prefers-reduced-motion: reduce)')
    return { matches: reduced }
  } }
  runInNewContext(js, {
    window, document, Image, Math: Object.assign(Object.create(Math), { random }),
    performance: { now: () => now }, // Real time passing on a busy machine would bring the next photo early.
    setTimeout(fn, ms) { timers.set(++id, { fn, at: now + ms }); return id },
    clearTimeout(id) { timers.delete(id) }, setInterval() {}
  })
  if (key) window.hafaBackdrop.key(key)
  return { timers, images, layers, document, window,
    shown: () => layers.find(image => image.className === 'on'),
    hide(value) { document.hidden = value; listeners.visibilitychange() },
    advance(ms) {
      const end = now + ms
      for (;;) {
        const first = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
        if (!first || first[1].at > end) break
        timers.delete(first[0])
        now = first[1].at
        first[1].fn()
      }
      now = end
    }
  }
}

test('the first decoded photo appears immediately and the same preloaded image fades in at eight seconds', async () => {
  let finish
  const p = page(3, { decode: () => new Promise(resolve => { finish = resolve }) })
  assert.equal(p.images[0].src, at(0))
  p.images[0].onload()
  assert.equal(p.shown(), undefined)
  finish()
  await Promise.resolve()
  assert.equal(p.shown(), p.images[0])
  assert.equal(p.shown().style.transitionDuration, '0ms')
  assert.equal(p.images[1].src, at(1))
  p.images[1].onload()
  finish()
  await Promise.resolve()
  p.advance(7999)
  assert.equal(p.shown(), p.images[0])
  p.advance(1)
  assert.equal(p.shown(), p.images[1])
  assert.equal(p.images.length, 2)
  assert.equal(p.shown().style.transitionDuration, '1200ms')
  assert.equal(p.images[0].style.transitionDuration, '1200ms')
  p.advance(1200)
  assert.equal(p.images[0].src, undefined)
  assert.equal(p.images[2].src, at(2))
  assert.equal(p.layers.length, 2)
  p.images[2].onload()
  finish()
  await Promise.resolve()
  p.advance(6800)
  assert.equal(p.shown(), p.images[2])
  p.advance(1200)
  assert.equal(p.images[3].src, at(0), 'wraps to the first image')
})

test('a fresh shuffle visits all 110 photos once and holds at most two images through each fade', () => {
  const count = 110
  const p = page(0, { random: () => 0.5 })
  p.window.hafaBackdrop.key(KEY, count)
  const seen = []
  assert.notEqual(p.images[0].src, page(count).images[0].src)
  for (let i = 0; i < count; i++) {
    const image = p.images[i]
    seen.push(image.src)
    image.onload()
    if (i) p.advance(i === 1 ? 8000 : 6800)
    assert.equal(p.shown(), image)
    assert.equal(p.layers.length, 2)
    assert.equal(p.images.filter(image => image.src).length, 2)
    if (i) p.advance(1200)
    assert.equal(p.images.filter(image => image.src).length, 2)
  }
  assert.deepEqual(new Set(seen), new Set(Array.from({ length: count }, (_, i) => at(i))))
  assert.notEqual(seen[1], at(56), 'the new order is more than a rotated start index')
  assert.equal(p.images[count].src, seen[0])
})

test('Reduce Motion cuts between preloaded photos and a late decode leaves the previous image visible', () => {
  const p = page(2, { reduced: true })
  p.images[0].onload()
  p.advance(9000)
  assert.equal(p.images.length, 2)
  assert.equal(p.shown(), p.images[0])
  p.images[1].onload()
  assert.equal(p.shown(), p.images[1])
  assert.equal(p.shown().style.transitionDuration, '0ms')
  assert.equal(p.images[0].style.transitionDuration, '0ms')
  p.advance(0)
  assert.equal(p.images[2].src, at(0))
})

test('one photo resumes after a hidden start and is fetched once', () => {
  const p = page(1, { hidden: true })
  assert.equal(p.images.length, 0)
  p.hide(false)
  p.images[0].onload()
  p.advance(30000)
  assert.equal(p.images.length, 1)
  assert.equal(p.shown(), p.images[0])
})

test('hidden pages do not advance or start more requests', () => {
  const p = page(3)
  p.images[0].onload()
  p.hide(true)
  p.images[1].onload()
  p.advance(30000)
  assert.equal(p.shown(), p.images[0])
  assert.equal(p.images.length, 2)
  p.hide(false)
  assert.equal(p.shown(), p.images[1])
  p.advance(1200)
  assert.equal(p.images.length, 3)
})

test('the plain HTTP launchers never serve household photos', () => {
  const local = '10.0.0.1', tv = '10.0.0.2'
  for (const shortcut of [false, true]) {
    const serve = screen(local, tv, { shortcut, photos: { assets: new Map([[at(0), ['image/jpeg', jpeg('p')]]]) } })
    const get = url => {
      let status, body
      serve({ url, method: 'GET', headers: { host: local + ':8754' }, socket: { remoteAddress: tv } },
        { writeHead(code) { status = code }, end(data) { body = data } })
      return { status, body }
    }
    assert.equal(get(at(0)).status, 404)
    assert.equal(get('/icons/' + KEY + '/youtube.jpg').status, 404)
    assert.doesNotMatch(get('/').body.toString(), /data-photos/)
  }
  for (const file of ['screen.mjs', 'shortcut.mjs']) {
    assert.doesNotMatch(readFileSync(new URL('./' + file, import.meta.url), 'utf8'), /photo/i)
  }
})

test('the seven tiles ship synchronously while a photo scan is stuck, with no blocking external assets', () => {
  const host = 'placeholder.shimizu-technology.com:8754', tv = '192.0.2.10'
  const source = { assets: new Map(), ready: new Promise(() => {}) }
  const serve = gridHandler(host, tv, {}, () => {}, { photos: source })
  let body
  serve({ url: '/', method: 'GET', headers: { host }, socket: { encrypted: true, remoteAddress: tv } },
    { setHeader() {}, writeHead() {}, end(data) { body = data } })
  assert.equal(body.match(/<button /g).length, 7)
  assert.doesNotMatch(body, /data-photos|@font-face|@import|<link|<img|<script(?![^>]* defer)/)
  assert.ok(body.indexOf('</nav>') < body.indexOf('<script'))
})

test('a failed or slow photo is skipped, with one load in flight and a 15 second deadline', () => {
  const p = page(3)
  p.images[0].onerror()
  p.advance(1000)
  const late = p.images[1].onload
  assert.equal(p.images[1].src, at(1))
  p.advance(14999)
  assert.equal(p.images.length, 2)
  p.advance(1)
  assert.equal(p.images[1].src, undefined)
  p.advance(1000)
  assert.equal(p.images[2].src, at(2))
  late()
  assert.equal(p.shown(), undefined)
  p.images[2].onload()
  assert.equal(p.shown(), p.images[2])
})

test('a large library plays every photo once before any repeats', () => {
  const p = page(0, { key: null, random: Math.random })
  p.window.hafaBackdrop.key(KEY, 1200)
  const played = []
  while (played.length < 2400) {
    const image = p.images.at(-1)
    played.push(image.src)
    image.onload()
    p.advance(8000)
    assert.ok(p.shown())
    assert.ok(p.layers.length <= 2)
  }
  const all = Array.from({ length: 1200 }, (_, i) => at(i)).sort()
  assert.deepEqual(played.slice(0, 1200).sort(), all)
  assert.deepEqual(played.slice(1200).sort(), all)
})

test('a late count requires the active key and renewing the same key never restarts the rotation', () => {
  const p = page(0, { key: null })
  p.window.hafaBackdrop.key(KEY, 0)
  p.window.hafaBackdrop.key(KEY, move.MAX_PHOTOS + 1)
  p.window.hafaBackdrop.key('invalid', 3)
  assert.equal(p.images.length, 0)
  p.window.hafaBackdrop.key(KEY, 3)
  assert.equal(p.images[0].src, at(0))
  p.window.hafaBackdrop.key(KEY, 3)
  assert.equal(p.images.length, 1)
  const old = p.images[0].onload
  p.window.hafaBackdrop.key('b'.repeat(32), 3)
  old()
  assert.equal(p.shown(), undefined)
  assert.equal(p.images[0].src, undefined)
  assert.equal(p.images[1].src, at(0).replace(KEY, 'b'.repeat(32)))
})

test('ending the session removes visible and preloaded photos and ignores a late decode', async () => {
  let finish
  const p = page(3, { key: null, decode: () => new Promise(resolve => { finish = resolve }) })
  p.advance(30000)
  assert.equal(p.images.length, 0)
  p.window.hafaBackdrop.key(KEY)
  p.images[0].onload()
  finish()
  await Promise.resolve()
  assert.equal(p.shown(), p.images[0])
  p.images[1].onload()
  p.window.hafaBackdrop.end()
  finish()
  await Promise.resolve()
  assert.equal(p.timers.size, 0)
  assert.ok(p.images.every(image => !image.src))
  assert.equal(p.layers.length, 0)
  p.window.hafaBackdrop.key(KEY)
  p.advance(30000)
  assert.equal(p.images.length, 2)
  const q = page(3)
  q.document.body.className = 'ended'
  q.images[0].onload()
  assert.equal(q.layers.length, 0)
  assert.match(html, /\.ended #backdrop\{display:none\}/)
  const grid = readFileSync(new URL('./grid.cjs', import.meta.url), 'utf8')
  assert.match(grid, /photoKey = null\n\s+if \(backdrop\) backdrop\.end\(\)/)
  assert.match(grid, /response\.headers\.get\('X-Hafa-Photos'\)/)
})

test('icons use a fixed list, structurally complete JPEGs and private single-link files', async t => {
  const dir = realpathSync(folder(t))
  chmodSync(dir, 0o700)
  const put = (name, data = jpeg('synthetic')) => writeFileSync(join(dir, name), data, { mode: 0o600 })
  put('youtube.jpg')
  put('netflix.jpg', base.subarray(0, -8))
  put('hulu.jpg', Buffer.concat([base, Buffer.alloc(4 * 1024 * 1024)]))
  put('disney.jpg')
  chmodSync(join(dir, 'disney.jpg'), 0o644)
  put('other.jpg')
  symlinkSync(join(dir, 'other.jpg'), join(dir, 'peacock.jpg'))
  put('jellyfin.jpg')
  linkSync(join(dir, 'jellyfin.jpg'), join(dir, 'alias'))
  const icons = await loadIcons(dir)
  assert.deepEqual([...icons.keys()], ['youtube'])
  assert.equal(tag(icons.get('youtube')), 'synthetic')
  assert.equal((await loadIcons()).size, 0)
  assert.equal((await loadIcons(join(dir, 'missing'))).size, 0)
  const alias = join(folder(t), 'icons')
  symlinkSync(dir, alias)
  assert.equal((await loadIcons(alias)).size, 0)
  chmodSync(dir, 0o755)
  assert.equal((await loadIcons(dir)).size, 0)
})

test('portrait contains the whole image over a dim cover crop, then wide returns to cover', () => {
  const p = page(2)
  Object.assign(p.images[0], { naturalWidth: 900, naturalHeight: 1600 }).onload()
  const frame = p.layers[0]
  assert.equal(frame.className, 'portrait on')
  const [canvas, original] = frame.children
  assert.equal(original, p.images[0])
  assert.equal(canvas.crop[0], original)
  assert.deepEqual(canvas.crop.slice(1), [0, 546.875, 900, 506.25, 0, 0, 480, 270])
  assert.match(html, /\.portrait img\{object-fit:contain/)
  // Blurred while it is drawn, never by CSS: snow moving over a CSS blur makes the TV redo it on every frame.
  assert.equal(canvas.blur, 'blur(12px)')
  assert.match(html, /canvas\{opacity:\.6;/)
  assert.doesNotMatch(html, /blur\(/)
  Object.assign(p.images[1], { naturalWidth: 1600, naturalHeight: 900 }).onload()
  p.advance(8000)
  assert.equal(p.shown(), p.images[1])
  assert.equal(frame.className, 'portrait')
  p.advance(1200)
  assert(!p.layers.includes(frame))
  p.window.hafaBackdrop.end()
  assert.equal(p.layers.length, 0)
})
