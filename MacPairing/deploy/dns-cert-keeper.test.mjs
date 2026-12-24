import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import {
  chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSecureContext } from 'node:tls'

const host = 'placeholder.shimizu-technology.com'
const controlHost = 'ctrl-unit.shimizu-technology.com'
const gamesHost = 'play-unit.shimizu-technology.com'
const awayHost = 'away-unit.shimizu-technology.com'
const address = '192.0.2.11'
const controlAddress = '192.0.2.12'
const awayAddress = '100.64.0.1'

function currentGroup() {
  return String(process.getgid())
}

function fixture(t, { withControl = false, withGames = false, away = null, extraEnv = {} } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-keeper-'))) // macOS keeps it behind a link.
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, 'acme/certificates')
  const controlTlsDir = join(root, 'shared/control-tls')
  for (const path of [folder, join(root, 'logs'), join(root, 'secrets')]) {
    mkdirSync(path, { recursive: true, mode: 0o700 })
  }
  mkdirSync(join(root, 'shared'), { recursive: true, mode: 0o755 })
  mkdirSync(controlTlsDir, { recursive: true, mode: 0o750 })
  chmodSync(controlTlsDir, 0o750)
  const gamesTlsDir = join(root, 'shared/games-tls')
  mkdirSync(gamesTlsDir, { mode: 0o750 })
  chmodSync(gamesTlsDir, 0o750)

  const pair = join(folder, host)
  const controlPair = join(folder, controlHost)
  const gamesPair = join(folder, gamesHost)
  const file = (name, body, mode = 0o600) => {
    writeFileSync(join(root, name), body)
    chmodSync(join(root, name), mode)
  }
  const stub = (name, body) => file(name, '#!/bin/bash\nset -eu\n' + body + '\n', 0o700)
  // Accept the documentation range in this offline copy only.
  const script = readFileSync(new URL('./dns-cert-keeper.sh', import.meta.url), 'utf8')
  file('keeper', script.replace('  10.*|', '  192.0.2.*|10.*|'))

  const secretsLines = [
    'HAFA_TV_HOST=' + host,
    'CF_DNS_API_TOKEN=synthetic',
    'CF_ZONE_ID=synthetic'
  ]
  if (withControl) {
    secretsLines.push('HAFA_CONTROL_HOST=' + controlHost)
    secretsLines.push('HAFA_CONTROL_TLS_DIR=' + controlTlsDir)
    secretsLines.push('HAFA_CONTROL_TLS_GROUP=' + currentGroup())
  }
  if (withGames) {
    secretsLines.push('HAFA_GAMES_HOST=' + gamesHost)
    secretsLines.push('HAFA_GAMES_TLS_DIR=' + gamesTlsDir)
    secretsLines.push('HAFA_GAMES_TLS_GROUP=' + currentGroup())
  }
  if (away) secretsLines.push('HAFA_CONTROL_AWAY_HOST=' + away)
  file('secrets/cloudflare.env', secretsLines.join('\n') + '\n')
  const tunnels = (...addresses) => file('interfaces', [
    'en0: flags=8863<UP> mtu 1500', '\tinet ' + address + ' netmask 0xffffff00',
    // An address in the same range on something that is not a tunnel, and a tunnel outside the range.
    'en5: flags=8863<UP> mtu 1500', '\tinet 100.64.9.9 netmask 0xffc00000',
    'utun0: flags=8051<UP> mtu 1380', '\tinet 100.128.0.1 --> 100.128.0.1 netmask 0xffffffff',
    ...addresses.flatMap((value, i) => [`utun${4 + i}: flags=8051<UP> mtu 1280`, `\tinet ${value} --> ${value} netmask 0xffffffff`])
  ].join('\n') + '\n')
  tunnels(awayAddress)
  stub('ifconfig', 'cat interfaces')

  if (process.platform === 'linux') stub('stat', `case "$2" in
    %Lp) /usr/bin/stat -c %a "$3" ;;
    '%Lp %l') /usr/bin/stat -c '%a %h' "$3" ;;
    '%Su %Lp') /usr/bin/stat -c '%U %a' "$3" ;;
    *) exit 1 ;;
  esac`)
  stub('ipconfig', `case "$2" in en1) echo ${controlAddress} ;; en9) exit 1 ;; *) echo ${address} ;; esac`)
  stub('curl', `cat >/dev/null
    case "$*" in
      *"name=${awayHost}"*)
        if [ -f fail-dns-away ]; then exit 22; fi
        cat record-away ;;
      *"name=${controlHost}"*)
        if [ -f fail-dns-control ]; then exit 22; fi
        cat record-control ;;
      *"name=${gamesHost}"*)
        if [ -f fail-dns-games ]; then exit 22; fi
        cat record-games ;;
      *"name=${host}"*)
        if [ -f fail-dns-launcher ]; then exit 22; fi
        cat record ;;
      *"-X POST "*)
        if [ -f fail-dns-control ] && [[ "$*" == *"${controlHost}"* ]]; then exit 22; fi
        if [ -f fail-dns-games ] && [[ "$*" == *"${gamesHost}"* ]]; then exit 22; fi
        if [ -f fail-dns-launcher ] && [[ "$*" == *"${host}"* ]]; then exit 22; fi
        echo "$*" >> updates ;;
      *"-X PUT "*)
        if [ -f fail-dns-control ] && [[ "$*" == *"${controlHost}"* ]]; then exit 22; fi
        if [ -f fail-dns-games ] && [[ "$*" == *"${gamesHost}"* ]]; then exit 22; fi
        if [ -f fail-dns-launcher ] && [[ "$*" == *"${host}"* ]]; then exit 22; fi
        echo "$*" >> updates ;;
      *) exit 2 ;;
    esac`)
  stub('lego', `echo "$*" >> calls
    case "$*" in
      *"--domains ${controlHost}"*)
        if [ -f hang-lego-control ]; then sleep 30; fi
        if [ -f fail-lego-control ]; then exit 17; fi
        # Like lego 5: the names of the old certificate are asked for too, unless told otherwise.
        names="$*"
        case "$*" in *--force-cert-domains*) ;; *) names="$names $(openssl x509 -in "$CONTROL_PAIR.crt" -noout -text 2>/dev/null || true)" ;; esac
        case "$names" in *"${awayHost}"*) if [ -f refuse-away ]; then exit 17; fi ;; esac
        issued=issued-control
        case "$*" in *"--domains ${awayHost}"*) issued=issued-both ;; esac
        cp $issued.crt "$CONTROL_PAIR.crt"
        cp $issued.key "$CONTROL_PAIR.key" ;;
      *"--domains ${gamesHost}"*)
        if [ -f hang-lego-games ]; then sleep 30; fi
        if [ -f fail-lego-games ]; then exit 17; fi
        cp issued-games.crt "$GAMES_PAIR.crt"
        cp issued-games.key "$GAMES_PAIR.key" ;;
      *"--domains ${host}"*)
        if [ -f slow-lego-launcher ]; then sleep 2; fi
        if [ -f fail-lego-launcher ]; then exit 17; fi
        cp issued.crt "$PAIR.crt"
        cp issued.key "$PAIR.key" ;;
      *) exit 2 ;;
    esac`)

  function issue(name, days, targetHost = host, { withChain = false, alsoFor = [] } = {}) {
    const cfg = join(root, 'openssl-' + targetHost + '.cnf')
    writeFileSync(cfg, [
      '[req]',
      'distinguished_name=dn',
      'x509_extensions=ext',
      '[dn]',
      '[ext]',
      'subjectAltName=' + [targetHost, ...alsoFor].map(name => 'DNS:' + name).join(',')
    ].join('\n') + '\n')
    execFileSync('openssl', [
      'req', '-config', cfg, '-new', '-newkey', 'rsa:2048', '-nodes', '-x509',
      '-days', String(days), '-subj', '/CN=' + targetHost,
      '-out', name + '.crt', '-keyout', name + '.key'
    ], { stdio: 'ignore' })
    if (withChain) {
      // Append a second synthetic intermediate cert to verify full-chain PEM installation.
      const inter = name + '.inter.crt'
      execFileSync('openssl', [
        'req', '-newkey', 'rsa:2048', '-nodes', '-x509',
        '-days', String(days), '-subj', '/CN=Synthetic Intermediate',
        '-out', inter, '-keyout', name + '.inter.key'
      ], { stdio: 'ignore' })
      const leaf = readFileSync(name + '.crt', 'utf8')
      const chain = readFileSync(inter, 'utf8')
      writeFileSync(name + '.crt', leaf + chain)
      rmSync(inter, { force: true })
      rmSync(name + '.inter.key', { force: true })
    }
  }
  issue(join(root, 'issued'), 90, host)
  issue(join(root, 'issued-control'), 90, controlHost, { withChain: true })
  if (withGames) issue(join(root, 'issued-games'), 90, gamesHost, { withChain: true })
  if (away) issue(join(root, 'issued-both'), 90, controlHost, { withChain: true, alsoFor: [awayHost] })

  function run({
    proxied = false,
    controlProxied = false,
    gamesProxied = false,
    controlRecord = null,
    awayRecord = { result: [{ id: 'synthetic-away', content: awayAddress, proxied: false }] },
    expectFail = false,
    env = {}
  } = {}) {
    file('record', JSON.stringify({ result: [{ id: 'synthetic', content: address, proxied }] }))
    file('record-control', JSON.stringify(controlRecord ?? {
      result: [{ id: 'synthetic-ctrl', content: address, proxied: controlProxied }]
    }))
    file('record-games', JSON.stringify({ result: [{ id: 'synthetic-games', content: address, proxied: gamesProxied }] }))
    file('record-away', JSON.stringify(awayRecord))
    file('updates', '')
    file('calls', '')
    let exitCode = 0
    try {
      execFileSync('/bin/bash', ['keeper'], {
        cwd: root,
        timeout: 15000,
        env: {
          PATH: root + ':/usr/bin:/bin',
          HOME: root,
          HAFA_TV_ROOT: root,
          PAIR: pair,
          CONTROL_PAIR: controlPair,
          GAMES_PAIR: gamesPair,
          LEGO_BIN: join(root, 'lego'),
          ...extraEnv,
          ...env
        }
      })
    } catch (error) {
      if (error.code === 'ETIMEDOUT') throw error // It hung. That's never the failure a test asks for.
      exitCode = error.status ?? 1
      if (!expectFail) throw error
    }
    if (expectFail) assert.notEqual(exitCode, 0, 'expected keeper to fail')
    const read = name => readFileSync(join(root, name), 'utf8').trim()
    const logText = read('logs/dns-cert.log')
    assert.doesNotMatch(logText, /synthetic|192\.0\.2\.|100\.64\.|shimizu-technology|PRIVATE KEY/)
    return { exitCode, updates: read('updates'), calls: read('calls'), log: logText }
  }
  return { root, folder, pair, controlPair, controlTlsDir, gamesPair, gamesTlsDir, file, stub, run, issue, tunnels }
}

