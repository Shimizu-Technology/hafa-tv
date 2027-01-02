// The control installer's pretend Mac, with the control service already installed
// and the game service's account, folders, launchd job and ports added.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FakeMac, guid, ids, sharedGid } from '../../control/deploy/fake-mac.fixture.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const tvJob = 'com.shimizu.hafa-tv-home'
const controlJob = 'com.shimizu.hafa-control'
export const gamesJob = 'com.shimizu.hafa-games'
export const farJob = 'com.shimizu.hafa-games-far'
export const radioJob = 'com.shimizu.hafa-games-radio'
export const quietJob = 'com.shimizu.hafa-games-quiet'
export const gamesGid = 371
export const gamesControlGid = 372
export const farGid = 374
// The settings for players far away.
export const far = { GAMES_FAR_MESSENGER: 'https://messenger.example.test', GAMES_FAR_UID: 373, GAMES_FAR_GID: farGid }
export const host = 'games.example.test'
const address = '192.0.2.10'
ids._hafagames = 370
ids._hafafar = 373
ids._www = 70

// The modules that the game server imports, and what those import, and so on. A game adds its own when it's loaded.
const imported = new Set()
const follow = file => {
  if (imported.has(file)) return
  imported.add(file)
  for (const [, next] of readFileSync(file, 'utf8').matchAll(/(?:from|import)[ (]*['"](\.\.?\/[^'"]+)['"]/g)) follow(join(dirname(file), next))
}
follow(join(repo, 'games/server.mjs'))
const onlyForGames = path => {
  const name = relative(repo, path)
  return /^games\/(look|painting|try|samples|recorded|words|modules\/[^/.]+)$/.test(name) || (/^games\/[^/]+\.mjs$/.test(name) && !imported.has(path))
}

export class GamesMac extends FakeMac {
  static async create(t) {
    const mac = new GamesMac()
    await mac.start()
    t.after(() => mac.close())
    return mac
  }

  async start() {
    await super.start()
    this.gamesCode = this.path('usr/local/lib/hafa-games')
    this.gamesInstall = this.path('private/var/db/hafa-games-install')
    this.tls = join(this.shared, 'games-tls')
    this.link = join(this.shared, 'games-tv')
    this.controlLink = join(this.shared, 'games-control')
    this.gamePhotos = join(this.shared, 'games-photos')
    this.log = this.path('private/var/log/hafa-games.log')
    this.plist = this.path(`Library/LaunchDaemons/${gamesJob}.plist`)
    this.controlState = this.path('Library/Application Support/HafaControl')
    this.farLink = join(this.shared, 'games-far')
    this.farKey = this.path('private/var/db/hafa-far/key')
    this.farLog = this.path('private/var/log/hafa-far.log')
    this.farPlist = this.path(`Library/LaunchDaemons/${farJob}.plist`)
    this.radioCode = this.path('usr/local/lib/hafa-games-radio')
    this.radioLog = this.path('private/var/log/hafa-games-radio.log')
    this.radioPlist = this.path(`Library/LaunchDaemons/${radioJob}.plist`)
    this.radioNote = join(this.gamesInstall, 'radio-off')
    this.radio = 'on' // awdl0. With `stuckRadio` it stays as it is, and with `ethernet` the games aren't on the Wi-Fi.
    this.quietCode = this.path('usr/local/lib/hafa-games-quiet')
    this.quietLog = this.path('private/var/log/hafa-games-quiet.log')
    this.quietPlist = this.path(`Library/LaunchDaemons/${quietJob}.plist`)
    this.quietNote = join(this.gamesInstall, 'quiet-mac')
    this.othersSlow = false // The programs quiet-mac.pl slows. With `stuckOthers` they stay as they are.
    mkdirSync(this.path('private/var/run'), { mode: 0o755 })
    this.firewall = { on: false, rules: '', held: [] } // With `leaks`, a rule that's in holds nobody.

    // What the control service's installer left.
    Object.assign(this.records, {
      '/Groups/_hafashare': { PrimaryGroupID: String(sharedGid), GroupMembership: 'agent _hafacontrol', GroupMembers: `${guid('agent')} ${guid('_hafacontrol')}` },
      '/Users/_hafacontrol': { UniqueID: String(ids._hafacontrol), PrimaryGroupID: String(sharedGid), GeneratedUID: guid('_hafacontrol') }
    })
    this.own(this.shared, 0, 0, 0o755)
    this.own(this.install, 0, 0, 0o700)
    this.own(this.controlState, ids._hafacontrol, sharedGid, 0o700)
    this.own(join(this.shared, 'published'), ids._hafacontrol, sharedGid, 0o750)
    for (const name of ['status', 'control-tls']) this.own(join(this.shared, name), ids.agent, sharedGid, 0o750)
    this.put(join(this.controlState, 'control.sock'), ids._hafacontrol, sharedGid, 0o600)
    this.put(join(this.shared, 'status/tv.sock'), ids.agent, sharedGid, 0o660)
    this.put(join(this.shared, 'control-tls/identity.pem'), ids.agent, sharedGid, 0o640)
    this.write(`Library/LaunchDaemons/${controlJob}.plist`, 'the control service')
    this.bootstrap(controlJob)

    this.write('fakes/plutil-input', '#!/bin/bash\ntext=$(cat)\n[ "$(grep -c "<dict>" <<< "$text")" = "$(grep -c "</dict>" <<< "$text")" ]\n', 0o755)
    this.jobs[gamesJob] = { loaded: false }
    this.jobs[farJob] = { loaded: false }
    this.jobs[radioJob] = { loaded: false }
    this.jobs[quietJob] = { loaded: false }
    mkdirSync(this.gamesInstall, { mode: 0o700 })
    this.configure()
    this.sweep()
  }

  own(path, uid, gid, mode) {
    if (!existsSync(path)) mkdirSync(path)
    chmodSync(path, mode)
    this.owners.set(this.key(path), { uid, gid })
  }

  put(path, uid, gid, mode, text = '') {
    this.write(path, text, mode)
    this.owners.set(this.key(path), { uid, gid })
  }

  configure(changes = {}) {
    if (!this.gamesInstall) return super.configure(changes)
    const settings = {
      GAMES_HOST: host, GAMES_INTERFACE: 'en0', GAMES_UID: ids._hafagames,
      GAMES_GID: gamesGid, GAMES_CONTROL_GID: gamesControlGid, ...changes
    }
    this.write(join(this.gamesInstall, 'config'), '# settings\n' +
      Object.entries(settings).filter(([, value]) => value !== undefined).map(pair => pair.join('=')).join('\n') + '\n', 0o600)
  }

  // A root-owned copy of the real game server. The last line says which version it is
  // and what the pretend launchd sees it do: works, crashes, or stays silent.
  // With control=true, configFromEnv reads HAFA_GAMES_CONTROL (the newer game server). The same with photos and the house camera.
  // Without `whole`, the repo's own games stay behind, and what only they or a tool use. They're many files,
  // and one test installs all of them.
  release(version, { games = 'works', control = true, photos = true, house = true, whole = false } = {}) {
    super.release(version)
    const dir = this.source
    for (const name of readdirSync(repo)) {
      if (/^[a-z-]+\.[mc]js$/.test(name)) this.write(join(dir, name), readFileSync(join(repo, name)))
    }
    rmSync(join(dir, 'games'), { recursive: true, force: true }) // What the control page's release has there.
    this.write(join(dir, 'control/public/qr.js'), readFileSync(join(repo, 'control/public/qr.js'))) // Draws the code that adds a camera.
    cpSync(join(repo, 'games'), join(dir, 'games'), {
      recursive: true,
      filter: path => !/\.test\.mjs$/.test(path) && relative(repo, path) !== 'games/camera/files' && (whole || !onlyForGames(path))
    })
    this.walk(join(dir, 'games'), path => chmodSync(path, lstatSync(path).isDirectory() ? 0o755 : 0o644))
    this.write(join(dir, 'games/room.test.mjs'), 'never installed')
    let server = readFileSync(join(repo, 'games/server.mjs'), 'utf8')
    if (control && !server.includes('HAFA_GAMES_CONTROL')) {
      server = server.replace('socketPath: env.HAFA_GAMES_SOCKET,', 'socketPath: env.HAFA_GAMES_SOCKET,\n    controlDirectory: env.HAFA_GAMES_CONTROL,')
    } else if (!control && server.includes('HAFA_GAMES_CONTROL')) {
      server = server.replace(/^.*HAFA_GAMES_CONTROL.*\n?/gm, '')
    }
    if (!photos) server = server.replace(/^.*HAFA_GAMES_PHOTOS.*\n?/gm, '')
    if (!house) server = server.replace(/^.*HAFA_GAMES_STATE.*\n?/gm, '')
    this.write(join(dir, 'games/server.mjs'), server + `\n// ${version} ${games}`)
    this.sweep()
    this.owners.set(this.key(join(dir, 'games/art/dog.svg')), { uid: 0, gid: 20 }) // As in a folder of root's that belongs to staff.
  }

  // Stand-ins for the camera page's body model, which isn't in Git, and their checksums in this release.
  model() {
    const names = readFileSync(join(this.source, 'games/camera/model.sha256'), 'utf8').trim().split('\n').map(line => line.split(/\s+/)[2])
    const sums = names.map(name => {
      this.write(join(this.source, 'games/camera/files', name), `// made up ${name}`)
      return `${createHash('sha256').update(`// made up ${name}`).digest('hex')}  ${`// made up ${name}`.length}  ${name}\n`
    })
    chmodSync(join(this.source, 'games/camera/files'), 0o755)
    this.edit('games/camera/model.sha256', () => sums.join(''))
    return names
  }

  edit(name, change) { // Changes one file of the release.
    this.write(join(this.source, name), change(readFileSync(join(this.source, name), 'utf8')))
    this.sweep()
  }

  // What the certificate keeper leaves for the game server.
  certificate({ name = host, uid = ids.agent, gid = gamesGid, mode = 0o640 } = {}) {
    this.put(join(this.tls, 'identity.pem'), uid, gid, mode, 'certificate for ' + name)
  }

  // What an owner puts there by hand.
  giveKey({ text = 'k'.repeat(43) + '\n', uid = 0, gid = farGid, mode = 0o440 } = {}) {
    rmSync(this.farKey, { force: true })
    this.put(this.farKey, uid, gid, mode, text)
  }

  // ---- Commands

  answer(fields) {
    const [phase, user, name, , ...args] = fields
    if (phase === 'before' && name === 'node' && args[0].endsWith('/wall.mjs')) {
      if (user !== '_hafafar') this.problems.push(user + ' tried the firewall')
      const holds = this.firewall.on && this.firewall.rules && !this.firewall.leaks
      return { text: this.firewall.broken ? 'unknown unknown unknown unknown\n' : holds ? 'shut shut shut shut\n' : 'open open open open\n' }
    }
    if (phase === 'after' && name === 'tar' && args.includes('-xf')) this.keepOwners(args[args.indexOf('-C') + 1])
    if (phase === 'before' && name === 'node') {
      const certificate = args.some(arg => arg.includes('validateTLS'))
      if (user !== (certificate ? '_hafagames' : '_www')) this.problems.push(user + ' ran Node')
      if (!args.includes('--permission') || args.some(arg => /^--allow-(?!fs-read=)/.test(arg))) this.problems.push('Node could do more than read')
      if (certificate) {
        const [code, tls, uid, gid, wanted] = args.slice(-5)
        const problem = existsSync(join(code, 'lan-tls.mjs')) ? this.certificateProblem(user, tls, Number(uid), Number(gid), wanted) : 'no code'
        return { code: problem ? 1 : 0, stream: 'err', text: problem ? problem + '\n' : '' }
      }
    }
    // This plutil reads the file from its input, which only a real command can do.
    if (phase === 'before' && name === 'plutil' && args.at(-1) === '-' && process.platform !== 'darwin') return { real: this.path('fakes/plutil-input') }
    return super.answer(fields)
  }

  keepOwners(dir) { // Root's tar gives every file the owner it had.
    this.sweep()
    this.walk(dir, path => {
      const from = join(this.source, path.slice(dir.length + 1))
      if (path !== dir && lstatSync(path).isFile() && existsSync(from)) this.owners.set(this.key(path), this.owner(from))
    })
  }

  certificateProblem(user, tls, uid, gid, name) {
    const file = join(tls, 'identity.pem')
    if (!existsSync(file) || !this.access(user, file, 'r')) return 'invalid-tls-file'
    const owner = this.owner(file)
    if (owner.uid !== uid || owner.gid !== gid || (lstatSync(file).mode & 0o777) !== 0o640) return 'invalid-tls-file'
    return readFileSync(file, 'utf8') === 'certificate for ' + name ? '' : 'invalid-tls-pair'
  }

  halfDone(name, args, targets) {
    if (name !== 'tar') return super.halfDone(name, args, targets)
    cpSync(join(this.source, 'choice.mjs'), join(args[args.indexOf('-C') + 1], 'choice.mjs'))
    return true
  }

  // What pf says and does. Its own test (far-run.test.mjs) has the whole evening. With `keeps`, it lets go of nothing.
  // Everybody who switches pf on gets a number of their own, and it's off once every number is given back.
  pfctl(args) {
    const wall = this.firewall
    const said = 'block drop quick proto tcp all user = 373\nblock drop quick proto udp all user = 373\n'
    if (args.join(' ') === '-a com.apple -s Anchors') return { text: `${wall.rules ? '  com.apple/000.hafa-far\n' : ''}  com.apple/200.AirDrop\n  com.apple/250.ApplicationFirewall\n` }
    if (args.join(' ') === '-v -s Interfaces') return { text: `ap1\nen0${wall.skips ? ' (skip)' : ''}\nlo\nlo0\n` }
    const ours = args.includes('-a') && args[args.indexOf('-a') + 1] === 'com.apple/000.hafa-far'
    if (args.includes('-a') && !ours) this.problems.push('Another corner of the firewall: ' + args.join(' '))
    if (args.includes('-F')) { if (!wall.keeps) wall.rules = '' }
    else if (args.includes('-nvf')) return { text: 'table <hafa_far_cloudflare> const persist { 192.0.2.0/24 2001:db8::/32 }\n' + said }
    else if (args.includes('-f')) wall.rules = said
    else if (args.includes('-T')) return { text: wall.rules && '   192.0.2.0/24\n   2001:db8::/32\n' }
    else if (args.includes('Tables')) return { text: wall.rules && 'hafa_far_cloudflare\n' }
    else if (args.includes('-E')) {
      const number = String(this.numbers = (this.numbers ?? 4710) + 1)
      wall.on = true
      wall.held = [...wall.held, number]
      return { stream: 'err', text: `pf enabled\nToken : ${number}\n` }
    } else if (args.includes('-X')) {
      if (!wall.held.includes(args.at(-1))) this.problems.push('Gave back what it never got: ' + args.at(-1))
      if (wall.keeps) return { code: 1 }
      wall.held = wall.held.filter(number => number !== args.at(-1))
      wall.on = wall.held.length > 0
    } else if (args.includes('References')) {
      return { text: wall.held.length ? 'TOKENS:\nPID      Process Name                 TOKEN                    TIMESTAMP\n' +
        wall.held.map(number => `901      pfctl                        ${number}                     0 days 00:00:01\n`).join('') : 'No pf starter references held\n' }
    } else if (args.includes('info')) return { text: `Status: ${wall.on ? 'Enabled' : 'Disabled'} for 0 days\n` }
    else if (args.includes('-sr')) return { text: ours ? wall.rules : 'scrub-anchor "com.apple/*" all fragment reassemble\nanchor "com.apple/*" all\n' }
    else this.problems.push('pfctl ' + args.join(' '))
    return {}
  }
  sysctl() { return { text: '{ sec = 1000, usec = 0 } Thu Jan  1 00:16:40 1970\n' } }
  lockf() { return {} }
  pkill(args) {
    if (args.join(' ') !== `${args[0]} -u ${ids._hafafar}`) this.problems.push('pkill ' + args.join(' '))
    if (!this.stubborn) this.stray = false
    return {}
  }

  ifconfig([name, ...more]) {
    if (name === '-v') return { text: `${more[0]}: flags=8863<UP,BROADCAST> mtu 1500\n\tstatus: active\n\ttype: ${this.ethernet ? 'Ethernet' : 'Wi-Fi'}\n` }
    if (name !== 'awdl0' || more.length > 1 || (more.length && !['up', 'down'].includes(more[0]))) this.problems.push(`ifconfig ${name} ${more.join(' ')}`)
    if (this.radio === null) return { code: 1, stream: 'err', text: 'ifconfig: interface awdl0 does not exist\n' }
    if (!more.length) return { text: `awdl0: flags=8863<${this.radio === 'on' ? 'UP,' : ''}BROADCAST,RUNNING> mtu 1500\n` }
    if (!this.stuckRadio) this.radio = more[0] === 'up' ? 'on' : 'off'
    return {}
  }

  perl([script, ...args], user) {
    if (!/\/games\/deploy\/quiet-mac\.pl$/.test(script)) return super.perl([script, ...args], user)
    if (user !== 'root' || !existsSync(script) || args.join(' ') !== 'back' || this.jobs[quietJob].running) this.problems.push(`quiet-mac.pl ran as ${user} with ${args.join(' ')}`)
    return this.othersBack() ? {} : { code: 1, stream: 'err', text: 'quietOffFailed\n' }
  }
  othersBack() {
    if (!existsSync(this.quietNote)) return true
    if (this.stuckOthers) return false
    this.othersSlow = false
    rmSync(this.quietNote)
    return true
  }

  ipconfig() { return this.offline ? { code: 1 } : { text: address + '\n' } }

  // ---- launchd, processes and ports

  launchctl(args) {
    const label = args[0] === 'bootstrap' ? args.at(-1).split('/').at(-1).replace('.plist', '') : args[1].replace('system/', '')
    if (![gamesJob, farJob, radioJob, quietJob].includes(label)) this.problems.push(`The installer ran launchctl ${args.join(' ')}`)
    const reply = super.launchctl(args)
    if (label === gamesJob && args[0] === 'print' && this.jobs[label]?.running) reply.text = '\tactive count = 1\n\tpid = 904\n\tstate = running\n'
    if ([radioJob, quietJob].includes(label) && args[0] === 'print' && this.jobs[label]?.running) reply.text = '\tstate = running\n'
    return reply
  }

  bootstrap(label) {
    if (label === controlJob) this.jobs[label] = { loaded: true, running: true, mode: 'network' }
    else if (label === farJob) {
      const plist = readFileSync(this.farPlist, 'utf8')
      this.jobs[label] = { loaded: true, env: Object.fromEntries([...plist.matchAll(/<key>(\w+)<\/key><string>([^<]*)<\/string>/g)].map(match => match.slice(1))) }
    }
    else if (label === radioJob) { // quiet-radio.test.mjs has the program itself.
      const plist = readFileSync(this.radioPlist, 'utf8')
      this.jobs[label] = { loaded: true, running: plist.includes(`<string>${this.radioCode}/quiet-radio.sh</string>`) && existsSync(join(this.radioCode, 'quiet-radio.sh')) }
    }
    else if (label === quietJob) { // And quiet-mac.test.mjs that one.
      const plist = readFileSync(this.quietPlist, 'utf8')
      this.jobs[label] = { loaded: true, running: plist.includes(`<string>/usr/bin/perl</string>\n    <string>${this.quietCode}/quiet-mac.pl</string>`) && existsSync(join(this.quietCode, 'quiet-mac.pl')) }
    }
    else if (label !== gamesJob) super.bootstrap(label)
    else {
      if (this.leftover) this.problems.push('Started while the old server was still running')
      const job = this.jobs[label] = { loaded: true }
      const plist = readFileSync(this.plist, 'utf8')
      job.env = Object.fromEntries([...plist.matchAll(/<key>(\w+)<\/key><string>([^<]*)<\/string>/g)].map(match => match.slice(1)))
      const server = join(this.gamesCode, 'games/server.mjs')
      if (!existsSync(server)) return
      const [version, does] = readFileSync(server, 'utf8').split('// ').at(-1).split(' ')
      const { HAFA_GAMES_TLS: tls, HAFA_GAMES_TLS_UID: uid, HAFA_GAMES_TLS_GID: gid, HAFA_GAMES_NAME: name } = job.env
      if (does === 'crashes' || this.certificateProblem(job.env.UserName, tls, Number(uid), Number(gid), name)) return
      Object.assign(job, { version, running: true, ready: does === 'works' ? this.clock + 2 : Infinity })
    }
  }

  stopNow(label) { // With 'killedRadio', its program had no time to turn the radio on.
    if (label === radioJob && this.jobs[label].running && !this.killedRadio && existsSync(this.radioNote)) { this.radio = 'on'; rmSync(this.radioNote) }
    if (label === quietJob && this.jobs[label].running && !this.killedQuiet) this.othersBack()
    // With 'lingers', the process outlives its job.
    if (label === gamesJob && this.jobs[label].running && this.lingers) this.leftover = this.clock + this.lingers
    super.stopNow(label)
  }

  playing() { const job = this.jobs[gamesJob]; return job.running && this.clock >= job.ready ? job.version : null }

  processes() { // Its base class asks only about the other two jobs.
    const list = super.processes()
    if (this.clock >= this.leftover) this.leftover = undefined
    if (this.jobs[gamesJob]?.running || this.leftover) list.push([904, `${this.path('opt/homebrew/bin/node')} ${this.gamesCode}/games/server.mjs`])
    return list
  }

  pgrep([, uid, , pattern]) {
    if (Number(uid) === ids._hafafar && pattern === undefined) return { code: this.stray ? 0 : 1 }
    return Number(uid) === ids._hafagames ? super.pgrep([, pattern]) : { code: 2 }
  }

  lsof(args) {
    const after = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined
    const wanted = args.filter(arg => arg.startsWith('-iTCP')).map(arg => arg.match(/^-iTCP(?:@([\d.]+))?:(\d+)$/).slice(1))
    const listening = this.playing() ? [[904, ids._hafagames, address, 8756], [904, ids._hafagames, address, 8757]] : []
    if (this.party) listening.push([950, ids.agent, address, 8756])
    const found = listening.filter(([pid, uid, at, port]) => wanted.some(([where, number]) => Number(number) === port && (!where || where === at)) &&
      (!after('-p') || Number(after('-p')) === pid) && after('-u') !== '^' + uid)
    return { code: found.length ? 0 : 1, text: found.map(([pid]) => pid + '\n').join('') }
  }

  reboot() {
    for (const [label, plist] of [[gamesJob, this.plist], [farJob, this.farPlist], [radioJob, this.radioPlist], [quietJob, this.quietPlist]]) {
      this.stopNow(label)
      if (existsSync(plist)) this.bootstrap(label)
    }
    this.firewall = { on: false, rules: '', held: [] }
    for (const name of readdirSync(this.path('private/var/run'))) rmSync(this.path(join('private/var/run', name)))
    super.reboot()
  }

  // ---- Running the installer

  async run(step, { dry, stopAt = 0, how } = {}) {
    Object.assign(this, { changes: 0, calls: [], stopAt, how, killed: false })
    const others = () => [
      JSON.stringify(this.jobs[tvJob]), JSON.stringify(this.jobs[controlJob]),
      JSON.stringify(this.records['/Users/_hafacontrol']), JSON.stringify(this.records['/Groups/_hafashare']),
      ...[this.lib, this.photos, this.controlState, this.path(`Library/LaunchDaemons/${controlJob}.plist`),
        ...['status', 'control-tls', 'published'].map(name => join(this.shared, name))].map(path => {
        if (!existsSync(path)) return 'missing'
        const { uid, gid } = this.owner(path)
        return [this.key(path), uid, gid, lstatSync(path).mode].join(' ')
      })
    ]
    const before = others()
    const script = join(this.source, 'games/deploy/install-games.sh')
    const child = this.child = spawn('/bin/bash', [script, step, ...(dry ? ['--dry-run'] : [])], {
      detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { HAFA_TEST_ROOT: this.given, HOME: '/', PATH: '/nowhere', BASH_ENV: this.path('fakes/functions') }
    })
    let text = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { text += chunk })
    const code = await new Promise(resolve => child.on('close', (code, signal) => resolve(code ?? signal)))
    this.sweep()
    if (others().some((value, i) => value !== before[i])) this.problems.push(`'${step}' touched the TV service or the control service`)
    return { code, text, changes: this.changes }
  }

  picture() {
    const { loaded, running, version } = this.jobs[gamesJob]
    return super.picture() + JSON.stringify({ loaded, running, version, far: this.jobs[farJob].loaded, firewall: this.firewall, radioJob: this.jobs[radioJob].loaded, radio: this.radio, quietJob: this.jobs[quietJob].loaded, othersSlow: this.othersSlow })
  }

  save() {
    const base = super.save(), { loaded } = this.jobs[gamesJob], isFarOn = this.jobs[farJob].loaded, hasRadio = this.jobs[radioJob].loaded, hasQuiet = this.jobs[quietJob].loaded, { radio, othersSlow } = this, firewall = { ...this.firewall }
    return {
      remove: base.remove,
      restore: () => {
        this.jobs[gamesJob] = { loaded: false }
        this.jobs[farJob] = { loaded: false }
        this.jobs[radioJob] = { loaded: false }
        this.jobs[quietJob] = { loaded: false }
        Object.assign(this, { radio, othersSlow })
        this.firewall = { ...firewall }
        base.restore()
        if (loaded) this.bootstrap(gamesJob)
        if (isFarOn) this.bootstrap(farJob)
        if (hasRadio) this.bootstrap(radioJob)
        if (hasQuiet) this.bootstrap(quietJob)
        this.settle()
      }
    }
  }
}
