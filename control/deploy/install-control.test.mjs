import test, { after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { FakeMac, guid, sharedGid } from './fake-mac.fixture.mjs'

const script = fileURLToPath(new URL('./install-control.sh', import.meta.url))
const installed = ['account', 'folders', 'code', 'private']
const staged = [...installed, 'stage']
const live = [...staged, 'switch', 'network']
const base = { concurrency: 4, timeout: 900_000 }

async function works(mac, step, options) {
  const result = await mac.run(step, options)
  assert.equal(result.code, 0, `${step}:\n${result.text}`)
  assert.deepEqual(mac.problems, [])
  return result
}

// The step has to fail, and for the reason the test is about.
async function fails(mac, step, reason) {
  const result = await mac.run(step)
  assert.notEqual(result.code, 0, `${step} should have failed:\n${result.text}`)
  assert.match(result.text, reason)
  assert.deepEqual(mac.problems, [])
  return result
}

const old = { tv: 'old', shown: [] }
function check(mac, { tv, control, shown }, note = '') {
  mac.settle()
  assert.ok(mac.listening(), 'the TV service listens ' + note)
  assert.equal(mac.jobs['com.shimizu.hafa-tv-home'].program.split(' ')[0], tv, 'TV version ' + note)
  assert.deepEqual(mac.showing().sort(), shown.map(name => 'photo ' + name), 'photos on the TV ' + note)
  if (control) assert.equal(mac.jobs['com.shimizu.hafa-control'].version, control, 'control version ' + note)
  assert.deepEqual(readdirSync(mac.photos), [], 'old photo folder ' + note)
  assert.ok(existsSync(mac.archive), 'archive ' + note)
  assert.ok(!existsSync(join(mac.install, 'unfinished')), 'nothing unfinished ' + note)
  assert.deepEqual(mac.problems, [], note)
}

describe('the installer, end to end', base, () => {
  test('every step runs twice, and a dry run changes nothing', async t => {
    const mac = await FakeMac.create(t)
    for (const step of [...installed, 'verify', 'stage', 'switch', 'network', 'update', 'rollback']) {
      if (step === 'network') mac.certificate()
      if (step === 'update') mac.release('two')
      const before = mac.picture()
      const plan = await works(mac, step, { dry: true })
      assert.match(plan.text, /Dry run of '\S+'. Nothing was changed/)
      if (step !== 'verify') assert.match(plan.text, /^\+ /m)
      assert.equal(mac.picture(), before, step + ' --dry-run')
      assert.equal(plan.changes, 0)
      const ran = await works(mac, step)
      const after = mac.picture()
      await works(mac, step)
      assert.equal(mac.picture(), after, step + ' twice')
      if (step === 'switch') {
        assert.match(ran.text, /press Home on the remote and check that Hafa TV opens with photos/)
        check(mac, { tv: 'one', control: 'one', shown: ['a', 'b', 'c'] })
      }
      if (step === 'update') {
        assert.match(ran.text, /press Home on the remote and check that Hafa TV opens with photos/)
        check(mac, { tv: 'two', control: 'two', shown: ['a', 'b', 'c'] })
      }
      if (step === 'rollback') {
        assert.match(ran.text, /press Home on the remote and check that Hafa TV opens with photos/)
        check(mac, { tv: 'one', control: 'one', shown: ['a', 'b', 'c'] })
      }
    }
  })

  test('installs what later parts add, leaves tests out, and passes the real settings', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...installed)
    assert.deepEqual(readdirSync(join(mac.code, 'control')).sort(), ['cli.mjs', 'later-part.mjs', 'public', 'server.mjs'])
    assert.deepEqual(readdirSync(join(mac.code, 'control/public')).sort(), ['index.html', 'later.js'])
    assert.deepEqual(readdirSync(join(mac.code, 'games'), { recursive: true }).sort(), ['look', 'look/icons', 'look/icons/match.svg', 'modules', 'modules/boat', 'modules/boat/icon.svg'])
    assert.ok(!readdirSync(mac.code).some(name => /test|fixture/.test(name)))
    const env = () => mac.jobs['com.shimizu.hafa-control'].env
    const shared = join(mac.root, 'Library/Application Support/HafaTVShared')
    assert.deepEqual(env(), {
      Label: 'com.shimizu.hafa-control', UserName: '_hafacontrol', PATH: '/usr/bin:/bin', StandardOutPath: '/dev/null',
      StandardErrorPath: mac.path('private/var/log/hafa-control.log'),
      HAFA_CONTROL_STATE: mac.path('Library/Application Support/HafaControl'), HAFA_CONTROL_NAME: 'control.example.test',
      HAFA_CONTROL_PORT: '8755', HAFA_CONTROL_INTERFACE: 'en0', HAFA_CONTROL_TLS: shared + '/control-tls',
      HAFA_CONTROL_TLS_UID: '501', HAFA_CONTROL_TLS_GID: '361', HAFA_CONTROL_PUBLISHED: shared + '/published',
      HAFA_CONTROL_SHARED_GID: '361', HAFA_CONTROL_STATUS: shared + '/status', HAFA_CONTROL_STATUS_UID: '501',
      HAFA_CONTROL_CONVERTER: join(mac.code, 'hafa-photo-convert')
    })
    mac.configure({
      HAFA_CONTROL_IMMICH: 'http://127.0.0.1:2000', HAFA_CONTROL_IMMICH_FROM: '2000-01-02', CONTROL_AWAY_HOST: 'away.example.test'
    })
    await works(mac, 'private')
    assert.equal(env().HAFA_CONTROL_AWAY_NAME, 'away.example.test')
    assert.equal(env().HAFA_CONTROL_NAME, 'control.example.test')
    assert.equal(env().HAFA_CONTROL_IMMICH, 'http://127.0.0.1:2000')
    assert.equal(env().HAFA_CONTROL_IMMICH_FROM, '2000-01-02')
    // Node runs as the control account, before launchd is asked to start the job.
    const names = mac.calls.map(call => call.name + ' ' + call.user + ' ' + call.args.join(' '))
    const node = names.findIndex(name => /^node _hafacontrol .*node:sqlite/.test(name))
    assert.ok(node >= 0 && node < names.findIndex(name => name.includes('bootstrap')))
  })
})

describe('the phone games settings', base, () => {
  const names = ['HAFA_CONTROL_GAMES', 'HAFA_CONTROL_GAMES_DIR', 'HAFA_CONTROL_GAMES_UID', 'HAFA_CONTROL_GAMES_GID']
  const folder = '/Library/Application Support/HafaTVShared/games-control'
  const settings = Object.fromEntries(names.map((name, i) => [name, ['games.example.test', folder, '370', '372'][i]]))
  const plist = mac => readFileSync(mac.path('Library/LaunchDaemons/com.shimizu.hafa-control.plist'), 'utf8').replaceAll(mac.root, '/ROOT')
  const given = mac => Object.fromEntries(Object.entries(mac.jobs['com.shimizu.hafa-control'].env).filter(([name]) => name.startsWith('HAFA_CONTROL_GAMES')))
  // What the installer wrote before it knew these settings. Don't regenerate it to make a test pass.
  const before = readFileSync(new URL('./private-job.fixture.plist', import.meta.url), 'utf8')
  const network = before.replace('    <string>--private</string>\n', '')

  test("without them, every step writes what it always wrote, byte for byte", async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: names }) // Even with a server that reads them.
    await mac.setup(...installed)
    assert.equal(plist(mac), before)
    await mac.setup('stage', 'switch', 'network')
    assert.equal(plist(mac), network)
    mac.release('two', { games: names })
    await mac.setup('update')
    assert.equal(plist(mac), network)
    await mac.setup('rollback')
    assert.equal(plist(mac), network)
  })

  test('all four are written by every step that writes the file, and taken out again', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: names })
    await mac.setup(...live)
    // What the games installer's 'account' leaves. The running service doesn't have the new group yet.
    mac.records['/Groups/_hafagamectl'] = { PrimaryGroupID: '372', GroupMembership: '_hafacontrol _hafagames' }
    const job = () => mac.jobs['com.shimizu.hafa-control']
    assert.ok(!job().groups.includes(372))
    mac.configure(settings)
    const wanted = { ...settings, HAFA_CONTROL_GAMES_DIR: mac.root + folder }
    const tv = JSON.stringify(mac.jobs['com.shimizu.hafa-tv-home'])
    const { text } = await works(mac, 'network')
    assert.doesNotMatch(text, /left out/)
    assert.deepEqual(given(mac), wanted)
    assert.ok(job().groups.includes(372), 'the same step gives the running service its new group')
    assert.ok(mac.controlRuns())
    assert.equal(JSON.stringify(mac.jobs['com.shimizu.hafa-tv-home']), tv, 'the TV service was left alone')
    await works(mac, 'private')
    assert.deepEqual(given(mac), wanted)
    await works(mac, 'network')
    mac.release('two', { games: names })
    await works(mac, 'update')
    check(mac, { tv: 'two', control: 'two', shown: ['a', 'b', 'c'] })
    assert.deepEqual(given(mac), wanted)
    await works(mac, 'rollback')
    check(mac, { tv: 'one', control: 'one', shown: ['a', 'b', 'c'] })
    assert.deepEqual(given(mac), wanted)
    // The way back: take the lines out and run the same step.
    mac.configure()
    await works(mac, 'network')
    assert.equal(plist(mac), network)
    assert.ok(mac.controlRuns())
  })

  test("are left out, with a line saying so, when the installed server doesn't know all four", async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.configure(settings)
    const old = /doesn't know the games settings yet, so they're left out/
    assert.match((await works(mac, 'network')).text, old)
    assert.equal(plist(mac), network)
    // With only some of them, the server wouldn't start.
    for (const missing of names) {
      mac.release('two', { games: names.filter(name => name !== missing) })
      assert.match((await works(mac, 'update')).text, old, missing)
      assert.equal(plist(mac), network)
    }
    // Naming one in a comment isn't reading it.
    mac.release('three', { games: names })
    const cli = join(mac.source, 'control/cli.mjs'), text = readFileSync(cli, 'utf8')
    mac.write(cli, text.replace('void process.env.HAFA_CONTROL_GAMES_GID', '// env.HAFA_CONTROL_GAMES_GID'))
    assert.match((await works(mac, 'update')).text, old)
    // A server that reads them, installed with a launchd template that doesn't have them.
    mac.release('four', { games: names })
    const template = join(mac.source, 'control/deploy/com.shimizu.hafa-control.plist.tmpl')
    mac.write(template, readFileSync(template, 'utf8').replace(/^.*HAFA_CONTROL_GAMES.*\n/gm, ''))
    assert.match((await works(mac, 'update')).text, old)
    assert.equal(plist(mac), network)
    // One that reads them in another file than cli.mjs.
    mac.release('five', { games: names.slice(1) })
    mac.write(join(mac.source, 'control/settings.mjs'), `void process.env.${names[0]}\n`)
    assert.doesNotMatch((await works(mac, 'update')).text, old)
    assert.equal(Object.keys(given(mac)).length, 4)
    // Going back to a version from before the games drops them again.
    assert.match((await works(mac, 'rollback')).text, old)
    assert.equal(plist(mac), network)
    check(mac, { tv: 'four', control: 'four', shown: ['a', 'b', 'c'] })
  })

  test('refuses some of them, or a wrong one, before changing anything', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: names })
    await mac.setup(...live)
    const wrong = names.map(name => [name, undefined])
    for (const host of ['', 'games', 'Games.example.test', 'a|b.test', 'games..test', 'games.test-', '-games.test', 'games.123', 'games.example.test:8756']) wrong.push([names[0], host])
    for (const dir of [folder + '/', folder + '/../status', '/tmp', 'games-control', folder.replace('control', 'tv')]) wrong.push([names[1], dir])
    for (const id of ['0', '501', '37', '3700', 'auto', '370 ']) wrong.push([names[2], id], [names[3], id])
    for (const [name, value] of wrong) {
      mac.configure({ ...settings, [name]: value })
      await fails(mac, 'network', new RegExp(name + ' is missing or wrong'))
      assert.equal(mac.changes, 0, `${name}=${value}`)
    }
    assert.ok(mac.controlRuns())
  })
})

