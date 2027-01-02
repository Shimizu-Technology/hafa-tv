import test, { describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync
} from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { guid } from '../../control/deploy/fake-mac.fixture.mjs'
import { GamesMac, far, farGid, farJob, gamesControlGid, gamesGid, gamesJob, host, quietJob, radioJob } from './games-mac.fixture.mjs'

const script = fileURLToPath(new URL('./install-games.sh', import.meta.url))
const base = { concurrency: 4, timeout: 900_000 }

async function works(mac, step, options) {
  const result = await mac.run(step, options)
  assert.equal(result.code, 0, `${step}:\n${result.text}`)
  assert.deepEqual(mac.problems, [])
  return result
}

// The whole Mac is as it was, or as another run left it. Says only what differs.
function same(now, wanted, note) {
  const [a, b] = [now.split('\n'), wanted.split('\n')]
  assert.deepEqual([...a.filter(line => !b.includes(line)), '---', ...b.filter(line => !a.includes(line))].slice(0, 20), ['---'], note)
}

// The step has to fail, and for the reason the test is about.
async function fails(mac, step, reason) {
  const result = await mac.run(step)
  assert.notEqual(result.code, 0, `${step} should have failed:\n${result.text}`)
  assert.match(result.text, reason)
  assert.deepEqual(mac.problems, [])
  return result
}

// A Mac with these steps done. The keeper writes the certificate once the folder exists.
async function installed(t, ...steps) {
  const mac = await GamesMac.create(t)
  await does(mac, ...steps)
  return mac
}
async function does(mac, ...steps) {
  for (const step of steps) {
    await works(mac, step)
    if (step === 'folders') mac.certificate()
  }
}
const running = ['account', 'folders', 'code', 'start']

// A Mac as the installer before this one left it: no control group, folder or setting,
// and a running server and launchd template that know nothing about them.
async function before(mac) {
  mac.release('old', { control: false })
  mac.edit(`games/deploy/${gamesJob}.plist.tmpl`, text => text.replace(/^.*HAFA_GAMES_CONTROL.*\n/m, ''))
  await does(mac, ...running)
  delete mac.records['/Groups/_hafagamectl']
  rmSync(mac.controlLink, { recursive: true })
  mac.configure({ GAMES_CONTROL_GID: undefined })
}

