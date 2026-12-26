// A made-up photo library, as the control server left it before "Recently deleted" existed.
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { syntheticJpeg } from '../published.fixture.mjs'

const schema = readFileSync(new URL('./photos-before.fixture.sql', import.meta.url), 'utf8')
export const sha256 = value => createHash('sha256').update(value).digest('hex')
export const photoId = number => sha256('made-up photo ' + number).slice(0, 32)
export const albumId = number => sha256('made-up album ' + number).slice(0, 32)

// Every number gives other bytes, without the note the synthetic photo carries.
export function plainJpeg(number = 0) {
  const original = syntheticJpeg()
  const jpeg = Buffer.concat([original.subarray(0, 20), original.subarray(original.indexOf(Buffer.from([0xff, 0xc0])))])
  const table = jpeg.indexOf(Buffer.from([0xff, 0xdb])) + 5
  jpeg[table] = 1 + number % 255
  jpeg[table + 1] = 1 + Math.floor(number / 255) % 255
  jpeg[table + 2] = 1 + Math.floor(number / 255 / 255)
  return jpeg
}

export function person(name, role = 'owner') {
  const token = randomBytes(32).toString('base64url')
  const id = sha256('made-up person ' + name).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5')
  return { id, name, role, cookie: '__Host-hafa=' + token, tokenHash: sha256(token) }
}

export function makeFolders() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ht-library-')))
  const folders = { root, state: join(root, 'state'), publishedDir: join(root, 'published'), statusDir: join(root, 'status') }
  mkdirSync(folders.state, { mode: 0o700 })
  mkdirSync(join(folders.state, 'photos'), { mode: 0o700 })
  for (const folder of [folders.publishedDir, folders.statusDir]) {
    mkdirSync(folder)
    chmodSync(folder, 0o750)
  }
  return folders
}

// What startControl needs to serve such a library over HTTPS on this computer only.
export function configuration({ root, state, publishedDir, statusDir }) {
  const tlsDirectory = join(root, 'tls')
  const gid = statSync(publishedDir).gid
  if (!existsSync(tlsDirectory)) {
    mkdirSync(tlsDirectory, { mode: 0o750 })
    const settings = join(root, 'openssl.cnf')
    writeFileSync(settings, '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\n')
    execFileSync('openssl', ['req', '-config', settings, '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '2',
      '-out', join(root, 'cert.pem'), '-keyout', join(root, 'key.pem')], { stdio: 'ignore' })
    const identity = join(tlsDirectory, 'identity.pem')
    writeFileSync(identity, ['cert.pem', 'key.pem'].map(name => readFileSync(join(root, name), 'utf8')).join(''))
    chmodSync(identity, 0o640)
  }
  return {
    state, publishedDir, statusDir, sharedGid: gid, statusUid: process.geteuid(),
    name: 'localhost', port: 0, interface: process.platform === 'darwin' ? 'lo0' : 'lo',
    tlsDirectory, tlsUid: process.geteuid(), tlsGid: gid
  }
}

export async function ask(control, someone, path, data, headers) {
  const raw = Buffer.isBuffer(data)
  const body = data === undefined || raw ? data : JSON.stringify(data)
  const origin = new URL(control.origin)
  const reply = await new Promise((resolve, reject) => request({
    host: '127.0.0.1', port: control.port, path, method: body === undefined ? 'GET' : 'POST', rejectUnauthorized: false, agent: false,
    headers: {
      Host: origin.host, Cookie: someone.cookie,
      ...(body !== undefined && { Origin: origin.origin, 'Content-Type': raw ? 'application/octet-stream' : 'application/json', 'Content-Length': Buffer.byteLength(body) }),
      ...headers
    }
  }, resolve).on('error', reject).end(body))
  const parts = []
  for await (const part of reply) parts.push(part)
  const bytes = Buffer.concat(parts)
  const readable = reply.headers['content-type'] === 'application/json' && !reply.headers['content-encoding']
  return { status: reply.statusCode, headers: reply.headers, bytes, data: readable ? JSON.parse(bytes) : null }
}