describe('the messenger for family off island', base, () => {
  const games = ['HAFA_CONTROL_GAMES', 'HAFA_CONTROL_GAMES_DIR', 'HAFA_CONTROL_GAMES_UID', 'HAFA_CONTROL_GAMES_GID']
  const name = 'HAFA_CONTROL_MESSENGER', address = 'https://messenger.example.test'
  const settings = {
    HAFA_CONTROL_GAMES: 'games.example.test', HAFA_CONTROL_GAMES_DIR: '/Library/Application Support/HafaTVShared/games-control',
    HAFA_CONTROL_GAMES_UID: '370', HAFA_CONTROL_GAMES_GID: '372'
  }
  const given = mac => mac.jobs['com.shimizu.hafa-control'].env[name]

  test('goes to a server that knows it, stays through updates, and verify sees a job that has another one', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games })
    await mac.setup(...live)
    mac.configure({ ...settings, [name]: address })
    assert.match((await works(mac, 'network')).text, /doesn't know the messenger's address yet/)
    assert.equal(given(mac), undefined)
    assert.equal(Object.keys(mac.jobs['com.shimizu.hafa-control'].env).filter(key => key.startsWith('HAFA_CONTROL_GAMES')).length, 4, 'the games stay')
    mac.release('two', { games: [...games, name] })
    assert.doesNotMatch((await works(mac, 'update')).text, /messenger/)
    assert.equal(given(mac), address)
    await works(mac, 'verify')
    mac.configure({ ...settings, [name]: 'https://other.example.test' })
    await fails(mac, 'verify', /has 'https:\/\/messenger\.example\.test' as the messenger, and .*'https:\/\/other\.example\.test'\. Run 'network'/)
    mac.configure(settings)
    await fails(mac, 'verify', /Run 'network'/)
    await works(mac, 'network')
    assert.equal(given(mac), undefined)
    await works(mac, 'verify')
    mac.configure({ ...settings, [name]: address })
    await works(mac, 'network')
    await works(mac, 'rollback')
    assert.equal(given(mac), undefined, 'a server from before it')
    assert.ok(mac.controlRuns())
  })

  test('is https and a plain host with the games, or nothing is changed', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: [...games, name] })
    await mac.setup(...live)
    for (const wrong of ['http://messenger.example.test', 'http://127.0.0.1:8787', 'messenger.example.test', address + '/', address + ':444', address + '/x', address + '#x', 'https://Messenger.example.test',
      'https://localhost', 'https://a.b|c', 'https://me@a.b', 'https://a..b', address + ' ']) {
      mac.configure({ ...settings, [name]: wrong })
      await fails(mac, 'network', /HAFA_CONTROL_MESSENGER is missing or wrong/)
      assert.equal(mac.changes, 0, wrong)
    }
    mac.configure({ [name]: address })
    await fails(mac, 'network', /HAFA_CONTROL_MESSENGER needs the four HAFA_CONTROL_GAMES lines/)
    assert.equal(mac.changes, 0)
    assert.ok(mac.controlRuns())
  })
})

describe('the address without a port', base, () => {
  const reads = ['HAFA_CONTROL_DOOR']
  const file = 'Library/LaunchDaemons/com.shimizu.hafa-control.plist'
  const job = mac => mac.jobs['com.shimizu.hafa-control']
  const plist = mac => readFileSync(mac.path(file), 'utf8').replaceAll(mac.root, '/ROOT')
  const network = readFileSync(new URL('./private-job.fixture.plist', import.meta.url), 'utf8').replace('    <string>--private</string>\n', '')
  const withDoor = network.replace('  <key>UserName</key><string>_hafacontrol</string>\n', '').replace('    <string>/ROOT/opt/homebrew/bin/node</string>\n', `    <string>/ROOT/usr/bin/perl</string>
    <string>/ROOT/usr/local/lib/hafa-control/open-door.pl</string>
    <string>_hafacontrol</string>
    <string>en0</string>
$&`)
  const last = (mac, what) => mac.calls.findLastIndex(({ name, args }) => what.test(name + ' ' + args.join(' ')))
  const stop = /^launchctl bootout .*hafa-control$/

  test('is opened by the job once the setting is there, stays through updates, and goes with the setting', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: reads })
    await mac.setup(...live)
    assert.equal(plist(mac), network, 'without the setting nothing is new')
    assert.equal(last(mac, /^perl /), -1)
    await works(mac, 'verify')
    mac.configure({ CONTROL_WITHOUT_PORT: 'yes' })
    await fails(mac, 'verify', /doesn't open the address without a port yet\. Run 'network'/)
    const before = mac.picture()
    assert.match((await works(mac, 'network', { dry: true })).text, /^\+ \S+\/usr\/bin\/perl \S+\/open-door\.pl _hafacontrol$/m)
    assert.equal(mac.picture(), before)
    await works(mac, 'network')
    assert.equal(plist(mac), withDoor)
    assert.ok(job(mac).door && mac.controlRuns())
    assert.ok(last(mac, /^perl /) >= 0 && last(mac, /^perl /) < last(mac, stop), 'tried before the running page stops')
    await works(mac, 'verify')
    mac.pageRelease('two', { games: reads })
    await works(mac, 'update-page')
    assert.match(mac.calls[last(mac, /^perl /)].args[0], /hafa-control\.new\/open-door\.pl$/)
    assert.ok(last(mac, /^perl /) < last(mac, stop))
    assert.equal(plist(mac), withDoor)
    await works(mac, 'rollback-page')
    assert.equal(plist(mac), withDoor)
    mac.release('two', { games: reads })
    await works(mac, 'update')
    assert.equal(plist(mac), withDoor)
    await works(mac, 'private')
    assert.match(plist(mac), /<key>UserName<\/key><string>_hafacontrol<[\s\S]*--private/)
    assert.doesNotMatch(plist(mac), /open-door/)
    await works(mac, 'verify')
    await works(mac, 'network')
    mac.configure()
    await fails(mac, 'verify', /still opens the address without a port\. Run 'network'/)
    await works(mac, 'network')
    assert.equal(plist(mac), network)
  })

  test('a release that only changes the program that opens the port is installed', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.pageRelease('one')
    assert.match((await works(mac, 'update-page')).text, /already has this release/)
    mac.write(join(mac.source, 'control/deploy/open-door.pl'), 'a new one')
    await works(mac, 'update-page')
    assert.equal(readFileSync(join(mac.code, 'open-door.pl'), 'utf8'), 'a new one')
  })

  test('a server that does not know it keeps its port, also when an update is undone', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.configure({ CONTROL_WITHOUT_PORT: 'yes' })
    assert.match((await works(mac, 'network')).text, /doesn't know the address without a port yet/)
    assert.equal(plist(mac), network)
    await works(mac, 'verify')
    mac.release('two', { games: reads })
    assert.doesNotMatch((await works(mac, 'update')).text, /without a port yet/)
    assert.equal(plist(mac), withDoor)
    // The server knows it, but the installer that put it there didn't bring the program that opens the port.
    unlinkSync(join(mac.code, 'open-door.pl'))
    await works(mac, 'network')
    assert.equal(plist(mac), network)
    assert.match((await works(mac, 'rollback')).text, /doesn't know the address without a port yet/)
    assert.equal(plist(mac), network)
    assert.ok(mac.controlRuns())
  })

  test('a port that something else holds is said, and the page runs on its old port', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: reads })
    await mac.setup(...live)
    mac.portTaken = true
    mac.configure({ CONTROL_WITHOUT_PORT: 'yes' })
    const { text } = await fails(mac, 'network', /THE PAGE DOESN'T ANSWER WITHOUT A PORT\. It works at https:\/\/control\.example\.test:8755/)
    assert.match(text, /Put that right and run 'network' again/)
    assert.ok(mac.controlRuns())
    await fails(mac, 'verify', /doesn't answer at https:\/\/control\.example\.test\. See why/)
    // An update isn't undone for it: the page from before couldn't open the port either.
    mac.pageRelease('two', { games: reads })
    assert.match((await works(mac, 'update-page')).text, /DOESN'T ANSWER WITHOUT A PORT/)
    assert.equal(job(mac).version, 'two')
    mac.portTaken = false
    assert.doesNotMatch((await works(mac, 'network')).text, /PORT/)
    await works(mac, 'verify')
  })

  test('nothing is stopped when giving up root does not work, and nothing starts the server as root', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: reads })
    await mac.setup(...live)
    mac.configure({ CONTROL_WITHOUT_PORT: 'yes' })
    mac.staysRoot = true
    await fails(mac, 'network', /can't become _hafacontrol on this Mac\. Take CONTROL_WITHOUT_PORT out/)
    mac.pageRelease('two', { games: reads })
    await fails(mac, 'update-page', /can't become _hafacontrol/)
    mac.release('two', { games: reads })
    await fails(mac, 'update', /can't become _hafacontrol/)
    assert.equal(last(mac, /^launchctl boot/), -1)
    assert.equal(plist(mac), network)
    mac.staysRoot = false
    // A template whose start line looks different would lose the account and not get the program that takes it on.
    const template = join(mac.code, 'com.shimizu.hafa-control.plist.tmpl')
    mac.write(template, readFileSync(template, 'utf8').replace('    <string>@NODE@</string>', '    <string>@NODE@</string> '))
    await fails(mac, 'network', /would run the control server as root/)
    assert.equal(plist(mac), network)
    assert.equal(last(mac, /^launchctl boot/), -1)
    assert.ok(mac.controlRuns())
  })

  test('is yes or not there', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: reads })
    await mac.setup(...live)
    for (const wrong of ['no', '443', 'YES', 'yes ', 'none']) {
      mac.configure({ CONTROL_WITHOUT_PORT: wrong })
      await fails(mac, 'network', /CONTROL_WITHOUT_PORT is missing or wrong/)
      assert.equal(mac.changes, 0, wrong)
    }
  })
})