describe('the installer, end to end', base, () => {
  test('every step runs twice, and a dry run changes nothing', async t => {
    const mac = await GamesMac.create(t)
    const twice = async (step, version) => {
      const before = mac.picture()
      const plan = await works(mac, step, { dry: true })
      assert.match(plan.text, /Dry run of '\w+'. Nothing was changed/)
      if (step !== 'verify') assert.match(plan.text, /^\+ /m)
      same(mac.picture(), before, step + ' --dry-run')
      assert.equal(plan.changes, 0)
      await works(mac, step)
      const after = mac.picture()
      await works(mac, step)
      same(mac.picture(), after, step + ' twice')
      mac.settle()
      assert.equal(mac.playing(), version, step)
    }
    await twice('account', null)
    await twice('folders', null)
    mac.certificate()
    await twice('code', null)
    await twice('start', 'one')
    await twice('verify', 'one')
    mac.release('two')
    await twice('code', 'one')
    await twice('start', 'two')
    await twice('verify', 'two')
    await twice('rollback', 'one')
  })

  test('the launchd job has every setting the server reads', async t => {
    const mac = await installed(t, ...running)
    const { env } = mac.jobs[gamesJob]
    assert.deepEqual(env, {
      Label: gamesJob, UserName: '_hafagames', ProcessType: 'Interactive', PATH: '/usr/bin:/bin', StandardOutPath: '/dev/null', StandardErrorPath: mac.log,
      HAFA_GAMES_SCREEN: 'tv', HAFA_GAMES_NAME: host, HAFA_GAMES_INTERFACE: 'en0', HAFA_GAMES_TLS: mac.tls,
      HAFA_GAMES_TLS_UID: '501', HAFA_GAMES_TLS_GID: '371', HAFA_GAMES_SOCKET: mac.link + '/games.sock',
      HAFA_GAMES_CONTROL: mac.controlLink
    })
    const plist = readFileSync(mac.plist, 'utf8')
    for (const line of ['<key>RunAtLoad</key><true/>', '<key>KeepAlive</key><true/>', '<key>Umask</key><integer>63</integer>']) {
      assert.ok(plist.includes(line), line)
    }
    assert.equal(lstatSync(mac.plist).mode & 0o777, 0o644)
    const { configFromEnv } = await import(pathToFileURL(join(mac.gamesCode, 'games/server.mjs')))
    const missing = Object.entries(configFromEnv(env)).filter(([, value]) => value === undefined).map(([name]) => name)
    const off = ['photosDir', 'photosUid', 'photosGid', 'farDir', 'cameraDir', 'stateDir', 'stage']
    assert.deepEqual(missing.sort(), off.sort(), 'every setting is given, but the photos, players far away, the camera and the picture drawn here, which are off')
    assert.doesNotMatch(plist, /HAFA_GAMES_FAR</, 'and without their settings players far away stay off')
    assert.deepEqual([mac.jobs[farJob].loaded, existsSync(mac.farPlist), existsSync(mac.farLink), mac.records['/Users/_hafafar']], [false, false, false, undefined])
  })

  test("leaves HAFA_GAMES_CONTROL out with a clear line when the server doesn't know it", async t => {
    const mac = await GamesMac.create(t)
    mac.release('old', { control: false })
    await does(mac, 'account', 'folders', 'code')
    const dry = await works(mac, 'start', { dry: true })
    assert.match(dry.text, /doesn't know HAFA_GAMES_CONTROL yet, so it's left out/)
    assert.equal(dry.changes, 0)
    const started = await works(mac, 'start')
    assert.match(started.text, /doesn't know HAFA_GAMES_CONTROL yet, so it's left out/)
    assert.equal(mac.jobs[gamesJob].env.HAFA_GAMES_CONTROL, undefined)
    assert.doesNotMatch(readFileSync(mac.plist, 'utf8'), /HAFA_GAMES_CONTROL/)

    // Upgrading to a version that knows HAFA_GAMES_CONTROL adds it back, with no warning line.
    mac.release('new', { control: true })
    await works(mac, 'code')
    const upgraded = await works(mac, 'start')
    assert.doesNotMatch(upgraded.text, /doesn't know HAFA_GAMES_CONTROL/)
    assert.equal(mac.jobs[gamesJob].env.HAFA_GAMES_CONTROL, mac.controlLink)

    // Rolling back to the old version drops HAFA_GAMES_CONTROL again, with the line.
    const dryBack = await works(mac, 'rollback', { dry: true })
    assert.match(dryBack.text, /doesn't know HAFA_GAMES_CONTROL yet, so it's left out/)
    assert.equal(dryBack.changes, 0)
    const back = await works(mac, 'rollback')
    assert.match(back.text, /doesn't know HAFA_GAMES_CONTROL yet, so it's left out/)
    assert.equal(mac.jobs[gamesJob].env.HAFA_GAMES_CONTROL, undefined)
    assert.doesNotMatch(readFileSync(mac.plist, 'utf8'), /HAFA_GAMES_CONTROL/)
  })

  test('finds out whether the server knows HAFA_GAMES_CONTROL, whatever else it prints', async t => {
    const mac = await installed(t, 'account', 'folders')
    const server = 'games/server.mjs'
    mac.edit(server, text => 'process.stdout.write("loading")\n' + text.replace(/\n\/\/ one works$/, '\nprocess.stdout.write("loaded")$&'))
    await does(mac, 'code', 'start')
    assert.equal(mac.jobs[gamesJob].env.HAFA_GAMES_CONTROL, mac.controlLink)
    // The words alone, in something else a server prints, don't count.
    mac.release('two', { control: false })
    mac.edit(server, text => 'console.log("no version reads HAFA_GAMES_CONTROL\\nreads HAFA_GAMES_CONTROL\\nreads-control\\n-reads-control")\n' + text)
    await works(mac, 'code')
    assert.match((await works(mac, 'start')).text, /doesn't know HAFA_GAMES_CONTROL yet/)
    assert.equal(mac.jobs[gamesJob].env.HAFA_GAMES_CONTROL, undefined)
    // A server that knows it, with a launchd template that can't pass it on.
    mac.release('three')
    mac.edit(`games/deploy/${gamesJob}.plist.tmpl`, text => text.replace(/^.*HAFA_GAMES_CONTROL.*\n/m, ''))
    await works(mac, 'code')
    assert.match((await works(mac, 'start')).text, /doesn't know HAFA_GAMES_CONTROL yet/)
  })
})

describe('the camera page', base, () => {
  const folder = 'games/camera/files'
  const given = mac => mac.jobs[gamesJob].env.HAFA_GAMES_CAMERA
  const installedFiles = mac => (existsSync(join(mac.gamesCode, folder)) ? readdirSync(join(mac.gamesCode, folder)).sort() : [])
  async function withCamera(t) {
    const mac = await GamesMac.create(t)
    mac.configure({ GAMES_CAMERA: 'on' })
    await does(mac, 'account', 'folders')
    return mac
  }

  test('without the setting the model stays behind and the job says nothing about it', async t => {
    const mac = await installed(t, 'account', 'folders')
    mac.model()
    await does(mac, 'code', 'start', 'verify')
    assert.deepEqual(installedFiles(mac), [])
    assert.equal(given(mac), undefined)
    assert.doesNotMatch(readFileSync(mac.plist, 'utf8'), /<key>HAFA_GAMES_CAMERA/)
  })

  test('with it, exactly the four files are installed, the server finds them good, and taking the line out ends it', async t => {
    const mac = await withCamera(t)
    const names = mac.model()
    assert.equal(names.length, 4)
    await does(mac, 'code', 'start', 'verify')
    assert.deepEqual(installedFiles(mac), names.sort())
    for (const name of names) assert.equal(lstatSync(join(mac.gamesCode, folder, name)).mode & 0o777, 0o644)
    assert.equal(given(mac), join(mac.gamesCode, folder))
    const { loadCameraAssets } = await import(pathToFileURL(join(mac.gamesCode, 'games/camera/assets.mjs')))
    const routes = loadCameraAssets(given(mac))
    for (const route of ['/camera', '/camera/test', '/camera/capture.mjs', '/camera/moves.mjs']) assert.ok(routes.has(route), route)
    for (const fixture of ['measure.mjs', 'recorded.json', 'pier.test.mjs']) {
      assert.equal(existsSync(join(mac.gamesCode, 'games/camera', fixture)), false, fixture)
    }
    // An installed file that changes later is noticed.
    writeFileSync(join(mac.gamesCode, folder, names[0]), 'changed')
    await fails(mac, 'verify', /./)
    await works(mac, 'code')
    await works(mac, 'verify')
    mac.configure()
    await works(mac, 'start')
    assert.equal(given(mac), undefined)
  })

  test('refuses a model that is missing, changed, not whole or with something beside it, before anything changes', async t => {
    const mac = await withCamera(t)
    const refuses = async reason => {
      const before = mac.picture()
      assert.match((await fails(mac, 'code', reason)).text, /Nothing was changed/)
      same(mac.picture(), before, String(reason))
    }
    await refuses(/games\/camera\/files is missing/)
    const [first, second] = mac.model()
    const put = (name, text) => { mac.write(join(mac.source, folder, name), text); mac.sweep() }
    put(first, 'something else')
    await refuses(/isn't the file it should be/)
    put(first, `// made up ${first}`)
    unlinkSync(join(mac.source, folder, second))
    await refuses(new RegExp(second.replaceAll('.', '\\.')))
    put(second, `// made up ${second}`)
    put('extra.js', 'extra')
    await refuses(/extra\.js doesn't belong there/)
    unlinkSync(join(mac.source, folder, 'extra.js'))
    await works(mac, 'code')
  })

  test('which device is the house camera is kept in a folder of the game account alone, through an install and a way back', async t => {
    const mac = await withCamera(t)
    const state = mac.path('private/var/db/hafa-games-state')
    const kept = () => mac.jobs[gamesJob].env.HAFA_GAMES_STATE
    mac.release('old', { house: false })
    mac.model()
    await does(mac, 'code')
    assert.match((await works(mac, 'start')).text, /doesn't know the house camera yet, so HAFA_GAMES_STATE is left out/)
    await works(mac, 'verify')
    assert.deepEqual([kept(), existsSync(state)], [undefined, false])

    // An ordinary update: code and start. Nobody has to think of the folder.
    mac.release('new')
    mac.model()
    await does(mac, 'code', 'start', 'verify')
    assert.equal(kept(), state)
    const { configFromEnv } = await import(pathToFileURL(join(mac.gamesCode, 'games/server.mjs')) + '?house')
    assert.equal(configFromEnv(mac.jobs[gamesJob].env).stateDir, state)
    assert.equal(lstatSync(state).mode & 0o777, 0o700)
    assert.deepEqual(mac.owners.get(mac.key(state)), { uid: 370, gid: 0 })
    mac.put(join(state, 'house-camera.json'), 370, 0, 0o600, 'the house camera')

    // Another install, back to the one that doesn't know it, and forward again: it's still there.
    await works(mac, 'rollback')
    assert.equal(kept(), undefined)
    mac.release('newer')
    mac.model()
    await does(mac, 'code', 'start', 'verify')
    assert.equal(kept(), state)
    assert.equal(readFileSync(join(state, 'house-camera.json'), 'utf8'), 'the house camera')

    // Somebody else could look in: verify says so, and start puts it right.
    chmodSync(state, 0o755)
    await fails(mac, 'verify', /hafa-games-state is '370 0 755/)
    await works(mac, 'start')
    await works(mac, 'verify')
  })

  test('is left out by a version installed without it, and refuses any other word than on', async t => {
    const mac = await installed(t, ...running)
    mac.model()
    mac.configure({ GAMES_CAMERA: 'on' })
    assert.match((await works(mac, 'start')).text, /without the camera page, so it's left out/)
    assert.equal(given(mac), undefined)
    await does(mac, 'code', 'start')
    assert.equal(given(mac), join(mac.gamesCode, folder))
    mac.configure({ GAMES_CAMERA: 'yes' })
    await fails(mac, 'start', /GAMES_CAMERA is missing or wrong/)
  })
})

describe('the radio of AirDrop and AirPlay', base, () => {
  const is = mac => [mac.jobs[radioJob].loaded, existsSync(mac.radioPlist), existsSync(mac.radioCode), mac.radio, existsSync(mac.radioNote)]
  const without = [false, false, false, 'on', false], withIt = [true, true, true, 'on', false]
  // As quiet-radio.sh does while the games are open on the TV.
  const turnOff = mac => { mac.write(mac.radioNote, '', 0o600); mac.radio = 'off'; mac.put(join(mac.controlLink, 'tv-open'), 370, gamesControlGid, 0o600) }

  test('no other step brings its program, which is put in, checked and taken out on its own, and a dry run changes nothing', async t => {
    const mac = await installed(t, ...running, 'verify')
    assert.deepEqual(is(mac), without)
    const clean = mac.picture()
    for (const step of ['radio', 'verify', 'radio', 'radio-off', 'radio-off']) {
      const before = mac.picture()
      assert.equal((await works(mac, step, { dry: true })).changes, 0)
      same(mac.picture(), before, step + ' --dry-run')
      await works(mac, step)
      assert.deepEqual(is(mac), step === 'radio-off' ? without : withIt, step)
      if (step !== 'radio') continue
      assert.equal(lstatSync(mac.radioPlist).mode & 0o777, 0o644)
      assert.equal(lstatSync(mac.radioLog).mode & 0o777, 0o600)
      const plist = readFileSync(mac.radioPlist, 'utf8')
      assert.match(plist, /<key>RunAtLoad<\/key><true\/>\s*<key>KeepAlive<\/key><true\/>/)
      assert.ok(plist.includes(`<string>${mac.radioLog}</string>`))
      assert.equal(mac.playing(), 'one', 'the games went on')
    }
    rmSync(mac.radioLog) // That's all that stays.
    same(mac.picture(), clean)
  })

  test('taking it out turns the radio on, also when its program was killed, and not before that has worked', async t => {
    const mac = await installed(t, ...running, 'radio')
    for (const killedRadio of [false, true]) {
      await works(mac, 'radio')
      turnOff(mac)
      Object.assign(mac, { killedRadio })
      await works(mac, 'radio-off')
      assert.deepEqual(is(mac), without, String(killedRadio))
    }
    await works(mac, 'radio')
    turnOff(mac)
    mac.stuckRadio = true
    await fails(mac, 'radio-off', /couldn't be turned on. Run 'radio-off' again/)
    assert.ok(existsSync(mac.radioNote) && existsSync(mac.radioPlist))
    mac.stuckRadio = false
    await works(mac, 'radio-off')
    assert.deepEqual(is(mac), without)
  })

  test('it goes in only where the games use the Wi-Fi and there is such a radio', async t => {
    const mac = await installed(t, ...running), before = mac.picture()
    mac.ethernet = true
    await fails(mac, 'radio', /en0 isn't this Mac's Wi-Fi/)
    Object.assign(mac, { ethernet: false, radio: null })
    await fails(mac, 'radio', /has no awdl0/)
    mac.radio = 'on'
    same(mac.picture(), before)
  })

  test('killed at any point, the same step again ends the same, with the radio on', async t => {
    for (const step of ['radio', 'radio-off']) {
      const mac = await installed(t, ...running, 'radio') // An update, or the end of it, while the games are open.
      turnOff(mac)
      const start = mac.save()
      t.after(start.remove)
      await works(mac, step)
      const wanted = mac.picture()
      let stopAt = 1
      for (; ; stopAt++) {
        start.restore()
        const { code } = await mac.run(step, { stopAt, how: 'SIGKILL' })
        if (code === 0) break
        await works(mac, step)
        assert.deepEqual(is(mac), step === 'radio' ? withIt : without, `${step} at ${stopAt}`)
        same(mac.picture(), wanted, `${step} at ${stopAt}`)
      }
      assert.ok(stopAt > 3, `${stopAt} points`)
    }
  })

  test('verify says what is wrong with it, and an update or a way back of the games leaves it', async t => {
    const mac = await installed(t, ...running, 'radio')
    const program = join(mac.radioCode, 'quiet-radio.sh')
    for (const [spoil, mend, reason] of [
      [() => mac.write(program, 'something else'), () => works(mac, 'radio'), /isn't the one in this release/],
      [() => mac.owners.set(mac.key(program), { uid: 370, gid: 0 }), () => works(mac, 'radio'), /Only root may own/],
      [() => mac.stopNow(radioJob), () => works(mac, 'radio'), /doesn't run/],
      [() => chmodSync(mac.radioLog, 0o644), () => works(mac, 'radio'), /hafa-games-radio.log is wrong/],
      [() => { turnOff(mac); rmSync(join(mac.controlLink, 'tv-open')) }, () => works(mac, 'radio'), /the radio is still off/],
    ]) {
      spoil()
      await fails(mac, 'verify', reason)
      await mend()
      await works(mac, 'verify')
    }
    turnOff(mac)
    assert.match((await works(mac, 'verify')).text, /open on the TV right now/)
    mac.release('two')
    await does(mac, 'code', 'start', 'rollback')
    assert.equal(mac.jobs[radioJob].loaded, true)
    rmSync(join(mac.gamesCode, 'games/tv-open.mjs')) // From before there was one.
    assert.match((await works(mac, 'radio')).text, /doesn't say yet when it's open on the TV/)
  })
})

describe('slowing the programs of one account', base, () => {
  const settings = { GAMES_SLOW_ACCOUNT: 'agent' }
  const is = mac => [mac.jobs[quietJob].loaded, existsSync(mac.quietPlist), existsSync(mac.quietCode), mac.othersSlow, existsSync(mac.quietNote)]
  const without = [false, false, false, false, false], withIt = [true, true, true, false, false]
  // As quiet-mac.pl does while the games are open on the TV.
  const slow = mac => { mac.write(mac.quietNote, '', 0o600); mac.othersSlow = true; mac.put(join(mac.controlLink, 'tv-open'), 370, gamesControlGid, 0o600) }
  const withAccount = async (t, ...steps) => {
    const mac = await installed(t, ...running)
    mac.configure(settings)
    await does(mac, ...steps)
    return mac
  }

  test('no other step brings its program, which is put in, checked and taken out on its own, and the radio and the games go on', async t => {
    const mac = await withAccount(t, 'radio', 'verify')
    assert.deepEqual(is(mac), without)
    const clean = mac.picture()
    for (const step of ['quiet', 'verify', 'quiet', 'quiet-off', 'quiet-off']) {
      const before = mac.picture()
      assert.equal((await works(mac, step, { dry: true })).changes, 0)
      same(mac.picture(), before, step + ' --dry-run')
      await works(mac, step)
      assert.deepEqual(is(mac), step === 'quiet-off' ? without : withIt, step)
      assert.deepEqual([mac.playing(), mac.jobs[radioJob].running], ['one', true])
      if (step !== 'quiet') continue
      assert.equal(lstatSync(mac.quietPlist).mode & 0o777, 0o644)
      assert.equal(lstatSync(mac.quietLog).mode & 0o777, 0o600)
      const plist = readFileSync(mac.quietPlist, 'utf8')
      assert.match(plist, /<key>RunAtLoad<\/key><true\/>\s*<key>KeepAlive<\/key><true\/>/)
      assert.ok(plist.includes(`<string>${mac.quietLog}</string>`) && !/@[A-Z_]+@/.test(plist))
    }
    rmSync(mac.quietLog) // That's all that stays.
    same(mac.picture(), clean)
  })

  test('only for the one account, and at one of two levels', async t => {
    const mac = await installed(t, ...running), before = mac.picture()
    await fails(mac, 'quiet', /Whose programs\? Add GAMES_SLOW_ACCOUNT=agent/)
    same(mac.picture(), before)
    for (const [change, reason] of [
      ...['root', '_hafagames', 'somebody', 'agent2'].map(GAMES_SLOW_ACCOUNT => [{ GAMES_SLOW_ACCOUNT }, /GAMES_SLOW_ACCOUNT is missing or wrong/]),
      [{ ...settings, GAMES_SLOW_LEVEL: 'most' }, /GAMES_SLOW_LEVEL is missing or wrong/],
    ]) {
      mac.configure(change)
      await fails(mac, 'quiet', reason)
    }
    mac.configure({ ...settings, GAMES_SLOW_LEVEL: 'busy' })
    await does(mac, 'quiet')
    assert.match((await works(mac, 'verify')).text, /programs of agent are slow: busy\./)
    mac.configure()
    assert.match((await works(mac, 'verify')).text, /GAMES_SLOW_ACCOUNT isn't set, so quiet-mac\.pl slows nobody/)
    await works(mac, 'quiet-off')
  })

  test('taking it out puts them all back, also when its program was killed, and not before that has worked', async t => {
    const mac = await withAccount(t)
    for (const killedQuiet of [false, true]) {
      await works(mac, 'quiet')
      slow(mac)
      Object.assign(mac, { killedQuiet })
      await works(mac, 'quiet-off')
      assert.deepEqual(is(mac), without, String(killedQuiet))
    }
    await works(mac, 'quiet')
    slow(mac)
    mac.stuckOthers = true
    await fails(mac, 'quiet-off', /Not every program could be put back. Run 'quiet-off' again/)
    assert.ok(existsSync(mac.quietNote) && existsSync(mac.quietPlist))
    mac.stuckOthers = false
    await works(mac, 'quiet-off')
    assert.deepEqual(is(mac), without)
  })

  test('killed at any point, the same step again ends the same, with nobody slow', async t => {
    for (const step of ['quiet', 'quiet-off']) {
      const mac = await withAccount(t, 'quiet') // An update, or the end of it, while the games are open.
      slow(mac)
      const start = mac.save()
      t.after(start.remove)
      await works(mac, step)
      const wanted = mac.picture()
      let stopAt = 1
      for (; ; stopAt++) {
        start.restore()
        const { code } = await mac.run(step, { stopAt, how: 'SIGKILL' })
        if (code === 0) break
        await works(mac, step)
        assert.deepEqual(is(mac), step === 'quiet' ? withIt : without, `${step} at ${stopAt}`)
        same(mac.picture(), wanted, `${step} at ${stopAt}`)
      }
      assert.ok(stopAt > 3, `${stopAt} points`)
    }
  })

  test('verify says what is wrong with it, and an update or a way back of the games leaves it', async t => {
    const mac = await withAccount(t, 'quiet')
    const program = join(mac.quietCode, 'quiet-mac.pl')
    for (const [spoil, reason] of [
      [() => mac.write(program, 'something else'), /isn't the one in this release/],
      [() => mac.owners.set(mac.key(program), { uid: 370, gid: 0 }), /Only root may own/],
      [() => mac.stopNow(quietJob), /doesn't run/],
      [() => chmodSync(mac.quietLog, 0o644), /hafa-games-quiet.log is wrong/],
      [() => { slow(mac); rmSync(join(mac.controlLink, 'tv-open')) }, /some programs are still slow/],
    ]) {
      spoil()
      await fails(mac, 'verify', reason)
      await works(mac, 'quiet')
      await works(mac, 'verify')
    }
    slow(mac)
    await works(mac, 'verify')
    mac.release('two')
    await does(mac, 'code', 'start', 'rollback')
    assert.equal(mac.jobs[quietJob].loaded, true)
    rmSync(join(mac.gamesCode, 'games/tv-open.mjs')) // From before there was one.
    assert.match((await works(mac, 'quiet')).text, /doesn't say yet when it's open on the TV/)
  })
})

test('a game is drawn on this Mac only with GAMES_STAGE, at one of two sizes, and a version that cannot is left alone', base, async t => {
  const mac = await installed(t, ...running)
  const given = () => mac.jobs[gamesJob].env.HAFA_GAMES_STAGE
  assert.equal(given(), undefined)
  mac.configure({ GAMES_STAGE: '720' })
  await does(mac, 'start', 'verify')
  assert.equal(given(), '720')
  mac.release('before')
  mac.edit('games/server.mjs', text => text.replaceAll('HAFA_GAMES_STAGE', 'HAFA_GAMES_LATER'))
  await does(mac, 'code')
  assert.match((await works(mac, 'start')).text, /can't draw a game for the TV yet, so HAFA_GAMES_STAGE is left out/)
  assert.equal(given(), undefined)
  await does(mac, 'rollback')
  assert.equal(given(), '720')
  mac.configure({ GAMES_STAGE: '4320' })
  await fails(mac, 'start', /GAMES_STAGE is missing or wrong/)
  mac.configure({ GAMES_STAGE: '' })
  await does(mac, 'start')
  assert.equal(given(), undefined)
})

describe('the photos for the games', base, () => {
  const given = mac => Object.entries(mac.jobs[gamesJob].env).filter(([name]) => name.startsWith('HAFA_GAMES_PHOTOS')).map(([, value]) => value)
  const on = mac => [mac.gamePhotos, '360', '372']
  const settings = { GAMES_PHOTOS: 'on' }
  async function withPhotos(t, ...steps) {
    const mac = await GamesMac.create(t)
    mac.configure(settings)
    await does(mac, ...steps)
    return mac
  }
  // What the control server writes there.
  const fill = mac => mac.put(join(mac.gamePhotos, 'list.json'), 360, gamesControlGid, 0o640, 'for the games')

  test('without the setting there is no folder and nothing about it in the job', async t => {
    const mac = await installed(t, ...running)
    for (const step of ['account', 'folders', 'start', 'verify']) {
      const { text } = await works(mac, step)
      assert.doesNotMatch(text, /HAFA_GAMES_PHOTOS|games-photos/, step)
      assert.ok(!mac.calls.some(({ args }) => args.includes(mac.gamePhotos)), step)
    }
    assert.ok(!existsSync(mac.gamePhotos))
    assert.deepEqual(given(mac), [])
  })

  test('the folder is the control account\'s, the game account reads it, and the job has all three settings', async t => {
    const mac = await withPhotos(t, 'account', 'folders')
    const { uid, gid } = mac.owner(mac.gamePhotos)
    assert.deepEqual([uid, gid, lstatSync(mac.gamePhotos).mode & 0o777], [360, gamesControlGid, 0o750])
    await does(mac, 'code', 'start')
    assert.deepEqual(given(mac), on(mac))
    const { configFromEnv } = await import(pathToFileURL(join(mac.gamesCode, 'games/server.mjs')) + '?photos')
    const { photosDir, photosUid, photosGid } = configFromEnv(mac.jobs[gamesJob].env)
    assert.deepEqual([photosDir, photosUid, photosGid], on(mac))
    assert.ok(existsSync(join(mac.gamesCode, 'games-photos.mjs')), 'the reader is installed')
    assert.match((await works(mac, 'verify')).text, /Not there yet, so not checked: .*games-photos\/list\.json/)
    fill(mac)
    assert.doesNotMatch((await works(mac, 'verify')).text, /list\.json/)
    for (const step of ['folders', 'code', 'start']) {
      await works(mac, step)
      assert.equal(readFileSync(join(mac.gamePhotos, 'list.json'), 'utf8'), 'for the games', step)
    }
  })

  test('are left out, with a line, by a version that does not know them, and the way back leaves the folder alone', async t => {
    const mac = await GamesMac.create(t)
    mac.release('old', { photos: false })
    mac.configure(settings)
    const says = /doesn't know HAFA_GAMES_PHOTOS yet, so it's left out/
    await does(mac, 'account', 'folders', 'code')
    assert.match((await works(mac, 'start')).text, says)
    assert.deepEqual(given(mac), [])
    assert.equal(mac.playing(), 'old')
    mac.release('new')
    await works(mac, 'code')
    assert.doesNotMatch((await works(mac, 'start')).text, says)
    assert.deepEqual(given(mac), on(mac))
    fill(mac)
    assert.match((await works(mac, 'rollback')).text, says)
    assert.deepEqual(given(mac), [])
    assert.equal(mac.playing(), 'old')
    assert.deepEqual(readdirSync(mac.gamePhotos), ['list.json'])
    // Switched off again: the same step takes them out.
    mac.release('newer')
    await works(mac, 'code')
    mac.configure()
    assert.doesNotMatch((await works(mac, 'start')).text, says)
    assert.deepEqual(given(mac), [])
    assert.deepEqual(readdirSync(mac.gamePhotos), ['list.json'])
  })

  test('verify notices access that is too wide or too narrow, and folders mends the folder', async t => {
    const mac = await withPhotos(t, ...running)
    fill(mac)
    const dir = mac.gamePhotos
    const list = join(dir, 'list.json')
    for (const [spoil, reason] of [
      [() => chmodSync(dir, 0o755), /games-photos is '360 372 755/],
      [() => chmodSync(dir, 0o770), /games-photos is '360 372 770/],
      [() => mac.owners.set(mac.key(dir), { uid: 370, gid: 372 }), /games-photos is '370 372/],
      [() => mac.owners.set(mac.key(dir), { uid: 360, gid: 361 }), /games-photos is '360 361/],
      [() => mac.acls.set(mac.key(dir), ['0: user:_www allow list']), /games-photos has access rules/],
    ]) {
      spoil()
      await fails(mac, 'verify', reason)
      await fails(mac, 'start', reason)
      assert.equal(mac.playing(), 'one', 'the running one was left alone')
      await works(mac, 'folders')
      await works(mac, 'verify')
    }
    chmodSync(list, 0o600)
    await fails(mac, 'verify', /_hafagames should have access to .*list\.json/)
    chmodSync(list, 0o660)
    await fails(mac, 'verify', /_hafagames must not have access to .*list\.json \(test -w\)/)
    rmSync(dir, { recursive: true })
    await fails(mac, 'verify', /games-photos is missing/)
    symlinkSync(join(mac.shared, 'published'), dir)
    await fails(mac, 'folders', /games-photos is a link/)
  })

  test('go onto a Mac that already plays without them: code and start, and the setting, folders and start later', async t => {
    const mac = await GamesMac.create(t)
    mac.release('old', { photos: false })
    mac.edit(`games/deploy/${gamesJob}.plist.tmpl`, text => text.replace(/^.*HAFA_GAMES_PHOTOS.*\n/gm, ''))
    await does(mac, ...running)
    const job = readFileSync(mac.plist, 'utf8')
    mac.release('new')
    await works(mac, 'code')
    await works(mac, 'start')
    await works(mac, 'verify')
    assert.equal(mac.playing(), 'new')
    assert.equal(readFileSync(mac.plist, 'utf8').replace(/<!--.*?-->/s, ''), job.replace(/<!--.*?-->/s, ''), 'the same job')
    assert.ok(!existsSync(mac.gamePhotos))

    mac.configure(settings)
    await fails(mac, 'start', /games-photos is missing.*Run 'folders'/)
    assert.equal(mac.playing(), 'new', 'the running one was left alone')
    await works(mac, 'folders')
    await works(mac, 'start')
    await works(mac, 'verify')
    assert.deepEqual(given(mac), on(mac))
  })

  test('go onto a Mac where the games were installed without them and never started', async t => {
    const mac = await GamesMac.create(t)
    mac.release('old', { photos: false })
    await does(mac, 'account', 'folders', 'code')
    mac.release('new')
    for (const step of ['code', 'start', 'verify']) await works(mac, step)
    assert.equal(mac.playing(), 'new')
    assert.deepEqual(given(mac), [])
    // The one from before never worked, so there's nothing to go back to.
    await works(mac, 'rollback')
    assert.equal(mac.playing(), 'new')
  })

  test('refuses anything but on', async t => {
    const mac = await GamesMac.create(t)
    for (const value of ['off', 'yes', 'On', '/tmp', 'on ']) {
      mac.configure({ GAMES_PHOTOS: value })
      await fails(mac, 'account', /GAMES_PHOTOS is missing or wrong/)
      assert.equal(mac.changes, 0)
    }
  })
})

describe('a Mac that has the installer from before the control socket', base, () => {
  test('goes up with account, folders, code and start, and back with rollback', async t => {
    const mac = await GamesMac.create(t)
    await before(mac)
    const plays = version => { mac.settle(); assert.equal(mac.playing(), version) }
    plays('old')
    // Until the new setting is there, nothing happens at all.
    for (const step of ['account', 'folders', 'code', 'start', 'verify', 'rollback']) {
      await fails(mac, step, /GAMES_CONTROL_GID is missing/)
      assert.equal(mac.changes, 0)
    }
    mac.configure()
    mac.release('new')
    // Out of order, each step says which one is missing, and the old game server keeps running.
    await fails(mac, 'start', /_hafagamectl has no PrimaryGroupID\. Run 'account'/)
    await fails(mac, 'folders', /_hafagamectl has no PrimaryGroupID\. Run 'account'/)
    await works(mac, 'account')
    await fails(mac, 'start', /games-control is missing\. Run 'folders'/)
    plays('old')
    await works(mac, 'folders')
    await works(mac, 'code')
    plays('old')
    await works(mac, 'start')
    await works(mac, 'verify')
    plays('new')
    assert.equal(mac.jobs[gamesJob].env.HAFA_GAMES_CONTROL, mac.controlLink)
    assert.match((await works(mac, 'rollback')).text, /doesn't know HAFA_GAMES_CONTROL yet/)
    plays('old')
    assert.equal(mac.jobs[gamesJob].env.HAFA_GAMES_CONTROL, undefined)
    await does(mac, 'code', 'start')
    plays('new')
  })
})

describe('settings and accounts', base, () => {
  test('refuses to run without sudo, or with an unknown step or option', () => {
    const run = (args, env = {}) => spawnSync('/bin/bash', [script, ...args], { env, encoding: 'utf8' })
    if (process.getuid() !== 0) {
      assert.match(run(['account']).stderr, /Run this with sudo/)
      assert.match(run(['account'], { HAFA_TEST_ROOT: '/usr' }).stderr, /no fake commands/)
    } else assert.match(run(['account'], { HAFA_TEST_ROOT: '/usr' }).stderr, /is for tests/)
  })

  test('refuses bad settings before changing anything', async t => {
    const mac = await GamesMac.create(t)
    for (const [changes, reason] of [
      [{ GAMES_HOST: undefined }, /GAMES_HOST is missing or wrong/],
      ...['a|b.test', 'a-.test', 'a.test-', 'a..test', 'a.123', 'test'].map(name => [{ GAMES_HOST: name }, /GAMES_HOST is missing or wrong/]),
      [{ GAMES_HOST: 'a'.repeat(39) + '.test' }, /too long for the QR code/],
      [{ GAMES_INTERFACE: 'en0 ' }, /GAMES_INTERFACE is missing or wrong/],
      [{ GAMES_UID: 'auto' }, /GAMES_UID is missing or wrong/],
      [{ GAMES_GID: '501' }, /GAMES_GID is missing or wrong/],
      [{ GAMES_CONTROL_GID: undefined }, /GAMES_CONTROL_GID is missing or wrong/],
      [{ GAMES_CONTROL_GID: '501' }, /GAMES_CONTROL_GID is missing or wrong/],
      [{ GAMES_CONTROL_GID: String(gamesGid) }, /GAMES_GID and GAMES_CONTROL_GID must be different/],
      [{ CONTROL_UID: '360' }, /unknown setting: CONTROL_UID/]
    ]) {
      mac.configure(changes)
      await fails(mac, 'account', reason)
    }
    mac.configure()
    const config = join(mac.gamesInstall, 'config')
    chmodSync(config, 0o644)
    await fails(mac, 'account', /mode 0600/)
    unlinkSync(config)
    await fails(mac, 'account', /config is missing/)
    assert.ok(!mac.records['/Users/_hafagames'])
    assert.ok(!mac.records['/Groups/_hafagameshare'])
    assert.ok(!mac.records['/Groups/_hafagamectl'])
  })

  test('both installers have the same rule for the host name and the messenger', () => {
    const rule = (file, name) => readFileSync(new URL(file, import.meta.url), 'utf8').match(new RegExp(`^ +setting ${name} '(.*)'$`, 'm'))[1]
    assert.equal(rule('./install-games.sh', 'GAMES_HOST'), rule('../../control/deploy/install-control.sh', 'HAFA_CONTROL_GAMES'))
    assert.equal(rule('./install-games.sh', 'GAMES_FAR_MESSENGER'), rule('../../control/deploy/install-control.sh', 'HAFA_CONTROL_MESSENGER'))
  })

  test('makes a hidden account and two groups of exactly two', async t => {
    const mac = await installed(t, 'account')
    assert.deepEqual(mac.records['/Users/_hafagames'], {
      UniqueID: '370', PrimaryGroupID: '371', Password: '*', UserShell: '/usr/bin/false',
      NFSHomeDirectory: '/var/empty', IsHidden: '1', RealName: 'Hafa TV games', GeneratedUID: guid('_hafagames')
    })
    assert.deepEqual(mac.records['/Groups/_hafagameshare'], {
      PrimaryGroupID: String(gamesGid), Password: '*', RealName: 'Hafa TV game files', GroupMembership: 'agent _hafagames',
      GroupMembers: `${guid('agent')} ${guid('_hafagames')}`
    })
    assert.deepEqual(mac.records['/Groups/_hafagamectl'], {
      PrimaryGroupID: String(gamesControlGid), Password: '*', RealName: 'Hafa TV game control', GroupMembership: '_hafacontrol _hafagames',
      GroupMembers: `${guid('_hafacontrol')} ${guid('_hafagames')}`
    })
    assert.equal(mac.records['/Groups/_hafashare'].GroupMembership, 'agent _hafacontrol', 'the photo group is unchanged')
    for (const [name, expected] of [
      ['/Groups/_hafagameshare', 'agent _hafagames'],
      ['/Groups/_hafagamectl', '_hafacontrol _hafagames']
    ]) {
      const group = mac.records[name]
      group.GroupMembership += ' guest'
      await fails(mac, 'account', /should hold exactly/)
      assert.equal(mac.changes, 0)
      await fails(mac, 'folders', /should hold exactly/)
      group.GroupMembership = expected
      group.NestedGroups = 'ABCD-1234'
      await fails(mac, 'account', /should hold no other group/)
      assert.equal(mac.changes, 0)
      await fails(mac, 'folders', /should hold no other group/)
      delete group.NestedGroups
      // An account can also be in a group by its ID alone, with no name on the list.
      const ids = group.GroupMembers
      group.GroupMembers += ' ' + guid('guest')
      for (const step of ['account', 'folders']) {
        await fails(mac, step, new RegExp(`By ID it also holds: ${guid('guest')}`))
        assert.equal(mac.changes, 0)
      }
      group.GroupMembers = ids
      // A name that would match file names is still a name.
      group.GroupMembership += ' _w*'
      await fails(mac, 'account', /It holds: .*_w\*/)
      assert.equal(mac.changes, 0)
      group.GroupMembership = expected
    }
  })

  test('refuses a missing _hafacontrol account, a taken ID, or a group with extra members', async t => {
    const mac = await GamesMac.create(t)
    const control = mac.records['/Users/_hafacontrol']
    delete mac.records['/Users/_hafacontrol']
    await fails(mac, 'account', /no _hafacontrol account/)
    assert.equal(mac.changes, 0)
    assert.ok(!mac.records['/Users/_hafagames'])
    assert.ok(!mac.records['/Groups/_hafagameshare'])
    assert.ok(!mac.records['/Groups/_hafagamectl'])
    mac.records['/Users/_hafacontrol'] = control

    for (const [path, record, reason] of [
      ['/Users/_other', { UniqueID: '370' }, /UniqueID 370 already belongs to _other/],
      ['/Groups/_other', { PrimaryGroupID: '371' }, /PrimaryGroupID 371 already belongs to _other/],
      ['/Users/_other', { PrimaryGroupID: '371' }, /PrimaryGroupID 371 already belongs to _other/],
      ['/Groups/_other', { PrimaryGroupID: String(gamesControlGid) }, /PrimaryGroupID 372 already belongs to _other/],
      ['/Users/_other', { PrimaryGroupID: String(gamesControlGid) }, /PrimaryGroupID 372 already belongs to _other/],
      ['/Users/_hafagames', { UniqueID: '370', UserShell: '/bin/zsh' }, /already has UserShell '\/bin\/zsh'/],
      ['/Groups/_hafagamectl', { PrimaryGroupID: String(gamesControlGid), RealName: 'Other' }, /already has RealName 'Other'/],
      ['/Groups/_hafagamectl', { PrimaryGroupID: String(gamesControlGid), GroupMembership: 'guest' }, /should hold exactly/],
      ['/Groups/_hafagamectl', { PrimaryGroupID: String(gamesControlGid), GroupMembership: 'gu?st' }, /should hold exactly/],
      ['/Groups/_hafagamectl', { PrimaryGroupID: String(gamesControlGid), GroupMembers: guid('guest') }, /By ID it also holds/],
      ['/Groups/_hafagameshare', { PrimaryGroupID: String(gamesGid), GroupMembers: guid('guest') }, /By ID it also holds/]
    ]) {
      mac.records[path] = record
      await fails(mac, 'account', reason)
      assert.equal(mac.changes, 0)
      delete mac.records[path]
    }
  })

  test('refuses to make folders or build code when an ID was taken after the accounts were made', async t => {
    const mac = await installed(t, 'account')
    mac.records['/Users/_other'] = { UniqueID: '370' }
    for (const step of ['folders', 'code']) {
      await fails(mac, step, /UniqueID 370 already belongs to _other/)
      assert.equal(mac.changes, 0)
    }
  })

  test('notices an ID that another account or group took after the install', async t => {
    const mac = await installed(t, ...running)
    for (const [path, record] of [
      ['/Users/_other', { UniqueID: '370' }],
      ['/Users/_other', { PrimaryGroupID: String(gamesGid) }],
      ['/Groups/_other', { PrimaryGroupID: String(gamesGid) }],
      ['/Users/_other', { PrimaryGroupID: String(gamesControlGid) }],
      ['/Groups/_other', { PrimaryGroupID: String(gamesControlGid) }]
    ]) {
      mac.records[path] = record
      for (const step of ['verify', 'start', 'rollback']) {
        await fails(mac, step, /already belongs to _other/)
        assert.equal(mac.changes, 0)
      }
      delete mac.records[path]
    }
    await works(mac, 'verify')
  })
})

describe('folders and access', base, () => {
  test('refuses a link where a folder should be, and folders others can change', async t => {
    const mac = await installed(t, 'account')
    for (const path of [mac.tls, mac.link, mac.controlLink, mac.log]) {
      symlinkSync(mac.state, path)
      mac.sweep()
      await fails(mac, 'folders', /is a link/)
      unlinkSync(path)
    }
    chmodSync(mac.shared, 0o775)
    await fails(mac, 'folders', /HafaTVShared is '0 0 775 Directory'/)
    chmodSync(mac.shared, 0o755)
    chmodSync(dirname(mac.shared), 0o775)
    await fails(mac, 'folders', /Only root may own or change .*Application Support/)
    chmodSync(dirname(mac.shared), 0o755)
    renameSync(mac.shared, mac.shared + '-away')
    await fails(mac, 'folders', /HafaTVShared is missing\. The control service's installer makes it/)
    renameSync(mac.shared + '-away', mac.shared)
    await works(mac, 'folders')
    for (const path of [mac.tls, mac.link]) {
      assert.deepEqual(mac.owner(path), { uid: 501, gid: gamesGid })
      assert.equal(lstatSync(path).mode & 0o7777, 0o750)
    }
    assert.deepEqual(mac.owner(mac.controlLink), { uid: 370, gid: gamesControlGid })
    assert.equal(lstatSync(mac.controlLink).mode & 0o7777, 0o750)
  })

  test('removes access rules from its folders, and refuses to start with any', async t => {
    const mac = await installed(t, ...running)
    for (const path of [mac.tls, mac.link, mac.controlLink, mac.log]) {
      mac.acls.set(mac.key(path), ['0: user:guest allow read'])
      const reason = path === mac.log ? /hafa-games\.log is wrong\. Run 'folders'/ : /has access rules/
      for (const step of ['verify', 'start', 'rollback']) await fails(mac, step, reason)
      await works(mac, 'folders')
      await works(mac, 'verify')
    }
    mac.acls.set(mac.key(join(mac.gamesCode, 'choice.mjs')), ['0: user:agent allow write'])
    await fails(mac, 'start', /access rule that allows access/)
  })

  test('verify notices access that is too wide or too narrow', async t => {
    const mac = await installed(t, ...running)
    const first = (await works(mac, 'verify')).text
    assert.match(first, /Not there yet, so not checked: .*games-tv\/games\.sock/)
    assert.match(first, /Not there yet, so not checked: .*games-control\/control\.sock/)
    mac.put(join(mac.link, 'games.sock'), 501, gamesGid, 0o660)
    mac.put(join(mac.controlLink, 'control.sock'), 370, gamesControlGid, 0o660)
    assert.doesNotMatch((await works(mac, 'verify')).text, /Not there yet/)
    mac.put(join(mac.link, 'games.sock'), 501, 20, 0o660)
    await fails(mac, 'verify', /_hafagames should have access to .*games\.sock/)
    mac.put(join(mac.link, 'games.sock'), 501, gamesGid, 0o660)
    mac.put(join(mac.controlLink, 'control.sock'), 370, 20, 0o660)
    await fails(mac, 'verify', /_hafacontrol should have access to .*control\.sock/)
    mac.put(join(mac.controlLink, 'control.sock'), 370, gamesControlGid, 0o600)
    await fails(mac, 'verify', /_hafacontrol should have access to .*control\.sock/)
    mac.put(join(mac.controlLink, 'control.sock'), 370, gamesControlGid, 0o660)
    for (const [path, wrong, reason] of [
      [mac.controlState, 0o755, /_hafagames must not have access to .*HafaControl/],
      [join(mac.shared, 'published'), 0o755, /_hafagames must not have access to .*published/],
      [join(mac.shared, 'status'), 0o755, /_hafagames must not have access to .*status/],
      [join(mac.shared, 'control-tls'), 0o751, /_hafagames must not have access to .*control-tls/],
      [mac.lib, 0o755, /_hafagames must not have access to .*lib\/hafa-tv-home/],
      [mac.state, 0o711, /_hafagames must not have access to .*share\/hafa-tv-home/],
      [mac.install, 0o711, /_hafagames must not have access to .*hafa-control-install/],
      [mac.gamesInstall, 0o755, /_hafagames must not have access to .*hafa-games-install/],
      [mac.tls, 0o755, /games-tls is '501 371 755/],
      [mac.link, 0o770, /games-tv is '501 371 770/],
      [mac.controlLink, 0o755, /games-control is '370 372 755/],
      [mac.controlLink, 0o770, /games-control is '370 372 770/],
      [mac.controlLink, 0o700, /games-control is '370 372 700/],
      [mac.log, 0o644, /hafa-games\.log is wrong/],
      [join(mac.gamesCode, 'games/server.mjs'), 0o666, /Only root may own or change the files/],
      [join(mac.gamesCode, 'games/server.mjs'), 0o600, /changed, lost or added [^\n]*: \.\/games\/server\.mjs\n/]
    ]) {
      const right = lstatSync(path).mode & 0o777
      chmodSync(path, wrong)
      await fails(mac, 'verify', reason)
      chmodSync(path, right)
    }
    // Wrong owner or group on games-control.
    mac.owners.set(mac.key(mac.controlLink), { uid: 501, gid: gamesControlGid })
    await fails(mac, 'verify', /games-control is '501 372 750/)
    mac.owners.set(mac.key(mac.controlLink), { uid: 370, gid: gamesGid })
    await fails(mac, 'verify', /games-control is '370 371 750/)
    mac.owners.set(mac.key(mac.controlLink), { uid: 370, gid: gamesControlGid })
    // In the wrong group, one service or another account could reach into the other's folders.
    mac.records['/Groups/_hafashare'].GroupMembership += ' _hafagames'
    await fails(mac, 'verify', /_hafagames must not have access to .*published/)
    mac.records['/Groups/_hafashare'].GroupMembership = 'agent _hafacontrol'
    mac.records['/Groups/_hafagameshare'].GroupMembership += ' _hafacontrol'
    await fails(mac, 'verify', /should hold exactly/)
    mac.records['/Groups/_hafagameshare'].GroupMembership = 'agent _hafagames'
    mac.records['/Groups/_hafagamectl'].GroupMembership += ' agent'
    await fails(mac, 'verify', /should hold exactly/)
    mac.records['/Groups/_hafagamectl'].GroupMembership = '_hafacontrol _hafagames'
    await works(mac, 'verify')
    // The walls the owner and mode checks can't see: another way into a group, or a missing one.
    const groups = mac.groups
    mac.groups = user => [...groups.call(mac, user), ...(user === '_hafacontrol' ? [gamesGid] : [])]
    await fails(mac, 'verify', /_hafacontrol must not have access to .*games-tls \(test/)
    mac.groups = user => [...groups.call(mac, user), ...(user === 'agent' ? [gamesControlGid] : [])]
    await fails(mac, 'verify', /agent must not have access to .*games-control \(test/)
    mac.groups = user => [...groups.call(mac, user), ...(user === '_www' ? [gamesControlGid] : [])]
    await fails(mac, 'verify', /_www must not have access to .*games-control \(test/)
    mac.groups = user => [...groups.call(mac, user), ...(user === '_www' ? [gamesGid] : [])]
    await fails(mac, 'verify', /_www must not have access to .*games-tls \(test/)
    mac.groups = user => user === '_hafacontrol' ? groups.call(mac, user).filter(gid => gid !== gamesControlGid) : groups.call(mac, user)
    await fails(mac, 'verify', /_hafacontrol should have access to .*games-control \(test/)
    mac.groups = groups
    await works(mac, 'verify')
  })

  test("verify doesn't pass when it couldn't look", async t => {
    const mac = await installed(t, ...running)
    const control = mac.records['/Users/_hafacontrol'], group = mac.records['/Groups/_hafagamectl'], { GroupMembers } = group
    delete mac.records['/Users/_hafacontrol']
    await fails(mac, 'verify', /By ID it also holds/) // Whoever that ID belongs to now, it isn't _hafacontrol.
    delete group.GroupMembers
    await fails(mac, 'verify', /_hafacontrol should have access to .*HafaTVShared/)
    group.GroupMembers = GroupMembers
    mac.records['/Users/_hafacontrol'] = control
    const other = mac.records['/Users/_www']
    delete mac.records['/Users/_www']
    await fails(mac, 'verify', /_www should have access to .*HafaTVShared/)
    mac.records['/Users/_www'] = other
    renameSync(join(mac.shared, 'published'), join(mac.shared, 'moved'))
    await fails(mac, 'verify', /published is missing, so there's no telling/)
  })
})

describe('versions', base, () => {
  // This is the one with everything in the repo's games/ folder. If it stops at a file here, the server
  // should read that file when it starts, or it belongs in left_out in install-games.sh.
  test('installs what the server imports, and nothing else', async t => {
    const mac = await installed(t, 'account', 'folders')
    mac.release('one', { whole: true })
    // Parts added later, without a change to the installer.
    const edit = (name, text) => mac.edit(name, old => old + text)
    edit('games/room.mjs', "\nexport * from './later-part.mjs'\n")
    mac.write(join(mac.source, 'games/later-part.mjs'), 'import "../later-shared.mjs"\nexport const later = 1')
    mac.write(join(mac.source, 'later-shared.mjs'), '')
    edit('games/content.mjs', "\nexport const DEFAULT_SOUND_DIR = path.join(MODULE_DIR, 'sounds')\nfor (const name of fs.readdirSync(DEFAULT_SOUND_DIR)) fs.readFileSync(path.join(DEFAULT_SOUND_DIR, name))\n")
    mac.write(join(mac.source, 'games/sounds/tick.wav'), 'tick')
    mac.sweep()
    await does(mac, 'code', 'start', 'verify')
    const files = []
    mac.walk(mac.gamesCode, path => lstatSync(path).isDirectory() || files.push(path.slice(mac.gamesCode.length + 1)))
    const inside = folder => files.filter(name => name.startsWith(folder + '/')).map(name => name.slice(folder.length + 1)).sort()
    // Then how Photo Reveal compares names, and the reader of the family photos with what that imports.
    assert.deepEqual(files.filter(name => !name.includes('/')).sort(), ['choice.mjs', 'destination.mjs', 'files.sha256', 'lan-tls.mjs', 'later-shared.mjs', 'worked',
      'game-names.mjs', 'games-photos.mjs', 'home.cjs', 'photos.mjs', 'published-manifest.mjs', 'published.mjs'].sort())
    for (const folder of ['games/art', 'games/packs', 'games/public', 'games/screen', 'games/sounds']) {
      const root = join(mac.source, folder)
      const source = []
      mac.walk(root, path => lstatSync(path).isDirectory() || source.push(path.slice(root.length + 1)))
      assert.deepEqual(inside(folder), source.sort(), folder)
    }
    const relay = [farJob + '.plist.tmpl', 'far-run.sh', 'far-wall.rules', 'far-wall.sb'] // The game server reads none of these.
    assert.deepEqual(inside('games/deploy'), [...relay, gamesJob + '.plist.tmpl'].sort())
    assert.ok(files.includes('games/later-part.mjs'))
    assert.ok(files.includes('games/modules/lantern/look/painter.js') && files.includes('games/painting/pip.js') && files.includes('games/stage/show.js'))
    assert.deepEqual(files.filter(name => /(?:look|painting)\/(?:studio|shoot|sheet|real|pretend|three-entry|LICENSE)/.test(name)), [], "the painter's own tools")
    assert.deepEqual(files.filter(name => /test|fixture|\.sh$|\.md$/.test(name)), ['games/deploy/far-run.sh'])
  })

  // Made-up games that read their files in every way the real ones do. No import names any of these files.
  // - modules.mjs lists games/modules/ and reads what each game.json names, two scripts for the pages, and the body games' shared part and look
  // - riddles.mjs reads its files when a game imports it, and goes on without one that isn't there
  function addGames(mac) {
    const put = files => { for (const [name, text] of Object.entries(files)) mac.write(join(mac.source, 'games', name), text) }
    mac.edit('games/server.mjs', text => "import './modules.mjs'\n" + text)
    const game = files => JSON.stringify({ icon: 'icon.svg', phone: ['phone.js'], tv: ['screen.js'], server: [], ...files })
    put({
      'modules.mjs': `import './body/body.mjs'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
export const MODULES_DIR = join(MODULE_DIR, 'modules')
export const SAMPLES_DIR = fileURLToPath(new URL('./samples', import.meta.url))
const page = file => readFileSync(join(MODULE_DIR, 'live', file))
export const PAGES = [page('tap.js'), page('tap.css')]
export const BODY = ['art.js', 'screen.js', 'phone.js', 'screen.css', 'phone.css'].map(file => readFileSync(join(MODULE_DIR, 'body', file)))
export const STORYBOOK = ['paint.js', 'figure.js', 'stage.js', 'page.css'].map(file => readFileSync(join(MODULE_DIR, 'storybook', file)))
export const onShelf = modules => modules
export async function loadModules() {
  const rejected = []
  for (const id of readdirSync(MODULES_DIR).filter(name => !name.includes('.'))) {
    const at = file => join(MODULES_DIR, id, file)
    const { icon, phone, tv, server } = JSON.parse(readFileSync(at('game.json')))
    const files = ['rules.mjs', icon, ...phone, ...tv, ...server]
    const lost = files.filter(file => !existsSync(at(file)))
    if (lost.length) { rejected.push({ id, lost }); continue }
    for (const file of files) readFileSync(at(file))
    await import(pathToFileURL(at('rules.mjs')))
  }
  return { modules: [], rejected }
}
`,
      'live/tap.js': 'var tap', 'live/tap.css': '',
      'riddles/riddles.mjs': `import fs from 'node:fs'
export const riddles = ['reef', 'sources'].flatMap(name => {
  try {
    const file = new URL(name + '.json', import.meta.url)
    return fs.lstatSync(file).isFile() ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
  } catch { return [] }
})
`,
      'riddles/reef.json': '["reef"]', 'riddles/sources.json': '[]',
      'modules/boat/game.json': game({ tv: ['screen.js', 'sound/drum.m4a'], server: ['data/words.json'] }),
      // What makes the sounds stays behind, but not what the rules need, now or in the middle of a game.
      'modules/boat/rules.mjs': "import { later } from '../../boat-part.mjs'\nimport '../../riddles/riddles.mjs'\nimport './sound/beat.mjs'\nexport const start = later, end = () => import('./sound/last.mjs')",
      'modules/boat/sound/drum.m4a': 'drum', 'modules/boat/sound/beat.mjs': '', 'modules/boat/sound/last.mjs': '',
      'modules/boat/icon.svg': '<svg/>', 'modules/boat/phone.js': 'var boat', 'modules/boat/screen.js': 'var boat',
      'modules/boat/data/words.json': '["net"]',
      'modules/kite/game.json': game(), 'modules/kite/rules.mjs': '', 'modules/kite/icon.svg': '<svg/>',
      'modules/kite/phone.js': '', 'modules/kite/screen.js': '',
      'boat-part.mjs': 'export const later = 1',
      ...neverInstalled
    })
    chmodSync(join(mac.source, 'games/modules/boat/phone.js'), 0o755) // Git keeps this bit, and a page doesn't need it.
    mac.sweep()
  }
  const neverInstalled = Object.fromEntries([
    'modules/README.md', 'modules/boat/rules.test.mjs', 'modules/boat/data/words.test.mjs', 'modules/boat/.DS_Store', 'riddles/README.md',
    'modules/boat/look/painter.js', 'modules/boat/look/studio.html', 'modules/boat/look/LICENSE.three.txt', 'modules/boat/sound/make.mjs', 'modules/boat/sound/samples.json',
    'live/measure.mjs', 'live/play.mjs', 'live/tv-server.mjs', 'live/tap.test.mjs', 'try/tool.mjs', 'try/bots/boat.mjs',
    'samples/sample/rules.mjs', 'samples/sample/game.json', 'recorded/digests.json', 'fixture-server.mjs', 'record-games.mjs',
    'table.mjs', 'pretend-tv.mjs', 'test-browser.mjs', 'test-helpers.mjs', 'look/tokens.css', 'look/palette.mjs', 'look/icons/boat.svg',
    'look/sprites/crab.svg', 'look/gallery/tv.html', 'far/site.mjs', 'far/page/index.html', 'far/page/page.js', 'far/messenger/worker.mjs',
  ].map(name => [name, 'never installed']))
  const installedFiles = mac => {
    const files = []
    mac.walk(mac.gamesCode, path => lstatSync(path).isDirectory() || files.push(path.slice(mac.gamesCode.length + 1)))
    return files.sort()
  }

  test('installs every file the new games read, and no tests, samples or tools', async t => {
    const mac = await installed(t, 'account', 'folders', 'code')
    const without = installedFiles(mac)
    mac.release('two')
    addGames(mac)
    for (const options of [{ dry: true }, {}]) {
      assert.match((await works(mac, 'code', options)).text, /^Files of games\/look left out, because the game server doesn't read them: 5$/m)
    }
    await does(mac, 'start', 'verify')
    const files = installedFiles(mac)
    const list = lstatSync(join(mac.gamesCode, 'files.sha256'))
    assert.equal(list.mode & 0o777, 0o600, 'root alone reads the list')
    const added = ['modules.mjs', 'live/tap.js', 'live/tap.css', 'riddles/riddles.mjs', 'riddles/reef.json', 'riddles/sources.json', 'boat-part.mjs',
      ...['game.json', 'rules.mjs', 'icon.svg', 'phone.js', 'screen.js', 'data/words.json', 'sound/drum.m4a', 'sound/beat.mjs', 'sound/last.mjs'].map(name => 'modules/boat/' + name),
      ...['game.json', 'rules.mjs', 'icon.svg', 'phone.js', 'screen.js'].map(name => 'modules/kite/' + name)].map(name => 'games/' + name)
    assert.deepEqual(files, [...new Set([...without, ...added, 'worked'])].sort())
    for (const name of Object.keys(neverInstalled)) assert.ok(!files.includes('games/' + name), name)
    mac.walk(mac.gamesCode, path => {
      if (/\/(worked|files\.sha256)$/.test(path)) return
      assert.deepEqual(mac.owner(path), { uid: 0, gid: 0 }, path)
      assert.equal(lstatSync(path).mode & 0o7777, lstatSync(path).isDirectory() ? 0o755 : 0o644, path)
    })
    assert.match((await works(mac, 'code')).text, /already installed/)
  })

  test('a file on the list to leave out is installed once the server reads it, and a games folder may be empty', async t => {
    const mac = await installed(t, 'account', 'folders')
    addGames(mac)
    for (const id of readdirSync(join(mac.source, 'games/modules'))) {
      if (!id.includes('.')) rmSync(join(mac.source, 'games/modules', id), { recursive: true })
    }
    // What only a game reads goes with the games.
    for (const name of ['words', 'riddles', 'boat-part.mjs']) rmSync(join(mac.source, 'games', name), { recursive: true, force: true })
    mac.edit('games/modules.mjs', text => text + "export const LOOK = readFileSync(join(MODULE_DIR, 'look', 'tokens.css'))\n")
    const { text } = await works(mac, 'code')
    assert.match(text, /^Files of games\/look left out, because the game server doesn't read them: 4$/m, 'one of the five is read')
    await does(mac, 'start', 'verify')
    assert.deepEqual(readdirSync(join(mac.gamesCode, 'games/modules')), [])
    assert.deepEqual(readdirSync(join(mac.gamesCode, 'games/look')), ['tokens.css'])
  })

  test('names a file that is missing or not covered, before it changes anything', async t => {
    const mac = await installed(t, ...running)
    const refused = async (change, reason) => {
      mac.release('two')
      addGames(mac)
      change(name => join(mac.source, 'games', name))
      mac.sweep()
      const before = mac.picture()
      const { text } = await fails(mac, 'code', reason)
      assert.equal(mac.changes, 0, text)
      same(mac.picture(), before, text)
    }
    const lost = name => at => unlinkSync(at(name))
    await refused(lost('riddles/reef.json'), /games\/riddles\/reef\.json is missing/) // The game itself goes on without it.
    await refused(lost('riddles/riddles.mjs'), /Cannot find module '[^']*\/games\/riddles\/riddles\.mjs'/)
    await refused(lost('live/tap.js'), /games\/live\/tap\.js is missing/)
    await refused(lost('modules/boat/data/words.json'), /a game is damaged[^]*boat[^]*data\/words\.json/)
    await refused(lost('modules/boat/sound/drum.m4a'), /a game is damaged[^]*boat[^]*sound\/drum\.m4a/)
    await refused(lost('modules/boat/sound/last.mjs'), /games\/modules\/boat\/sound\/last\.mjs is missing/)
    await refused(lost('modules/kite/game.json'), /games\/modules\/kite\/game\.json is missing/)
    // Nobody reads these yet. Maybe the server does later, in the middle of a game.
    for (const name of ['sounds/tick.wav', 'live/late.js', 'riddles/late.json', 'public/late.css', 'late-part.mjs', 'modules/boat/data/look/late.js', // Only look/ right under a game is its painter,
      // and only the scripts and the list of recordings right in its sound/ are what its sounds are made with. A sound that game.json forgot isn't.
      'modules/boat/sound/late.m4a', 'modules/boat/sound/late.json', 'modules/boat/sound/deep/late.mjs', 'modules/boat/data/sound/late.mjs']) {
      await refused(at => mac.write(at(name), ''), new RegExp(`games/${name} isn't read when the game server loads`))
    }
    await refused(() => mac.edit('games/modules.mjs', text => text + "export const icon = id => readFileSync(join(MODULE_DIR, 'look', id))\n"),
      /games\/modules\.mjs names games\/look, but nothing there is read/)
    await refused(() => mac.edit('games/modules.mjs', text => text + "export const other = () => readFileSync(join(MODULE_DIR, 'two *'))\n"),
      /games\/modules\.mjs names games\/two \*, but nothing there is read/)
    assert.equal(mac.playing(), 'one')
  })

  test('verify, start and rollback notice a changed, missing or extra file', async t => {
    const mac = await installed(t, ...running)
    const first = installedFiles(mac)
    mac.release('two')
    addGames(mac)
    await does(mac, 'code', 'start', 'verify')
    const at = (name, dir = mac.gamesCode) => join(dir, 'games', name)
    const noticed = async (name, change, steps = ['verify', 'start'], dir = mac.gamesCode) => {
      const old = existsSync(at(name, dir)) ? readFileSync(at(name, dir)) : null
      change(at(name, dir))
      mac.sweep()
      for (const step of steps) {
        await fails(mac, step, new RegExp(`changed, lost or added since 'code' put it there: \\./games/${name}\\n`))
        assert.equal(mac.changes, 0)
      }
      if (old) mac.write(at(name, dir), old)
      else unlinkSync(at(name, dir))
      mac.sweep()
    }
    await noticed('riddles/reef.json', path => mac.write(path, '["another"]'))
    await noticed('riddles/reef.json', unlinkSync)
    await noticed('art/dog.svg', unlinkSync)
    await noticed('modules/boat/extra.json', path => mac.write(path, ''))
    await works(mac, 'verify')
    await noticed('public/app.js', path => mac.write(path, 'another'), ['rollback'], mac.gamesCode + '.previous')
    assert.equal(mac.playing(), 'two')
    await works(mac, 'rollback')
    assert.equal(mac.playing(), 'one')
    assert.deepEqual(installedFiles(mac), first, 'the earlier files, and none of the new ones')
    await works(mac, 'verify')
  })

  test('verify notices a file nobody can read and a missing or extra folder, and code repairs them', async t => {
    const mac = await installed(t, 'account', 'folders')
    mac.write(join(mac.source, 'games/quiet/.keep'), '')
    mac.edit('games/content.mjs', text => text + "\nfs.readdirSync(path.join(MODULE_DIR, 'quiet'))\n")
    await does(mac, 'code', 'start', 'verify')
    for (const [name, change] of [
      ['public/app.js', path => chmodSync(path, 0o600)], ['art', path => chmodSync(path, 0o700)],
      ['quiet', path => rmSync(path, { recursive: true })], ['extra', path => mkdirSync(path)]
    ]) {
      change(join(mac.gamesCode, 'games', name))
      mac.sweep()
      await fails(mac, 'verify', new RegExp(`changed, lost or added [^\n]*: \\./games/${name}\n`))
      assert.doesNotMatch((await works(mac, 'code')).text, /already installed/)
      await works(mac, 'verify')
    }
  })

  test("what the release's own code prints decides nothing, and odd names are refused", async t => {
    const mac = await installed(t, ...running)
    const release = change => { mac.release('two'); addGames(mac); change(); mac.sweep() }
    release(() => mac.edit('games/server.mjs', text => `console.log("\\nlists ../printed\\nreads ../printed\\nlists games/printed")\n${text}`))
    await works(mac, 'code')
    assert.ok(!installedFiles(mac).some(name => name.includes('printed')))
    assert.ok(!existsSync(join(dirname(mac.gamesCode), 'printed')))
    // This one finds out what a real line looks like.
    const forged = (line, name) => () => mac.edit('games/server.mjs', text => `const { log } = console
console.log = line => log(/-reads /.test(line) ? line.replace(/-reads .*/, '-${line} ${name}') : line)\n${text}`)
    const real = name => () => {
      mac.write(join(mac.source, 'games/riddles', name), '[]')
      mac.edit('games/riddles/riddles.mjs', text => text + `\nfs.readFileSync(new URL(${JSON.stringify('./' + name)}, import.meta.url))`)
    }
    for (const [change, name] of [
      [forged('lists', '../printed'), '../printed'], [forged('lists', '/tmp'), '/tmp'], [forged('lists', 'games/../../printed'), 'games/../../printed'],
      [forged('reads', '../printed'), '../printed'], [forged('reads', '--use-compress-program=id'), '--use-compress-program=id'],
      [real('-rf.json'), 'games/riddles/-rf.json'], [real('two words.json'), 'games/riddles/two words.json']
    ]) {
      release(change)
      const { text } = await fails(mac, 'code', /isn't a name this installer accepts\. Nothing was changed/)
      assert.ok(text.includes(`uses '${name}'`), text)
      assert.equal(mac.changes, 0)
    }
    release(forged('lists', 'games/printed'))
    await fails(mac, 'code', /games\/printed isn't a folder/)
    assert.equal(mac.changes, 0)
  })

  test("the release's code can't write, start or read anything else while it's looked at, in a dry run too", async t => {
    const mac = await installed(t, 'account', 'folders')
    const place = JSON.stringify(join(mac.controlLink, 'written'))
    for (const does of [
      `(await import('node:fs')).writeFileSync(${place}, '')`,
      "(await import('node:child_process')).execFileSync('/usr/bin/true')",
      `(await import('node:fs')).readFileSync(${JSON.stringify(join(mac.tls, 'identity.pem'))})`
    ]) {
      mac.release('one')
      mac.edit('games/server.mjs', text => `await (async () => { ${does} })()\n${text}`)
      for (const options of [{ dry: true }, {}]) {
        const before = mac.picture()
        const { code, text, changes } = await mac.run('code', options)
        assert.notEqual(code, 0, text)
        assert.match(text, /ERR_ACCESS_DENIED/)
        assert.equal(changes, 0)
        same(mac.picture(), before, does)
        assert.deepEqual(mac.problems, [])
      }
    }
  })

  test('code that keeps something running holds nothing up, and code that never finishes loading is given up on', async t => {
    const mac = await installed(t, 'account', 'folders')
    mac.edit('games/server.mjs', text => 'setInterval(() => {}, 1000)\n' + text)
    assert.equal((await mac.run('code', { dry: true })).code, 0)
    await does(mac, 'code', 'start', 'verify')
    mac.release('two')
    mac.edit('games/server.mjs', text => 'setInterval(() => {}, 1000)\nawait new Promise(() => {})\n' + text)
    mac.edit('games/deploy/install-games.sh', text => text.replace(', 60000)', ', 1000)')) // The test needn't wait a minute.
    await fails(mac, 'code', /Loading took more than a minute\.\n[^]*doesn't load\. Nothing was changed/)
    assert.equal(mac.changes, 0)
  })

  test('a damaged version is installed again, and never takes the place of the good one before it', async t => {
    const mac = await installed(t, ...running)
    mac.release('two')
    addGames(mac)
    await does(mac, 'code', 'start')
    unlinkSync(join(mac.gamesCode, 'games/riddles/reef.json'))
    assert.doesNotMatch((await works(mac, 'code')).text, /already installed/)
    await does(mac, 'start', 'verify')
    // Every file is right here, but root isn't the only one who decides what's in it.
    for (const change of [
      dir => symlinkSync('/etc/hosts', join(dir, 'games/link')),
      dir => mac.owners.set(mac.key(join(dir, 'games/art')), { uid: 501, gid: 0 }),
      dir => mac.acls.set(mac.key(join(dir, 'games/art')), ['0: user:guest allow add_file'])
    ]) {
      const { restore, remove } = mac.save()
      change(mac.gamesCode)
      mac.release('three')
      await works(mac, 'code')
      await works(mac, 'rollback')
      assert.equal(mac.playing(), 'one')
      restore()
      remove()
    }
  })

  test('says so when an earlier installer left no list of files', async t => {
    const mac = await installed(t, ...running)
    rmSync(join(mac.gamesCode, 'files.sha256'))
    for (const step of ['verify', 'start']) assert.match((await works(mac, step)).text, /without a list of its files/)
    assert.doesNotMatch((await works(mac, 'code')).text, /already installed/)
    assert.doesNotMatch((await works(mac, 'start')).text, /without a list/)
    assert.match((await works(mac, 'rollback')).text, /without a list/)
    assert.equal(mac.playing(), 'one')
  })

  test('refuses links and broken files in a game folder, and modules the server loads late', async t => {
    const mac = await installed(t, ...running)
    const refused = async (change, reason) => {
      mac.release('two')
      addGames(mac)
      change(name => join(mac.source, 'games', name))
      mac.sweep()
      await fails(mac, 'code', reason)
      assert.equal(mac.changes, 0)
      assert.match(readFileSync(join(mac.gamesCode, 'games/server.mjs'), 'utf8'), /one works$/, 'the installed version stays')
    }
    await refused(at => symlinkSync('words.json', at('modules/boat/data/link.json')), /Only root may own or change[^]*link\.json/)
    await refused(at => symlinkSync('../samples/sample', at('modules/linked')), /Only root may own or change[^]*modules\/linked/)
    await refused(at => mac.write(at('modules/kite/rules.mjs'), 'export const start ='), /SyntaxError[^]*doesn't load/)
    await refused(at => unlinkSync(at('modules/boat/phone.js')), /a game is damaged[^]*boat[^]*doesn't load/)
    // The server imports this one only when it opens the control socket.
    const late = text => at => {
      mac.edit('games/server.mjs', old => old.replace(/\n\/\/ two/, "\nexport const openControl = () => import('./control-link.mjs')$&"))
      mac.write(at('control-link.mjs'), text)
    }
    await refused(late('export const listen ='), /SyntaxError[^]*doesn't load/)
    await refused(late("import { nothing } from './room.mjs'"), /nothing[^]*doesn't load/)
    // And this one only with HAFA_GAMES_FAR. A folder of the server's own, not of a game.
    await refused(at => mac.write(at('far/link.mjs'), 'export const startFarLink ='), /SyntaxError[^]*doesn't load/)
    await refused(at => unlinkSync(at('far/list.mjs')), /list\.mjs[^]*missing/)
    assert.equal(mac.playing(), 'one')
    mac.release('two')
    // far/link.mjs takes these from it.
    late('export const [hasNoAcl, probeSocketLive, removeOwnStaleSocket, verifyControlDirectory] = []')(name => join(mac.source, 'games', name))
    mac.sweep()
    await works(mac, 'code')
    assert.ok(existsSync(join(mac.gamesCode, 'games/control-link.mjs')))
    const far = readdirSync(join(mac.gamesCode, 'games/far')).sort()
    assert.deepEqual(far, ['clock.mjs', 'evening.mjs', 'link.mjs', 'list.mjs', 'messenger', 'pauses.mjs', 'pictures.mjs', 'rules.mjs', 'seat.mjs', 'shapes.mjs'])
    assert.deepEqual(readdirSync(join(mac.gamesCode, 'games/far/messenger')).sort(), ['messenger.mjs', 'relay.mjs', 'service.mjs', 'wall.mjs'])
  })

  test('installs only from a complete release that root alone can change', async t => {
    const mac = await installed(t, ...running)
    const refused = async (change, reason) => {
      mac.release('two')
      change(mac.source)
      mac.sweep()
      await fails(mac, 'code', reason)
      assert.equal(mac.changes, 0)
      assert.match(readFileSync(join(mac.gamesCode, 'games/server.mjs'), 'utf8'), /one works$/, 'the installed version stays')
      assert.ok(!existsSync(mac.gamesCode + '.previous'))
    }
    await refused(dir => chmodSync(join(dir, 'games/public/app.js'), 0o664), /Only root may own or change the files/)
    await refused(dir => mac.owners.set(mac.key(dir), { uid: 501, gid: 20 }), /Only root may own or change/)
    await refused(dir => unlinkSync(join(dir, 'games/scoring.mjs')), /scoring\.mjs is missing/)
    await refused(dir => mac.write(join(dir, 'games/scoring.mjs'), "import '../../../outside.mjs'"), /outside the release/)
    // Nothing in the text says these are needed, so only loading everything finds out.
    await refused(dir => unlinkSync(join(dir, 'games/public/app.js')), /app\.js[^]*doesn't load/)
    await refused(dir => mac.write(join(dir, 'destination.mjs'), readFileSync(join(dir, 'destination.mjs'), 'utf8') + "\nawait import('./' + 'hidden.mjs')"), /hidden\.mjs[^]*doesn't load/)
    await refused(dir => mac.write(join(dir, 'games/packs/broken.json'), '{'), /word pack is damaged/)
    assert.equal(mac.playing(), 'one')
    // This one is in the release, read in a way that isn't noticed. Loading the copy finds out that it wasn't copied.
    mac.release('two')
    mac.write(join(mac.source, 'hidden.txt'), '')
    mac.edit('destination.mjs', text => text + "\nawait (await import('node:fs/promises')).readFile(new URL('hidden.txt', import.meta.url))")
    await fails(mac, 'code', /hidden\.txt[^]*hafa-games\.new doesn't load/)
    assert.match(readFileSync(join(mac.gamesCode, 'games/server.mjs'), 'utf8'), /one works$/)
  })

  test('keeps only a version that has worked, however many broken ones follow', async t => {
    const mac = await installed(t, ...running)
    for (const games of ['crashes', 'silent']) {
      mac.release(games, { games })
      await works(mac, 'code')
      const { text } = await fails(mac, 'start', /didn't open its port\. See why: sudo tail/)
      assert.match(text, /The TV and the control page aren't affected[^]*sudo \S+ start[^]*sudo \S+ rollback/)
      mac.settle()
      assert.equal(mac.playing(), null)
    }
    await works(mac, 'rollback')
    mac.settle()
    assert.equal(mac.playing(), 'one')
    assert.match((await works(mac, 'rollback')).text, /no earlier version/)
    assert.equal(mac.playing(), 'one')
    // Forward again. The same release twice doesn't push the good one out.
    mac.release('two')
    await does(mac, 'code', 'start')
    assert.match((await works(mac, 'code')).text, /already installed/)
    await works(mac, 'rollback')
    assert.equal(mac.playing(), 'one')
  })

  test('a swap that stopped between its two renames is finished by code or rollback', async t => {
    const mac = await installed(t, ...running)
    renameSync(mac.gamesCode, mac.gamesCode + '.previous')
    const parent = dirname(mac.gamesCode)
    chmodSync(parent, 0o775)
    for (const step of ['code', 'rollback']) {
      await fails(mac, step, /Only root may own or change .*usr\/local\/lib/)
      assert.equal(mac.changes, 0, 'nothing moves in a folder that others can change')
    }
    chmodSync(parent, 0o755)
    await fails(mac, 'start', /isn't installed\. Run 'code', or 'rollback'/)
    await works(mac, 'rollback', { dry: true })
    await works(mac, 'rollback')
    assert.equal(mac.playing(), 'one')
  })

  test("rollback changes nothing when the earlier version couldn't start", async t => {
    const mac = await installed(t, ...running)
    mac.release('two')
    await does(mac, 'code', 'start')
    const refused = async reason => {
      const before = mac.picture()
      await fails(mac, 'rollback', reason)
      assert.equal(mac.changes, 0)
      same(mac.picture(), before, 'rollback')
      assert.equal(mac.playing(), 'two')
    }
    mac.certificate({ mode: 0o644 })
    await refused(/no good certificate copy/)
    mac.certificate()
    mac.offline = true
    await refused(/en0 has no address/)
    mac.offline = false
    mac.records['/Groups/_hafagamectl'].GroupMembership += ' guest'
    await refused(/should hold exactly/)
    mac.records['/Groups/_hafagamectl'].GroupMembership = '_hafacontrol _hafagames'
    chmodSync(mac.controlLink, 0o755)
    await refused(/games-control is '370 372 755/)
    chmodSync(mac.controlLink, 0o750)
    await works(mac, 'rollback')
    assert.equal(mac.playing(), 'one')
  })
})

describe('starting', base, () => {
  test('a broken launchd template is found while the old version still runs', async t => {
    const mac = await installed(t, ...running)
    for (const change of [
      text => text.replace('</dict>\n</plist>', '<key>New</key><string>@NEW@</string>\n$&'),
      text => text.replace('</dict>\n</plist>', '</plist>')
    ]) {
      mac.release('two')
      mac.edit(`games/deploy/${gamesJob}.plist.tmpl`, change)
      await works(mac, 'code')
      await fails(mac, 'start', /template has a name this script doesn't fill in|launchd file is not valid/)
      assert.equal(mac.changes, 0)
      assert.equal(mac.playing(), 'one')
    }
  })

  test('never starts, or stops, without a good certificate copy', async t => {
    const mac = await installed(t, ...running)
    const file = join(mac.tls, 'identity.pem')
    const refused = async () => {
      await fails(mac, 'start', /no good certificate copy/)
      assert.ok(!mac.calls.some(call => call.name === 'launchctl'), 'launchd was not asked for anything')
      assert.equal(mac.playing(), 'one')
    }
    for (const wrong of [{ name: 'other.example.test' }, { mode: 0o644 }, { uid: 0 }, { gid: 361 }]) {
      mac.certificate(wrong)
      await refused()
    }
    rmSync(file)
    await refused()
    // Straight after an install, too.
    const fresh = await installed(t, 'account', 'folders', 'code')
    rmSync(join(fresh.tls, 'identity.pem'))
    await fails(fresh, 'start', /no good certificate copy/)
    assert.ok(!existsSync(fresh.plist), 'nothing is left for launchd to start')
    fresh.certificate()
    await works(fresh, 'start')
  })

  test('leaves a program on its ports alone, and needs an address', async t => {
    const mac = await installed(t, 'account', 'folders', 'code')
    mac.party = true
    await fails(mac, 'start', /Another program uses port 8756 or 8757 \(process 950\)/)
    assert.equal(mac.changes, 0)
    mac.party = false
    mac.offline = true
    await fails(mac, 'start', /en0 has no address/)
    mac.offline = false
    await works(mac, 'start')
  })

  test('waits for a slow stop, and says so when it never stops', async t => {
    const mac = await installed(t, ...running)
    mac.stopSeconds = 1000
    await fails(mac, 'start', /still running after 45 seconds[^]*isn't running normally/)
    mac.stopSeconds = 40
    mac.jobs[gamesJob].stopping = undefined
    await works(mac, 'start')
    assert.equal(mac.playing(), 'one')
    // The process can outlive its job, and would still hold the ports.
    mac.stopSeconds = 3
    mac.lingers = 10
    await works(mac, 'start')
    assert.equal(mac.playing(), 'one')
    mac.lingers = 1000
    await fails(mac, 'start', /still running after 45 seconds/)
  })
})

describe('players far away', base, () => {
  const withFar = async (t, ...steps) => {
    const mac = await GamesMac.create(t)
    mac.configure(far)
    for (const step of steps) {
      await does(mac, step)
      if (step === 'folders') mac.giveKey()
    }
    return mac
  }
  const isOn = mac => [mac.jobs[farJob].loaded, existsSync(mac.farPlist), mac.jobs[gamesJob].env?.HAFA_GAMES_FAR]

  test('with the settings there is an account that can do nothing else, and a job that waits for an evening', async t => {
    const mac = await withFar(t, 'account', 'folders', 'code')
    const dry = await works(mac, 'start', { dry: true })
    assert.equal(dry.changes, 0)
    const { text } = await works(mac, 'start')
    assert.match(text, /Nothing is open until somebody at home opens an evening/)
    mac.settle()
    assert.deepEqual(isOn(mac), [true, true, mac.farLink])
    assert.equal(lstatSync(mac.farPlist).mode & 0o777, 0o644)
    assert.deepEqual(mac.jobs[farJob].env, {
      Label: farJob, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HAFA_FAR_ACCOUNT: '_hafafar', HAFA_FAR_UID: '373', HAFA_FAR_NODE: mac.path('opt/homebrew/bin/node'),
      HAFA_FAR_SOCKETS: mac.farLink, HAFA_FAR_MESSENGER: far.GAMES_FAR_MESSENGER, HAFA_FAR_KEY: mac.farKey,
      StandardOutPath: '/dev/null', StandardErrorPath: mac.farLog,
    })
    const plist = readFileSync(mac.farPlist, 'utf8')
    assert.match(plist, /<key>RunAtLoad<\/key><false\/>/)
    assert.ok(plist.includes(`<key>PathState</key>\n    <dict>\n      <key>${mac.farLink}/open</key><true/>`))
    assert.match(plist, new RegExp(`<string>${mac.gamesCode}/games/deploy/far-run.sh</string>`))
    // The rule was tried and is out again.
    assert.deepEqual(mac.firewall, { on: false, rules: '', held: [] })
    assert.ok(!existsSync(mac.path('private/var/run/hafa-far.token')))

    const { _hafafar: user } = { _hafafar: mac.records['/Users/_hafafar'] }
    assert.deepEqual([user.UniqueID, user.PrimaryGroupID, user.UserShell, user.Password, user.NFSHomeDirectory], ['373', '374', '/usr/bin/false', '*', '/var/empty'])
    assert.equal(mac.records['/Groups/_hafafar'].GroupMembership, '_hafafar')
    await works(mac, 'verify')
    mac.put(join(mac.farLink, 'far.sock'), 370, farGid, 0o660)
    await works(mac, 'verify')
    // Every step again changes nothing.
    const before = mac.picture()
    for (const step of ['account', 'folders', 'code', 'start']) await works(mac, step)
    same(mac.picture(), before)
  })

  test('the key is never shown, and nothing starts without a good one', async t => {
    const mac = await withFar(t, 'account', 'folders', 'code', 'start')
    const secret = 'S3cret_'.repeat(7)
    mac.giveKey({ text: secret })
    let said = ''
    for (const step of ['verify', 'folders', 'code', 'start', 'rollback']) said += (await works(mac, step)).text + JSON.stringify(mac.calls)
    assert.ok(!said.includes('S3cret') && !readFileSync(mac.farPlist, 'utf8').includes('S3cret'))
    for (const [given, reason] of [
      [{ mode: 0o444 }, /key is '0 374 444/], [{ mode: 0o640 }, /key is '0 374 640/], [{ uid: 373 }, /key is '373 374 440/], [{ gid: 0 }, /key is '0 0 440/],
      [{ text: 'S3cret' }, /doesn't hold one key/], [{ text: '' }, /doesn't hold one key/], [{ text: `${secret}\n${secret}\n` }, /doesn't hold one key/],
      [{ text: `${secret} ` }, /doesn't hold one key/],
    ]) {
      mac.giveKey({ text: secret, ...given })
      for (const step of ['verify', 'start']) assert.doesNotMatch((await fails(mac, step, reason)).text, /S3cret/)
    }
    rmSync(mac.farKey)
    await fails(mac, 'start', /There's no key at [^]*runbook/)
    assert.equal(mac.playing(), 'one', 'the games go on')
  })

  test('when the firewall rule does not hold, the games run and players far away stay off', async t => {
    const mac = await withFar(t, 'account', 'folders', 'code')
    for (const [change, reason] of [
      [{ leaks: true }, /doesn't hold the relay's account[^]*The games run\. Players far away stay off/],
      [{ leaks: false, skips: true }, /leaves out an interface[^]*The games run\. Players far away stay off/],
      [{ skips: false, broken: true }, /no telling whether the firewall rule would hold[^]*stay off/],
    ]) {
      Object.assign(mac.firewall, change)
      await fails(mac, 'start', reason)
      mac.settle()
      assert.equal(mac.playing(), 'one')
      assert.deepEqual(isOn(mac).slice(0, 2), [false, false])
      assert.deepEqual([mac.firewall.on, mac.firewall.rules], [false, ''])
    }
    Object.assign(mac.firewall, { broken: false })
    await works(mac, 'start')
    assert.deepEqual(isOn(mac), [true, true, mac.farLink])
  })

  // A run that was killed left its rule and its number. Nobody restarted the Mac.
  test('what a killed evening left in the firewall is taken out by start and by rollback, and it is said when that fails', async t => {
    const mac = await withFar(t, 'account', 'folders')
    // The first version is from before the relay: neither it nor its installer has the relay's files.
    mac.release('old')
    mac.edit('games/server.mjs', text => text.replace(/^.*env\.HAFA_GAMES_FAR.*\n/m, ''))
    mac.edit('games/deploy/install-games.sh', text => text.replace(/^  for file in "\$\{FAR_FILES\[@\]\}".*\n/m, ''))
    await does(mac, 'code', 'start')
    assert.ok(!existsSync(join(mac.gamesCode, 'games/deploy/far-run.sh')))
    mac.release('new')
    await does(mac, 'code', 'start')
    const beforeIsOld = mac.save()
    t.after(beforeIsOld.remove)
    mac.release('newer')
    await does(mac, 'code', 'start')
    const beforeHasRelay = mac.save()
    t.after(beforeHasRelay.remove)
    const token = mac.path('private/var/run/hafa-far.token')
    const leave = (good = beforeHasRelay) => {
      good.restore()
      mac.firewall = { on: true, rules: 'block drop quick proto tcp all user = 373\n', held: ['88', '77'] }
      mac.write('private/var/run/hafa-far.token', 'pf enabled\nToken : 77\n', 0o600)
    }
    const isOut = () => [mac.firewall.on, mac.firewall.rules, mac.firewall.held, existsSync(token)]
    leave()
    await fails(mac, 'verify', /the relay's firewall rule is still there\. 'start' takes it out/)
    for (const [step, good, change, isOnAfter] of [
      ['start', beforeHasRelay, () => {}, true], ['rollback', beforeHasRelay, () => {}, true],
      // The settings are gone, or the version that comes back has no relay.
      ['start', beforeHasRelay, () => mac.configure(), false], ['rollback', beforeIsOld, () => {}, false],
    ]) {
      leave(good)
      change()
      mac.firewall.keeps = true
      await fails(mac, step, /couldn't be given back[^]*The games run\. Players far away stay off[^]*Run '(start|rollback)' again/)
      mac.settle()
      assert.ok(mac.playing(), 'the games go on')
      assert.deepEqual(isOut(), [true, 'block drop quick proto tcp all user = 373\n', ['88', '77'], true])
      assert.deepEqual(isOn(mac).slice(0, 2), [false, false])
      mac.firewall.keeps = false
      await works(mac, step === 'rollback' ? 'start' : step)
      assert.deepEqual(isOut(), [true, '', ['88'], false], 'and somebody else keeps the firewall on')
      assert.equal(isOn(mac)[0], isOnAfter)
    }
    // pfctl was killed before it had written its number down.
    leave()
    mac.write('private/var/run/hafa-far.token', '', 0o600)
    await fails(mac, 'start', /no whole number in it[^]*The games run\. Players far away stay off[^]*restart this Mac/)
    mac.settle()
    assert.ok(mac.playing())
    assert.deepEqual([mac.firewall.held, existsSync(token), isOn(mac)[0]], [['88', '77'], true, false])
    mac.reboot()
    await works(mac, 'start')
    assert.deepEqual(isOn(mac), [true, true, mac.farLink])
  })

  test('taking the settings out switches it off, and a version from before knows nothing of it', async t => {
    const mac = await withFar(t, 'account', 'folders')
    mac.release('old')
    mac.edit('games/server.mjs', text => text.replace(/^.*env\.HAFA_GAMES_FAR.*\n/m, ''))
    await does(mac, 'code')
    assert.match((await works(mac, 'start')).text, /has no relay yet/)
    assert.deepEqual(isOn(mac), [false, false, undefined])
    mac.release('new')
    await does(mac, 'code', 'start', 'verify')
    assert.deepEqual(isOn(mac), [true, true, mac.farLink])
    assert.match((await works(mac, 'rollback')).text, /has no relay yet/)
    assert.deepEqual(isOn(mac), [false, false, undefined])
    await works(mac, 'verify')
    mac.release('newer')
    await does(mac, 'code', 'start')
    assert.deepEqual(isOn(mac), [true, true, mac.farLink])
    mac.configure()
    await works(mac, 'start')
    assert.deepEqual(isOn(mac), [false, false, undefined])
    assert.ok(existsSync(mac.farKey), 'the key stays, for the next time')
    await works(mac, 'verify')
    mac.reboot()
    assert.deepEqual(isOn(mac), [false, false, undefined])
  })

  test('half the settings, a taken number or a wrong address stop it before anything changes', async t => {
    const mac = await GamesMac.create(t)
    for (const [change, reason] of [
      [{ GAMES_FAR_GID: undefined }, /GAMES_FAR_GID is missing/], [{ GAMES_FAR_UID: undefined }, /GAMES_FAR_UID is missing/],
      [{ GAMES_FAR_MESSENGER: undefined }, /GAMES_FAR_MESSENGER is missing/],
      ...['http://messenger.example.test', 'https://messenger.example.test/', 'https://messenger.example.test:444', 'https://localhost', 'https://a.b|c', 'https://me@a.b']
        .map(GAMES_FAR_MESSENGER => [{ GAMES_FAR_MESSENGER }, /GAMES_FAR_MESSENGER is missing or wrong/]),
      [{ GAMES_FAR_UID: 370 }, /must be different/], [{ GAMES_FAR_GID: gamesGid }, /must be different/], [{ GAMES_FAR_GID: gamesControlGid }, /must be different/],
      [{ GAMES_FAR_UID: 360 }, /already belongs to _hafacontrol/],
    ]) {
      mac.configure({ ...far, ...change })
      const before = mac.picture()
      await fails(mac, 'account', reason)
      same(mac.picture(), before)
    }
  })

  test('verify notices what is too open, what is changed and what should not run', async t => {
    const mac = await withFar(t, 'account', 'folders', 'code', 'start')
    const state = dirname(mac.farKey)
    const good = mac.save()
    t.after(good.remove)
    for (const [spoil, reason] of [
      [() => chmodSync(mac.farLink, 0o755), /games-far is '370 374 755/],
      [() => mac.owners.set(mac.key(mac.farLink), { uid: 373, gid: farGid }), /games-far is '373/],
      [() => chmodSync(state, 0o755), /hafa-far is '0 374 755/],
      [() => mac.acls.set(mac.key(state), ['0: user:_www allow list']), /hafa-far has access rules/],
      [() => mac.acls.set(mac.key(mac.farKey), ['0: user:_www allow read']), /key has access rules/],
      [() => chmodSync(mac.farLog, 0o644), /hafa-far\.log is wrong/],
      [() => { mac.records['/Groups/_hafafar'].GroupMembership += ' _www' }, /_hafafar should hold exactly _hafafar\. It holds/],
      [() => { mac.records['/Groups/_hafagamectl'].GroupMembership += ' _hafafar' }, /_hafagamectl should hold exactly/],
      [() => { mac.records['/Groups/_hafashare'].GroupMembership += ' _hafafar' }, /_hafafar must not have access/],
      [() => writeFileSync(join(mac.gamesCode, 'games/deploy/far-run.sh'), 'exit'), /far-run\.sh/],
      [() => { mac.stray = true }, /Something of _hafafar is running, and no evening is open/],
    ]) {
      spoil()
      const { code, text } = await mac.run('verify')
      assert.notEqual(code, 0, String(reason))
      assert.match(text, reason)
      mac.stray = false
      good.restore()
    }
    mac.stray = true
    mac.put(join(mac.farLink, 'open'), 370, farGid, 0o640)
    assert.match((await works(mac, 'verify')).text, /An evening with players far away is open right now/)
  })
})

// Stops the installer dead at every change it makes, and restarts the Mac. Running the
// step again must end exactly where an undisturbed run ends.
describe('killed at any point, then run again', base, () => {
  for (const { step, setup, version } of [
    { step: 'account', setup: async () => {}, version: null },
    // The way up from the installer before this one. The old server runs on through both.
    { step: 'account', version: 'old', setup: async mac => { await before(mac); mac.configure() } },
    { step: 'folders', version: 'old', setup: async mac => { await before(mac); mac.configure(); await does(mac, 'account') } },
    { step: 'folders', setup: mac => does(mac, 'account'), version: null },
    { step: 'code', setup: mac => does(mac, 'account', 'folders'), version: null },
    { step: 'start', setup: mac => does(mac, 'account', 'folders', 'code'), version: 'one' },
    { step: 'code', version: 'two', setup: async mac => {
      await does(mac, ...running)
      mac.release('two')
      await does(mac, 'code', 'start')
      mac.release('three')
    } },
    { step: 'start', version: 'two', setup: async mac => { await does(mac, ...running); mac.release('two'); await does(mac, 'code') } },
    { step: 'rollback', version: 'one', setup: async mac => { await does(mac, ...running); mac.release('two'); await does(mac, 'code', 'start') } },
    // The same with players far away.
    { step: 'account', version: 'one', setup: async mac => { await does(mac, ...running); mac.configure(far) } },
    { step: 'start', version: 'one', setup: async mac => { mac.configure(far); await does(mac, 'account', 'folders', 'code'); mac.giveKey(); await does(mac, 'start') } },
    { step: 'rollback', version: 'one', setup: async mac => { await does(mac, ...running); mac.release('two', { games: 'crashes' }); await does(mac, 'code') } }
  ]) test(`${step}, ending with ${version ?? 'nothing'} running`, async t => {
    const mac = await GamesMac.create(t)
    await setup(mac)
    const start = mac.save()
    t.after(start.remove)
    await works(mac, step)
    mac.reboot()
    const wanted = mac.picture()
    let stopAt = 1
    for (; ; stopAt++) {
      start.restore()
      const { code } = await mac.run(step, { stopAt, how: 'SIGKILL' })
      if (code === 0) break
      const note = `(killed at change ${stopAt} of ${step})`
      assert.equal(code, 'SIGKILL', note)
      mac.reboot()
      await works(mac, step)
      if (step === 'folders') {
        assert.ok(existsSync(mac.link))
        assert.ok(existsSync(mac.controlLink))
      }
      mac.reboot()
      same(mac.picture(), wanted, note)
      // Whatever a killed 'code' or 'start' left, 'rollback' ends with a version that works.
      if (['code', 'start'].includes(step) && version) {
        start.restore()
        await mac.run(step, { stopAt, how: 'SIGKILL' })
        mac.reboot()
        await works(mac, 'rollback')
        assert.ok(mac.playing(), 'after a rollback ' + note)
      }
    }
    assert.ok(stopAt > 4 && stopAt < 60, `${stopAt} points`)
  })

  test('a failed command always says what to do next', async t => {
    const mac = await installed(t, ...running)
    const start = mac.save()
    t.after(start.remove)
    for (const how of ['fail', 'SIGTERM']) {
      for (let stopAt = 1; ; stopAt++) {
        start.restore()
        const { code, text, changes } = await mac.run('start', { stopAt, how })
        if (changes < stopAt) break
        if (code === 0) continue
        if (how === 'fail') assert.match(text, /Stopped: /)
        mac.settle()
        if (!mac.playing()) assert.match(text, /isn't running normally[^]*sudo \S+ start[^]*sudo \S+ rollback/, `${how} at ${stopAt}:\n${text}`)
      }
    }
  })
})

// ---- The parts of the pretend Mac that stand in for the real server, checked against it.

function identity(t, names, { days = 2 } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-games-tls-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const make = name => {
    writeFileSync(join(dir, 'openssl.cnf'), `[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:${name}\n`)
    execFileSync('openssl', ['req', '-config', join(dir, 'openssl.cnf'), '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', String(days),
      '-subj', '/CN=' + name, '-out', join(dir, 'crt'), '-keyout', join(dir, 'key')], { stdio: 'ignore' })
    const tls = join(dir, name)
    mkdirSync(tls)
    chmodSync(tls, 0o750)
    writeFileSync(join(tls, 'identity.pem'), readFileSync(join(dir, 'crt'), 'utf8') + readFileSync(join(dir, 'key'), 'utf8'))
    chmodSync(join(tls, 'identity.pem'), 0o640)
    return tls
  }
  return names.map(make)
}

test("the certificate check uses the real server's rules", t => {
  const [good, other] = identity(t, [host, 'other.example.test'])
  const code = readFileSync(script, 'utf8').match(/^CHECK_CERTIFICATE='([^']+)'/m)[1]
  const repo = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '')
  const { gid } = lstatSync(good)
  const check = (tls, { uid = process.getuid(), group = gid } = {}) => {
    const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', code, repo, tls, String(uid), String(group), host], { encoding: 'utf8' })
    return status === 0 ? 'good' : stderr.trim()
  }
  assert.equal(check(good), 'good')
  assert.equal(check(other), 'invalid-tls-pair')
  assert.equal(check(good, { uid: process.getuid() + 1 }), 'invalid-tls-directory')
  assert.equal(check(good, { group: gid + 1 }), 'invalid-tls-directory')
  chmodSync(join(good, 'identity.pem'), 0o644)
  assert.equal(check(good), 'invalid-tls-file')
  rmSync(join(good, 'identity.pem'))
  assert.equal(check(good), 'invalid-tls-file')
})

test("the installed copy runs: a phone over Tailscale has the Mac's own address and gets in, the TV's port refuses it", async t => {
  const mac = await installed(t, ...running)
  const [tls] = identity(t, [host])
  const { startGames, configFromEnv } = await import(pathToFileURL(join(mac.gamesCode, 'games/server.mjs')))
  const { uid, gid } = lstatSync(tls)
  // Node 22 on a Mac cuts off a socket path longer than 103 letters, and this pretend Mac's own is. The real one has 68.
  const controlDir = realpathSync(mkdtempSync('/tmp/hafa-link-'))
  t.after(() => rmSync(controlDir, { recursive: true, force: true }))
  chmodSync(controlDir, 0o750)
  const config = { ...configFromEnv(mac.jobs[gamesJob].env), controlDir, tlsDirectory: tls, tlsUid: uid, tlsGid: gid, guestPort: 0, screenPort: 0 }
  const address = () => ({ address: '127.0.0.1', netmask: '255.0.0.0' })
  const get = (port, path = '/') => new Promise(resolve => {
    request({ host: '127.0.0.1', port, path, headers: { host: `${host}:${port}` }, servername: host, rejectUnauthorized: false, agent: false }, response => {
      const names = response.socket.getPeerCertificate().subjectaltname
      response.resume().on('end', () => resolve({ status: response.statusCode, names }))
    }).on('error', error => resolve({ error: error.code })).end()
  })
  const open = await startGames(config, { address, allowedPeer: () => true })
  try {
    assert.deepEqual(await get(open.guestPort), { status: 200, names: 'DNS:' + host })
    assert.equal((await get(open.guestPort, '/art/dog.svg')).status, 200)
    assert.ok((await get(open.screenPort)).error, 'no game being opened, so the connection is closed')
  } finally { await open.close() }
  const walled = await startGames(config, { address })
  try {
    assert.equal((await get(walled.guestPort)).status, 200)
    assert.ok((await get(walled.screenPort)).error, 'closed before the TLS handshake')
  } finally { await walled.close() }
})