function assertValidCombinedPem(pemPath, targetHost) {
  const st = lstatSync(pemPath)
  assert.equal(st.isFile(), true)
  assert.equal(st.isSymbolicLink(), false)
  assert.equal(st.mode & 0o7777, 0o640)
  assert.equal(st.nlink, 1)
  assert.ok(st.size > 0 && st.size <= 65536)
  const pem = readFileSync(pemPath)
  const text = pem.toString('utf8')
  const firstCertIdx = text.indexOf('-----BEGIN CERTIFICATE-----')
  const keyIdx = text.indexOf('-----BEGIN PRIVATE KEY-----')
  assert.ok(firstCertIdx >= 0 && keyIdx > firstCertIdx, 'chain must precede private key')
  const cert = new X509Certificate(pem)
  assert.ok(cert.checkHost(targetHost), 'cert must match control host')
  assert.ok(cert.checkPrivateKey(createPrivateKey({ key: pem, passphrase: '' })), 'key must match cert')
  createSecureContext({ cert: pem, key: pem, minVersion: 'TLSv1.2' })
  return pem
}

test('keeper corrects a proxied record even at the current address and leaves a healthy pair alone', t => {
  const { pair, controlTlsDir, run, issue } = fixture(t)
  issue(pair, 90)
  const { updates, calls } = run({ proxied: true })
  assert.match(updates, /-X PUT /)
  assert.match(updates, /"proxied":false/)
  assert.equal(calls, '')
  assert.deepEqual(readdirSync(controlTlsDir), [], 'without control host, control-tls is untouched')
  const second = run()
  assert.deepEqual({ updates: second.updates, calls: second.calls }, { updates: '', calls: '' })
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

test('keeper manages optional control host DNS, certificate and combined chain+key PEM idempotently', t => {
  const { pair, controlTlsDir, run, issue } = fixture(t, { withControl: true })
  issue(pair, 90)
  const first = run({ controlRecord: { result: [] } })
  assert.match(first.updates, /-X POST /)
  assert.match(first.updates, new RegExp(controlHost))
  assert.match(first.updates, /"proxied":false/)
  assert.match(first.calls, new RegExp(`--domains ${controlHost}`))

  const pemPath = join(controlTlsDir, 'identity.pem')
  const pem = assertValidCombinedPem(pemPath, controlHost)
  assert.equal((pem.toString('utf8').match(/-----BEGIN CERTIFICATE-----/g) || []).length, 2, 'full chain included')
  const firstIno = lstatSync(pemPath).ino

  // Second run is a clean no-op and preserves the existing inode.
  const second = run()
  assert.equal(second.updates, '')
  assert.equal(second.calls, '')
  assert.equal(lstatSync(pemPath).ino, firstIno)

  // Missing identity.pem is reinstalled from the valid cached pair without calling lego.
  rmSync(pemPath)
  const third = run()
  assert.equal(third.calls, '')
  assertValidCombinedPem(pemPath, controlHost)
})

test('keeper can point the control name at another interface', t => {
  const f = fixture(t, { withControl: true })
  f.run({ env: { HAFA_CONTROL_IFACE: 'en1' } })
  const updates = readFileSync(join(f.root, 'updates'), 'utf8')
  assert.match(updates, new RegExp(`-X PUT .*${controlHost}.*"content":"${controlAddress}"`))
  assert.equal(updates.trim().split('\n').length, 1, 'the launcher record stays as it is')
})

test('keeper leaves the control name alone while its interface has no address', t => {
  const f = fixture(t, { withControl: true })
  // Both records need an update, so only the missing address can hold the control one back.
  const { updates, log } = f.run({ proxied: true, controlProxied: true, env: { HAFA_CONTROL_IFACE: 'en9' } })
  assert.match(updates, new RegExp(`-X PUT .*${host}`))
  assert.doesNotMatch(updates, new RegExp(controlHost))
  assert.match(log, /control: no private LAN address; leaving DNS unchanged/)
})

test('keeper can point the games name at another interface, or leave it alone while that has no address', t => {
  const f = fixture(t, { withGames: true })
  const moved = f.run({ env: { HAFA_GAMES_IFACE: 'en1' } }).updates
  assert.match(moved, new RegExp(`-X PUT .*${gamesHost}.*"content":"${controlAddress}"`))
  assert.equal(moved.trim().split('\n').length, 1, 'the launcher record stays as it is')

  const { updates, log } = f.run({ proxied: true, gamesProxied: true, env: { HAFA_GAMES_IFACE: 'en9' } })
  assert.match(updates, new RegExp(`-X PUT .*${host}`))
  assert.doesNotMatch(updates, new RegExp(gamesHost))
  assert.match(log, /games: no private LAN address; leaving DNS unchanged/)
})

test('keeper isolates failures: launcher failing DNS or issuance never stops control host', t => {
  const { root, controlTlsDir, file, run } = fixture(t, { withControl: true })

  // Launcher DNS fails -> control still creates DNS record, issues cert, installs PEM.
  file('fail-dns-launcher', '1')
  const r1 = run({ controlRecord: { result: [] }, expectFail: true })
  assert.match(r1.updates, new RegExp(`-X POST .*${controlHost}`))
  assert.match(r1.calls, new RegExp(`--domains ${controlHost}`))
  assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost)
  rmSync(join(root, 'fail-dns-launcher'))

  // Launcher issuance fails -> control renewal still succeeds and updates PEM.
  file('fail-lego-launcher', '1')
  rmSync(join(controlTlsDir, 'identity.pem'))
  const r2 = run({ controlProxied: true, expectFail: true })
  assert.match(r2.updates, new RegExp(`-X PUT .*${controlHost}`))
  assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost)
})