const states = ['shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'hidden', 'waiting', 'skipped']
const sources = ['upload', 'immich', 'import']

// `stateOf` picks each photo's state. By default seven in ten are shown.
export function oldLibrary({ state }, { count, people = [], albums = 4, now = Date.now(), picture = plainJpeg, stateOf = index => states[index % states.length] }) {
  const path = join(state, 'control.sqlite')
  writeFileSync(path, '', { mode: 0o600 })
  const db = new DatabaseSync(path)
  const photos = []
  try {
    db.exec('BEGIN;' + schema + `
      INSERT INTO tv_choice VALUES (1, 'all', 1);
      INSERT INTO settings VALUES (1, 8, 1, NULL, NULL, 1);
      INSERT INTO review_progress VALUES (1, NULL, NULL);
    `)
    const run = (sql, ...values) => db.prepare(sql).run(...values)
    for (const { id, name, role, tokenHash } of people) {
      run("INSERT INTO devices VALUES (?, ?, ?, ?, 'active', ?, ?)", id, name, role, tokenHash, now, now)
    }
    for (let index = 0; index < albums; index++) {
      run('INSERT INTO albums VALUES (?, ?, ?, ?, 1, ?)', albumId(index), 'Album ' + index, 'album ' + index, Number(index === 0), now)
    }
    const sender = index => people[index % people.length]?.id ?? null
    for (let index = 0; index < count; index++) {
      const id = photoId(index)
      const source = sources[index % sources.length]
      const actor = source === 'import' ? null : sender(index)
      const changed = index % 4 === 1
      const added = now - (count - index) * 3_600_000
      const bytes = picture(index)
      const photo = { id, state: stateOf(index), version: changed ? 3 : 1, added, source, actor }
      photos.push(photo)
      run('INSERT INTO photos VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, photo.state, source, sha256('source ' + index), added,
        photo.version, changed ? sender(index + 1) : actor, changed ? now : added)
      run('INSERT INTO events(actor, action, photo, created) VALUES (?, ?, ?, ?)', actor, source, id, added)
      run('INSERT INTO digests VALUES (?, ?, 0)', sha256('source ' + index), id)
      run('INSERT INTO digests VALUES (?, ?, 0)', sha256(bytes), id)
      for (let album = 0; album < albums; album++) {
        if (index % (album + 2) === 0 && ['shown', 'hidden'].includes(photo.state)) run('INSERT INTO album_photos VALUES (?, ?)', albumId(album), id)
      }
      if (index % 9 === 0) run('INSERT INTO photo_resends VALUES (?)', id)
      if (source === 'immich') {
        const item = sha256('library ' + index)
        run("INSERT INTO review_items VALUES (?, ?, ?, ?, 'approved', 2, NULL, ?, ?, ?)",
          [8, 4, 4, 4, 12].map((size, part) => item.slice([0, 8, 12, 16, 20][part], [0, 8, 12, 16, 20][part] + size)).join('-'),
          'sha1:' + item.slice(0, 40), added, added, id, actor, added)
      }
      if (source === 'upload' && actor) {
        run('INSERT INTO upload_receipts VALUES (?, ?, ?, ?, ?, ?)', actor, sha256('request ' + index).slice(0, 32),
          sha256('source ' + index), id, 'owner', added)
      }
      for (const suffix of ['.jpg', '.thumb.jpg']) {
        writeFileSync(join(state, 'photos', id + suffix), bytes, { mode: 0o600 })
      }
    }
    // One deleted for good long ago: only its fingerprint is left.
    run('INSERT INTO digests VALUES (?, NULL, 1)', sha256('deleted long ago'))
    db.exec('COMMIT')
  } finally { db.close() }
  return photos
}

export const hafaTv = { on: 'hafaTV', app: null, live: true, busy: false }

// The TV service's socket, answering what's on. `tv.reading` can change at any time, and
// `tv.down` makes it refuse to answer. It takes one action at a time, which is on its way until `tv.arrive()`.
export async function tvService(t, statusDir) {
  const tv = {
    reading: { ...hafaTv }, down: false, asked: 0, last: null,
    arrive(reading = hafaTv, result = {}) {
      Object.assign(tv.reading, reading, { busy: false })
      Object.assign(tv.last, { outcome: 'opened' }, result)
    }
  }
  const server = createServer(socket => {
    socket.on('error', () => {}).setEncoding('utf8').once('data', async line => {
      const { command, what, ticket } = JSON.parse(line)
      tv.asked++
      await tv.waits?.()
      if (tv.down || !['state', 'ask', 'go'].includes(command)) return socket.destroy()
      const { on, app, live, busy, age = 0, game } = tv.reading
      if (command === 'ask') {
        tv.wanted = what
        return socket.end(JSON.stringify({ ticket: { id: randomBytes(16).toString('hex'), what, question: true, on, app, left: 15_000 } }) + '\n')
      }
      if (command === 'go') {
        tv.last = { id: ticket, what: tv.wanted, outcome: 'working', pauseEnded: false, age: 0 }
        tv.reading.busy = true
        return socket.end(JSON.stringify({ result: tv.last }) + '\n')
      }
      socket.end(JSON.stringify({
        state: {
          reading: { on, app, age }, live, busy, actions: ['return', 'YouTube', 'Netflix'], pause: null, last: tv.last,
          ...(game ? { game } : {})
        }
      }) + '\n')
    })
  })
  await new Promise(resolve => server.listen(join(statusDir, 'tv.sock'), resolve))
  chmodSync(join(statusDir, 'tv.sock'), 0o660)
  t.after(() => new Promise(resolve => server.close(resolve)))
  return tv
}
