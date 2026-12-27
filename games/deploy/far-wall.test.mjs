// The sandbox around the relay, in the real macOS. The firewall rule needs root: far-run.sh tries that one itself, each
// time before it starts the relay.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { BlockList, createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { tcp, udp } from '../far/messenger/wall.mjs'
import { GUEST_DEFAULT_PORT } from '../server.mjs'

const TRY = `
import { spawnSync } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
const [own, other, secret, playPort, ...here] = process.argv.slice(1)
const said = {}
const reach = to => new Promise(resolve => {
  const socket = connect(to)
  socket.on('connect', () => { socket.destroy(); resolve('open') })
  socket.on('error', error => resolve(error.code))
})
const attempt = run => { try { run(); return 'worked' } catch (error) { return error.code } }
said.own = await reach(own)
said.other = await reach(other)
said.https = await reach({ port: 443, host: '127.0.0.1' })
said.http = await reach({ port: 80, host: '127.0.0.1' })
said.play = [...new Set(await Promise.all(here.map(host => reach({ port: Number(playPort), host }))))].join()
said.names = await lookup('localhost').then(() => 'worked', error => error.code)
said.write = attempt(() => writeFileSync(own + '.new', 'x'))
said.read = attempt(() => readFileSync(secret))
said.start = spawnSync('/usr/bin/true').error?.code ?? 'worked'
said.listen = await new Promise(resolve => createServer().on('error', error => resolve(error.code)).listen(0, '127.0.0.1', () => resolve('worked')))
console.log(JSON.stringify(said))
process.exit()`

test('the sandbox leaves the relay the one socket and port 443, and nothing else', async t => {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec')) return t.skip('only on a Mac')
  const dir = realpathSync(mkdtempSync('/tmp/hafa-far-')) // A socket's path has to be short.
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'closed'))
  writeFileSync(join(dir, 'closed/photo'), 'x')
  for (const name of ['own', 'other']) {
    const server = createServer(socket => socket.destroy()).listen(join(dir, name))
    t.after(() => server.close())
    await new Promise(resolve => server.on('listening', resolve))
    chmodSync(join(dir, name), 0o660)
  }
  // Node itself may live in somebody's home folder here. On the home server it doesn't.
  const profile = readFileSync(new URL('./far-wall.sb', import.meta.url), 'utf8')
  assert.ok(profile.includes('(subpath "/Users")'))
  const own = join(dir, 'own')
  const child = spawn('/usr/bin/sandbox-exec', ['-p', profile.replace('(subpath "/Users")', `(subpath "${dir}/closed")`), '-D', `SOCKET=${own}`,
    process.execPath, '--input-type=module', '-e', TRY, own, join(dir, 'other'), join(dir, 'closed/photo'), String(GUEST_DEFAULT_PORT),
    '127.0.0.1', ...Object.values(networkInterfaces()).flat().filter(({ family, internal }) => family === 'IPv4' && !internal).map(({ address }) => address)])
  let out = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { out += chunk })
  await new Promise(resolve => child.on('close', resolve))
  const { https, ...said } = JSON.parse(out)
  assert.deepEqual(said, {
    own: 'open', other: 'EPERM', http: 'EPERM', play: 'EPERM', names: 'worked', write: 'EPERM', read: 'EPERM', start: 'EPERM', listen: 'EPERM',
  })
  assert.notEqual(https, 'EPERM', 'only nobody listens there')
})

test('the firewall rule is good grammar, and names one account', t => {
  const rules = readFileSync(new URL('./far-wall.rules', import.meta.url), 'utf8')
  const said = rules.split('\n').filter(line => /^(pass|block)/.test(line))
  assert.equal(said.length, 2)
  for (const line of said) assert.match(line, / quick .*user = @ACCOUNT@/)
  if (process.platform !== 'darwin') return t.diagnostic('its grammar is only read on a Mac')
  const { status, stderr } = spawnSync('/sbin/pfctl', ['-nf', '-'], { input: rules.replaceAll('@ACCOUNT@', '_www'), encoding: 'utf8' })
  assert.equal(status, 0, stderr)
  return undefined
})

