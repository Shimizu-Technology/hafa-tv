import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs, { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { parseManifest } from '../published-manifest.mjs'
import { syntheticJpeg, syntheticPhotoId } from '../published.fixture.mjs'
import { hash, token } from './devices.mjs'
import { preparedJpeg } from './photo-files.mjs'
import { startControl } from './server.mjs'
import { computeExpiry } from './settings.mjs'

let root, tlsDirectory
let fixtureIndex = 0

before(() => {
  root = mkdtempSync(join(tmpdir(), 'ht-settings-'))
  tlsDirectory = join(root, 'tls')
  mkdirSync(tlsDirectory, { mode: 0o750 })
  const config = join(tlsDirectory, 'openssl.cnf')
  writeFileSync(config, '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\n')
  execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1', '-out', join(tlsDirectory, 'cert.pem'), '-keyout', join(tlsDirectory, 'key.pem')],
  { stdio: 'ignore' })
  const identity = join(tlsDirectory, 'identity.pem')
  writeFileSync(identity, Buffer.concat(['cert.pem', 'key.pem'].map(name => readFileSync(join(tlsDirectory, name)))))
  chmodSync(identity, 0o640)
})

after(() => { if (root) rmSync(root, { recursive: true, force: true }) })

function photoConfiguration(overrides = {}) {
  const index = ++fixtureIndex
  const fixtureRoot = realpathSync(root)
  const publishedDir = join(fixtureRoot, 'published-' + index)
  const statusDir = join(fixtureRoot, 'status-' + index)
  for (const dir of [publishedDir, statusDir]) {
    mkdirSync(dir)
    chmodSync(dir, 0o750)
  }
  return {
    state: join(fixtureRoot, 'state-' + index),
    name: 'localhost',
    port: 0,
    interface: process.platform === 'darwin' ? 'lo0' : 'lo',
    tlsDirectory,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    publishedDir,
    statusDir,
    sharedGid: process.getegid(),
    statusUid: process.geteuid(),
    ...overrides
  }
}

function cleanJpeg(number = 0) {
  const original = syntheticJpeg()
  const sof = original.indexOf(Buffer.from([0xff, 0xc0]))
  const jpeg = Buffer.concat([original.subarray(0, 20), original.subarray(sof)])
  const qt = jpeg.indexOf(Buffer.from([0xff, 0xdb]))
  jpeg[qt + 5] = 1 + (number % 255)
  jpeg[qt + 6] = 1 + Math.floor(number / 255)
  assert.ok(preparedJpeg(jpeg))
  return jpeg
}

function actor() {
  return { id: randomUUID(), browser: '__Host-hafa=' + token() }
}

function client(control) {
  const origin = new URL(control.origin)
  function http(path, { method = 'GET', cookie, body, headers = {} } = {}) {
    const bytes = body === undefined ? undefined : JSON.stringify(body)
    const req = request({
      host: '127.0.0.1',
      port: control.port,
      path,
      method,
      rejectUnauthorized: false,
      headers: Object.fromEntries(Object.entries({
        Host: origin.host,
        ...(cookie && { Cookie: cookie }),
        ...(method === 'POST' && { Origin: origin.origin, 'Content-Type': 'application/json' }),
        ...(bytes !== undefined && { 'Content-Length': Buffer.byteLength(bytes) }),
        ...headers
      }).filter(([, value]) => value !== undefined))
    })
    return new Promise((resolve, reject) => {
      req.on('error', reject)
      req.on('response', async response => {
        try {
          const parts = []
          for await (const part of response) parts.push(part)
          const text = Buffer.concat(parts).toString()
          resolve({
            status: response.statusCode,
            headers: response.headers,
            text,
            data: text && response.headers['content-type'] === 'application/json' ? JSON.parse(text) : null
          })
        } catch (error) { reject(error) }
      })
      req.end(bytes)
    })
  }
  const post = (path, body, cookie, headers) => http(path, { method: 'POST', cookie, body, headers })
  return { http, post }
}

function published(config) {
  return parseManifest(readFileSync(join(config.publishedDir, 'manifest.json')))
}

function overrideFileOperation(t, name, wrap) {
  const mock = t.mock.method(fs, name, wrap(fs[name]))
  syncBuiltinESMExports()
  t.after(() => {
    mock.mock.restore()
    syncBuiltinESMExports()
  })
}

