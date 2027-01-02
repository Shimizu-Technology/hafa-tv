// quiet-mac.pl with a made-up Mac: a list of programs, and a file for each one that's in the background. On a real Mac the last
// tests try the real thing, on programs of their own and no others.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { TV_OPEN_NAME } from '../tv-open.mjs'

const script = fileURLToPath(new URL('quiet-mac.pl', import.meta.url))
const skip = process.getuid() === 0 ? 'as root it only does the real thing' : false
const options = { skip, timeout: 120_000 }
const AGENT = 501, TV = '/Users/agent/.local/lib/hafa-tv-home/hafa-tv-home'

// `programs` has a line for each: number, parent, account, the account that started it, start, processor time, path, words.
const FAKE = String.raw`
package Mac;
my $S = "$main::ROOT/now";
sub rows { local $_; open my $f, '<', "$S/programs" or die; my %all; while (<$f>) { chomp; my @r = split /\t/, $_, -1; $all{$r[0]} = \@r } return \%all }
sub programs { return keys %{ rows() } }
sub program {
  my ($pid) = @_;
  return { pid => $$, parent => getppid, uid => $>, real => $<, start => '5.5', slow => 0, used => 0 } if $pid == $$ && !-e "$S/otherMac";
  my $r = rows()->{$pid} or return;
  return { pid => $pid, parent => $r->[1], uid => $r->[2], real => $r->[3], start => $r->[4], used => $r->[5], slow => -e "$S/slow/$pid $r->[4]" ? 1 : 0 };
}
sub path { my $r = rows()->{ $_[0] } or return ''; return $r->[6] }
sub words { my $r = rows()->{ $_[0] } or return (); return split / \| /, $r->[7] }
sub slow {
  my ($pid, $yes) = @_;
  my $r = rows()->{$pid} or return;
  open my $f, '>>', "$S/told"; print {$f} "$pid $r->[4] $yes\n"; close $f;
  return if -e "$S/stuck";
  if ($yes) { open my $f, '>', "$S/slow/$pid $r->[4]" } else { unlink "$S/slow/$pid $r->[4]" }
  # A child that was being started just then.
  rename "$S/born", "$S/programs" and rename "$S/bornSlow", "$S/slow/99 99.1" if !$yes && -e "$S/born";
}
sub account { return $_[0] eq 'agent' && !-e "$S/noAgent" ? (-e "$S/service" ? 300 : 501) : undef }
sub ticks { return 100 }
sub pause { select undef, undef, undef, 0.02; open my $f, '>>', "$S/looks"; print {$f} '.' }
1;
`

