// open-door.pl: the program that opens port 443 as root and then becomes the control account.
//
// What needs root runs for real on GitHub's computers only, on Ubuntu and on a Mac. Here, on somebody's own computer, the
// parts that need it are replaced from outside, so the program itself has no switch for tests.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { networkInterfaces, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const program = fileURLToPath(new URL('./open-door.pl', import.meta.url))
const account = userInfo().username

// Listens on the socket it's given, answers with a word, and says who it is.
const SERVER = `
const { createServer } = require('node:net')
const { readFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const said = { door: process.env.HAFA_CONTROL_DOOR, args: process.argv.slice(1), pid: process.pid, home: process.env.HOME, user: process.env.USER,
  ids: [process.getuid(), process.geteuid(), process.getgid(), process.getegid()] }
try { process.setuid(0); said.root = 'worked' } catch (error) { said.root = error.code }
try { process.setgid(0); said.rootGroup = 'worked' } catch (error) { said.rootGroup = error.code }
if (process.platform === 'linux') said.status = readFileSync('/proc/self/status', 'utf8')
else said.groups = execFileSync('/usr/bin/perl', ['-e', 'my $list = "\\\\0" x 64; my $n = syscall 79, 16, $list; print join " ", unpack "l$n", $list'], { encoding: 'utf8' })
const say = () => console.log(JSON.stringify(said))
if (said.door === 'none') say()
else {
  const server = createServer(socket => { socket.end('hafa'); server.close() }).listen({ fd: Number(said.door) }, () => { said.address = server.address(); say() })
  setTimeout(() => process.exit(3), 20000).unref()
}`

// Runs the program with some of its parts replaced, and gives what it said, or the running server's word for it.
async function open(t, replaced, args, sudo = []) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa-door-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'Replaced.pm'), `package Replaced;
INIT { no warnings 'redefine'; ${Object.entries(replaced).map(([name, body]) => `*main::${name} = sub { ${body} };`).join(' ')} }
1;`)
  const [command, ...rest] = [...sudo, '/usr/bin/perl', '-I' + dir, '-MReplaced', program, ...args]
  const child = spawn(command, rest, { stdio: ['ignore', 'pipe', 'pipe'], cwd: '/' })
  t.after(() => child.kill('SIGKILL'))
  let out = '', log = ''
  child.stderr.on('data', chunk => { log += chunk })
  const ended = new Promise(resolve => child.on('close', resolve))
  await Promise.race([ended, new Promise(resolve => child.stdout.on('data', chunk => { out += chunk; if (out.includes('\n')) resolve() }))])
  return { said: out ? JSON.parse(out) : undefined, pid: child.pid, ended, get log() { return log } }
}

const word = address => new Promise((resolve, reject) => {
  let text = ''
  connect(address.port, address.address).on('data', chunk => { text += chunk }).on('end', () => resolve(text)).on('error', reject)
})
const freePort = () => new Promise(resolve => {
  const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
})
const start = [account, 'en0', process.execPath, '-e', SERVER, 'one', 'two words']
const pretend = { is_root: 'return 1', home_address: 'return "127.0.0.1"', become: 'print STDERR "becomes $_[0]\\n"' }

test('hands the open port to the program, which takes its place', async t => {
  const port = await freePort()
  const opened = await open(t, { ...pretend, port: `return ${port}`, home_address: 'print STDERR "asks for $_[0]\\n"; return "127.0.0.1"' }, start)
  const { said, pid, ended } = opened
  assert.match(said.door, /^[3-9]$/)
  assert.deepEqual(said.args, ['one', 'two words'])
  assert.equal(said.pid, pid)
  assert.deepEqual([said.address.address, said.address.port], ['127.0.0.1', port], 'the home address and no other')
  assert.equal(await word(said.address), 'hafa')
  assert.equal(await ended, 0)
  assert.equal(opened.log, `asks for en0\nbecomes ${account}\n`) // It may come after the server's word.
})