test('keeper isolates failures: control failing DNS, issuance or file install never stops launcher', t => {
  const { root, pair, controlPair, controlTlsDir, file, run, issue } = fixture(t, { withControl: true })
  issue(pair, 90)
  run()
  const pemPath = join(controlTlsDir, 'identity.pem')
  const originalPem = assertValidCombinedPem(pemPath, controlHost)

  // Control DNS fails -> launcher still fixes proxied record and renews expiring cert.
  issue(pair, 7)
  file('fail-dns-control', '1')
  const r1 = run({ proxied: true, expectFail: true })
  assert.match(r1.updates, new RegExp(`-X PUT .*${host}`))
  assert.match(r1.calls, new RegExp(`--domains ${host}`))
  assert.deepEqual(readFileSync(pemPath), originalPem)
  rmSync(join(root, 'fail-dns-control'))

  // Control issuance fails -> launcher still succeeds, existing identity.pem stays intact.
  rmSync(controlPair + '.key')
  issue(pair, 7)
  file('fail-lego-control', '1')
  const r2 = run({ proxied: true, expectFail: true })
  assert.match(r2.updates, new RegExp(`-X PUT .*${host}`))
  assert.match(r2.calls, new RegExp(`--domains ${host}`))
  assert.deepEqual(readFileSync(pemPath), originalPem)
  rmSync(join(root, 'fail-lego-control'))

  // Control PEM install fails due to unsafe directory mode -> launcher still succeeds.
  chmodSync(controlTlsDir, 0o755)
  issue(controlPair, 90, controlHost)
  issue(pair, 7)
  const r3 = run({ expectFail: true })
  assert.match(r3.calls, new RegExp(`--domains ${host}`))
  assert.deepEqual(readFileSync(pemPath), originalPem)
  chmodSync(controlTlsDir, 0o750)

  // Control PEM install refuses symlinked target.
  const decoy = join(root, 'decoy.pem')
  writeFileSync(decoy, 'decoy')
  rmSync(pemPath)
  symlinkSync(decoy, pemPath)
  run({ expectFail: true })
  assert.equal(readFileSync(decoy, 'utf8'), 'decoy')
  rmSync(pemPath)
  run()
  assertValidCombinedPem(pemPath, controlHost)
})

