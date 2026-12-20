import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addPhotos, isJpeg, listPhotos, loadPhotos, photoFolder, removePhoto, withPhotos, MAX_PHOTOS } from './photos.mjs'
import { screen } from './screen.mjs'
import { gridHandler } from './proof.mjs'
import move from './home.cjs'

const jpeg = tag => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)])
const html = readFileSync(new URL('./home.html', import.meta.url), 'utf8')

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa photos test '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('photo folder lives outside protected user folders', () => {
  assert.equal(photoFolder('/Users/example'), '/Users/example/Library/Application Support/Hafa TV/Photos')
})

test('loads only prepared JPEGs, in name order, and counts everything else as skipped', t => {
  const dir = folder(t)
  writeFileSync(join(dir, 'b000000000000000.jpg'), jpeg('second'))
  writeFileSync(join(dir, 'a000000000000000.jpg'), jpeg('first'))
  writeFileSync(join(dir, 'c000000000000000.jpg'), Buffer.from('<svg/>'))
  writeFileSync(join(dir, 'holiday.jpg'), jpeg('wrong name'))
  writeFileSync(join(dir, '.DS_Store'), 'x')
  symlinkSync('/etc/hosts', join(dir, 'd000000000000000.jpg'))
  const { assets, skipped } = loadPhotos(dir)
  assert.deepEqual([...assets.keys()], ['/photos/0', '/photos/1'])
  assert.equal(assets.get('/photos/0')[1].toString('latin1', 4), 'first')
  assert.equal(assets.get('/photos/1')[0], 'image/jpeg')
  assert.equal(skipped, 3)
})

test('caps the backdrop at the photo limit and tolerates a missing folder', t => {
  const dir = folder(t)
  for (let i = 0; i < MAX_PHOTOS + 2; i++) writeFileSync(join(dir, i.toString(16).padStart(16, '0') + '.jpg'), jpeg(String(i)))
  const loaded = loadPhotos(dir)
  assert.equal(loaded.assets.size, MAX_PHOTOS)
  assert.equal(loaded.skipped, 2)
  assert.equal(loadPhotos(join(dir, 'missing')).assets.size, 0)
})

test('injects only a bounded count and keeps the served root attributes in place', () => {
  const proof = html.replace('<main>', '<main id="proof-trial">')
  assert.match(withPhotos(proof, 3), /<main id="proof-trial" data-photos="3">/)
  assert.match(withPhotos(html, 1), /<main data-photos="1">/)
  for (const bad of [0, -1, 1.5, 49, '2', NaN]) assert.equal(withPhotos(html, bad), html)
})

test('adding converts through the injected converter, names by content and rejects non-JPEG output', t => {
  const dir = folder(t), source = folder(t)
  writeFileSync(join(source, 'IMG_0001.HEIC'), 'heic')
  writeFileSync(join(source, 'notes.txt'), 'text')
  const convert = (from, out) => {
    if (from.endsWith('.txt')) return writeFileSync(out, 'not an image')
    writeFileSync(out, jpeg('converted'))
  }
  const results = addPhotos([join(source, 'IMG_0001.HEIC'), join(source, 'notes.txt'), join(source, 'missing.jpg')],
    { folder: dir, convert })
  assert.deepEqual(results, [['IMG_0001.HEIC', true], ['notes.txt', false], ['missing.jpg', false]])
  const names = listPhotos(dir)
  assert.equal(names.length, 1)
  assert.match(names[0], /^[0-9a-f]{16}\.jpg$/)
  assert.ok(isJpeg(readFileSync(join(dir, names[0]))))
  assert.deepEqual(addPhotos([join(source, 'IMG_0001.HEIC')], { folder: dir, convert }), [['IMG_0001.HEIC', true]])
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

test('the plain screen serves photos only to the TV with an image policy', () => {
  const local = '10.0.0.1', tv = '10.0.0.2'
  const photos = { assets: new Map([['/photos/0', ['image/jpeg', jpeg('p')]]]) }
  const serve = screen(local, tv, { photos })
  function get(url, remoteAddress = tv) {
    let status, headers, body
    serve({ url, method: 'GET', headers: { host: local + ':8754' }, socket: { remoteAddress } },
      { writeHead(code, h) { status = code; headers = h }, end(data) { body = data } })
    return { status, headers, body }
  }
  const page = get('/')
  assert.match(page.body.toString(), /<main data-photos="1">/)
  assert.match(page.headers['Content-Security-Policy'], /img-src 'self'/)
  const photo = get('/photos/0')
  assert.equal(photo.status, 200)
  assert.equal(photo.headers['Content-Type'], 'image/jpeg')
  assert.equal(photo.headers['Cache-Control'], 'private, max-age=900')
  assert.equal(get('/photos/0', '10.0.0.9').status, 404)
  assert.equal(get('/photos/1').status, 404)
})

test('the signed grid serves photos behind the same TV, TLS and host checks', async () => {
  const host = 'tv.example.test:8754', tv = '192.0.2.10'
  const photos = { assets: new Map([['/photos/0', ['image/jpeg', jpeg('p')]]]) }
  const serve = gridHandler(host, tv, {}, () => {}, { photos })
  async function get(url, { encrypted = true, remoteAddress = tv, hostHeader = host } = {}) {
    const headers = {}
    let status = 200, body
    await serve({ url, method: 'GET', headers: { host: hostHeader }, socket: { encrypted, remoteAddress } }, {
      setHeader(k, v) { headers[k.toLowerCase()] = v }, writeHead(code) { status = code }, end(data) { body = data }
    })
    return { status, headers, body }
  }
  const page = await get('/')
  assert.match(page.body, /<main id="proof-trial" data-photos="1">/)
  assert.match(page.headers['content-security-policy'], /img-src 'self'/)
  const photo = await get('/photos/0')
  assert.equal(photo.headers['content-type'], 'image/jpeg')
  assert.ok(isJpeg(photo.body))
  for (const wrong of [{ encrypted: false }, { remoteAddress: '192.0.2.11' }, { hostHeader: 'other.test:8754' }]) {
    assert.equal((await get('/photos/0', wrong)).status, 404)
  }
  const plain = gridHandler(host, tv, {}, () => {})
  let body
  await plain({ url: '/', method: 'GET', headers: { host }, socket: { encrypted: true, remoteAddress: tv } },
    { setHeader() {}, writeHead() {}, end(data) { body = data } })
  assert.doesNotMatch(body, /data-photos/)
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