async function seed(config, { photos = 0, owner, secondOwner, member, now } = {}) {
  const initial = await startControl({ ...config, private: true }, { now })
  await initial.close()
  const db = new DatabaseSync(join(config.state, 'control.sqlite'))
  try {
    const rows = []
    const dir = join(config.state, 'photos')
    const add = db.prepare('INSERT INTO photos VALUES (?, ?, ?, ?, ?, 1, NULL, ?)')
    for (let i = 0; i < photos; i++) {
      const id = syntheticPhotoId(i + 1)
      add.run(id, 'shown', 'fixture', hash(id), i + 1, i + 1)
      const jpeg = cleanJpeg(i)
      for (const suffix of ['.jpg', '.thumb.jpg']) writeFileSync(join(dir, id + suffix), jpeg, { mode: 0o600 })
      rows.push({ id, state: 'shown', version: 1, added: i + 1 })
    }
    const time = now ? now() : Date.now()
    for (const [device, role] of [[owner, 'owner'], [secondOwner, 'owner'], [member, 'member']]) {
      if (!device) continue
      db.prepare("INSERT INTO devices (id, name, role, token_hash, state, created, last_seen) VALUES (?, 'Test device', ?, ?, 'active', ?, ?)")
        .run(device.id, role, hash(device.browser.slice('__Host-hafa='.length)), time, time)
    }
    return rows
  } finally {
    db.close()
  }
}

test('member cannot set speed, while owners set 5..60 whole seconds and invalid values are rejected', async t => {
  const config = photoConfiguration()
  const owner = actor()
  const member = actor()
  await seed(config, { owner, member })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  const ownerInitial = await f.http('/api/settings', { cookie: owner.browser })
  assert.equal(ownerInitial.status, 200)
  assert.equal(ownerInitial.data.seconds, 8)
  assert.equal(ownerInitial.data.secondsVersion, 1)
  assert.equal(ownerInitial.data.message, null)
  assert.equal(ownerInitial.data.messageVersion, 1)
  assert.equal(ownerInitial.data.published, true)

  const memberInitial = await f.http('/api/settings', { cookie: member.browser })
  assert.equal(memberInitial.status, 200)
  assert.equal('seconds' in memberInitial.data, false)
  assert.equal('secondsVersion' in memberInitial.data, false)
  assert.equal(memberInitial.data.message, null)

  // Member attempting to set speed is refused with 403 and leaves manifest/DB untouched.
  const denied = await f.post('/api/settings/speed', { seconds: 15, version: 1 }, member.browser)
  assert.deepEqual([denied.status, denied.data], [403, { error: 'access-denied' }])
  assert.equal(published(config).seconds, 8)

  // Invalid speeds: 4, 61, 5.5, "12", null, NaN.
  for (const bad of [4, 61, 5.5, '12', null, true, 0, -5]) {
    const reply = await f.post('/api/settings/speed', { seconds: bad, version: 1 }, owner.browser)
    assert.deepEqual([reply.status, reply.data], [400, { error: 'invalid-seconds' }], `bad speed ${String(bad)}`)
  }
  assert.equal(published(config).seconds, 8)

  // Boundary values 5 and 60 succeed and publish to manifest immediately.
  const min = await f.post('/api/settings/speed', { seconds: 5, version: 1 }, owner.browser)
  assert.equal(min.status, 200)
  assert.equal(min.data.seconds, 5)
  assert.equal(min.data.secondsVersion, 2)
  assert.equal(min.data.published, true)
  assert.equal(published(config).seconds, 5)

  const max = await f.post('/api/settings/speed', { seconds: 60, version: 2 }, owner.browser)
  assert.equal(max.status, 200)
  assert.equal(max.data.seconds, 60)
  assert.equal(max.data.secondsVersion, 3)
  assert.equal(published(config).seconds, 60)
})