test('keeper refuses control host equal to launcher host without stopping launcher', t => {
  const { pair, controlTlsDir, file, run, issue } = fixture(t, { withControl: true })
  issue(pair, 7)
  file('secrets/cloudflare.env', [
    'HAFA_TV_HOST=' + host,
    'HAFA_CONTROL_HOST=' + host,
    'HAFA_CONTROL_TLS_DIR=' + controlTlsDir,
    'HAFA_CONTROL_TLS_GROUP=' + currentGroup(),
    'CF_DNS_API_TOKEN=synthetic',
    'CF_ZONE_ID=synthetic'
  ].join('\n') + '\n')
  const res = run({ expectFail: true })
  assert.match(res.calls, new RegExp(`--domains ${host}`))
  assert.equal(existsSync(join(controlTlsDir, 'identity.pem')), false)
})

test('keeper survives abrupt stop at every stage of combined PEM install without leaving half a pair', t => {
  const stages = ['after-create', 'after-write', 'after-chgrp', 'after-chmod', 'after-fsync-file', 'after-rename']
  for (const stage of stages) {
    const { root, pair, controlPair, controlTlsDir, stub, run, issue } = fixture(t, { withControl: true })
    issue(pair, 90)
    // Install initial valid PEM ("first").
    run()
    const pemPath = join(controlTlsDir, 'identity.pem')
    const firstPem = assertValidCombinedPem(pemPath, controlHost)

    // Prepare a renewed ("second") cert pair directly on disk so the keeper only needs to install it.
    issue(controlPair, 90, controlHost, { withChain: true })
    const expectedSecond = Buffer.concat([
      readFileSync(controlPair + '.crt'),
      readFileSync(controlPair + '.key')
    ])
    assert.notDeepEqual(expectedSecond, firstPem)

    // Wrap python3 in test PATH to crash abruptly at the exact syscall boundary without modifying keeper code.
    const siteDir = join(root, 'py-fault')
    mkdirSync(siteDir, { mode: 0o700 })
    writeFileSync(join(siteDir, 'sitecustomize.py'), `
import os
stage = os.environ.get("TEST_STOP_STAGE")
if stage:
    _open = os.open
    _write = os.write
    _fchown = os.fchown
    _fchmod = os.fchmod
    _fsync = os.fsync
    _replace = os.replace
    tmp_fds = set()

    def w_open(path, flags, mode=0o777, *args, **kwargs):
        fd = _open(path, flags, mode, *args, **kwargs)
        if isinstance(path, str) and ".identity.pem." in path:
            tmp_fds.add(fd)
            if stage == "after-create":
                os._exit(91)
        return fd

    def w_write(fd, data):
        n = _write(fd, data)
        if fd in tmp_fds and stage == "after-write":
            os._exit(92)
        return n

    def w_fchown(fd, uid, gid):
        r = _fchown(fd, uid, gid)
        if fd in tmp_fds and stage == "after-chgrp":
            os._exit(93)
        return r

    def w_fchmod(fd, mode):
        r = _fchmod(fd, mode)
        if fd in tmp_fds and stage == "after-chmod":
            os._exit(94)
        return r

    def w_fsync(fd):
        r = _fsync(fd)
        if fd in tmp_fds and stage == "after-fsync-file":
            os._exit(95)
        return r

    def w_replace(src, dst):
        r = _replace(src, dst)
        if isinstance(dst, str) and dst.endswith("/identity.pem") and stage == "after-rename":
            os._exit(96)
        return r

    os.open = w_open
    os.write = w_write
    os.fchown = w_fchown
    os.fchmod = w_fchmod
    os.fsync = w_fsync
    os.replace = w_replace
`)
    stub('pywrap', 'exec /usr/bin/python3 "$@"')

    run({
      expectFail: true,
      env: {
        PYTHON3_BIN: join(root, 'pywrap'),
        PYTHONPATH: siteDir,
        TEST_STOP_STAGE: stage
      }
    })

    const currentPem = assertValidCombinedPem(pemPath, controlHost)
    if (stage === 'after-rename') {
      assert.deepEqual(currentPem, expectedSecond, `${stage}: new complete PEM should be in place`)
    } else {
      assert.deepEqual(currentPem, firstPem, `${stage}: old intact PEM must remain untouched`)
      assert.ok(
        readdirSync(controlTlsDir).some(name => name.startsWith('.identity.pem.') && name.endsWith('.tmp')),
        `${stage}: crash should have left a temp file for the next run to clean`
      )
    }

    // Recovery run cleans any stale temp file and finishes installing the new PEM.
    run()
    assert.deepEqual(assertValidCombinedPem(pemPath, controlHost), expectedSecond, `${stage}: recovery installs new PEM`)
    assert.deepEqual(readdirSync(controlTlsDir), ['identity.pem'], `${stage}: stale temp files cleaned`)
  }
})