// The play page lets this Mac's own address in, because phones over Tailscale arrive with it. So nothing but these rules
// and the sandbox keeps the relay away from it. The control page without a port is on 443, where the sandbox does let the
// relay out. There it's this rule alone, because its list for 443 has no address that could be this Mac.
test('the firewall rule keeps the relay from the play page and the control page, on every address this Mac can have', t => {
  const text = readFileSync(new URL('./far-wall.rules', import.meta.url), 'utf8').replace(/\\\n/g, '')
  const lines = text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'))
  const table = lines.filter(line => line.startsWith('table '))
  // The one way out is a list of addresses on one port, and after it everything ends, whatever the address and port.
  assert.deepEqual(lines.filter(line => !line.startsWith('table ')), [
    'pass out quick proto tcp from any to <hafa_far_cloudflare> port 443 user = @ACCOUNT@ flags S/SA keep state',
    'block drop quick proto { tcp, udp } all user = @ACCOUNT@'
  ])
  assert.notEqual(GUEST_DEFAULT_PORT, 443)
  // And no address of a home, of Tailscale or of the Mac itself is on that list.
  assert.equal(table.length, 1)
  const allowed = new BlockList()
  const ranges = table[0].match(/\{(.*)\}$/)[1].split(/[\s,]+/).filter(Boolean)
  assert.ok(ranges.length > 10)
  const type = address => address.includes(':') ? 'ipv6' : 'ipv4'
  for (const range of ranges) {
    assert.match(range, /^[0-9a-f:.]+\/\d+$/)
    const [address, bits] = range.split('/')
    assert.ok(Number(bits) >= 12, range)
    allowed.addSubnet(address, Number(bits), type(address))
  }
  assert.ok(allowed.check('104.16.0.1'))
  // Two ranges share an address exactly when the wider one holds the start of the other.
  const holds = (range, other) => {
    const list = new BlockList(), [address, bits] = range.split('/'), [start] = other.split('/')
    list.addSubnet(address, Number(bits), type(address))
    return list.check(start, type(start))
  }
  const overlap = (one, other) => holds(one, other) || holds(other, one)
  assert.ok(overlap('192.168.1.101/32', '192.168.0.0/16') && overlap('192.0.0.0/8', '192.168.0.0/16') && !overlap('192.169.0.0/16', '192.168.0.0/16'))
  for (const here of ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '::1/128', 'fe80::/10', 'fc00::/7']) {
    assert.deepEqual(ranges.filter(range => overlap(range, here)), [], here)
  }
  if (process.platform !== 'darwin') return t.diagnostic('how the Mac reads them is only seen on a Mac')
  // What the Mac makes of them: the account, and no address, port, direction or interface that would narrow the block.
  const { stdout, status } = spawnSync('/sbin/pfctl', ['-nvf', '-'], { input: text.replaceAll('@ACCOUNT@', '373'), encoding: 'utf8' })
  assert.equal(status, 0)
  assert.deepEqual(stdout.split('\n').filter(line => /^(pass|block)/.test(line)), [
    'pass out quick proto tcp from any to <hafa_far_cloudflare> port = 443 user = 373 flags S/SA keep state',
    'block drop quick proto tcp all user = 373',
    'block drop quick proto udp all user = 373'
  ])
  return undefined
})

test('without a rule the check says that nothing holds', async () => {
  // The Mac always has both. A computer that builds this may have no IPv6.
  const own = Object.values(networkInterfaces()).flat().map(({ address }) => address)
  assert.ok(process.platform !== 'darwin' || own.includes('::1'))
  for (const here of ['127.0.0.1', '::1'].filter(address => own.includes(address))) {
    assert.deepEqual(await Promise.all([tcp(here), udp(here)]), ['open', 'open'], here)
  }
  const { stdout } = spawnSync(process.execPath, [fileURLToPath(new URL('../far/messenger/wall.mjs', import.meta.url))], { encoding: 'utf8' })
  assert.equal(stdout, own.includes('::1') ? 'open open open open\n' : 'open open unknown unknown\n')
})