test('message validation refuses 121 characters, spaces-only, control chars, bad expiry; accepts 120 emoji and literal markup', async t => {
  let time = Date.parse('2026-12-23T04:00:00Z') // 2:00 PM Guam
  const now = () => time
  const config = photoConfiguration()
  const owner = actor()
  const member = actor()
  await seed(config, { owner, member, now })
  const control = await startControl(config, { now })
  t.after(() => control.close())
  const f = client(control)

  // 121 ASCII chars and 121 emoji are refused with message-too-long, not truncated.
  for (const long of ['W'.repeat(121), '😀'.repeat(121)]) {
    const reply = await f.post('/api/settings/message', { text: long, expiry: 'midnight', version: 1 }, member.browser)
    assert.deepEqual([reply.status, reply.data], [400, { error: 'message-too-long' }])
  }

  // Only spaces / line breaks refused.
  for (const empty of ['', '   ', '\r\n \n  ']) {
    const reply = await f.post('/api/settings/message', { text: empty, expiry: 'midnight', version: 1 }, member.browser)
    assert.deepEqual([reply.status, reply.data], [400, { error: 'message-empty' }])
  }

  // Control characters and text-direction overrides refused.
  for (const bad of ['hi\u0000there', 'hi\tthere', 'hi\u001b[31m', 'hi\u007fthere', 'hi\u0085there', '\u202eabc', 'a\u2066b\u2069', 'a\u200fb', '\u200b\u200d']) {
    const reply = await f.post('/api/settings/message', { text: bad, expiry: 'midnight', version: 1 }, member.browser)
    assert.deepEqual([reply.status, reply.data], [400, { error: 'invalid-message' }], JSON.stringify(bad))
  }

  // Unknown expiry refused.
  for (const badExpiry of ['', '2h', '30d', null, 123]) {
    const reply = await f.post('/api/settings/message', { text: 'Hello', expiry: badExpiry, version: 1 }, member.browser)
    assert.deepEqual([reply.status, reply.data], [400, { error: 'invalid-expiry' }])
  }
  assert.equal(published(config).message, null)

  // Member posts 120 emoji -> accepted as 120 code points and published.
  const emoji120 = '😀'.repeat(120)
  const posted = await f.post('/api/settings/message', { text: emoji120, expiry: 'midnight', version: 1 }, member.browser)
  assert.equal(posted.status, 200)
  assert.equal(posted.data.message.text, emoji120)
  assert.equal(posted.data.message.until, Date.parse('2026-12-23T14:00:00Z')) // 12:00 AM Dec 24 Guam
  assert.equal(posted.data.messageVersion, 2)
  assert.deepEqual(published(config).message, { text: emoji120, until: Date.parse('2026-12-23T14:00:00Z') })

  // Owner replaces with markup and mixed whitespace -> trimmed, collapsed, NFC, markup preserved as literal text.
  const markup = '  <b>Dinner</b>\n\n  <script>alert(1)</script>  a\u030a  '
  const expectedText = '<b>Dinner</b> <script>alert(1)</script> å'
  const replaced = await f.post('/api/settings/message', { text: markup, expiry: '1h', version: 2 }, owner.browser)
  assert.equal(replaced.status, 200)
  assert.equal(replaced.data.message.text, expectedText)
  assert.equal(replaced.data.message.until, time + 3_600_000)
  assert.equal(published(config).message.text, expectedText)

  // Member clears owner's message -> cleared immediately in manifest.
  const cleared = await f.post('/api/settings/message/clear', { version: 3 }, member.browser)
  assert.equal(cleared.status, 200)
  assert.equal(cleared.data.message, null)
  assert.equal(cleared.data.messageVersion, 4)
  assert.equal(published(config).message, null)
})

