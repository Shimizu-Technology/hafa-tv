import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const host = 'placeholder.shimizu-technology.com'
const address = '192.0.2.11'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'synthetic-keeper-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, 'acme/certificates')
  for (const path of [folder, join(root, 'logs'), join(root, 'secrets')]) {
    mkdirSync(path, { recursive: true, mode: 0o700 })
  }
  const pair = join(folder, host)
  const file = (name, body, mode = 0o600) => {
    writeFileSync(join(root, name), body)
    chmodSync(join(root, name), mode)
  }
  const stub = (name, body) => file(name, '#!/bin/bash\nset -eu\n' + body + '\n', 0o700)
  // Accept the documentation range in this offline copy only.
  const script = readFileSync(new URL('./dns-cert-keeper.sh', import.meta.url), 'utf8')
  file('keeper', script.replace('  10.*|', '  192.0.2.*|10.*|'))
  file('secrets/cloudflare.env', 'HAFA_TV_HOST=' + host + '\nCF_DNS_API_TOKEN=synthetic\nCF_ZONE_ID=synthetic\n')
  if (process.platform === 'linux') stub('stat', `case "$2" in
    %Lp) /usr/bin/stat -c %a "$3" ;;
    '%Lp %l') /usr/bin/stat -c '%a %h' "$3" ;;
    '%Su %Lp') /usr/bin/stat -c '%U %a' "$3" ;;
    *) exit 1 ;;
  esac`)
  stub('ipconfig', 'echo ' + address)
  stub('curl', `cat >/dev/null
    case "$*" in
      *"-X GET "*) cat record ;;
      *"-X PUT "*) echo "$*" >> updates ;;
      *) exit 2 ;;
    esac`)
  stub('lego', `echo "$*" >> calls
    cp issued.crt "$PAIR.crt"
    cp issued.key "$PAIR.key"`)
  function issue(name, days) {
    execFileSync('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', String(days),
      '-subj', '/CN=' + host, '-out', name + '.crt', '-keyout', name + '.key'], { stdio: 'ignore' })
  }
  issue(join(root, 'issued'), 90)
  function run(proxied = false) {
    file('record', JSON.stringify({ result: [{ id: 'synthetic', content: address, proxied }] }))
    file('updates', '')
    file('calls', '')
    execFileSync('/bin/bash', ['keeper'], { cwd: root, timeout: 10000, env: {
      PATH: root + ':/usr/bin:/bin', HOME: root, HAFA_TV_ROOT: root, PAIR: pair, LEGO_BIN: join(root, 'lego')
    } })
    const read = name => readFileSync(join(root, name), 'utf8').trim()
    assert.doesNotMatch(read('logs/dns-cert.log'), /synthetic|192\.0\.2\.|shimizu-technology|PRIVATE KEY/)
    return { updates: read('updates'), calls: read('calls') }
  }
  return { root, folder, pair, run, issue }
}

test('keeper corrects a proxied record even at the current address and leaves a healthy pair alone', t => {
  const { pair, run, issue } = fixture(t)
  issue(pair, 90)
  const { updates, calls } = run(true)
  assert.match(updates, /-X PUT /)
  assert.match(updates, /"proxied":false/)
  assert.equal(calls, '')
  assert.deepEqual(run(), { updates: '', calls: '' })
})

test('keeper forces repair after interrupted cert and key writes, even with 90 days left', t => {
  const { root, pair, run, issue, folder } = fixture(t)
  issue(pair, 90)
  writeFileSync(pair + '.json', '{}')
  copyFileSync(join(root, 'issued.crt'), pair + '.crt')
  assert.match(run().calls, /^run .*--renew-force/)
  assert.equal(run().calls, '')
  rmSync(pair + '.key')
  assert.match(run().calls, /--renew-force/)
  rmSync(pair + '.crt')
  assert.match(run().calls, /--renew-force/)
  assert.ok(readdirSync(folder).some(name => name.startsWith(host + '.json.interrupted.')))
  assert.equal(run().calls, '')
})

test('keeper keeps ordinary renewal for a matching pair near expiry', t => {
  const { pair, run, issue } = fixture(t)
  issue(pair, 7)
  const { calls } = run()
  assert.match(calls, /^run .*--renew-days 30/)
  assert.doesNotMatch(calls, /--renew-force/)
  assert.equal(run().calls, '')
})