function mac(t, { settings = { GAMES_SLOW_ACCOUNT: 'agent' }, fake = FAKE } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-quiet-')))
  const control = join(root, 'Library/Application Support/HafaTVShared/games-control'), install = join(root, 'private/var/db/hafa-games-install')
  for (const dir of [join(root, 'fakes'), join(root, 'now/slow'), control, install]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(root, 'fakes/mac.pl'), fake)
  const now = name => join(root, 'now', name), note = join(install, 'quiet-mac'), open = join(control, TV_OPEN_NAME), runs = []
  const programs = new Map()
  const write = (path, text) => { writeFileSync(path + '.new', text); renameSync(path + '.new', path) }
  const row = p => [p.pid, p.parent, p.uid, p.real ?? p.uid, p.start, p.used ?? 0, p.path, (p.words ?? [p.path]).join(' | ')].join('\t')
  const list = () => [...programs.values()].map(row).join('\n') + '\n'
  const slowFile = p => now(`slow/${p.pid} ${p.start}`)
  const self = {
    root, open, note, now, install, programs,
    set(changes = {}) { write(join(install, 'config'), Object.entries({ GAMES_UID: process.getuid(), ...settings, ...changes }).filter(([, value]) => value !== undefined).map(pair => pair.join('=')).join('\n') + '\n') },
    say: (ageMs = 0) => { writeFileSync(open, 'open\n'); utimesSync(open, new Date(Date.now() - ageMs), new Date(Date.now() - ageMs)) },
    // A program begins. It's as slow as the one that started it, or `slow` by somebody else.
    begin(pid, { slow = false, parent = 1, uid = AGENT, path = '/opt/homebrew/bin/node', start = `${1000 + pid}.25`, ...more } = {}) {
      const p = { pid, parent, uid, path, start, ...more }
      if (slow || (programs.has(parent) && self.slow(parent))) writeFileSync(slowFile(p), '')
      programs.set(pid, p)
      write(now('programs'), list())
    },
    change(pid, changes) { Object.assign(programs.get(pid), changes); write(now('programs'), list()) },
    end(pid) {
      programs.delete(pid)
      for (const p of programs.values()) if (p.parent === pid) p.parent = 1
      write(now('programs'), list())
    },
    slow: pid => existsSync(slowFile(programs.get(pid))),
    allSlow: () => [...programs.keys()].filter(pid => self.slow(pid)).sort((a, b) => a - b),
    told: () => (existsSync(now('told')) ? readFileSync(now('told'), 'utf8').trim().split('\n') : []),
    looks: () => (existsSync(now('looks')) ? readFileSync(now('looks'), 'utf8').length : 0),
    async until(check, what) {
      for (let tries = 0; tries < 6_000; tries++) {
        if (check()) return
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error(`never: ${what}\n${self.allSlow()}\n${runs.map(({ text }) => text).join('---\n')}`)
    },
    async more(times = 3) { const from = self.looks(); await self.until(() => self.looks() >= from + times, 'a few looks') },
    run(what = 'keep') {
      const child = spawn('/usr/bin/perl', [script, what], { env: { PATH: '/usr/bin:/bin', HAFA_TEST_ROOT: root } })
      const run = { child, text: '', lines: () => run.text.trim().split('\n').filter(Boolean).map(line => line.replace(/^\S+Z /, '')) }
      child.stderr.on('data', chunk => { run.text += chunk })
      run.ended = new Promise(resolve => child.on('close', code => resolve(code)))
      runs.push(run)
      return run
    },
    async slowed(pids) { // It runs, the games are open, and these are slow.
      self.say()
      const run = self.run()
      await self.is(pids)
      await self.until(() => run.lines().some(line => line.startsWith('quietOn:')), 'the line')
      return run
    },
    is: pids => self.until(() => String(self.allSlow()) === String(pids), `slow: ${pids}`),
    async back(run, reason, pids = []) {
      await self.until(() => !existsSync(note), 'the end of it')
      assert.deepEqual(self.allSlow(), pids)
      if (reason) await self.until(() => run.lines().some(line => line.startsWith(`quietOff:reason=${reason}:`)), reason)
    },
  }
  t.after(() => { for (const { child } of runs) child.kill('SIGKILL'); rmSync(root, { recursive: true, force: true, maxRetries: 5 }) })
  self.set()
  self.begin(1, { uid: 0, path: '/sbin/launchd', start: '1000.1', parent: 0 })
  return self
}

// An agent's shell with something in it, and everybody who has nothing to do with it.
function house(m) {
  m.begin(10, { path: '/bin/zsh' })
  m.begin(11, { parent: 10 })
  m.begin(20, { uid: 0, path: '/usr/local/bin/root-thing' })
  m.begin(21, { uid: 370, path: '/opt/homebrew/bin/node' })
  m.begin(22, { uid: 502, path: '/opt/homebrew/bin/node' })
  m.begin(23, { path: '/System/Library/CoreServices/Dock.app/Contents/MacOS/Dock' })
  m.begin(24, { path: TV })
  m.begin(25, { path: '/usr/bin/sips', parent: 24 })
  m.begin(26, { path: '/bin/bash', words: ['/bin/bash', '/Users/agent/.local/share/hafa-tv-home/bin/keeper.sh'] })
  m.begin(27, { path: '/opt/homebrew/bin/node', slow: true }) // By somebody else.
  m.begin(28, { uid: 0, real: AGENT, path: '/usr/local/bin/as-root' })
  m.begin(29, { path: '/bin/bash', words: ['/bin/bash', '-c', 'cd /Users/agent/.local/lib/hafa-tv-home/ && ls'] })
}
const SLOW = [10, 11, 27, 29]

// The real Mac, where `programs` are this test's own children and nobody else. Number 1 can't be asked without being root.
const REAL = String.raw`
package Mac;
my ($program, $top);
BEGIN { $program = \&program } # The one that asks macOS.
if (open my $f, '<', "$main::ROOT/now/top") { $top = <$f> + 0 }
sub programs {
  my %is = ($top => 1);
  my @all = split /\n/, qx(/bin/ps -Axo pid=,ppid=);
  for (1 .. 5) { for (@all) { my ($pid, $parent) = split; $is{$pid} = 1 if $is{$parent} } }
  return keys %is;
}
sub program { return $_[0] == 1 ? { pid => 1, start => '1.1' } : $program->(@_) }
sub account { return $> }
1;
`

describe('a made-up Mac', { concurrency: 4 }, () => {
  test('one account\'s programs are slow while the games are open on the TV, and nobody else\'s, and afterwards all is as it was', options, async t => {
    const m = mac(t), run = m.run()
    house(m)
    await m.more()
    await m.until(() => run.lines().length, 'the line')
    assert.deepEqual([m.allSlow(), m.told(), run.lines()], [[27], [], ['quietHelperStarted']])
    m.say()
    await m.is(SLOW)
    await m.more()
    rmSync(m.open)
    await m.back(run, 'gamesClosed', [27])
    assert.match(run.lines()[1], /^quietOn:reason=gamesOpen:level=all:programs=3:before=1$/)
    assert.match(run.lines()[2], /^quietOff:reason=gamesClosed:programs=3:most=3:seconds=\d+:own=\d+ms$/)
    assert.equal(run.lines().length, 3)
    assert.deepEqual(m.told().map(line => line.split(' ')[0]).sort(), ['10', '10', '11', '11', '29', '29'], 'each once slow and once back, and nobody else')
    assert.doesNotMatch(run.text, /node|zsh|hafa|agent|\/|\b(1[01]|2\d)\b(?!\d*:)/, 'nothing about what they are')
  })

  test('what begins meanwhile is slow too, also when the one that started it is gone, and is fast again like the rest', options, async t => {
    const m = mac(t)
    house(m)
    const run = await m.slowed(SLOW)
    m.begin(40) // From nobody slow.
    m.begin(41, { parent: 11 })
    m.begin(42, { parent: 41 })
    m.begin(43, { parent: 27 }) // From the one that was in the background before, and so it stays.
    m.end(41)
    await m.is([10, 11, 27, 29, 40, 42, 43])
    m.end(11)
    await m.more()
    rmSync(m.open)
    await m.back(run, 'gamesClosed', [27, 43])
  })

  test('a program of root\'s, of the TV or of macOS that an agent starts is fast again at the next look', options, async t => {
    const m = mac(t)
    house(m)
    await m.slowed(SLOW)
    m.begin(50, { parent: 10, uid: 0, path: '/usr/bin/sudo' })
    m.begin(51, { parent: 50, uid: 0, path: '/usr/local/bin/root-thing' })
    m.begin(52, { parent: 10, path: TV })
    m.begin(53, { parent: 52 })
    m.begin(54, { parent: 10, path: '/usr/libexec/thing' })
    await m.is(SLOW)
    for (const pid of [50, 52, 54]) assert.ok(m.told().some(line => line.startsWith(`${pid} `) && line.endsWith(' 0')), `${pid} was slow first`)
  })

  test('a number that was used again is another program', options, async t => {
    const m = mac(t)
    house(m)
    const run = await m.slowed(SLOW)
    m.end(11)
    m.begin(11, { uid: 502, start: '9000.5', slow: true })
    await m.more()
    run.child.kill('SIGKILL')
    await run.ended
    m.end(10)
    m.begin(10, { uid: 502, start: '9001.5', slow: true, parent: 22 })
    rmSync(m.open)
    await m.back(m.run('back'), 'byHand', [10, 27])
    assert.ok(!m.told().some(line => /^10 9001/.test(line)), 'never touched')
  })

  test('a yes that is too old, from tomorrow, somebody else\'s or a link is a no', options, async t => {
    const m = mac(t)
    house(m)
    const run = await m.slowed(SLOW)
    m.say(61_000)
    await m.back(run, 'gamesSilent', [27])
    for (const [wrong, mend] of [
      [() => m.say(-3_600_000)], [() => m.set({ GAMES_UID: 4_000_000 }), () => m.set()],
      [() => { rmSync(m.open); symlinkSync(join(m.install, 'config'), m.open) }, () => rmSync(m.open)],
      [() => rmSync(join(m.install, 'config')), () => m.set()],
    ]) {
      m.say()
      await m.is(SLOW)
      wrong()
      await m.back(run, null, [27])
      mend?.()
    }
  })

  test('however its program ends, all is back: stopped it does it itself, and after a kill the next one does', options, async t => {
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      const m = mac(t)
      house(m)
      const run = await m.slowed(SLOW)
      run.child.kill(signal)
      assert.equal(await run.ended, 143)
      await m.back(run, 'helperStopped', [27]) // The games are still open.
    }
    for (const next of ['keep', 'back']) {
      const m = mac(t)
      house(m)
      const run = await m.slowed(SLOW)
      run.child.kill('SIGKILL')
      await run.ended
      m.begin(60, { parent: 11 }) // While nobody looks.
      m.begin(61, { parent: 60 })
      m.end(60)
      m.begin(62, { parent: 27 })
      assert.deepEqual(m.allSlow(), [10, 11, 27, 29, 61, 62])
      rmSync(m.open)
      const after = m.run(next)
      await m.back(after, next === 'back' ? 'byHand' : 'gamesClosed', [27, 62])
      if (next === 'back') assert.equal(await after.ended, 0)
    }
  })

  test('killed while the games are open, the next one goes on and still knows who was slow before', options, async t => {
    const m = mac(t)
    house(m)
    const first = await m.slowed(SLOW)
    first.child.kill('SIGKILL')
    await first.ended
    const run = await m.slowed(SLOW)
    await m.more()
    assert.equal(run.lines()[1], 'quietOn:reason=gamesOpen:level=all:programs=3:before=1')
    rmSync(m.open)
    await m.back(run, 'gamesClosed', [27])
  })

  test('after a restart of the Mac the note is nothing to anybody', options, async t => {
    const m = mac(t)
    house(m)
    const run = await m.slowed(SLOW)
    run.child.kill('SIGKILL')
    await run.ended
    rmSync(m.open)
    m.change(1, { start: '8000.1' })
    const before = m.allSlow(), told = m.told().length
    await m.run('back').ended
    assert.deepEqual([m.allSlow(), m.told().length, existsSync(m.note)], [before, told, false])
  })

  test('one that is being started just as all goes back is back too', options, async t => {
    const m = mac(t)
    house(m)
    const run = await m.slowed(SLOW)
    const born = { pid: 99, parent: 1, uid: AGENT, real: AGENT, start: '99.1', path: '/bin/ls' }
    writeFileSync(m.now('bornSlow'), '')
    writeFileSync(m.now('born.new'), readFileSync(m.now('programs'), 'utf8') + [99, 1, AGENT, AGENT, '99.1', 0, '/bin/ls', '/bin/ls'].join('\t') + '\n')
    renameSync(m.now('born.new'), m.now('born'))
    rmSync(m.open)
    await m.back(run, 'gamesClosed', [27])
    m.programs.set(99, born)
    assert.deepEqual([m.allSlow(), m.told().includes('99 99.1 0')], [[27], true])
  })

  test('with `busy` only what uses much of the processor is slow, and what it starts', options, async t => {
    const m = mac(t, { settings: { GAMES_SLOW_ACCOUNT: 'agent', GAMES_SLOW_LEVEL: 'busy' } })
    house(m)
    m.say()
    const run = m.run()
    await m.more(5)
    assert.deepEqual(m.allSlow(), [27])
    for (let used = 1_000; !m.slow(11); used += 1_000) { m.change(11, { used }); m.change(21, { used }); await m.more(1) }
    m.begin(70, { parent: 11 })
    m.begin(71, { parent: 10 })
    await m.more(5)
    assert.deepEqual(m.allSlow(), [11, 27, 70], 'and it stays slow when it rests')
    m.set({ GAMES_SLOW_LEVEL: 'all' })
    await m.is([10, 11, 27, 29, 70, 71])
    m.set({ GAMES_SLOW_LEVEL: 'busy' })
    await m.until(() => run.lines().length === 6, 'the lines')
    assert.deepEqual(m.allSlow(), [27])
    assert.deepEqual(run.lines().slice(1).map(line => line.split(':').slice(0, 3).join(':')), ['quietOn:reason=gamesOpen:level=busy', 'quietOff:reason=newSetting:programs=2',
      'quietOn:reason=gamesOpen:level=all', 'quietOff:reason=newSetting:programs=5', 'quietOn:reason=gamesOpen:level=busy'])
  })

  test('without an account, or with one that isn\'t meant, nobody is touched, and that is said once', options, async t => {
    for (const [reason, settings, file] of [
      ['noAccount', { GAMES_SLOW_ACCOUNT: undefined }], ['notThatAccount', { GAMES_SLOW_ACCOUNT: 'root' }], ['notThatAccount', { GAMES_SLOW_ACCOUNT: '_hafagames' }],
      ['notThatAccount', { GAMES_SLOW_ACCOUNT: 'somebody' }], ['unknownAccount', {}, 'noAgent'], ['notThatAccount', {}, 'service'], ['notClear', { GAMES_SLOW_LEVEL: 'most' }],
    ]) {
      const m = mac(t)
      house(m)
      m.set(settings)
      if (file) writeFileSync(m.now(file), '')
      m.say()
      const run = m.run()
      await m.more(4)
      await m.until(() => run.lines().length > 1, 'the lines')
      assert.deepEqual([run.lines(), m.told(), existsSync(m.note)], [['quietHelperStarted', `quietLeftAlone:reason=${reason}`], [], false])
      run.child.kill('SIGKILL')
    }
  })

  test('what can\'t be written down isn\'t done, and another macOS is left alone', options, async t => {
    const m = mac(t)
    house(m)
    mkdirSync(join(m.install, 'quiet-mac.new'))
    m.say()
    const run = m.run()
    await m.more(4)
    await m.until(() => run.lines().length > 1, 'the lines')
    assert.deepEqual([run.lines(), m.told()], [['quietHelperStarted', 'quietLeftAlone:reason=noNote'], []])
    rmSync(join(m.install, 'quiet-mac.new'), { recursive: true })
    await m.is(SLOW)
    run.child.kill()
    await run.ended
    writeFileSync(m.now('otherMac'), '')
    const other = m.run()
    assert.equal(await other.ended, 1)
    assert.deepEqual([other.lines(), m.allSlow()], [['quietLeftAlone:reason=notThisMac'], [27]])
  })

  test('if they won\'t go back it is tried until they do, and that is said once', options, async t => {
    const m = mac(t)
    house(m)
    const run = await m.slowed(SLOW)
    writeFileSync(m.now('stuck'), '')
    rmSync(m.open)
    await m.more(50)
    assert.ok(existsSync(m.note))
    await m.until(() => run.lines().length > 2, 'the line')
    assert.deepEqual(run.lines().slice(2), ['quietOffFailed'])
    rmSync(m.now('stuck'))
    await m.back(run, 'gamesClosed', [27])
  })

  test('only one at a time, and no other word is taken', options, async t => {
    const m = mac(t)
    house(m)
    await m.slowed(SLOW)
    const second = m.run('back')
    assert.equal(await second.ended, 1)
    assert.deepEqual([second.lines(), m.allSlow()], [['quietLeftAlone:reason=anotherOne'], SLOW])
    assert.equal(await m.run('stop').ended, 2)
    assert.equal(readdirSync(m.install).sort().join(), 'config,quiet-lock,quiet-mac')
  })
})