test('expiry options compute Guam times and nothing republishes at expiry until the next ordinary publish', async t => {
  // 2026-12-23T13:50:00Z = 2026-12-23 23:50:00+10:00 (10 minutes before midnight in Guam).
  const nearMidnight = Date.parse('2026-12-23T13:50:00Z')
  assert.equal(computeExpiry('midnight', nearMidnight), Date.parse('2026-12-23T14:00:00Z'))
  // Exact midnight in Guam advances to next midnight (24h later), never 0ms.
  assert.equal(computeExpiry('midnight', Date.parse('2026-12-23T14:00:00Z')), Date.parse('2026-12-24T14:00:00Z'))
  assert.equal(computeExpiry('1h', nearMidnight), nearMidnight + 3_600_000)
  assert.equal(computeExpiry('4h', nearMidnight), nearMidnight + 4 * 3_600_000)
  assert.equal(computeExpiry('3d', nearMidnight), nearMidnight + 3 * 86_400_000)
  assert.equal(computeExpiry('7d', nearMidnight), nearMidnight + 7 * 86_400_000)

  let time = Date.parse('2026-12-23T04:00:00Z') // 2:00 PM Guam
  const now = () => time
  const config = photoConfiguration()
  const owner = actor()
  await seed(config, { owner, now })
  const control = await startControl(config, { now })
  t.after(() => control.close())
  const f = client(control)

  const posted = await f.post('/api/settings/message', { text: 'Short note', expiry: '1h', version: 1 }, owner.browser)
  assert.equal(posted.status, 200)
  const beforeExpiry = published(config)
  assert.equal(beforeExpiry.message.text, 'Short note')

  // Advance past expiry (still same Guam day) and wait across the 1s maintenance timer.
  time += 2 * 3_600_000
  await delay(1_200)
  const afterExpiry = published(config)
  assert.equal(afterExpiry.revision, beforeExpiry.revision, 'nothing republishes at expiry')
  assert.equal(afterExpiry.setId, beforeExpiry.setId)

  // GET /api/settings reports no active message and published: true (TV already drops expired messages).
  const read = await f.http('/api/settings', { cookie: owner.browser })
  assert.equal(read.data.message, null)
  assert.equal(read.data.published, true)

  // Next ordinary publish (changing speed) leaves the expired message out.
  const sped = await f.post('/api/settings/speed', { seconds: 12, version: 1 }, owner.browser)
  assert.equal(sped.status, 200)
  const afterPublish = published(config)
  assert.equal(afterPublish.seconds, 12)
  assert.equal(afterPublish.message, null)
})

test('two people editing at once get 409 with current value, while speed and message versions stay independent', async t => {
  const config = photoConfiguration()
  const owner1 = actor()
  const owner2 = actor()
  const member = actor()
  await seed(config, { owner: owner1, secondOwner: owner2, member })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  // Speed and message edited at the same time with version 1 both succeed.
  const [speedReply, msgReply] = await Promise.all([
    f.post('/api/settings/speed', { seconds: 12, version: 1 }, owner1.browser),
    f.post('/api/settings/message', { text: 'From member', expiry: '4h', version: 1 }, member.browser)
  ])
  assert.equal(speedReply.status, 200)
  assert.equal(msgReply.status, 200)
  assert.equal(published(config).seconds, 12)
  assert.equal(published(config).message.text, 'From member')

  // Two people editing the message at once with version 2: one wins, one gets 409 with current.
  const [m1, m2] = await Promise.all([
    f.post('/api/settings/message', { text: 'First edit', expiry: '4h', version: 2 }, owner1.browser),
    f.post('/api/settings/message', { text: 'Second edit', expiry: '4h', version: 2 }, member.browser)
  ])
  const [winner, loser] = m1.status === 200 ? [m1, m2] : [m2, m1]
  assert.equal(winner.status, 200)
  assert.equal(loser.status, 409)
  assert.equal(loser.data.error, 'settings-changed')
  assert.equal(loser.data.current.message.text, winner.data.message.text)
  assert.equal(loser.data.current.messageVersion, 3)

  // Two owners editing speed at once with version 2: one wins, one gets 409 with current.
  const [s1, s2] = await Promise.all([
    f.post('/api/settings/speed', { seconds: 20, version: 2 }, owner1.browser),
    f.post('/api/settings/speed', { seconds: 30, version: 2 }, owner2.browser)
  ])
  const [sWinner, sLoser] = s1.status === 200 ? [s1, s2] : [s2, s1]
  assert.equal(sWinner.status, 200)
  assert.equal(sLoser.status, 409)
  assert.equal(sLoser.data.error, 'settings-changed')
  assert.equal(sLoser.data.current.seconds, sWinner.data.seconds)
  assert.equal(sLoser.data.current.secondsVersion, 3)
})