describe('the photos for the games', base, () => {
  const names = ['HAFA_CONTROL_GAME_PHOTOS', 'HAFA_CONTROL_GAME_PHOTOS_GID']
  const folder = '/Library/Application Support/HafaTVShared/games-photos'
  const settings = Object.fromEntries(names.map((name, i) => [name, [folder, '372'][i]]))
  const job = mac => mac.jobs['com.shimizu.hafa-control']
  const given = mac => names.map(name => job(mac).env[name])
  const files = mac => readdirSync(mac.gamePhotos)
  const on = mac => [mac.root + folder, '372']
  const off = [undefined, undefined]

  // The control page in use, with photos for the games.
  async function playing(t, version = 'one') {
    const mac = await FakeMac.create(t)
    mac.release(version, { games: names })
    await mac.setup(...live)
    mac.gamesInstalled()
    mac.configure(settings)
    const { text } = await works(mac, 'network')
    assert.doesNotMatch(text, /left out/)
    assert.deepEqual(given(mac), on(mac))
    assert.ok(job(mac).groups.includes(372))
    assert.equal(files(mac).length, 2)
    return mac
  }
  // The folder was emptied while no server ran, so nothing could fill it again. The choices stay where they are.
  function emptied(mac) {
    assert.deepEqual(files(mac), [])
    const at = what => mac.calls.findLastIndex(({ name, args }) => what.test(name + ' ' + args.join(' ')))
    const empty = at(/^find -x .*games-photos -mindepth 1 -delete$/) // -x: not into another disk.
    assert.ok(at(/^launchctl bootout .*hafa-control$/) < empty && empty < at(/^launchctl bootstrap .*hafa-control/), 'between the stop and the start')
    assert.equal(mac.calls[empty].user, '_hafacontrol')
    assert.ok(existsSync(mac.path('Library/Application Support/HafaControl/control.sqlite')))
    assert.ok(mac.controlRuns())
  }

  test('without the setting, nothing asks for the folder, and the job is the same', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: names })
    await mac.setup(...live)
    assert.deepEqual(given(mac), off)
    assert.ok(!mac.calls.some(({ args }) => args.join(' ').includes('games-photos')))
    assert.ok(!existsSync(join(mac.shared, 'games-photos')))
  })

  test('are kept by a new version that looks after them, and by going back to one', async t => {
    const mac = await playing(t)
    await works(mac, 'verify')
    for (const [step, prepare] of [['private'], ['network'], ['update', 'release'], ['rollback'], ['update-page', 'pageRelease'], ['rollback-page']]) {
      if (prepare) mac[prepare]('two', { games: names })
      await works(mac, step)
      assert.deepEqual(given(mac), on(mac), step)
      assert.equal(files(mac).length, 2, step)
      assert.ok(!mac.calls.some(({ name, args }) => name === 'find' && args.includes('-delete') && args.some(arg => arg.endsWith('games-photos'))), step)
    }
  })

  test('are gone when the server that is about to start does not look after them, whichever step it is', async t => {
    const says = /doesn't know the photos for the games yet, so they're left out/
    const mac = await playing(t)
    // An older release, with 'update-page' and with 'update', and back.
    mac.pageRelease('zero')
    const plan = await works(mac, 'update-page', { dry: true })
    assert.match(plan.text, /^\+ empty_unused_game_photos$/m)
    assert.equal(files(mac).length, 2)
    assert.match((await works(mac, 'update-page')).text, says)
    assert.deepEqual(given(mac), off)
    emptied(mac)
    await works(mac, 'rollback-page')
    assert.equal(files(mac).length, 2, 'back with a version that knows them')
    mac.release('zero')
    assert.match((await works(mac, 'update')).text, says)
    emptied(mac)
    await works(mac, 'rollback')
    assert.equal(files(mac).length, 2)

    // Going back from the first version that knows them.
    const first = await FakeMac.create(t)
    await first.setup(...live)
    first.gamesInstalled()
    for (const [release, step, back] of [['pageRelease', 'update-page', 'rollback-page'], ['release', 'update', 'rollback']]) {
      first.configure(settings)
      first[release]('two', { games: names })
      await works(first, step)
      assert.equal(files(first).length, 2, step)
      await works(first, back)
      assert.deepEqual(given(first), off)
      emptied(first)
    }
  })

  test('go onto a page whose server could fill the folder but whose installer never told it to', async t => {
    const mac = await FakeMac.create(t)
    const old = () => {
      const template = join(mac.source, 'control/deploy/com.shimizu.hafa-control.plist.tmpl')
      mac.write(template, readFileSync(template, 'utf8').replace(/^.*HAFA_CONTROL_GAME_PHOTOS.*\n/gm, ''))
      mac.sweep()
    }
    mac.release('one', { games: names })
    old()
    await mac.setup(...live)
    mac.pageRelease('two', { games: names })
    await works(mac, 'update-page')
    assert.deepEqual(given(mac), off)
    mac.configure(settings)
    await fails(mac, 'network', /games-photos is missing. Run 'folders' of the games installer/)
    assert.ok(mac.controlRuns())
    mac.gamesInstalled()
    await works(mac, 'network')
    await works(mac, 'verify')
    assert.deepEqual(given(mac), on(mac))
    assert.equal(files(mac).length, 2)
    await works(mac, 'rollback-page')
    assert.deepEqual(given(mac), off)
    emptied(mac)
  })

  test('are gone when a new page does not start and the one from before comes back by itself', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.gamesInstalled()
    mac.configure(settings)
    mac.pageRelease('two', { games: names, control: 'crashes' })
    // It wrote some before it crashed.
    mac.write(join(mac.gamePhotos, 'list.json'), 'for the games', 0o640)
    await fails(mac, 'update-page', /The control page from before is running again/)
    assert.equal(job(mac).version, 'one')
    emptied(mac)
  })

  test('are gone once the feature is switched off, and are back when it is on again', async t => {
    const mac = await playing(t)
    mac.configure()
    await works(mac, 'network')
    assert.deepEqual(given(mac), off)
    emptied(mac)
    mac.configure(settings)
    await works(mac, 'network')
    assert.equal(files(mac).length, 2)
  })

  test('a folder that cannot be emptied is said, and the page still starts', async t => {
    const mac = await playing(t)
    mac.configure()
    mac.owners.set(mac.key(mac.gamePhotos), { uid: 0, gid: 0 })
    const { text } = await works(mac, 'network')
    assert.match(text, /Couldn't empty .*games-photos\. .*Empty it by hand/)
    assert.ok(mac.controlRuns())
  })

  test('a link in place of the folder stops every step before anything changes, also when nothing uses the folder any more', async t => {
    const mac = await playing(t)
    mac.pageRelease('zero')
    await works(mac, 'update-page') // The page to go back to knows them, the one that runs doesn't.
    const elsewhere = join(mac.shared, 'elsewhere')
    renameSync(mac.gamePhotos, elsewhere)
    symlinkSync(elsewhere, mac.gamePhotos)
    mac.write(join(elsewhere, 'list.json'), 'for the games', 0o640)
    mac.configure()
    for (const step of ['private', 'network', 'verify', 'update', 'update-page', 'rollback', 'rollback-page']) {
      await fails(mac, step, /games-photos is a link, so the photos for the games can't be emptied.*Nothing was changed/)
      assert.equal(mac.changes, 0, step)
      assert.ok(mac.controlRuns(), step)
    }
    assert.deepEqual(readdirSync(elsewhere), ['list.json'])
    unlinkSync(mac.gamePhotos)
    await works(mac, 'network')
  })

  test('verify and every start notice a wrong folder, group or access', async t => {
    const mac = await playing(t)
    const group = mac.records['/Groups/_hafagamectl']
    const dir = mac.gamePhotos
    const owner = { uid: 360, gid: 372 }
    const wrong = [
      [() => chmodSync(dir, 0o755), () => chmodSync(dir, 0o750), /games-photos is '360 372 755 Directory'/],
      [() => chmodSync(dir, 0o770), () => chmodSync(dir, 0o750), /games-photos is '360 372 770 Directory'/],
      [() => mac.owners.set(mac.key(dir), { uid: 370, gid: 372 }), () => mac.owners.set(mac.key(dir), owner), /games-photos is '370 372/],
      [() => mac.owners.set(mac.key(dir), { uid: 360, gid: sharedGid }), () => mac.owners.set(mac.key(dir), owner), /games-photos is '360 361/],
      [() => mac.acls.set(mac.key(dir), ['0: user:agent allow list']), () => mac.acls.clear(), /games-photos has access rules/],
      [() => { group.GroupMembership += ' agent' }, () => { group.GroupMembership = '_hafacontrol _hafagames' }, /_hafagamectl should hold exactly _hafacontrol and _hafagames/],
      [() => { group.NestedGroups = guid('staff') }, () => { delete group.NestedGroups }, /_hafagamectl should hold no other group/],
      [() => { group.PrimaryGroupID = '373' }, () => { group.PrimaryGroupID = '372' }, /isn't the ID of _hafagamectl/],
      // The directory lists members by ID too. That alone lets the game account into the TV's photos.
      [() => { mac.records['/Groups/_hafashare'].GroupMembers += ' ' + guid('_hafagames') }, () => {}, /_hafagames must not have access to .*published/],
    ]
    for (const [spoil, mend, reason] of wrong) {
      spoil()
      await fails(mac, 'verify', reason)
      await fails(mac, 'network', reason)
      assert.equal(mac.changes, 0)
      mend()
    }
    const without = await playing(t)
    rmSync(without.gamePhotos, { recursive: true })
    await fails(without, 'verify', /games-photos is missing\. Run 'folders' of the games installer/)
  })

  test('refuses one of the two settings, or a wrong one, before changing anything', async t => {
    const mac = await FakeMac.create(t)
    mac.release('one', { games: names })
    await mac.setup(...live)
    for (const [name, value, reason = new RegExp(name + ' is missing or wrong')] of [
      [names[0], undefined], [names[1], undefined], [names[0], folder + '/'], [names[0], folder.replace('games-photos', 'published')], [names[0], '/tmp'],
      [names[1], '501'], [names[1], 'auto'], [names[1], String(sharedGid), /The game account must not be in it/],
    ]) {
      mac.configure({ ...settings, [name]: value })
      await fails(mac, 'network', reason)
      assert.equal(mac.changes, 0, `${name}=${value}`)
    }
  })
})

describe('settings and accounts', base, () => {
  test('refuses to run without sudo, or with an unknown step or option', () => {
    const run = (args, env = {}) => spawnSync('/bin/bash', [script, ...args], { env, encoding: 'utf8' })
    if (process.getuid() !== 0) assert.match(run(['account']).stderr, /Run this with sudo/)
    assert.match(run(['account'], { HAFA_TEST_ROOT: '/usr' }).stderr, /no fake commands|is for tests/)
  })

  test('refuses bad settings before changing anything', async t => {
    const mac = await FakeMac.create(t)
    const before = mac.records
    for (const [changes, reason] of [
      [{ CONTROL_HOST: undefined }, /CONTROL_HOST is missing or wrong/],
      [{ CONTROL_HOST: 'a|b.test' }, /CONTROL_HOST is missing or wrong/],
      [{ CONTROL_AWAY_HOST: 'a|b.test' }, /CONTROL_AWAY_HOST is missing or wrong/],
      [{ CONTROL_AWAY_HOST: 'control.example.test' }, /are the same name/],
      [{ CONTROL_UID: 'auto' }, /CONTROL_UID is missing or wrong/],
      [{ SHARED_GID: '501' }, /SHARED_GID is missing or wrong/],
      [{ SHOWN_DIR: '/Users/../Library' }, /can't contain '\.\.'/],
      [{ HIDDEN_DIR: 'relative' }, /HIDDEN_DIR is missing or wrong/],
      [{ SHARED_ROOT_DIR: '/Library' }, /unknown setting: SHARED_ROOT_DIR/],
      [{ HAFA_CONTROL_IMMICH: 'http://127.0.0.1:2000' }, /HAFA_CONTROL_IMMICH_FROM is missing/]
    ]) {
      mac.configure(changes)
      await fails(mac, 'account', reason)
    }
    mac.configure()
    const config = join(mac.install, 'config')
    chmodSync(config, 0o644)
    await fails(mac, 'account', /mode 0600/)
    unlinkSync(config)
    await fails(mac, 'account', /config is missing/)
    assert.deepEqual(mac.records, before)
    assert.equal(mac.changes, 0)
  })

  test('adds both members, although one already belongs through its primary group', async t => {
    const mac = await FakeMac.create(t)
    await works(mac, 'account')
    assert.equal(mac.records['/Groups/_hafashare'].GroupMembership, 'agent _hafacontrol')
    assert.deepEqual(mac.records['/Users/_hafacontrol'], {
      UniqueID: '360', PrimaryGroupID: '361', Password: '*', UserShell: '/usr/bin/false',
      NFSHomeDirectory: '/var/empty', IsHidden: '1', RealName: 'Hafa TV control', GeneratedUID: guid('_hafacontrol')
    })
    // Stopped halfway: the record exists with some of its values.
    delete mac.records['/Users/_hafacontrol'].IsHidden
    delete mac.records['/Groups/_hafashare'].GroupMembership
    await works(mac, 'account')
    assert.equal(mac.records['/Users/_hafacontrol'].IsHidden, '1')
    mac.records['/Groups/_hafashare'].GroupMembership += ' guest'
    await fails(mac, 'account', /should hold exactly/)
  })

  test('refuses a taken ID and an account with other settings', async t => {
    const mac = await FakeMac.create(t)
    mac.records['/Users/_other'] = { UniqueID: '360' }
    await fails(mac, 'account', /UniqueID 360 already belongs to _other/)
    delete mac.records['/Users/_other']
    mac.records['/Groups/_other'] = { PrimaryGroupID: '361' }
    await fails(mac, 'account', /PrimaryGroupID 361 already belongs to _other/)
    delete mac.records['/Groups/_other']
    mac.records['/Users/_hafacontrol'] = { UniqueID: '360', UserShell: '/bin/zsh' }
    await fails(mac, 'account', /already has UserShell '\/bin\/zsh'/)
    assert.equal(mac.changes, 0)
  })
})

describe('folders, access and releases', base, () => {
  test('refuses a link where a folder should be, and folders others can change', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup('account')
    const library = mac.path('Library/Application Support')
    symlinkSync(mac.state, mac.shared)
    mac.sweep()
    await fails(mac, 'folders', /HafaTVShared is a link/)
    unlinkSync(mac.shared)
    chmodSync(library, 0o775)
    await fails(mac, 'folders', /Only root may own or change .*Application Support/)
    chmodSync(library, 0o755)
    await works(mac, 'folders')
    renameSync(mac.shared + '/published', mac.shared + '/moved')
    symlinkSync(mac.state, mac.shared + '/published')
    mac.sweep()
    await fails(mac, 'folders', /published is a link/)
  })

  test('installs only from a release that root alone can change', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup('account', 'folders')
    const file = join(mac.source, 'control/public/index.html')
    chmodSync(file, 0o664)
    await fails(mac, 'code', /Only root may own or change the files/)
    chmodSync(file, 0o644)
    mac.owners.set(mac.key(mac.source), { uid: 501, gid: 20 })
    await fails(mac, 'code', /Only root may own or change/)
    mac.owners.set(mac.key(mac.source), { uid: 0, gid: 0 })
    unlinkSync(join(mac.source, 'bin/hafa-photo-convert'))
    await fails(mac, 'code', /hafa-photo-convert is missing/)
    mac.release('one')
    unlinkSync(join(mac.source, 'control/later-part.mjs'))
    await fails(mac, 'code', /later-part/)
    assert.ok(!existsSync(mac.code), 'nothing was installed')
  })

  test('verify notices access that is too wide or too narrow', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...installed)
    const state = mac.path('Library/Application Support/HafaControl')
    for (const [path, wrong, reason] of [
      [mac.state, 0o755, /_hafacontrol must not have access/],
      [mac.lib, 0o755, /_hafacontrol must not have access/],
      [state, 0o755, /HafaControl is '360 361 755 Directory'/],
      [mac.shared + '/status', 0o770, /status is '501 361 770/],
      [mac.path('private/var/log/hafa-control.log'), 0o644, /hafa-control\.log is wrong/],
      [join(mac.code, 'control/cli.mjs'), 0o666, /Only root may own or change the files/]
    ]) {
      const right = lstatSync(path).mode & 0o777
      chmodSync(path, wrong)
      await fails(mac, 'verify', reason)
      chmodSync(path, right)
    }
    mac.records['/Groups/_hafashare'].GroupMembership = '_hafacontrol'
    await fails(mac, 'verify', /should hold exactly/)
  })

  test('refuses access rules that allow access, while allowing Apple deny delete rules', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup('account')
    const library = mac.path('Library/Application Support')
    mac.acls.set(mac.key(library), ['0: group:everyone deny delete'])
    const releaseFile = join(mac.source, 'control/public/index.html')
    mac.acls.set(mac.key(releaseFile), ['0: group:everyone deny delete'])
    await works(mac, 'folders')
    await works(mac, 'code')
    mac.acls.set(mac.key(library), ['0: group:everyone deny delete', '1: user:agent allow add_file'])
    await fails(mac, 'folders', /access rule that allows access/)
    mac.acls.set(mac.key(library), ['0: group:everyone deny delete'])
    mac.acls.set(mac.key(releaseFile), ['0: group:staff allow write'])
    await fails(mac, 'code', /access rule that allows access/)
    mac.acls.delete(mac.key(releaseFile))
    await works(mac, 'private')
    const installedFile = join(mac.code, 'control/cli.mjs')
    mac.acls.set(mac.key(installedFile), ['0: user:agent allow write'])
    await fails(mac, 'verify', /access rule that allows access/)
  })

  test('checks the folder above CODE before repairing a half-replaced install', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    renameSync(mac.code, mac.code + '.previous')
    const parent = mac.path('usr/local/lib')
    chmodSync(parent, 0o775)
    for (const step of ['switch', 'update', 'rollback']) {
      await fails(mac, step, /Only root may own or change .*usr\/local\/lib/)
      assert.equal(mac.changes, 0, step + ' changed nothing')
      assert.ok(!existsSync(mac.code) && existsSync(mac.code + '.previous'), step + ' did not mend')
    }
  })
})

