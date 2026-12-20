import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { addPhotos, isJpeg, listPhotos, loadPhotos, photoFolder, photoSource, removePhoto, settled, withPhotos, MAX_PHOTOS } from './photos.mjs'
import { screen } from './screen.mjs'
import { gridHandler } from './proof.mjs'
import move from './home.cjs'

// Synthetic complete JPEG: SOI, padding, a tag, EOI. Bytes above 0x7f check binary transfer.
const jpeg = tag => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 0x9c), Buffer.from(tag), Buffer.from([0xff, 0xd9])])
const html = readFileSync(new URL('./home.html', import.meta.url), 'utf8')
const js = readFileSync(new URL('./home.cjs', import.meta.url), 'utf8')

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa photos test '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const tag = data => data.subarray(132, -2).toString('latin1')

test('photo folder lives outside protected user folders', () => {
  assert.equal(photoFolder('/Users/example'), '/Users/example/Library/Application Support/Hafa TV/Photos')
})

test('only complete JPEGs pass the byte check', () => {
  const good = jpeg('ok')
  assert.ok(isJpeg(good))
  assert.ok(isJpeg(Buffer.concat([good, Buffer.alloc(3)])), 'trailing padding is allowed')
  assert.equal(isJpeg(good.subarray(0, -2)), false, 'truncated')
  assert.equal(isJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), false, 'too small')
  assert.equal(isJpeg(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xd9]), Buffer.alloc(124)])), false, 'padding does not count toward size')
  assert.equal(isJpeg(Buffer.concat([Buffer.from('GIF89a'), good.subarray(6)])), false)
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
  for (let i = 0; i < MAX_PHOTOS + 2; i++) writeFileSync(join(dir, i.toString(16).padStart(16, '0') + '.jpg'), jpeg(String(i)))
  const loaded = await loadPhotos(dir)
  assert.equal(loaded.assets.size, MAX_PHOTOS)
  assert.equal(loaded.skipped, 2)
  assert.equal((await loadPhotos(join(dir, 'missing'))).assets.size, 0)
})