test('keeper times out a hung control lego call without timing out the launcher host', t => {
  const { root, pair, controlTlsDir, file, run, issue } = fixture(t, { withControl: true })
  issue(pair, 7)
  file('slow-lego-launcher', '1')
  file('hang-lego-control', '1')
  const started = Date.now()
  const res = run({ expectFail: true, env: { HAFA_CONTROL_LEGO_TIMEOUT: '1' } })
  const elapsed = Date.now() - started
  assert.ok(elapsed < 10_000, `hung control lego should time out promptly (took ${elapsed}ms)`)
  assert.equal(res.exitCode, 124)
  assert.match(res.calls, new RegExp(`--domains ${host}`))
  assert.match(res.log, /launcher: certificate checked or renewed/)
  assert.match(res.log, /control: ACME failed \(124\)/)
  assert.equal(existsSync(join(controlTlsDir, 'identity.pem')), false)
  rmSync(join(root, 'hang-lego-control'))
  rmSync(join(root, 'slow-lego-launcher'))
})

test('keeper installs a third certificate copy for the games, and replaces it by rename', t => {
  const { gamesPair, controlTlsDir, gamesTlsDir, run, issue } = fixture(t, { withControl: true, withGames: true })
  const first = run({ gamesProxied: true })
  assert.match(first.updates, new RegExp(`-X PUT .*${gamesHost}`))
  assert.match(first.log, /games: installed combined certificate/)
  assert.match(first.calls, new RegExp(`--domains ${gamesHost} .*--no-random-sleep`), 'waiting first would run into the time limit')
  const pem = join(gamesTlsDir, 'identity.pem')
  const old = assertValidCombinedPem(pem, gamesHost)
  assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost)
  const before = lstatSync(pem).ino
  const second = run()
  assert.deepEqual({ updates: second.updates, calls: second.calls, ino: lstatSync(pem).ino }, { updates: '', calls: '', ino: before })

  // A server that has the old file open keeps a whole old file.
  const reader = openSync(pem, 'r')
  issue(gamesPair, 90, gamesHost, { withChain: true })
  run()
  assert.notDeepEqual(assertValidCombinedPem(pem, gamesHost), old)
  assert.deepEqual(readFileSync(reader), old)
  closeSync(reader)
  assert.deepEqual(readdirSync(gamesTlsDir), ['identity.pem'])
})