test('a publish that fails commits, reports published: false, and reconciles once publishing works again', async t => {
  const config = photoConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  let failManifest = true
  overrideFileOperation(t, 'renameSync', original => (from, to) => {
    if (failManifest && to === join(config.publishedDir, 'manifest.json')) {
      throw Object.assign(Error('test manifest publish failure'), { code: 'EIO' })
    }
    return original(from, to)
  })

  // Post fails to publish: DB commits, API returns published: false, manifest unchanged.
  const posted = await f.post('/api/settings/message', { text: 'Pending message', expiry: '4h', version: 1 }, owner.browser)
  assert.equal(posted.status, 200)
  assert.equal(posted.data.published, false)
  assert.equal(posted.data.message.text, 'Pending message')
  assert.equal(posted.data.messageVersion, 2)
  assert.equal(published(config).message, null)

  // Reading settings during reconciliation still reports published: false.
  const whileFailing = await f.http('/api/settings', { cookie: owner.browser })
  assert.equal(whileFailing.status, 200)
  assert.equal(whileFailing.data.published, false)
  assert.equal(whileFailing.data.message.text, 'Pending message')

  // Allow publishing again: reconcile retries and publishes automatically.
  failManifest = false
  for (let i = 0; i < 60 && !published(config).message; i++) await delay(25)
  assert.equal(published(config).message?.text, 'Pending message')
  for (let i = 0; i < 20; i++) {
    const check = await f.http('/api/settings', { cookie: owner.browser })
    if (check.data.published) break
    await delay(25)
  }
  const afterRecover = await f.http('/api/settings', { cookie: owner.browser })
  assert.equal(afterRecover.data.published, true)

  // Same for Clear: published: false until reconcile finishes.
  failManifest = true
  const cleared = await f.post('/api/settings/message/clear', { version: 2 }, owner.browser)
  assert.equal(cleared.status, 200)
  assert.equal(cleared.data.published, false)
  assert.equal(cleared.data.message, null)
  assert.equal(published(config).message?.text, 'Pending message')

  failManifest = false
  for (let i = 0; i < 60 && published(config).message !== null; i++) await delay(25)
  assert.equal(published(config).message, null)
  const afterClearRecover = await f.http('/api/settings', { cookie: owner.browser })
  assert.equal(afterClearRecover.data.published, true)
})

test('a hide and a message in the same millisecond preserve both changes in the manifest', async t => {
  const fixed = Date.parse('2026-12-23T04:00:00.000Z')
  const now = () => fixed
  const config = photoConfiguration()
  const owner = actor()
  const [p1, p2, p3] = await seed(config, { photos: 3, owner, now })
  let step2Manifest = null
  const control = await startControl(config, {
    now,
    photoCheckpoint(step) {
      if (step === 2) step2Manifest = published(config)
    }
  })
  t.after(() => control.close())
  const f = client(control)

  // Message first, then hide in the exact same ms: removal step must keep the message and speed.
  assert.equal((await f.post('/api/settings/speed', { seconds: 15, version: 1 }, owner.browser)).status, 200)
  assert.equal((await f.post('/api/settings/message', { text: 'Stay on TV', expiry: '4h', version: 1 }, owner.browser)).status, 200)
  const beforeHide = published(config)
  step2Manifest = null
  assert.equal((await f.post('/api/photos/' + p1.id + '/hide', { version: 1 }, owner.browser)).status, 200)
  assert.ok(step2Manifest, 'hide ran pre-commit removal publish')
  assert.equal(step2Manifest.photos.includes(p1.id), false)
  assert.equal(step2Manifest.seconds, 15, 'removal step preserves speed')
  assert.equal(step2Manifest.message?.text, 'Stay on TV', 'removal step preserves message')
  const afterHide = published(config)
  assert.equal(afterHide.photos.includes(p1.id), false)
  assert.equal(afterHide.photos.length, 2)
  assert.equal(afterHide.seconds, 15)
  assert.equal(afterHide.message?.text, 'Stay on TV')
  assert.ok(afterHide.revision > beforeHide.revision)

  // Concurrent hide and message replace in the exact same ms: both land cleanly.
  const [hideReply, msgReply] = await Promise.all([
    f.post('/api/photos/' + p2.id + '/hide', { version: 1 }, owner.browser),
    f.post('/api/settings/message', { text: 'Updated same second', expiry: '4h', version: 2 }, owner.browser)
  ])
  assert.equal(hideReply.status, 200)
  assert.equal(msgReply.status, 200)
  const finalManifest = published(config)
  assert.deepEqual(finalManifest.photos, [p3.id])
  assert.equal(finalManifest.seconds, 15)
  assert.equal(finalManifest.message?.text, 'Updated same second')
  assert.ok(finalManifest.revision > afterHide.revision)
})