describe('staging', base, () => {
  test('stops when anything is missing or fails, and publishes nothing it should not', async t => {
    const mac = await FakeMac.create(t)
    await fails(mac, 'stage', /no PrimaryGroupID|has no/)
    await mac.setup(...installed)
    const list = join(mac.install, 'expected-hidden')
    unlinkSync(list)
    await fails(mac, 'stage', /expected-hidden is missing/)
    mac.write(list, '\n\n', 0o600)
    await fails(mac, 'stage', /expected-hidden must list the photos/)
    mac.write(list, 'x.jpg\ny.jpg\n', 0o600)

    const photo = join(mac.hiddenPhotos, 'x.jpg'), away = join(mac.state, 'x.jpg')
    renameSync(photo, away)
    await fails(mac, 'stage', /Missing from the hidden folder: x\.jpg/)
    assert.deepEqual(mac.library.size && [...mac.library.values()], ['hidden'], 'no photo is shown')
    // The person running this knows the photo is gone for good.
    mac.write(join(mac.install, 'accepted-missing-hidden'), 'x.jpg\n', 0o600)
    renameSync(away, join(mac.photos, 'x.jpg'))
    await fails(mac, 'stage', /x\.jpg accepted-missing-hidden-name/)
    unlinkSync(join(mac.install, 'accepted-missing-hidden'))
    renameSync(join(mac.photos, 'x.jpg'), photo)

    mac.write(join(mac.photos, 'd.jpg'), 'damaged', 0o600)
    mac.sweep()
    await fails(mac, 'stage', /d\.jpg damaged/)
    unlinkSync(join(mac.photos, 'd.jpg'))
    assert.ok(!existsSync(join(mac.install, 'staged')))
    await fails(mac, 'switch', /Run 'stage' first/)
    assert.ok(mac.listening())
    assert.match((await works(mac, 'stage')).text, /Published photos: 3/)
    assert.ok(!existsSync(mac.path('Library/Application Support/HafaControl-staging')))

    // The published set is still right, so only the import's own report can tell.
    mac.write(join(mac.hiddenPhotos, 'z.jpg'), 'damaged', 0o600)
    mac.sweep()
    await fails(mac, 'stage', /z\.jpg damaged[^]*The import isn't complete/)
  })

  test('stages a library of more than 150 photos', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...installed)
    for (let i = 0; i < 160; i++) mac.write(join(mac.photos, `more-${i}.jpg`), `photo more ${i}`, 0o600)
    mac.sweep()
    assert.match((await works(mac, 'stage')).text, /Published photos: 163/)
  })

  test('imports nothing when a photo is added during the copy', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...installed)
    const answer = mac.answer
    mac.answer = function (fields) {
      if (fields[2] === 'tar' && fields.includes('-cf')) this.write(join(this.photos, 'late.jpg'), 'photo late', 0o600)
      return answer.call(this, fields)
    }
    await fails(mac, 'stage', /photos changed while they were being copied/)
    assert.equal(mac.library.size, 0)
    mac.answer = answer
    assert.match((await works(mac, 'stage')).text, /Published photos: 4/)
  })

  test('refuses a published set that is wrong or has photos from an earlier try', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    const manifest = join(mac.shared, 'published/manifest.json')
    const publish = mac.publish
    mac.publish = function () { publish.call(this); chmodSync(manifest, 0o644) }
    await fails(mac, 'stage', /published set has a wrong owner or mode/)
    mac.publish = publish
    unlinkSync(join(mac.photos, 'c.jpg'))
    await fails(mac, 'stage', /has 3 photos\. It should have 2/)
  })

  test('refuses a link instead of a photo folder, and a folder the TV service does not read', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...installed)
    renameSync(mac.photos, mac.photos + '-real')
    symlinkSync(mac.photos + '-real', mac.photos)
    mac.sweep()
    await fails(mac, 'stage', /photos should be a folder/)
    unlinkSync(mac.photos)
    renameSync(mac.photos + '-real', mac.photos)
    mac.configure({ SHOWN_DIR: '/Users/agent/.local/share/hafa-tv-home/other' })
    mac.write(join(mac.state, 'other/z.jpg'), 'photo z')
    mac.sweep()
    await fails(mac, 'stage', /isn't the photosDir/)
  })

  test('refuses unsafe expected-hidden and accepted-missing-hidden lists', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...installed)
    const expected = join(mac.install, 'expected-hidden')
    const accepted = join(mac.install, 'accepted-missing-hidden')
    // A symlink, folder, or writable file for expected-hidden is refused.
    unlinkSync(expected)
    symlinkSync(join(mac.install, 'config'), expected)
    mac.sweep()
    await fails(mac, 'stage', /Only root may own or change .*expected-hidden/)
    unlinkSync(expected)
    mac.write(join(expected, 'file'), 'x.jpg\n')
    mac.sweep()
    await fails(mac, 'stage', /expected-hidden must be a plain file/)
    rmSync(expected, { recursive: true })
    mac.write(expected, 'x.jpg\ny.jpg\n', 0o664)
    mac.sweep()
    await fails(mac, 'stage', /Only root may own or change .*expected-hidden/)
    chmodSync(expected, 0o644)
    // The same for accepted-missing-hidden, including a broken symlink.
    symlinkSync(join(mac.install, 'no-such-file'), accepted)
    mac.sweep()
    await fails(mac, 'stage', /Only root may own or change .*accepted-missing-hidden/)
    unlinkSync(accepted)
    mac.write(join(accepted, 'file'), 'x.jpg\n')
    mac.sweep()
    await fails(mac, 'stage', /accepted-missing-hidden must be a plain file/)
    rmSync(accepted, { recursive: true })
    mac.write(accepted, '', 0o600)
    mac.sweep()
    mac.owners.set(mac.key(accepted), { uid: 501, gid: 20 })
    await fails(mac, 'stage', /Only root may own or change .*accepted-missing-hidden/)
    unlinkSync(accepted)
    await works(mac, 'stage')
  })
})