test('keeper runs the games host without a control host', t => {
  const { controlTlsDir, gamesTlsDir, run } = fixture(t, { withGames: true })
  run()
  assertValidCombinedPem(join(gamesTlsDir, 'identity.pem'), gamesHost)
  assert.deepEqual(readdirSync(controlTlsDir), [])
})

// Each of the three hosts fails in each way it can. The other two are renewed every time.
for (const failing of ['launcher', 'control', 'games']) {
  test(`keeper renews the other two hosts whatever is wrong with ${failing}`, t => {
    const { root, pair, controlPair, gamesPair, controlTlsDir, gamesTlsDir, file, run, issue } = fixture(t, { withControl: true, withGames: true })
    run()
    const hosts = {
      launcher: { name: host, pair },
      control: { name: controlHost, pair: controlPair, dir: controlTlsDir },
      games: { name: gamesHost, pair: gamesPair, dir: gamesTlsDir }
    }
    const broken = hosts[failing]
    const secrets = readFileSync(join(root, 'secrets/cloudflare.env'), 'utf8')
    const faults = {
      'DNS fails': [() => file('fail-dns-' + failing, '1'), () => rmSync(join(root, 'fail-dns-' + failing))],
      'the certificate is refused': [() => file('fail-lego-' + failing, '1'), () => rmSync(join(root, 'fail-lego-' + failing))],
      'the name is malformed': [
        () => file('secrets/cloudflare.env', secrets.replace('=' + broken.name, "='not a host; exit'")), () => file('secrets/cloudflare.env', secrets)
      ]
    }
    if (failing !== 'launcher') Object.assign(faults, {
      'the certificate never comes': [() => file('hang-lego-' + failing, '1'), () => rmSync(join(root, 'hang-lego-' + failing))],
      'its folder is missing': [() => renameSync(broken.dir, broken.dir + '-away'), () => renameSync(broken.dir + '-away', broken.dir)],
      'its folder is open to others': [() => chmodSync(broken.dir, 0o755), () => chmodSync(broken.dir, 0o750)],
      'its folder is a link': [
        () => { renameSync(broken.dir, broken.dir + '-away'); symlinkSync(broken.dir + '-away', broken.dir) },
        () => { rmSync(broken.dir); renameSync(broken.dir + '-away', broken.dir) }
      ],
      'it has the same name as the launcher': [
        () => file('secrets/cloudflare.env', secrets.replace('=' + broken.name, '=' + host)), () => file('secrets/cloudflare.env', secrets)
      ]
    })
    for (const [fault, [breakIt, mendIt]] of Object.entries(faults)) {
      for (const { name, pair } of Object.values(hosts)) issue(pair, 7, name)
      const stale = Object.fromEntries(Object.entries(hosts).map(([role, { pair }]) => [role, readFileSync(pair + '.crt', 'utf8')]))
      breakIt()
      const { calls } = run({ expectFail: true, env: { HAFA_CONTROL_LEGO_TIMEOUT: '1' } })
      for (const [role, { name, pair, dir }] of Object.entries(hosts)) {
        if (role === failing) continue
        assert.match(calls, new RegExp(`--domains ${name}`), `${failing}: ${fault}, ${role}`)
        assert.notEqual(readFileSync(pair + '.crt', 'utf8'), stale[role], `${failing}: ${fault}, ${role}`)
        if (dir) assert.equal(readFileSync(join(dir, 'identity.pem'), 'utf8'), readFileSync(pair + '.crt', 'utf8') + readFileSync(pair + '.key', 'utf8'))
      }
      mendIt()
    }
  })
}