test('slow storage past the deadline yields no photos at all', async t => {
  const dir = folder(t)
  for (let i = 0; i < 4; i++) writeFileSync(join(dir, i.toString(16).padStart(16, '0') + '.jpg'), jpeg(String(i)))
  let clock = 0
  const loaded = await loadPhotos(dir, { deadline: 3, now: () => clock++ })
  assert.equal(loaded.expired, true)
  assert.equal(loaded.assets.size, 0)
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
  for (const bad of [0, -1, 1.5, 49, '2', NaN]) assert.equal(withPhotos(html, bad), html)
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

test('the plain screen serves exact photo bytes only to the TV, uncached, and counts late photos', async () => {
  const local = '10.0.0.1', tv = '10.0.0.2'
  const photos = { assets: new Map() }
  const picture = jpeg('p')
  for (const shortcut of [false, true]) {
    const serve = screen(local, tv, { photos, shortcut })
    async function get(url, remoteAddress = tv) {
      let status, headers, body
      await serve({ url, method: 'GET', headers: { host: local + ':8754' }, socket: { remoteAddress } },
        { writeHead(code, h) { status = code; headers = h }, end(data) { body = data } })
      return { status, headers, body }
    }
    photos.assets.clear()
    assert.doesNotMatch((await get('/')).body.toString(), /data-photos/, 'no photos loaded')
    photos.assets.set('/photos/0', ['image/jpeg', picture])
    const page = await get('/')
    assert.match(page.body.toString(), /<main( id="jellyfin-trial")? data-photos="1">/)
    assert.match(page.headers['Content-Security-Policy'], /img-src 'self'/)
    const photo = await get('/photos/0')
    assert.equal(photo.status, 200)
    assert.equal(photo.headers['Content-Type'], 'image/jpeg')
    assert.equal(photo.headers['Cache-Control'], 'no-store')
    assert.ok(photo.body.equals(picture))
    assert.equal((await get('/photos/0', local)).status, 404, 'the Mac cannot read household photos')
    const preview = await get('/', local)
    assert.equal(preview.status, 200, 'the Mac can still preview the page')
    assert.doesNotMatch(preview.body.toString(), /data-photos/)
    assert.equal((await get('/photos/0', '10.0.0.9')).status, 404)
    assert.equal((await get('/photos/1')).status, 404)
  }
})

test('the plain screen serves no photos when the Mac and TV share an address', async () => {
  const same = '10.0.0.5'
  for (const shortcut of [false, true]) {
    const serve = screen(same, same, { shortcut, photos: { assets: new Map([['/photos/0', ['image/jpeg', jpeg('p')]]]) } })
    const get = async url => {
      let status, body
      await serve({ url, method: 'GET', headers: { host: same + ':8754' }, socket: { remoteAddress: same } },
        { writeHead(code) { status = code }, end(data) { body = data } })
      return { status, body }
    }
    assert.equal((await get('/photos/0')).status, 404)
    assert.doesNotMatch((await get('/')).body.toString(), /data-photos/)
  }
})

test('the signed grid serves exact photos behind the TV, TLS and host checks, uncached', async () => {
  const host = 'tv.example.test:8754', tv = '192.0.2.10'
  const picture = jpeg('p')
  const photos = { assets: new Map() }
  const serve = gridHandler(host, tv, {}, () => {}, { photos })
  async function get(url, { encrypted = true, remoteAddress = tv, hostHeader = host } = {}) {
    const headers = {}
    let status = 200, body
    await serve({ url, method: 'GET', headers: { host: hostHeader }, socket: { encrypted, remoteAddress } }, {
      setHeader(k, v) { headers[k.toLowerCase()] = v }, writeHead(code) { status = code }, end(data) { body = data }
    })
    return { status, headers, body }
  }
  assert.match((await get('/')).body, /<main id="proof-trial">/)
  photos.assets.set('/photos/0', ['image/jpeg', picture])
  const page = await get('/')
  assert.match(page.body, /<main id="proof-trial" data-photos="1">/)
  assert.match(page.headers['content-security-policy'], /img-src 'self'/)
  const photo = await get('/photos/0')
  assert.equal(photo.headers['content-type'], 'image/jpeg')
  assert.equal(photo.headers['cache-control'], 'no-store')
  assert.ok(photo.body.equals(picture))
  for (const wrong of [{ encrypted: false }, { remoteAddress: '192.0.2.11' }, { hostHeader: 'other.test:8754' }]) {
    assert.equal((await get('/photos/0', wrong)).status, 404)
  }
})

test('greeting follows the Guam hour and the page accepts only a sane photo count', () => {
  assert.deepEqual([4, 11, 12, 17, 18, 23, 0, 3].map(move.greet), [
    'Buenas dias', 'Buenas dias', 'Buenas tatdes', 'Buenas tatdes',
    'Buenas noches', 'Buenas noches', 'Buenas noches', 'Buenas noches'
  ])
  const root = value => ({ getAttribute: () => value })
  assert.deepEqual(['3', '48', '0', '49', '2.5', 'x', null].map(v => move.photoCount(root(v))), [3, 48, 0, 0, 0, 0, 0])
  assert.equal(move.photoCount(null), 0)
})

// Run the real page script with a fake DOM and image loader.
function page(count) {
  const timers = [], intervals = [], images = []
  const layers = []
  const document = {
    hidden: false,
    querySelectorAll: () => [{ setAttribute() {}, focus() {} }, {}, { offsetTop: 0 }, {}, {}, {}, {}].map(x => ({ setAttribute() {}, focus() {}, offsetTop: 0, ...x })),
    querySelector: () => ({ getAttribute: () => String(count) }),
    getElementById: id => id === 'backdrop' ? { appendChild: layer => layers.push(layer) } : { textContent: '' },
    createElement: () => ({ style: {}, className: '' }),
    addEventListener() {}
  }
  class Image { constructor() { images.push(this) } }
  runInNewContext(js, {
    window: { location: {}, isSecureContext: true, crypto: {} }, document, Image, Math: Object.assign(Object.create(Math), { random: () => 0 }),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clearTimeout() {},
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length }, clearInterval() {}
  })
  return { timers, intervals, images, layers, document }
}

test('the backdrop waits for the launcher, keeps one load in flight and ignores late results', () => {
  const p = page(3)
  assert.equal(p.images.length, 0, 'no photo request during startup')
  p.timers.find(timer => timer.ms === 2500).fn()
  assert.equal(p.images.length, 1)
  assert.equal(p.images[0].src, '/photos/0')
  const rotate = p.intervals.find(interval => interval.ms === 30000).fn
  rotate()
  assert.equal(p.images.length, 1, 'a slow load blocks the next request')
  p.images[0].onerror()
  rotate()
  assert.equal(p.images[1].src, '/photos/1')
  for (const timer of p.timers.filter(timer => timer.ms === 15000)) timer.fn()
  assert.equal(p.images[1].src, '', 'a timed-out request is cancelled')
  rotate()
  assert.equal(p.images[2].src, '/photos/2')
  p.images[1].onload()
  assert.equal(p.layers.filter(layer => layer.className === 'on').length, 0, 'a timed-out load never shows')
  p.images[2].onload()
  assert.equal(p.layers.find(layer => layer.className === 'on').style.backgroundImage, 'url("/photos/2")')
  p.document.hidden = true
  rotate()
  assert.equal(p.images.length, 3, 'paused while hidden')
  p.document.hidden = false
  rotate()
  assert.equal(p.images[3].src, '/photos/0', 'resumes and wraps')
})

test('a single photo resumes after a hidden start and is fetched once', () => {
  const p = page(1)
  p.document.hidden = true
  p.timers.find(timer => timer.ms === 2500).fn()
  assert.equal(p.images.length, 0)
  p.document.hidden = false
  const rotate = p.intervals.find(interval => interval.ms === 30000).fn
  rotate()
  p.images[0].onload()
  rotate()
  rotate()
  assert.equal(p.images.length, 1)
})

test('the page waits for a background load, but never longer than the limit', async () => {
  let finish
  const source = { assets: new Map(), ready: new Promise(done => { finish = done }) }
  const local = '10.0.0.1', tv = '10.0.0.2'
  const serve = screen(local, tv, { photos: source })
  let body
  const pending = serve({ url: '/', method: 'GET', headers: { host: local + ':8754' }, socket: { remoteAddress: tv } },
    { writeHead() {}, end(data) { body = data } })
  await new Promise(done => setTimeout(done, 20))
  assert.equal(body, undefined, 'waiting for photos')
  source.assets.set('/photos/0', ['image/jpeg', jpeg('late')])
  source.assets.set('/photos/1', ['image/jpeg', jpeg('later')])
  finish()
  await pending
  assert.match(body.toString(), /data-photos="2"/)

  const stuck = { assets: new Map(), ready: new Promise(() => {}) }
  const started = Date.now()
  await settled(stuck, 30)
  assert.ok(Date.now() - started < 500)
  await settled(undefined)
  await settled({ assets: new Map() })
})

test('a failed photo is skipped without stopping the rotation', () => {
  const p = page(3)
  p.timers.find(timer => timer.ms === 2500).fn()
  const rotate = p.intervals.find(interval => interval.ms === 30000).fn
  p.images[0].onerror()
  rotate()
  p.images[1].onerror()
  rotate()
  p.images[2].onload()
  rotate()
  assert.deepEqual(p.images.map(image => image.src), ['/photos/0', '/photos/1', '/photos/2', '/photos/0'])
})