describe('switching', base, () => {
  test('stops nothing while someone may be watching, or when a check fails', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    for (const [app, reason] of [['native', /Someone may be watching/], ['otherInput', /Someone may be watching/],
      ['jellyfin', /Someone may be watching/], ['web', /Someone may be watching/], ['unknown', /can't say whether/]]) {
      mac.app = app
      mac.settle()
      await fails(mac, 'switch', reason)
    }
    mac.app = 'off'
    mac.settle()
    mac.write(join(mac.photos, 'new.jpg'), 'photo new', 0o600)
    await fails(mac, 'switch', /photos changed since 'stage'/)
    unlinkSync(join(mac.photos, 'new.jpg'))
    unlinkSync(join(mac.source, 'home.html'))
    await fails(mac, 'switch', /Fatal: bad version/)
    assert.ok(!mac.calls.some(call => call.args[0] === 'bootout'))
    assert.deepEqual(mac.showing(), ['photo a', 'photo b', 'photo c'])
    assert.ok(!existsSync(mac.archive))
    mac.release('one')
    const switched = await works(mac, 'switch')
    assert.match(switched.text, /Stopping the TV service\.[^]*sudo \S+ switch[^]*sudo \S+ rollback[^]*sudo launchctl bootstrap system .*com\.shimizu\.hafa-tv-home\.plist/)
    check(mac, { tv: 'one', shown: ['a', 'b', 'c'] })
  })

  test('waits for a slow stop, and says how to start the service that never stops', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    mac.stopSeconds = 1000
    const { text } = await fails(mac, 'switch', /still running after 45 seconds/)
    assert.match(text, /THE TV SERVICE IS NOT RUNNING NORMALLY/)
    assert.ok(!existsSync(mac.archive))
    assert.ok(mac.follow(text))
    assert.ok(mac.listening())
    mac.stopSeconds = 40
    await works(mac, 'switch')
    check(mac, { tv: 'one', shown: ['a', 'b', 'c'] })
  })

  test('a photo hidden while the service stops never comes back', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    mac.whileStopping = () => {
      if (!existsSync(join(mac.photos, 'a.jpg'))) return
      renameSync(join(mac.photos, 'a.jpg'), join(mac.hiddenPhotos, 'a.jpg'))
    }
    const { text } = await fails(mac, 'switch', /photos changed while the TV service was stopping/)
    mac.isHidden = photo => photo === 'photo a' || FakeMac.prototype.isHidden.call(mac, photo)
    assert.match(text, /sudo launchctl bootstrap system .*com\.shimizu\.hafa-tv-home\.plist/)
    await works(mac, 'rollback')
    check(mac, old)
    await fails(mac, 'switch', /Run 'stage' first/)
    await fails(mac, 'stage', /a\.jpg already-shown/)
    assert.deepEqual(mac.problems, [])
  })

  test('catches photos that changed at the rename or before an unfinished switch reruns', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    // A photo appears right before the rename to photos-archive.
    const answer = mac.answer
    mac.answer = function (fields) {
      if (fields[0] === 'before' && fields[2] === 'mv' && fields[4] === this.photos && fields[5] === this.archive) {
        this.write(join(this.photos, 'late.jpg'), 'photo late', 0o600)
        this.answer = answer
      }
      return answer.call(this, fields)
    }
    await fails(mac, 'switch', /archived photos don't match 'stage'\. Run 'rollback', then see/)
    assert.deepEqual(mac.showing(), [], 'nothing from the stale import is shown')
    assert.ok(existsSync(mac.archive))
    await works(mac, 'rollback')
    check(mac, old)
    assert.match((await works(mac, 'stage')).text, /Published photos: 4/)
    await works(mac, 'switch')
    check(mac, { tv: 'one', shown: ['a', 'b', 'c', 'late'] })

    // On a rerun of an unfinished first switch, a changed archive also stops before swapping.
    const mac2 = await FakeMac.create(t)
    await mac2.setup(...staged)
    renameSync(mac2.photos, mac2.archive)
    mac2.write(join(mac2.archive, 'extra.jpg'), 'photo extra', 0o600)
    mac2.write(join(mac2.install, 'unfinished'), '', 0o600)
    // Empty photos folder left by the interrupted switch.
    mac2.write(join(mac2.photos, '.keep'), '', 0o600)
    unlinkSync(join(mac2.photos, '.keep'))
    chmodSync(mac2.photos, 0o700)
    mac2.sweep()
    await fails(mac2, 'switch', /archived photos don't match 'stage'\. Run 'rollback', then see/)
    assert.ok(!mac2.calls.some(call => call.args[0] === 'bootout'))
    await works(mac2, 'rollback')
    check(mac2, old)
    assert.match((await works(mac2, 'stage')).text, /Published photos: 4/)
    await works(mac2, 'switch')
    check(mac2, { tv: 'one', shown: ['a', 'b', 'c', 'extra'] })
  })
})