test('keeper refuses a games host that is the control host', t => {
  const { controlTlsDir, gamesTlsDir, root, file, run } = fixture(t, { withControl: true, withGames: true })
  const secrets = readFileSync(join(root, 'secrets/cloudflare.env'), 'utf8')
  file('secrets/cloudflare.env', secrets.replace('=' + gamesHost, '=' + controlHost))
  assert.match(run({ expectFail: true }).log, /games: games host must differ/)
  assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost)
  assert.deepEqual(readdirSync(gamesTlsDir), [])
})

test('keeper puts the away host in the control certificate and points it at the Tailscale address only', t => {
  const { controlTlsDir, run, issue, pair, controlPair } = fixture(t, { withControl: true, away: awayHost })
  issue(pair, 90)
  issue(controlPair, 90, controlHost) // From before there was a second name.
  const first = run({ awayRecord: { result: [] } })
  assert.equal(first.calls.split('\n').length, 1, 'one certificate, for both names')
  assert.match(first.calls, new RegExp(`--domains ${controlHost} .*--domains ${awayHost}`), 'filed under the control host')
  assert.equal(first.updates.split('\n').length, 1)
  assert.match(first.updates, new RegExp(`-X POST .*${awayHost}.*"content":"${awayAddress}".*"proxied":false`))
  assert.match(first.log, /control: adding the away host to the certificate/)
  assert.ok(new X509Certificate(assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost)).checkHost(awayHost))
  const second = run()
  assert.deepEqual([second.updates, second.calls], ['', ''], 'nothing left to do')
  assert.match(run({ awayRecord: { result: [{ id: 'synthetic-away', content: '100.64.0.7', proxied: false }] } }).updates,
    new RegExp(`-X PUT .*${awayHost}.*"content":"${awayAddress}"`), 'the address changed')
  issue(controlPair, 7, controlHost, { alsoFor: [awayHost] })
  const renewal = run().calls
  assert.match(renewal, new RegExp(`--domains ${controlHost} .*--domains ${awayHost} .*--renew-days 30`))
  assert.match(renewal, /--no-random-sleep/, 'waiting first would run into the time limit and look like a refusal')
  issue(pair, 7)
  assert.doesNotMatch(run().calls, /--no-random-sleep|--force-cert-domains/, 'the launcher asks as before')
})

test('keeper leaves the away name alone while Tailscale has no address or more than one', t => {
  const { run, tunnels } = fixture(t, { withControl: true, away: awayHost })
  for (const addresses of [[], [awayAddress, '100.64.0.2']]) {
    tunnels(...addresses)
    const { updates, log } = run({ controlProxied: true, awayRecord: { result: [] } })
    assert.match(updates, new RegExp(controlHost), 'the home name is still kept up')
    assert.doesNotMatch(updates, new RegExp(awayHost))
    assert.match(log, /away: no Tailscale address; leaving DNS unchanged/)
  }
})