test('server restart keeps both speed and message, and an old database without the settings table upgrades cleanly', async t => {
  const time = Date.parse('2026-12-23T04:00:00Z')
  const now = () => time
  const config = photoConfiguration()
  const owner = actor()
  await seed(config, { photos: 1, owner, now })

  // Drop the settings table to simulate an old pre-p4.08 database.
  const db = new DatabaseSync(join(config.state, 'control.sqlite'))
  try { db.exec('DROP TABLE settings') } finally { db.close() }

  // First start upgrades the old database cleanly with default settings.
  const first = await startControl(config, { now })
  const f1 = client(first)
  const initial = await f1.http('/api/settings', { cookie: owner.browser })
  assert.equal(initial.status, 200)
  assert.equal(initial.data.seconds, 8)
  assert.equal(initial.data.message, null)

  assert.equal((await f1.post('/api/settings/speed', { seconds: 25, version: 1 }, owner.browser)).status, 200)
  assert.equal((await f1.post('/api/settings/message', { text: 'Persists across restart', expiry: '3d', version: 1 }, owner.browser)).status, 200)
  await first.close()

  // Restart keeps both speed and message in DB and manifest.
  const restarted = await startControl(config, { now })
  t.after(() => restarted.close())
  const f2 = client(restarted)
  const afterRestart = await f2.http('/api/settings', { cookie: owner.browser })
  assert.equal(afterRestart.status, 200)
  assert.equal(afterRestart.data.seconds, 25)
  assert.equal(afterRestart.data.secondsVersion, 2)
  assert.equal(afterRestart.data.message.text, 'Persists across restart')
  assert.equal(afterRestart.data.messageVersion, 2)
  assert.equal(afterRestart.data.published, true)
  const m = published(config)
  assert.equal(m.seconds, 25)
  assert.equal(m.message?.text, 'Persists across restart')
})

test('cross-site writes and bad origins are refused on settings routes', async t => {
  const config = photoConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  for (const [path, body] of [
    ['/api/settings/speed', { seconds: 15, version: 1 }],
    ['/api/settings/message', { text: 'Cross site', expiry: '1h', version: 1 }],
    ['/api/settings/message/clear', { version: 1 }]
  ]) {
    const wrongOrigin = await f.post(path, body, owner.browser, { Origin: 'https://evil.invalid' })
    assert.equal(wrongOrigin.status, 403)
    const missingOrigin = await f.post(path, body, owner.browser, { Origin: undefined })
    assert.equal(missingOrigin.status, 403)
    const crossSite = await f.post(path, body, owner.browser, { 'Sec-Fetch-Site': 'cross-site' })
    assert.equal(crossSite.status, 403)
  }
  assert.equal(published(config).seconds, 8)
  assert.equal(published(config).message, null)
})

test('a stuck update never stops a photo being hidden, and other changes wait until it clears', async t => {
  const config = photoConfiguration()
  const owner = actor()
  const member = actor()
  const [photo, kept] = await seed(config, { photos: 2, owner, member })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  // The manifest gets there, then the clean-up after it keeps failing.
  let failing = true
  overrideFileOperation(t, 'readdirSync', original => (path, ...rest) => {
    if (failing && path === config.publishedDir) throw Object.assign(Error('test clean-up failure'), { code: 'EIO' })
    return original(path, ...rest)
  })
  const posted = await f.post('/api/settings/message', { text: 'Dinner at 6', expiry: '4h', version: 1 }, member.browser)
  assert.deepEqual([posted.status, posted.data.published], [200, false])
  assert.equal(published(config).message.text, 'Dinner at 6')
  assert.equal((await f.http('/api/settings', { cookie: owner.browser })).data.published, false)

  const hide = f.post('/api/photos/' + photo.id + '/hide', { version: 1 }, owner.browser)
  for (let i = 0; i < 40 && published(config).photos.length > 1; i++) await delay(25)
  assert.deepEqual(published(config).photos, [kept.id])
  assert.equal(published(config).message.text, 'Dinner at 6')

  for (const [path, body] of [
    ['/api/settings/speed', { seconds: 20, version: 1 }],
    ['/api/settings/message', { text: 'Again', expiry: '4h', version: 2 }],
    ['/api/settings/message/clear', { version: 2 }],
    ['/api/photos/' + photo.id + '/restore', { version: 2 }]
  ]) {
    const reply = await f.post(path, body, owner.browser)
    assert.deepEqual([reply.status, reply.data], [503, { error: 'photo-checking' }], path)
  }

  failing = false
  assert.equal((await hide).status, 200)
  assert.deepEqual(published(config).photos, [kept.id])
  assert.equal((await f.http('/api/settings', { cookie: owner.browser })).data.published, true)
})