describe('after any failed command, the printed command brings the TV service back', base, () => {
  let printed = 0
  for (const [how, first] of [['fail', 1], ['fail', 2], ['SIGTERM', 1], ['SIGTERM', 2]]) test(`${how}, from ${first}`, async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    const saved = mac.save()
    t.after(saved.remove)
    for (let stopAt = first; ; stopAt += 2) {
      const { code, text, changes } = await mac.run('switch', { stopAt, how })
      if (changes < stopAt) break
      const note = `${how} at change ${stopAt}:\n${text}`
      mac.settle()
      if (code !== 0 && !mac.listening()) {
        printed++
        assert.match(text, /THE TV SERVICE IS NOT RUNNING NORMALLY/, note)
        assert.ok(mac.follow(text), note)
      }
      assert.ok(mac.listening(), note)
      if (how === 'fail' && code !== 0) assert.match(text, /Stopped: /, note)
      assert.deepEqual(mac.problems, [], note)
      saved.restore()
    }
  })
  after(() => assert.ok(printed >= 8, `only ${printed} failures left the service stopped`))
})

describe('going back', base, () => {
  test('works when the new version crashes, was stopped, or says nothing useful', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    assert.match((await works(mac, 'rollback')).text, /nothing to go back to/)
    assert.equal(mac.showing().length, 3)
    mac.release('one', { tv: 'crashes' })
    // The old service is killed, so a status that says "listening" is left behind.
    const { text } = await fails(mac, 'switch', /hasn't said it's listening after 90 seconds/)
    assert.match(text, /THE TV SERVICE IS NOT RUNNING NORMALLY[^]*sudo \S+ rollback[^]*sudo launchctl kickstart -k/)
    await works(mac, 'rollback')
    check(mac, old)

    mac.release('one')
    await works(mac, 'switch')
    mac.hide('photo a')
    check(mac, { tv: 'one', shown: ['b', 'c'] })
    mac.app = 'native'
    mac.settle()
    await fails(mac, 'rollback', /Someone may be watching/)
    check(mac, { tv: 'one', shown: ['b', 'c'] })
    mac.app = 'unknown'
    mac.settle()
    const rolled = await works(mac, 'rollback')
    assert.match(rolled.text, /press Home on the remote and check that Hafa TV opens with no photos/)
    check(mac, old)
    mac.app = undefined
    mac.settle()
    await works(mac, 'switch')
    mac.stopNow('com.shimizu.hafa-tv-home')
    await works(mac, 'rollback')
    check(mac, old)
  })

  test('works after a crash loop starts later, with someone\'s photos back in the old folder', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.hide('photo a')
    mac.write(join(mac.lib, 'hafa-tv-home'), readFileSync(join(mac.lib, 'hafa-tv-home'), 'utf8').replace('works', 'crashes'), 0o700)
    mac.write(join(mac.lib, 'config.json'), 'not JSON', 0o600)
    mac.write(join(mac.photos, 'a.jpg'), 'photo a', 0o600)
    mac.reboot()
    mac.settle(40)
    await works(mac, 'rollback')
    check(mac, old)
    assert.equal(readdirSync(mac.state).filter(name => name.startsWith('photos-archive')).length, 2)
  })

  test('undoes a broken update of either service', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    const one = { tv: 'one', control: 'one', shown: ['a', 'b', 'c'] }
    mac.release('two', { tv: 'crashes' })
    await fails(mac, 'update', /hasn't said it's listening/)
    assert.equal(mac.jobs['com.shimizu.hafa-control'].version, 'one', 'the control server waits for the TV service')
    // Trying again must not make the broken version the one to go back to.
    await fails(mac, 'update', /hasn't said it's listening/)
    await works(mac, 'rollback')
    check(mac, one)
    mac.release('two', { control: 'crashes' })
    await fails(mac, 'update', /control server doesn't answer\. See why: sudo tail/)
    await works(mac, 'rollback')
    check(mac, one)
    assert.equal(mac.jobs['com.shimizu.hafa-control'].mode, 'network')
    mac.app = 'native'
    mac.settle()
    await fails(mac, 'update', /Someone may be watching/)
  })

  test('a second update with the same release changes nothing and keeps the backup', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.release('two')
    await works(mac, 'update')
    const second = await works(mac, 'update')
    assert.match(second.text, /already run this release/)
    assert.equal(second.changes, 0)
    await works(mac, 'rollback')
    check(mac, { tv: 'one', control: 'one', shown: ['a', 'b', 'c'] })
    // Changing a single file on either side, or a converter that can't run, still runs the update.
    await works(mac, 'update')
    mac.write(join(mac.source, 'control/public/index.html'), 'two-b')
    mac.sweep()
    const third = await works(mac, 'update')
    assert.doesNotMatch(third.text, /already run this release/)
    assert.equal(readFileSync(join(mac.code, 'control/public/index.html'), 'utf8'), 'two-b')
    mac.write(join(mac.source, 'games/look/icons/match.svg'), 'another picture')
    mac.sweep()
    await works(mac, 'update')
    assert.equal(readFileSync(join(mac.code, 'games/look/icons/match.svg'), 'utf8'), 'another picture')
    mac.write(join(mac.source, 'games/modules/boat/icon.svg'), 'another boat')
    mac.sweep()
    await works(mac, 'update')
    assert.equal(readFileSync(join(mac.code, 'games/modules/boat/icon.svg'), 'utf8'), 'another boat')
    chmodSync(join(mac.code, 'hafa-photo-convert'), 0o644)
    const fourth = await works(mac, 'update')
    assert.doesNotMatch(fourth.text, /already run this release/)
  })

  test('a leftover status does not pass for a running TV service', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.stopNow('com.shimizu.hafa-tv-home')
    await fails(mac, 'switch', /isn't listening\. Run 'rollback'/)
    await fails(mac, 'update', /one isn't answering\. Run 'rollback'/)
    await works(mac, 'rollback')
    assert.ok(mac.listening())
  })

  test('the network step needs a certificate and a switched TV service', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    await fails(mac, 'network', /still shows its old photo folder/)
    await fails(mac, 'update', /Run 'switch' before the first update/)
    await works(mac, 'switch')
    await fails(mac, 'code', /'update' replaces them in the right order/)
    await fails(mac, 'network', /no control certificate yet/)
    assert.ok(mac.controlRuns())
    mac.curl = () => ({ code: 35 })
    mac.certificate()
    await fails(mac, 'network', /control server doesn't answer/)
  })

  test('runbook: get the old version back with its old photos, then stage and switch later', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    await works(mac, 'switch')
    check(mac, { tv: 'one', control: 'one', shown: ['a', 'b', 'c'] })
    await works(mac, 'rollback')
    check(mac, old)
    rmdirSync(mac.photos)
    renameSync(mac.archive, mac.photos)
    assert.ok(mac.follow('  sudo launchctl kickstart -k system/com.shimizu.hafa-tv-home'))
    assert.ok(mac.listening(), 'the TV service listens')
    assert.equal(mac.jobs['com.shimizu.hafa-tv-home'].program.split(' ')[0], 'old')
    assert.deepEqual(mac.showing().sort(), ['photo a', 'photo b', 'photo c'])
    assert.ok(!existsSync(mac.archive))
    assert.deepEqual(mac.problems, [])
    await works(mac, 'stage')
    await works(mac, 'switch')
    check(mac, { tv: 'one', control: 'one', shown: ['a', 'b', 'c'] })
  })
})