test('starts the page without the port when it cannot be opened, and says why', async t => {
  const taken = createServer().listen(0, '127.0.0.1')
  t.after(() => taken.close())
  await new Promise(resolve => taken.on('listening', resolve))
  const { port } = taken.address()
  for (const [replaced, why, waits] of [
    [{ port: `return ${port}` }, /^openDoorUnavailable: port \d+ can't be opened \(Address already in use\)\. The control page starts without it\.$/m, 0],
    [{ home_address: 'return undef' }, /^openDoorUnavailable: port 443 can't be opened \(this Mac has no home address it can use\)/m, 59],
    [{ home_address: 'return "192.0.2.1"' }, /^openDoorUnavailable: port 443 can't be opened \(this Mac has no home address it can use\)/m, 59]
  ]) {
    const run = await open(t, { ...pretend, pause: 'print STDERR "waits\\n"', ...replaced }, start)
    assert.equal(run.said.door, 'none')
    assert.equal(await run.ended, 0)
    assert.match(run.log, why)
    assert.match(run.log, /^becomes /m)
    assert.equal(run.log.match(/^waits$/gm)?.length ?? 0, waits, 'a port that is taken is not waited for, and the wait has an end')
  }
})

test('waits for the home address after a power cut, and until this Mac can use it', async t => {
  const port = await freePort()
  // First there's none, then one that isn't on this computer yet. The pause is the real one.
  const { said, ended, log } = await open(t, { ...pretend, port: `return ${port}`, home_address: 'my $look = ++$Replaced::looks; return $look < 3 ? undef : $look < 4 ? "192.0.2.1" : "127.0.0.1"' }, start)
  assert.match(said.door, /^[3-9]$/)
  assert.deepEqual([said.address.address, said.address.port], ['127.0.0.1', port])
  assert.equal(log, `becomes ${account}\n`, 'nothing to say')
  assert.equal(await word(said.address), 'hafa')
  assert.equal(await ended, 0)
})

test('starts nothing when it is not root, cannot become the account, or the account is root', async t => {
  const { is_root: isRoot, home_address: home } = pretend
  const port = `return ${await freePort()}`
  for (const [replaced, args, why] of [
    [{}, start, /^open-door\.pl is for root\.$/m],
    [{ is_root: isRoot, home_address: home, port }, start, /^openDoorFailed: the groups of .* couldn't be taken on/m],
    [{ is_root: isRoot, home_address: home, port }, ['root', ...start.slice(1)], /^openDoorFailed: root is root\.$/m],
    [{ is_root: isRoot, home_address: home, port }, ['_nobody_here', ...start.slice(1)], /^openDoorFailed: there's no account _nobody_here\.$/m],
    [pretend, [], /^open-door\.pl ACCOUNT/m],
    [pretend, [account, 'en0'], /^open-door\.pl ACCOUNT/m]
  ]) {
    if (process.getuid() === 0) return t.skip('this account can')
    const run = await open(t, replaced, args)
    assert.equal(run.said, undefined, String(why))
    assert.notEqual(await run.ended, 0)
    assert.match(run.log, why)
  }
  return undefined
})

const free = process.env.GITHUB_ACTIONS === 'true' && spawnSync('sudo', ['-n', 'true']).status === 0
test('as root: opens the real port 443, and gives up being root for good', { skip: !free && 'only on GitHub, where it may be root' }, async t => {
  const sudo = ['sudo', '-n']
  const { uid, gid } = userInfo()
  // On a Mac nothing is replaced: the address comes from ipconfig too.
  const [name, here] = Object.entries(networkInterfaces()).flatMap(([name, list]) => list.map(entry => [name, entry])).find(([, { family, internal }]) => family === 'IPv4' && !internal)
  const mac = process.platform === 'darwin'
  const { said, ended, log } = await open(t, mac ? {} : { home_address: `return "${here.address}"` }, [account, name, ...start.slice(2)], sudo)
  assert.equal(log, '')
  assert.deepEqual([said.address.address, said.address.port], [here.address, 443])
  assert.deepEqual(said.ids, [uid, uid, gid, gid])
  assert.deepEqual([said.root, said.rootGroup, said.home, said.user], ['EPERM', 'EPERM', '/var/empty', account])
  const sorted = list => [...new Set(list.map(Number))].sort((a, b) => a - b)
  if (mac) {
    const lines = kind => spawnSync('dscl', ['.', '-list', '/Groups', kind], { encoding: 'utf8' }).stdout.split('\n').map(line => line.trim().split(/\s+/))
    const mine = lines('GroupMembership').filter(([, ...members]) => members.includes(account)).map(([group]) => group)
    const wanted = lines('PrimaryGroupID').filter(([group]) => mine.includes(group)).map(([, id]) => id)
    assert.deepEqual(sorted(said.groups.split(' ')), sorted([gid, ...wanted]))
  } else {
    const line = name => said.status.match(new RegExp(`^${name}:\\s*(.*)$`, 'm'))[1].trim().split(/\s+/)
    // Real, effective, saved, and the one for files.
    assert.deepEqual([line('Uid'), line('Gid')], [Array(4).fill(String(uid)), Array(4).fill(String(gid))])
    assert.deepEqual(line('CapEff'), ['0000000000000000'])
    assert.deepEqual(sorted(line('Groups')), sorted(spawnSync('id', ['-G', account], { encoding: 'utf8' }).stdout.trim().split(' ')))
  }
  assert.equal(await word(said.address), 'hafa')
  assert.equal(await ended, 0)

  // The try before the installer stops anything: the account alone, and no port.
  const alone = await open(t, { open_door: 'die "opened a port"' }, [account], sudo)
  assert.equal(await alone.ended, 0)
  assert.equal(alone.log, '')
  // When a way back to root is left open, nothing starts.
  const stays = await open(t, { is_only: 'return $Replaced::asked++ < 2' }, start, sudo)
  assert.notEqual(await stays.ended, 0)
  assert.match(stays.log, /this can still be root/)
  assert.equal(stays.said, undefined)
})
