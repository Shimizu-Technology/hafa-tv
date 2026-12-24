import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, before, after } from 'node:test'
import {
  StartupError,
  authority,
  closeServer,
  localAddress,
  peerInSubnet,
  readTLS,
  validateTLS,
} from './lan-tls.mjs'

let root, tlsDir

before(() => {
  root = mkdtempSync(join(tmpdir(), 'ht-lan-tls-'))
  tlsDir = join(root, 'tls')
  mkdirSync(tlsDir, { mode: 0o750 })
  const config = join(tlsDir, 'openssl.cnf')
  writeFileSync(
    config,
    '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=games.example.test\n[ext]\nsubjectAltName=DNS:games.example.test\n',
  )
  execFileSync('openssl', [
    'req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1',
    '-out', join(tlsDir, 'cert.pem'),
    '-keyout', join(tlsDir, 'key.pem'),
  ], { stdio: 'ignore' })
  const identity = join(tlsDir, 'identity.pem')
  writeFileSync(
    identity,
    Buffer.concat([readFileSync(join(tlsDir, 'cert.pem')), readFileSync(join(tlsDir, 'key.pem'))]),
  )
  chmodSync(identity, 0o640)
})

after(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

test('peerInSubnet checks IPv4 subnet membership strictly', () => {
  assert.equal(peerInSubnet('192.0.2.10', '255.255.255.0', '192.0.2.42'), true)
  assert.equal(peerInSubnet('192.0.2.10', '255.255.255.0', '192.0.2.10'), true)
  assert.equal(peerInSubnet('192.0.2.10', '255.255.255.0', '192.0.3.42'), false)
  assert.equal(peerInSubnet('192.0.2.10', '255.255.255.0', '::1'), false)
  assert.equal(peerInSubnet('192.0.2.10', '255.255.255.0', '::ffff:192.0.2.42'), false)
  assert.equal(peerInSubnet('192.0.2.10', '0.0.0.0', '192.0.2.42'), false)
  assert.equal(peerInSubnet('192.0.2.10', '255.255.255.0', undefined), false)
})

test('localAddress resolves loopback and rejects missing interfaces', () => {
  const iface = process.platform === 'darwin' ? 'lo0' : 'lo'
  const addr = localAddress(iface)
  assert.equal(addr.address, '127.0.0.1')
  assert.equal(addr.family, 'IPv4')
  assert.throws(() => localAddress('nonexistent-iface-99'), error => {
    assert.ok(error instanceof StartupError)
    assert.equal(error.message, 'unavailable-interface')
    return true
  })
})

test('readTLS and validateTLS enforce permissions, symlinks, hardlinks, size, and host match', () => {
  const uid = process.geteuid()
  const gid = process.getegid()
  const pem = readTLS({ tlsDirectory: tlsDir, tlsUid: uid, tlsGid: gid })
  const tls = validateTLS(pem, 'games.example.test')
  assert.equal(tls.minVersion, 'TLSv1.2')

  assert.throws(() => validateTLS(pem, 'other.example.test'), { message: 'invalid-tls-pair' })
  assert.throws(() => readTLS({ tlsDirectory: tlsDir, tlsUid: uid + 1, tlsGid: gid }), { message: 'invalid-tls-directory' })

  const badDir = join(root, 'bad-mode')
  mkdirSync(badDir, { mode: 0o755 })
  assert.throws(() => readTLS({ tlsDirectory: badDir, tlsUid: uid, tlsGid: gid }), { message: 'invalid-tls-directory' })

  const symDir = join(root, 'sym-dir')
  symlinkSync(tlsDir, symDir)
  assert.throws(() => readTLS({ tlsDirectory: symDir, tlsUid: uid, tlsGid: gid }), { message: 'invalid-tls-directory' })

  const linkDir = join(root, 'link-test')
  mkdirSync(linkDir, { mode: 0o750 })
  const idPath = join(linkDir, 'identity.pem')
  writeFileSync(idPath, pem, { mode: 0o640 })
  linkSync(idPath, join(linkDir, 'extra-link'))
  assert.throws(() => readTLS({ tlsDirectory: linkDir, tlsUid: uid, tlsGid: gid }), { message: 'invalid-tls-file' })
})

test('authority validates hostnames and ports', () => {
  const origin = authority('games.example.test', 8756)
  assert.equal(origin.origin, 'https://games.example.test:8756')
  assert.throws(() => authority('Games.Example.Test', 8756), { message: 'invalid-control-address' })
  assert.throws(() => authority('games.example.test', 70000, 'invalid-games-address'), { message: 'invalid-games-address' })
  assert.throws(() => authority('-bad.test', 8756), { message: 'invalid-control-address' })
})

test('closeServer destroys open sockets and closes promptly', async () => {
  const sockets = new Set()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.listen({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const client = createConnection({ host: '127.0.0.1', port: server.address().port })
  await once(client, 'connect')
  const closed = once(client, 'close')
  await closeServer(server, sockets)
  await closed
  assert.equal(server.listening, false)
})