test('Clear needs the current version, and versions must be whole numbers', async t => {
  const config = photoConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  await f.post('/api/settings/message', { text: 'Dinner at 6', expiry: '4h', version: 1 }, owner.browser)
  const stale = await f.post('/api/settings/message/clear', { version: 1 }, owner.browser)
  assert.equal(stale.status, 409)
  assert.equal(stale.data.current.message.text, 'Dinner at 6')
  for (const version of ['2', 2.5, 0, null, undefined]) {
    for (const [path, body] of [
      ['/api/settings/speed', { seconds: 20 }],
      ['/api/settings/message', { text: 'Again', expiry: '4h' }],
      ['/api/settings/message/clear', {}]
    ]) {
      const reply = await f.post(path, { ...body, version }, owner.browser)
      assert.deepEqual([reply.status, reply.data], [400, { error: 'invalid-version' }], path + ' ' + version)
    }
  }
  assert.equal(published(config).message.text, 'Dinner at 6')
})

test('the theme is saved, published and kept over a restart, and only the TV switch can change it', async t => {
  const config = photoConfiguration()
  const owner = actor()
  const member = actor()
  await seed(config, { owner, member })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const settings = async browser => (await f.http('/api/settings', { cookie: browser })).data

  const first = await settings(owner.browser)
  assert.deepEqual([first.theme, first.themeVersion], ['auto', 1])
  assert.equal('theme' in JSON.parse(readFileSync(join(config.publishedDir, 'manifest.json'), 'utf8')), false,
    'the usual theme leaves the shared file as it was')
  assert.equal('theme' in await settings(member.browser), false)
  assert.equal((await f.post('/api/settings/theme', { theme: 'none', version: 1 }, member.browser)).status, 403)
  for (const theme of ['snow', '', null, 3, ['christmas']]) {
    const bad = await f.post('/api/settings/theme', { theme, version: 1 }, owner.browser)
    assert.deepEqual([bad.status, bad.data.error], [400, 'invalid-theme'])
  }

  const saved = await f.post('/api/settings/theme', { theme: 'christmas', version: 1 }, owner.browser)
  assert.deepEqual([saved.status, saved.data.theme, saved.data.themeVersion, saved.data.published], [200, 'christmas', 2, true])
  assert.equal(published(config).theme, 'christmas')
  const late = await f.post('/api/settings/theme', { theme: 'none', version: 1 }, owner.browser)
  assert.deepEqual([late.status, late.data.current.theme], [409, 'christmas'])
  assert.equal(published(config).theme, 'christmas')

  // The speed is a change of its own and leaves the theme alone.
  assert.equal((await f.post('/api/settings/speed', { seconds: 12, version: 1 }, owner.browser)).status, 200)
  assert.equal(published(config).theme, 'christmas')

  await control.close()
  const again = await startControl(config)
  t.after(() => again.close())
  const after = (await client(again).http('/api/settings', { cookie: owner.browser })).data
  assert.deepEqual([after.theme, after.themeVersion, after.published], ['christmas', 2, true])

  const f2 = client(again)
  const newYear = await f2.post('/api/settings/theme', { theme: 'newyear', version: 2 }, owner.browser)
  assert.deepEqual([newYear.status, newYear.data.theme, published(config).theme], [200, 'newyear', 'newyear'])

  // Another version of the server left a theme this one doesn't know: it goes by the date, and can be changed as ever.
  await again.close()
  const db = new DatabaseSync(join(config.state, 'control.sqlite'))
  db.exec("UPDATE home_theme SET theme = 'fromlater', version = 9")
  db.close()
  const manifest = join(config.publishedDir, 'manifest.json')
  writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('newyear', 'fromlater'))
  const older = await startControl(config)
  t.after(() => older.close())
  const f3 = client(older)
  const found = (await f3.http('/api/settings', { cookie: owner.browser })).data
  assert.deepEqual([found.theme, found.themeVersion, found.published, published(config).theme], ['auto', 9, true, 'auto'])
  assert.deepEqual((await f3.post('/api/settings/theme', { theme: 'none', version: 9 }, owner.browser)).data.theme, 'none')
})