test('keeper carries on with the control host when the away host is wrong or fails', t => {
  for (const away of [host, controlHost, 'away.example.test', '-bad']) {
    const { run, controlTlsDir } = fixture(t, { withControl: true, away })
    const { exitCode, calls, updates, log } = run({ controlProxied: true, expectFail: true })
    assert.equal(exitCode, 2)
    assert.match(log, /the away host (?:is invalid|must differ)/)
    assert.match(calls, new RegExp(`--domains ${controlHost} --key-type`), away)
    assert.equal(updates.split('\n').length, 1, away)
    assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost)
  }
  const { run, file, controlTlsDir, root } = fixture(t, { withControl: true, away: awayHost })
  file('fail-dns-away', '1')
  assert.match(run({ controlProxied: true, expectFail: true }).updates, new RegExp(controlHost))
  const pem = assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost)
  rmSync(join(root, 'fail-dns-away'))
  assert.equal(run().calls, '')
  assert.deepEqual(readFileSync(join(controlTlsDir, 'identity.pem')), pem)
})

test('keeper refuses an away host that is the games host, and serves the games as before', t => {
  const { gamesTlsDir, run } = fixture(t, { withControl: true, withGames: true, away: gamesHost })
  const { exitCode, log, calls } = run({ expectFail: true })
  assert.equal(exitCode, 2)
  assert.match(log, /the away host must differ/)
  assert.doesNotMatch(calls, new RegExp(`--domains ${controlHost} .*--domains ${gamesHost}`))
  assertValidCombinedPem(join(gamesTlsDir, 'identity.pem'), gamesHost)
})

test('keeper keeps the working certificate when the one with both names cannot be had', t => {
  const { run, file, issue, pair, controlPair, controlTlsDir } = fixture(t, { withControl: true, away: awayHost })
  issue(pair, 90)
  issue(controlPair, 90, controlHost)
  const before = readFileSync(controlPair + '.crt', 'utf8')
  writeFileSync(join(controlTlsDir, 'identity.pem'), before + readFileSync(controlPair + '.key', 'utf8'), { mode: 0o640 })
  file('fail-lego-control', '1')
  const { updates } = run({ awayRecord: { result: [] }, expectFail: true })
  assert.match(updates, new RegExp(awayHost), 'its address does not wait for the certificate')
  assert.ok(assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost).toString().startsWith(before))
})

test('keeper renews the control host alone when the certificate for both names is refused', t => {
  const { run, file, issue, pair, controlPair, controlTlsDir, root } = fixture(t, { withControl: true, away: awayHost })
  const installed = () => new X509Certificate(assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost))
  issue(pair, 90)
  issue(controlPair, 7, controlHost, { alsoFor: [awayHost] })
  file('refuse-away', '1')
  const { calls, log, exitCode } = run({ expectFail: true })
  const [both, alone, ...more] = calls.split('\n')
  assert.match(both, new RegExp(`--domains ${awayHost}`))
  assert.match(alone, new RegExp(`--domains ${controlHost} `))
  assert.doesNotMatch(alone, new RegExp(awayHost))
  assert.deepEqual([more, exitCode], [[], 1])
  assert.match(log, /control: carrying on without the away host until the next run/)
  assert.ok(Date.parse(installed().validTo) - Date.now() > 80 * 86_400_000, 'the home page has a new certificate')
  assert.equal(installed().checkHost(awayHost), undefined)

  // While it's still refused, only the extra name is asked for, and the new certificate stays.
  const kept = readFileSync(join(controlTlsDir, 'identity.pem'))
  assert.equal(run({ expectFail: true }).calls.split('\n').length, 1)
  assert.deepEqual(readFileSync(join(controlTlsDir, 'identity.pem')), kept)
  rmSync(join(root, 'refuse-away'))
  run()
  assert.ok(installed().checkHost(awayHost), 'the next run that works brings the away host back')
})

test('keeper does not ask for an away host that was taken out of the settings', t => {
  const { run, file, issue, pair, controlPair, controlTlsDir } = fixture(t, { withControl: true, away: awayHost })
  issue(pair, 90)
  issue(controlPair, 7, controlHost, { alsoFor: [awayHost] })
  file('refuse-away', '1')
  file('secrets/cloudflare.env', readFileSync(join(controlTlsDir, '../../secrets/cloudflare.env'), 'utf8').replace(/^HAFA_CONTROL_AWAY_HOST=.*\n/m, ''))
  assert.doesNotMatch(run().calls, new RegExp(awayHost))
  assertValidCombinedPem(join(controlTlsDir, 'identity.pem'), controlHost)
})
