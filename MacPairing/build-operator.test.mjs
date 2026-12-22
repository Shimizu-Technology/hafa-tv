import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('..', import.meta.url))
const stub = fileURLToPath(new URL('Tests/Fixtures/package-operator/command.mjs', import.meta.url))
const identity = '0123456789abcdef0123456789abcdef01234567'
const releaseArgs = ['--paired-release', identity]
const fixedArgs = ['--fixed-rehearsal', identity]
const jellyfinArgs = ['--jellyfin', identity]
const jellyfinAssets = ['jellyfin-operator.mjs', 'integrated-host.mjs', 'integrated-trial.mjs',
  'jellyfin-session.mjs', 'jellyfin.mjs', 'trial-ui.mjs']
const favoritesArgs = ['--favorites', identity]
const favoritesAssets = ['favorites-operator.mjs', 'jellyfin-operator.mjs', 'integrated-host.mjs', 'integrated-trial.mjs',
  'jellyfin-session.mjs', 'jellyfin.mjs', 'trial-ui.mjs', 'native-trial.mjs', 'native-bridge.mjs',
  'supervised-favorites.mjs', 'duplex-pipe.mjs']
const pairedProduct = 'HafaTVPairedOperatorApp'
const releaseIdentifier = 'com.shimizutechnology.hafatv.pairedoperator'
const resources = [
  'choice.mjs', 'destination.mjs', 'grid.cjs', 'home.cjs', 'home.html', 'journal.mjs',
  'operator.mjs', 'photos.mjs', 'proof.cjs', 'proof.mjs', 'recovery.mjs', 'rehearsal.mjs', 'supervisor.mjs'
]

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hafa package test '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const mac = join(root, 'MacPairing')
  const build = join(mac, '.build')
  const bin = join(build, 'fixture-bin')
  const path = join(root, 'stub tools')
  const log = join(root, 'calls.jsonl')
  mkdirSync(bin, { recursive: true })
  mkdirSync(path)
  const script = join(mac, 'build-operator.sh')
  copyFileSync(join(source, 'MacPairing', 'build-operator.sh'), script)
  for (const resource of new Set([...resources, ...jellyfinAssets, ...favoritesAssets, 'fixed-rehearsal.mjs'])) copyFileSync(join(source, resource), join(root, resource))
  for (const name of ['.env', 'settings.json', 'trial-cert.pem', 'trial-key.pem']) {
    writeFileSync(join(root, name), 'synthetic private settings')
  }
  // Use an allowlisted PATH with no installed Swift, Node, plutil or codesign.
  for (const utility of ['cp', 'dirname', 'mkdir', 'mktemp', 'rm']) {
    const executable = ['/bin', '/usr/bin'].map(dir => join(dir, utility)).find(existsSync)
    assert.ok(executable, utility)
    symlinkSync(executable, join(path, utility))
  }
  for (const command of ['swift', 'node', 'plutil', 'codesign']) {
    writeFileSync(join(path, command), '#!/bin/bash\nexec "$TEST_NODE" "$TEST_STUB" "$0" "$@"\n', { mode: 0o755 })
  }
  const run = (args, failure = '') => {
    writeFileSync(log, '')
    const result = spawnSync('/bin/bash', [script, ...args], {
      cwd: root,
      env: {
        PATH: path, TEST_BIN: bin, TEST_LOG: log, TEST_STUB: stub,
        TEST_NODE: process.execPath, TEST_FAILURE: failure,
        LOCAL: '192.0.2.1', TV: '192.0.2.2', NAME: 'tv.example.test',
        CERT: join(root, 'trial-cert.pem'), KEY: join(root, 'trial-key.pem'), HOME: root,
        HAFATV_JELLYFIN: '1', HAFATV_FIXED_REHEARSAL: '1', HAFATV_FAVORITES: '1', HAFATV_PAIRING_ENABLED: '1', HAFATV_RELEASE_CERT_SHA1: identity
      },
      encoding: 'utf8'
    })
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    return { ...result, calls }
  }
  return {
    root, run, node: join(path, 'node'),
    stages: () => readdirSync(build).filter(name => name.startsWith('operator.'))
  }
}

