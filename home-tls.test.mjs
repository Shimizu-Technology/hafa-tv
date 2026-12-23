import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:https'
import { homeTLS, reloadTLS } from './home-tls.mjs'

test('renewal keeps the old TLS context until the matching key and chain arrive', t => {
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-home-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const NAME = 'placeholder.shimizu-technology.com'
  const config = join(dir, 'openssl.cnf')
  writeFileSync(config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:' + NAME + '\n')
  function issue(id) {
    const CERT = join(dir, id + '.crt'), KEY = join(dir, id + '.key')
    execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
      '-subj', '/CN=' + NAME, '-out', CERT, '-keyout', KEY], { stdio: 'ignore' })
    for (const path of [CERT, KEY]) chmodSync(path, 0o600)
    return { NAME, CERT, KEY }
  }
  const env = issue('first'), renewal = issue('second')
  const initial = homeTLS(env)
  const server = createServer(initial)
  const notices = [], swaps = []
  const reload = reloadTLS({ setSecureContext(options) {
    server.setSecureContext(options)
    swaps.push(options)
  } }, env, initial, label => notices.push(label))
  reload()
  copyFileSync(renewal.CERT, env.CERT)
  reload()
  reload()
  assert.deepEqual(notices, ['tlsRetained'])
  assert.equal(swaps.length, 0)
  copyFileSync(renewal.KEY, env.KEY)
  reload()
  reload()
  assert.deepEqual(notices, ['tlsRetained', 'tlsReloaded'])
  assert.equal(swaps.length, 1)
  assert(swaps[0].cert.equals(homeTLS(renewal).cert))
  chmodSync(env.KEY, 0o644)
  reload()
  assert.equal(notices.at(-1), 'tlsRetained')
  assert.equal(swaps.length, 1)
})