describe('only the control page', base, () => {
  const tvJob = 'com.shimizu.hafa-tv-home', controlJob = 'com.shimizu.hafa-control'
  const page = (tv, control) => ({ tv, control, shown: ['a', 'b', 'c'] })
  const marker = mac => join(mac.install, 'unfinished-page')
  const pagePrevious = mac => mac.code + '.page-previous'

  // Remembers the running TV service and everything it owns, to show later that nobody touched it.
  function watchTV(mac) {
    const job = mac.jobs[tvJob]
    const files = () => mac.picture().split('\n').filter(line => line.startsWith('/Users/agent') || line.startsWith('/Library/LaunchDaemons/' + tvJob))
    const before = files()
    assert.ok(before.length > 10)
    return note => {
      assert.equal(mac.jobs[tvJob], job, 'the TV service never restarted ' + note)
      assert.ok(mac.listening(), 'the TV service listens ' + note)
      assert.deepEqual(files(), before, "the TV service's files " + note)
    }
  }
  const pageRuns = (mac, version, note = '') => {
    assert.ok(mac.controlRuns(), 'the page runs ' + note)
    assert.equal(mac.jobs[controlJob].version, version, 'page version ' + note)
    assert.equal(mac.jobs[controlJob].mode, 'network', 'mode ' + note)
    assert.equal(readFileSync(join(mac.code, 'control/public/index.html'), 'utf8'), version, 'page files ' + note)
    assert.ok(!existsSync(marker(mac)), 'nothing unfinished ' + note)
    assert.deepEqual(mac.problems, [], note)
  }

  test('updates and goes back while somebody watches, twice, and a dry run changes nothing', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    assert.match((await works(mac, 'rollback-page')).text, /none to undo/)
    assert.equal(mac.changes, 0)
    mac.pageRelease('two')
    mac.app = 'native'
    mac.settle()
    const same = watchTV(mac)
    for (const [step, version, said] of [['update-page', 'two', /new control page answers. The TV service kept running/], ['rollback-page', 'one', /OK/]]) {
      const before = mac.picture()
      const plan = await works(mac, step, { dry: true })
      assert.match(plan.text, /^\+ launchctl bootout system\/com\.shimizu\.hafa-control$/m)
      assert.doesNotMatch(plan.text, /^\+.*hafa-tv-home/m)
      assert.equal(plan.changes, 0)
      assert.equal(mac.picture(), before, step + ' --dry-run')
      assert.match((await works(mac, step)).text, said)
      assert.ok(!mac.calls.some(call => call.name === 'launchctl' && call.args[0] !== 'print' && call.args.join().includes(tvJob)))
      pageRuns(mac, version)
      same('after ' + step)
      const after = mac.picture()
      await works(mac, step)
      assert.equal(mac.changes, 0, step + ' twice')
      assert.equal(mac.picture(), after, step + ' twice')
    }
  })

  test('refuses when the TV side changed, says what, and changes nothing', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    const same = watchTV(mac)
    const set = (name, text, mode) => { mac.write(join(mac.source, name), text, mode); mac.sweep() }
    for (const [change, reason] of [
      [() => set('bin/hafa-tv-home', 'another program', 0o755), /^ {2}the TV program \(hafa-tv-home\)$/m],
      [() => set('home.html', 'another'), /^ {2}home\.html$/m],
      [() => set('photos.mjs', "import './home.cjs'\nexport const photos = 2"), /^ {2}photos\.mjs$/m],
      [() => set('new part.mjs', ''), /^ {2}new part\.mjs$/m],
      [() => unlinkSync(join(mac.source, 'published-manifest.mjs')), /^ {2}published-manifest\.mjs$/m],
      [() => set('MacPairing/deploy/' + tvJob + '.plist', 'another job'), /another job file for the TV service \(com\.shimizu\.hafa-tv-home\.plist\)/]
    ]) {
      mac.pageRelease('two')
      change()
      const { text } = await fails(mac, 'update-page', reason)
      assert.match(text, /Nothing was changed/)
      assert.equal((text.match(/^ {2}\S.*$/gm) ?? []).length, /another job/.test(text) ? 0 : 1, 'names only what changed:\n' + text)
      assert.equal(mac.changes, 0)
      pageRuns(mac, 'one')
      same()
    }
    // Everything at once is all named, and 'update' does take it.
    mac.release('two')
    const { text } = await fails(mac, 'update-page', /the TV program[^]*home\.html/)
    assert.match(text, /Use 'update'/)
    await works(mac, 'update')
    check(mac, page('two', 'two'))
  })

  test('refuses when the settings the TV service gets are not the ones it has, or cannot be read', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.pageRelease('two')
    const config = join(mac.lib, 'config.json'), text = readFileSync(config, 'utf8')
    mac.write(config, JSON.stringify({ ...JSON.parse(text), statusDir: '/elsewhere' }), 0o600)
    await fails(mac, 'update-page', /^ {2}the statusDir setting in config\.json$/m)
    mac.write(config, 'not JSON', 0o600)
    await fails(mac, 'update-page', /Stopped/)
    assert.equal(mac.changes, 0)
    mac.write(config, text, 0o600)
    // The TV service's pages can't be listed: that is never "no change".
    renameSync(join(mac.lib, 'assets'), join(mac.lib, 'gone'))
    await fails(mac, 'update-page', /Can't compare this release/)
    assert.equal(mac.changes, 0)
    renameSync(join(mac.lib, 'gone'), join(mac.lib, 'assets'))
    await works(mac, 'update-page')
    pageRuns(mac, 'two')
  })

  test('a new page that does not start is taken out again by itself', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    const same = watchTV(mac)
    mac.pageRelease('two', { control: 'crashes' })
    const { text } = await fails(mac, 'update-page', /control server doesn't answer/)
    assert.match(text, /TV service wasn't touched[^]*page from before is running again/)
    assert.doesNotMatch(text, /TV SERVICE IS NOT RUNNING|CONTROL PAGE IS NOT RUNNING/)
    pageRuns(mac, 'one')
    same()
    assert.ok(!existsSync(pagePrevious(mac)))
    mac.pageRelease('three')
    await works(mac, 'update-page')
    pageRuns(mac, 'three')
    await works(mac, 'rollback-page')
    pageRuns(mac, 'one')
    same()
  })

  test('says what to run when even the old page does not come back', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    const same = watchTV(mac)
    mac.pageRelease('two')
    const curl = mac.curl
    mac.curl = () => ({ code: 7 })
    const { text } = await fails(mac, 'update-page', /CONTROL PAGE IS NOT RUNNING[^]*sudo \S+ rollback-page/)
    assert.doesNotMatch(text, /running again/)
    await fails(mac, 'update', /didn't finish\. Run 'rollback-page' first/)
    mac.curl = curl
    await works(mac, 'rollback-page')
    pageRuns(mac, 'one')
    same()
  })

  test('keeps both ways back apart: rollback undoes the update, rollback-page only the page', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.release('two')
    await works(mac, 'update')
    mac.pageRelease('three')
    await works(mac, 'update-page')
    check(mac, page('two', 'three'))
    await works(mac, 'rollback')
    check(mac, page('one', 'one'))
    // The page called two never ran with this TV service, so it can't come back alone.
    assert.match((await works(mac, 'rollback-page')).text, /none to undo/)
    check(mac, page('one', 'one'))
    // An installer from before this step doesn't know the folder and leaves it behind.
    mac.write(join(pagePrevious(mac), 'home.html'), 'two')
    mac.sweep()
    await fails(mac, 'rollback-page', /belongs to another version of the TV service/)
    assert.equal(mac.changes, 0)
    mac.release('four')
    await works(mac, 'update')
    mac.pageRelease('five')
    await works(mac, 'update-page')
    await works(mac, 'rollback-page')
    check(mac, page('four', 'four'))
    mac.release('five')
    await fails(mac, 'update-page', /home\.html/)
    await works(mac, 'update')
    assert.match((await works(mac, 'rollback-page')).text, /none to undo/)
    check(mac, page('five', 'five'))
    mac.pageRelease('six')
    await works(mac, 'update-page')
    mac.release('seven')
    await works(mac, 'update')
    assert.match((await works(mac, 'rollback-page')).text, /none to undo/, 'an update ends the way back of the page before it')
    check(mac, page('seven', 'seven'))
  })

  test('waits for its turn: not before the first switch, nor after a step that was cut off', async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...staged)
    await fails(mac, 'update-page', /Run 'switch' before the first update/)
    await mac.setup('switch', 'network')
    mac.release('two', { control: 'crashes' })
    await fails(mac, 'update', /control server doesn't answer/)
    for (const step of ['update-page', 'rollback-page']) {
      await fails(mac, step, /didn't finish/)
      assert.equal(mac.changes, 0)
    }
    await works(mac, 'rollback')
    check(mac, page('one', 'one'))
  })

  for (const how of ['fail', 'SIGTERM']) test(`any ${how} leaves a whole page running and the TV service alone`, async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.pageRelease('two')
    const saved = mac.save()
    t.after(saved.remove)
    let stopAt = 1, back = 0
    for (; ; stopAt++) {
      const same = watchTV(mac)
      const { code, text, changes } = await mac.run('update-page', { stopAt, how })
      if (changes < stopAt) break
      const note = `(${how} at change ${stopAt})\n${text}`
      if (code !== 0) back++
      pageRuns(mac, code === 0 ? 'two' : 'one', note)
      same(note)
      saved.restore()
    }
    assert.ok(back > 8 && stopAt < 60, `${back} of ${stopAt}`)
  })

  // The same as for the steps below: stopped dead at every change, then a restart of the Mac.
  for (const step of ['update-page', 'rollback-page']) test(`killed at any point of ${step}`, async t => {
    const mac = await FakeMac.create(t)
    await mac.setup(...live)
    mac.release('two')
    await mac.setup('update')
    mac.pageRelease('three')
    if (step === 'rollback-page') await mac.setup('update-page')
    const start = mac.save()
    t.after(start.remove)
    let stopAt = 1, gaps = 0
    for (; ; stopAt++) {
      const { code } = await mac.run(step, { stopAt, how: 'SIGKILL' })
      if (code === 0) break
      const note = `(killed at change ${stopAt} of ${step})`
      mac.reboot()
      // Between the two renames there's no page. Otherwise it's one whole version or the other.
      if (existsSync(mac.code)) {
        const version = readFileSync(join(mac.code, 'control/public/index.html'), 'utf8')
        assert.ok(['two', 'three'].includes(version), note)
        assert.equal(mac.jobs[controlJob].version, version, note)
      } else gaps++
      const killed = mac.save()
      for (const [steps, tv, control] of [[[step], 'two', step === 'update-page' ? 'three' : 'two'],
        [['update-page', 'rollback-page'], 'two', 'two'], [['rollback-page'], 'two', 'two'], [['rollback'], 'one', 'one']]) {
        for (const next of steps) await works(mac, next)
        check(mac, page(tv, control), `after ${steps.join(' and ')} ${note}`)
        assert.ok(!existsSync(marker(mac)), note)
        killed.restore()
      }
      killed.remove()
      start.restore()
    }
    assert.ok(stopAt > 6 && gaps >= 1 && gaps <= 2, `${stopAt} points, ${gaps} without a page`)
  })
})