function verifyBundle(output, { product, name, identifier, node, paired, fixed = false, jellyfin = false, favorites = false }) {
  const assets = favorites ? [...resources, ...favoritesAssets].sort()
    : jellyfin ? [...resources, ...jellyfinAssets].sort() : fixed ? [...resources, 'fixed-rehearsal.mjs'].sort() : resources
  const builds = output.calls.filter(([command]) => command === 'swift')
  assert.equal(builds.length, 2)
  for (const args of builds) assert.equal(args.includes('-DHAFATV_JELLYFIN'), jellyfin)
  for (const args of builds) assert.equal(args.includes('-DHAFATV_FAVORITES'), favorites)
  for (const args of builds) assert.equal(args.includes('-DHAFATV_FIXED_REHEARSAL'), fixed)
  assert.equal(output.status, 0, output.stderr)
  const executable = output.stdout.trim()
  const contents = dirname(dirname(executable))
  const app = dirname(contents)
  assert.equal(basename(app), name + '.app')
  assert.equal(executable, join(contents, 'MacOS', product))
  assert.equal(readFileSync(executable, 'utf8'), product)
  assert.deepEqual(readdirSync(app), ['Contents'])
  assert.deepEqual(readdirSync(contents).sort(), ['Info.plist', 'MacOS', 'Resources'])
  assert.deepEqual(readdirSync(join(contents, 'MacOS')), [product])
  assert.deepEqual(readdirSync(join(contents, 'Resources')).sort(), assets)
  for (const resource of assets) {
    assert.deepEqual(readFileSync(join(contents, 'Resources', resource)), readFileSync(join(source, resource)))
  }
  assert.deepEqual(JSON.parse(readFileSync(join(contents, 'Info.plist'), 'utf8')), {
    CFBundleIdentifier: identifier, CFBundleName: name, CFBundleExecutable: product,
    CFBundlePackageType: 'APPL', CFBundleVersion: '1', LSMinimumSystemVersion: '13.0',
    HafaTVNodePath: node,
    ...(fixed ? { HafaTVFixedRehearsal: true } : {}),
    ...(jellyfin ? { HafaTVJellyfin: true } : {}),
    ...(favorites ? { HafaTVFavorites: true } : {}),
    NSLocalNetworkUsageDescription: favorites
      ? 'Pair with the selected TV, serve the launcher and Jellyfin web client on your home network, and open the favorite apps you recorded on this TV.'
      : jellyfin
      ? 'Pair with the selected TV and serve the launcher and Jellyfin web client on your home network.'
      : fixed
      ? 'Pair with the selected TV and open the fixed launcher page. Tile choices are simulated.'
      : paired
      ? 'Find the TV you select for pairing and serve the local rehearsal screen.'
      : 'Serve the rehearsal screen to the selected TV on your local network.',
    ...(paired ? { NSBonjourServices: ['_viziocast._tcp'] } : {})
  })
  return app
}

function signingCalls(output) {
  const calls = output.calls.filter(([command]) => command === 'codesign').map(([, ...args]) => args)
  // Apple's parser treats an unprefixed requirement as a file path.
  if (process.platform === 'darwin') {
    for (const args of calls) {
      if (!args.includes('-R')) continue
      const spec = args[args.indexOf('-R') + 1]
      const parsed = spawnSync('/usr/bin/csreq', ['-r', spec, '-t'], { encoding: 'utf8' })
      assert.equal(parsed.status, 0, parsed.stderr)
    }
  }
  return calls
}

for (const { args, product, name, identifier, paired } of [
  { args: [], product: 'HafaTVOperatorApp', name: 'Hafa TV Operator',
    identifier: 'com.shimizutechnology.hafatv.rehearsal', paired: false },
  { args: ['--paired'], product: pairedProduct, name: 'Hafa TV Pairing Preview',
    identifier: 'com.shimizutechnology.hafatv.pairingpreview', paired: true }
]) {
  test(name + ' keeps its ad hoc bundle and build-time Node', t => {
    const project = fixture(t)
    const output = project.run(args)
    const app = verifyBundle(output, { product, name, identifier, node: project.node, paired })
    assert.deepEqual(signingCalls(output), [['--sign', '-', app], ['--verify', '--strict', app]])
    assert.deepEqual(output.calls.filter(([command]) => command === 'node').map(([, flag]) => flag), ['-p', '-e'])
  })
}

test('signed release selects the exact identity and verifies its distinct paired bundle', t => {
  const project = fixture(t)
  const output = project.run(releaseArgs)
  const app = verifyBundle(output, {
    product: pairedProduct, name: 'Hafa TV Paired Operator', identifier: releaseIdentifier,
    node: '/opt/homebrew/bin/node', paired: true
  })
  const requirement = 'identifier "' + releaseIdentifier + '" and anchor apple generic and certificate leaf = H"' + identity + '"'
  assert.deepEqual(signingCalls(output), [
    ['--sign', identity, '--options', 'runtime', '--timestamp=none', app],
    ['--verify', '--strict', '-R', '=' + requirement, app]
  ])
  assert.equal(output.calls[0][0], 'node')
})

test('only a separate signed fixed rehearsal ships the supervised entry and build marker', t => {
  const project = fixture(t)
  const output = project.run(fixedArgs)
  const identifier = 'com.shimizutechnology.hafatv.fixedrehearsal'
  const app = verifyBundle(output, {
    product: pairedProduct, name: 'Hafa TV Fixed Rehearsal', identifier,
    node: '/opt/homebrew/bin/node', paired: true, fixed: true
  })
  assert.deepEqual(signingCalls(output), [
    ['--sign', identity, '--options', 'runtime', '--timestamp=none', app],
    ['--verify', '--strict', '-R', '=identifier "' + identifier + '" and anchor apple generic and certificate leaf = H"' + identity + '"', app]
  ])
})