test('the real thing: programs of this test go to the background, with what they start, and come back', { ...options, skip: skip || (process.platform !== 'darwin' && 'only on a Mac') }, async t => {
  const m = mac(t, { fake: REAL })
  const start = (...words) => { const child = spawn(words[0], words.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] }); t.after(() => child.kill('SIGKILL')); return child }
  // A shell that starts another program for each line it hears, and says its number. Its words say where it's from.
  const shell = `while read -r what; do "$@" & echo $!; done`
  const top = start('/bin/bash', '-c', shell, 'top', '/bin/sleep', '100')
  t.after(() => { for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* It's gone. */ } })
  const pids = [], said = []
  top.stdout.on('data', text => said.push(...String(text).trim().split('\n').map(Number)))
  const another = async () => { const n = said.length; top.stdin.write('go\n'); await m.until(() => said.length > n, 'its number'); pids.push(said.at(-1)); return said.at(-1) }
  // Asked in another way than the program does: ps says 4 for what's in the background, if it isn't just being lent a higher one.
  const bits = async () => {
    const ps = spawn('/bin/ps', ['-o', 'pri=', '-p', [top.pid, ...pids].join(',')]); let text = ''
    ps.stdout.on('data', chunk => { text += chunk })
    await new Promise(resolve => ps.on('close', resolve))
    return text.trim().split(/\s+/).map(pri => pri === '4')
  }
  const become = async wanted => { let now; for (let tries = 0; tries < 200; tries++) if (String(now = await bits()) === String(wanted)) return; assert.deepEqual(now, wanted) }
  await another()
  writeFileSync(m.now('top'), String(top.pid))
  await become([false, false])
  m.say()
  const run = m.run()
  await m.until(() => run.lines().length > 1, 'the line')
  assert.match(run.lines()[1], /^quietOn:reason=gamesOpen:level=all:programs=2:before=0$/)
  await another()
  await another()
  await become([true, true, true, true])
  rmSync(m.open)
  await m.until(() => run.lines().length > 2, 'the end')
  assert.match(run.lines()[2], /^quietOff:reason=gamesClosed:programs=4:/)
  await become([false, false, false, false])
})