// Stops the installer dead at every change it makes, sometimes halfway through a
// copy or a delete, and restarts the Mac. Then the step runs again and is rolled
// back, and separately it's rolled back straight away.
const photos = { a: ['a', 'b', 'c'], b: ['b', 'c'] }
for (const { step, setup, done, back, untouched } of [
  { step: 'switch', setup: mac => mac.setup(...staged), done: { tv: 'one', control: 'one', shown: photos.a }, back: old },
  { step: 'update', done: { tv: 'two', control: 'two', shown: photos.b }, back: { tv: 'one', control: 'one', shown: photos.b }, untouched: old,
    setup: async mac => { await mac.setup(...live); mac.hide('photo a'); mac.release('two') } },
  { step: 'rollback', done: { tv: 'one', control: 'one', shown: photos.b }, back: { tv: 'one', control: 'one', shown: photos.b },
    setup: async mac => { await mac.setup(...live); mac.hide('photo a'); mac.release('two'); await mac.setup('update') } }
]) {
  describe(`killed at any point of ${step}`, base, () => {
    let next = 1, last = Infinity
    for (const worker of [1, 2, 3, 4]) test('worker ' + worker, async t => {
      const mac = await FakeMac.create(t)
      await setup(mac)
      const start = mac.save()
      t.after(start.remove)
      for (let stopAt; (stopAt = next++) <= last;) {
        const { code } = await mac.run(step, { stopAt, how: 'SIGKILL' })
        if (code === 0) { last = Math.min(last, stopAt); break }
        assert.equal(code, 'SIGKILL')
        const note = `(killed at change ${stopAt} of ${step})`
        mac.reboot()
        assert.deepEqual(mac.problems, [], note)
        const begun = existsSync(join(mac.install, 'unfinished')) || !existsSync(mac.lib + '.previous')
        const killed = mac.save()
        await works(mac, step)
        check(mac, done, 'after a second run ' + note)
        await works(mac, 'rollback')
        check(mac, back, 'after a second run and a rollback ' + note)
        killed.restore()
        killed.remove()
        await works(mac, 'rollback')
        if (step === 'switch' && !existsSync(mac.archive)) assert.equal(mac.showing().length, 3, 'nothing had been replaced ' + note)
        // Before it begins replacing anything, going back means undoing the step before.
        else check(mac, begun || !untouched ? back : untouched, 'after a rollback ' + note)
        start.restore()
      }
    })
    after(() => assert.ok(last > 10 && last < 100, `${last} points`))
  })
}

// A plain one-colour PNG. The converter goes by contents, not by name.
function picture(color) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const size = Buffer.from([0, 0, 0, 64, 0, 0, 0, 64, 8, 2, 0, 0, 0])
  const rows = Buffer.concat(Array(64).fill(Buffer.from([0, ...Array(64).fill(color).flat()])))
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', size), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

// Runs 'stage' against a real control server and converter. Set HAFATV_CONTROL_RELEASE to a checkout.
test('stages into the real control server', {
  skip: !(process.env.HAFATV_CONTROL_RELEASE && process.env.HAFATV_PHOTO_CONVERT), timeout: 120_000
}, async t => {
  const gid = process.getgroups().find(id => id >= 200 && id < 500 && id !== sharedGid)
  assert.ok(gid, 'needs a group with an ID between 200 and 499')
  const mac = await FakeMac.create(t, { realControl: process.env.HAFATV_CONTROL_RELEASE, gid })
  for (const [i, name] of ['a', 'b', 'c'].entries()) mac.write(join(mac.photos, name + '.jpg'), picture([80 * i, 40, 200]), 0o600)
  for (const [i, name] of ['x', 'y'].entries()) mac.write(join(mac.hiddenPhotos, name + '.jpg'), picture([250, 90 * i, 10]), 0o600)
  await mac.setup(...installed)
  for (const folder of ['control', 'control/public']) {
    const wanted = readdirSync(join(process.env.HAFATV_CONTROL_RELEASE, folder)).filter(name => /\.(mjs|js|html|css)$/.test(name) && !/\.(test|fixture)\./.test(name))
    const have = readdirSync(join(mac.code, folder))
    assert.deepEqual(wanted.filter(name => !have.includes(name)), [], 'everything in ' + folder)
  }
  const { text } = await works(mac, 'stage')
  t.diagnostic(text.trim().replaceAll('\n', ' | '))
  assert.match(text, /shown: 3 in the folder, 3 added/)
  assert.match((await works(mac, 'stage')).text, /shown: 3 in the folder, 0 added, 3 already known/)
  renameSync(join(mac.hiddenPhotos, 'x.jpg'), join(mac.state, 'x.jpg'))
  await fails(mac, 'stage', /Missing from the hidden folder: x\.jpg/)
  assert.match(mac.log, /controlReady/)
  assert.doesNotMatch(mac.log, /controlCommandFailed|controlRollbackFailed|Reconciling/)
})