test('the Jellyfin build requires its own signer check, compile flag and exact resources', t => {
  const output = fixture(t).run(jellyfinArgs)
  const identifier = 'com.shimizutechnology.hafatv.jellyfin'
  const app = verifyBundle(output, {
    product: pairedProduct, name: 'Hafa TV Jellyfin', identifier,
    node: '/opt/homebrew/bin/node', paired: true, jellyfin: true
  })
  assert.deepEqual(signingCalls(output), [
    ['--sign', identity, '--options', 'runtime', '--timestamp=none', app],
    ['--verify', '--strict', '-R', '=identifier "' + identifier + '" and anchor apple generic and certificate leaf = H"' + identity + '"', app]
  ])
})

test('the favorites build requires its own signer check, compile flag and exact resources', t => {
  const output = fixture(t).run(favoritesArgs)
  const identifier = 'com.shimizutechnology.hafatv.favorites'
  const app = verifyBundle(output, {
    product: pairedProduct, name: 'Hafa TV', identifier,
    node: '/opt/homebrew/bin/node', paired: true, favorites: true
  })
  assert.deepEqual(signingCalls(output), [
    ['--sign', identity, '--options', 'runtime', '--timestamp=none', app],
    ['--verify', '--strict', '-R', '=identifier "' + identifier + '" and anchor apple generic and certificate leaf = H"' + identity + '"', app]
  ])
})

test('invalid arguments fail before building or signing, including ad hoc and environment-only release identities', t => {
  const project = fixture(t)
  for (const args of [
    ['--jellyfin'], ['--jellyfin', '-'], [...jellyfinArgs, '--fixed-rehearsal'],
    ['--favorites'], ['--favorites', '-'], [...favoritesArgs, '--jellyfin'],
    ['--fixed-rehearsal'], ['--fixed-rehearsal', '-'], ['--fixed-rehearsal', 'z'.repeat(40)], [...fixedArgs, '--paired'],
    ['--paired-release'], ['--paired-release', ''], ['--paired-release', '-'],
    ['--paired-release', 'Developer ID Application'], ['--paired-release', 'a'.repeat(39)],
    ['--paired-release', 'a'.repeat(41)], ['--paired-release', 'z'.repeat(40)],
    [...releaseArgs, '--paired'], ['--paired', identity], [''], ['--unknown']
  ]) {
    const output = project.run(args)
    assert.equal(output.status, 2)
    assert.match(output.stderr, /Usage: build-operator\.sh/)
    assert.equal(output.stdout, '')
    assert.deepEqual(output.calls, [])
  }
  assert.deepEqual(project.stages(), [])
})

for (const args of [releaseArgs, fixedArgs, jellyfinArgs, favoritesArgs]) for (const [failure, actions] of [['--sign', ['--sign']], ['--verify', ['--sign', '--verify']]]) {
  test(args[0] + ' ' + failure + ' failure leaves no bundle and never falls back', t => {
    const project = fixture(t)
    const output = project.run(args, failure)
    assert.equal(output.status, 1)
    assert.equal(output.stdout, '')
    const signing = signingCalls(output)
    assert.deepEqual(signing.map(([action]) => action), actions)
    assert.equal(signing[0][1], identity)
    assert.deepEqual(project.stages(), [])
  })
}

for (const [args, file] of [[favoritesArgs, 'native-bridge.mjs'], [jellyfinArgs, 'jellyfin-operator.mjs'], [releaseArgs, 'home.html'], [fixedArgs, 'fixed-rehearsal.mjs']]) {
  test('a symlink cannot substitute private data for ' + file, t => {
    const project = fixture(t)
    const asset = join(project.root, file)
    rmSync(asset)
    symlinkSync(join(project.root, '.env'), asset)
    const output = project.run(args)
    assert.equal(output.status, 1)
    assert.match(output.stderr, /without symlinks/)
    assert.equal(output.stdout, '')
    assert.deepEqual(signingCalls(output), [])
    assert.deepEqual(project.stages(), [])
  })
}

test('preview still stops when its Node version check fails', t => {
  const project = fixture(t)
  const output = project.run(['--paired'], 'node-version')
  assert.equal(output.status, 1)
  assert.deepEqual(output.calls.map(([command]) => command), ['node', 'node'])
  assert.equal(output.stdout, '')
  assert.deepEqual(project.stages(), [])
})

for (const args of [releaseArgs, fixedArgs, jellyfinArgs, favoritesArgs])
test(args[0] + ' requires a compatible system runtime before building', t => {
  const project = fixture(t)
  const output = project.run(args, 'node-version')
  assert.equal(output.status, 1)
  assert.deepEqual(output.calls.map(([command]) => command), ['node'])
  assert.deepEqual(project.stages(), [])
})

for (const flag of ['HAFATV_FIXED_REHEARSAL', 'HAFATV_JELLYFIN', 'HAFATV_FAVORITES'])
test(`only the paired entry point reads ${flag}`, () => {
  const root = join(source, 'MacPairing', 'Sources')
  const readers = readdirSync(root, { recursive: true }).filter(file =>
    file.endsWith('.swift') && readFileSync(join(root, file), 'utf8').includes(flag))
  assert.deepEqual(readers, [join('HafaTVPairedOperatorApp', 'PairedOperatorApp.swift')])
})
