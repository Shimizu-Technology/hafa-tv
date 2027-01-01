// A pretend Mac for the installer's tests: one temporary root folder, the macOS
// commands the installer calls, launchd, the directory service and both services.
//
// Every command is the same small bash script. It asks this process what to do
// over a loopback connection. File commands run for real, and this process keeps
// track of which account would own the result.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, chownSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../', import.meta.url))
export const ids = { root: 0, agent: 501, _hafacontrol: 360 }
export const sharedGid = 361
const tvJob = 'com.shimizu.hafa-tv-home'
const controlJob = 'com.shimizu.hafa-control'
const fileCommands = ['cp', 'mv', 'rm', 'mkdir', 'rmdir', 'touch', 'chmod', 'tar', 'tee', 'find', 'test', 'ls']
const fakeCommands = ['sudo', 'stat', 'chown', 'dscl', 'dseditgroup', 'launchctl', 'lsof', 'pgrep', 'sleep', 'curl', 'ifconfig', 'ipconfig', 'plutil', 'pfctl', 'pkill', 'sandbox-exec', 'sysctl', 'lockf']
const lookingCommands = ['find', 'test', 'ls', 'stat', 'dscl', 'pgrep', 'lsof', 'ifconfig', 'ipconfig', 'plutil', 'curl', 'node', 'pfctl', 'pkill', 'sysctl', 'lockf'] // Without targets, they change nothing.
const systemCommand = name => ['/usr/bin/', '/bin/', '/usr/sbin/', '/sbin/'].map(dir => dir + name).find(existsSync)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const photoId = bytes => sha(bytes).slice(0, 32)
export const guid = name => sha(name).slice(0, 32).toUpperCase().replace(/(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')

// The installer's shell loads these as functions, which saves starting thousands
// of processes. The files in fakes/ call the same code for `find -exec` and `env`.
const functions = port => `
# A signal can interrupt the connection before anything is sent, so try again.
fake_connect() {
  local tries=0
  until exec 3<>/dev/tcp/127.0.0.1/${port}; do
    tries=$((tries + 1))
    [ "$tries" -lt 5 ] || exit 99
  done 2>/dev/null
}
fake() { # NAME PATH ARGUMENTS...
  local code stream real text status=0 name=$1 path=$2
  shift 2
  fake_connect
  printf '%s\\0' $(($# + 4)) before "\${FAKE_USER:-root}" "$name" "$path" "$@" >&3
  read -r code stream real <&3 || :
  IFS= read -r -d '' text <&3 || :
  exec 3>&-
  if [ -n "$real" ]; then
    "$real" "$@" || status=$?
    fake_connect
    printf '%s\\0' $(($# + 4)) after "\${FAKE_USER:-root}" "$name" "$path" "$@" >&3
    read -r code <&3 || :
    exec 3>&-
    return "$status"
  fi
  if [ "$stream" = out ]; then printf '%s' "$text"; else printf '%s' "$text" >&2; fi
  return "$code"
}
sudo() {
  local FAKE_USER=root
  while [ "$1" != -- ]; do [ "$1" != -u ] || FAKE_USER=$2; shift; done
  shift
  export FAKE_USER
  case "$1" in
    ${fileCommands.join('|')}|*/hafa-tv-home) fake "\${1##*/}" "$@" ;;
    *) "$@" ;;
  esac
}
${[...fileCommands, ...fakeCommands].filter(name => !['sudo', 'test'].includes(name)).map(name => `${name}() { fake ${name} ${name} "$@"; }`).join('\n')}
`
const shim = '#!/bin/bash\ncase "${0##*/}" in sudo) sudo "$@" ;; *) fake "${0##*/}" "$0" "$@" ;; esac\nexit\n'

// The control server's command line, with the real options, report and exit status.
const cli = port => `
import { createConnection } from 'node:net'
const [command, ...args] = process.argv.slice(2)
const socket = createConnection(${port}, '127.0.0.1')
const fields = ['before', process.env.FAKE_USER ?? 'root', 'cli', process.env.HAFA_CONTROL_STATE ?? '', command, ...args]
socket.write([fields.length, ...fields, ''].join('\\0'))
let text = ''
for await (const chunk of socket) text += chunk
const response = JSON.parse(text.slice(text.indexOf('\\n') + 1, -1))
if (response.error) { console.error(response.error); process.exitCode = 1 } else {
  console.log(JSON.stringify(response.data, null, 2))
  if (command === 'import' && (response.data.shownBlocked || response.data.shown.failed.length)) process.exitCode = 1
}
`

export class FakeMac {
  static async create(t, options = {}) {
    const mac = new FakeMac()
    await mac.start(options)
    t.after(() => mac.close())
    return mac
  }

  async start({ realControl, gid } = {}) {
    // The default temporary folder is behind the /var link on macOS. Leave it that way.
    this.given = mkdtempSync(join(tmpdir(), 'hafa-install-'))
    chmodSync(this.given, 0o755)
    this.root = realpathSync(this.given)
    this.realControl = realControl
    this.gid = gid
    this.owners = new Map()
    this.acls = new Map()
    this.clock = 0
    this.calls = []
    this.problems = []
    this.records = {
      '/Users/agent': { UniqueID: '501', PrimaryGroupID: '20', NFSHomeDirectory: '/Users/agent', GeneratedUID: guid('agent') },
      '/Users/_www': { UniqueID: '70', PrimaryGroupID: '70', RealName: 'World Wide Web Server', GeneratedUID: guid('_www') },
      '/Groups/staff': { PrimaryGroupID: '20', RealName: 'Staff', GroupMembership: 'root' },
      '/Groups/_www': { PrimaryGroupID: '70', RealName: 'World Wide Web Server' }
    }
    this.jobs = {}
    this.library = new Map() // SHA-256 of a photo: its state
    this.stopSeconds = 3
    this.server = createServer(socket => {
      let bytes = Buffer.alloc(0)
      socket.on('error', () => {})
      socket.on('data', chunk => {
        bytes = Buffer.concat([bytes, chunk])
        const [count, ...fields] = bytes.toString().split('\0')
        if (fields.length <= Number(count)) return
        const reply = this.answer(fields.slice(0, Number(count)))
        if (reply) socket.end(`${reply.code ?? 0} ${reply.stream ?? 'out'} ${reply.real ?? ''}\n${reply.text ?? ''}\0`)
      })
    })
    await new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve))
    this.port = this.server.address().port

    const p = this.path = name => join(this.root, name)
    for (const dir of ['fakes', 'private/var/db/hafa-control-install', 'private/var/log', 'usr/local/lib', 'opt/homebrew/bin',
      'Library/LaunchDaemons', 'Library/Application Support',
      'Users/agent/.local/lib', 'Users/agent/.local/share']) mkdirSync(p(dir), { recursive: true, mode: 0o755 })
    symlinkSync('private/var', p('var'))
    this.write('fakes/functions', functions(this.port))
    for (const name of [...fileCommands, ...fakeCommands]) this.write('fakes/' + name, shim, 0o755)
    for (const name of ['opt/homebrew/bin/node', 'usr/bin/perl']) this.write(name, shim, 0o755)

    this.lib = p('Users/agent/.local/lib/hafa-tv-home')
    this.state = p('Users/agent/.local/share/hafa-tv-home')
    this.photos = join(this.state, 'photos')
    this.hiddenPhotos = join(this.state, 'removed-photos')
    this.archive = this.photos + '-archive'
    this.shared = p('Library/Application Support/HafaTVShared')
    this.code = p('usr/local/lib/hafa-control')
    this.install = p('private/var/db/hafa-control-install')
    for (const dir of [join(this.lib, 'assets'), this.photos, this.hiddenPhotos]) mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.write(join(this.lib, 'hafa-tv-home'), shim + '# old', 0o700)
    this.write(join(this.lib, 'assets/home.html'), 'old', 0o600)
    this.write(join(this.lib, 'config.json'), JSON.stringify({ hostname: 'tv.example.test', photosDir: this.photos }), 0o600)
    this.write(join(this.state, 'Pairing.json'), '{}', 0o600)
    for (const name of ['a', 'b', 'c']) this.write(join(this.photos, name + '.jpg'), 'photo ' + name, 0o600)
    for (const name of ['x', 'y']) this.write(join(this.hiddenPhotos, name + '.jpg'), 'photo ' + name, 0o600)
    this.write(join(this.install, 'expected-hidden'), 'x.jpg\ny.jpg\n', 0o600)
    this.configure()
    for (const label of [tvJob, controlJob]) this.jobs[label] = { loaded: false }
    this.write(`Library/LaunchDaemons/${tvJob}.plist`, 'the TV service', 0o644)
    this.release('one')
    this.sweep()
    this.bootstrap(tvJob)
    this.settle()
  }

  close() {
    this.server.close()
    this.child?.kill('SIGKILL')
    this.realServer?.kill('SIGKILL')
    rmSync(this.root, { recursive: true, force: true })
  }

  write(name, text, mode = 0o644) {
    const path = name.startsWith('/') ? name : this.path(name)
    mkdirSync(dirname(path), { recursive: true, mode: 0o755 })
    writeFileSync(path, text)
    chmodSync(path, mode)
  }

  configure(changes = {}) {
    const settings = {
      CONTROL_HOST: 'control.example.test', CONTROL_INTERFACE: 'en0', CONTROL_UID: ids._hafacontrol, SHARED_GID: this.gid ?? sharedGid,
      SHOWN_DIR: this.photos.slice(this.root.length), HIDDEN_DIR: this.hiddenPhotos.slice(this.root.length), ...changes
    }
    this.write(join(this.install, 'config'), '# settings\n' +
      Object.entries(settings).filter(([, value]) => value !== undefined).map(pair => pair.join('=')).join('\n') + '\n', 0o600)
  }

  // A root-owned copy of a release. The TV program does what `tv` says: works or crashes.
  // `games` lists the settings about games that its control server reads.
  release(version, { tv = 'works', control = 'works', games = [] } = {}) {
    const dir = this.source = this.path('usr/local/src/hafa-tv')
    rmSync(dir, { recursive: true, force: true })
    for (const [name, text] of Object.entries({
      'home.cjs': 'module.exports = {}', 'photos.mjs': "import './home.cjs'\nexport const photos = 1", 'home.html': version,
      'published-manifest.mjs': '', 'photos.test.mjs': 'never installed', 'published.fixture.mjs': 'never installed',
      'control/server.mjs': "import '../photos.mjs'\nimport './later-part.mjs'", 'control/later-part.mjs': '',
      'control/control.test.mjs': 'never installed', 'control/public/index.html': version, 'control/public/later.js': '',
      'games/look/icons/match.svg': `<svg ${version}/>`, 'games/modules/boat/icon.svg': `<svg ${version}/>`, 'games/modules/boat/rules.mjs': 'not part of the control page', 'games/look/colors.mjs': 'not part of the control page',
      ['MacPairing/deploy/' + tvJob + '.plist']: 'the TV service', 'control/version': control, 'control/cli.mjs': `// ${version} ${control}\n` + cli(this.port)
    })) this.write(join(dir, name), text)
    this.write(join(dir, 'bin/hafa-tv-home'), shim + `# ${version} ${tv}`, 0o755)
    this.write(join(dir, 'bin/hafa-photo-convert'), 'converter', 0o755)
    if (games.length) this.write(join(dir, 'control/cli.mjs'), `// ${version} ${control}\n${games.map(name => `void process.env.${name}\n`).join('')}` + cli(this.port))
    if (this.realControl) {
      for (const name of readdirSync(this.realControl)) {
        if (/\.(mjs|cjs|html)$/.test(name)) copyFileSync(join(this.realControl, name), join(dir, name))
      }
      for (const name of ['control', 'games/look/icons', 'games/modules']) cpSync(join(this.realControl, name), join(dir, name), { recursive: true })
      copyFileSync(process.env.HAFATV_PHOTO_CONVERT, join(dir, 'bin/hafa-photo-convert'))
    }
    for (const name of ['install-control.sh', 'open-door.pl', controlJob + '.plist.tmpl']) {
      this.write(join(dir, 'control/deploy', name), readFileSync(join(repo, 'control/deploy', name)), 0o755)
    }
    this.sweep()
  }

  // A release with a new control server and page. The TV service's part is the one that's installed.
  pageRelease(version, options) {
    const { program } = this.jobs[tvJob]
    this.release(version, options)
    this.write(join(this.source, 'bin/hafa-tv-home'), shim + '# ' + program, 0o755)
    copyFileSync(join(this.lib, 'assets/home.html'), join(this.source, 'home.html'))
    this.sweep()
  }

  // ---- Owners

  walk(dir = this.root, visit) {
    visit(dir)
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) this.walk(path, visit)
      else visit(path)
    }
  }

  key(path) {
    const stat = lstatSync(path, { bigint: true })
    return `${stat.ino}:${stat.birthtimeNs}`
  }

  // Whoever made a new file owns it. New files take their folder's group, as on macOS.
  // This looks at every file, so it happens after a command that changes something, not after each one.
  sweep(uid) {
    const before = this.owners
    this.owners = new Map() // Linux reuses the numbers of deleted files.
    const agents = this.path('Users/agent')
    const controls = [this.path('Library/Application Support/HafaControl'), this.path('Library/Application Support/HafaControl-staging'),
      join(this.shared ?? '/none', 'published'), join(this.shared ?? '/none', 'games-photos')]
    const visit = (path, isFolder, folderGid) => {
      const key = this.key(path)
      let owner = before.get(key)
      if (!owner) {
        const inside = folder => path === folder || path.startsWith(folder + '/')
        const place = inside(agents) ? 501 : controls.some(inside) ? 360 : 0
        owner = { uid: uid ?? place, gid: inside(agents) ? 20 : folderGid }
      }
      this.owners.set(key, owner)
      if (isFolder) for (const entry of readdirSync(path, { withFileTypes: true })) visit(path + '/' + entry.name, entry.isDirectory(), owner.gid)
    }
    visit(this.root, true, 0)
  }

  owner(path) {
    const key = this.key(path)
    if (!this.owners.has(key)) this.sweep() // Made since the last look, by something other than a command.
    return this.owners.get(key)
  }

  groups(user) {
    const { PrimaryGroupID: primary, GeneratedUID: id } = this.records['/Users/' + user] ?? {}
    return Object.entries(this.records).filter(([path, record]) => path.startsWith('/Groups/') &&
      (record.PrimaryGroupID === primary || record.GroupMembership?.split(' ').includes(user) || record.GroupMembers?.split(' ').includes(id)))
      .map(([, record]) => Number(record.PrimaryGroupID))
  }

  allows(user, path, bit) {
    if (user === 'root') return true
    let stat
    try { stat = lstatSync(path) } catch { return false }
    const { uid, gid } = this.owner(path)
    const shift = uid === ids[user] ? 6 : this.groups(user).includes(gid) ? 3 : 0
    return !!((stat.mode >> shift) & { r: 4, w: 2, x: 1 }[bit])
  }

  access(user, path, bit) {
    for (let dir = dirname(path); dir.length >= this.root.length; dir = dirname(dir)) {
      if (existsSync(dir) && !this.allows(user, dir, 'x')) return false
    }
    return this.allows(user, path, bit)
  }

  // Could this account create, rename or delete this name? Root may, but must never do it
  // in a folder that another account can change.
  mayChange(user, path) {
    const parent = dirname(path)
    if (user !== 'root') return this.access(user, parent, 'w')
    for (let dir = parent; dir.length >= this.root.length; dir = dirname(dir)) {
      if (existsSync(dir) && (this.owner(dir).uid !== 0 || lstatSync(dir).isSymbolicLink())) return false
    }
    return true
  }

  // ---- Commands

  targets(name, args) {
    const paths = args.filter((arg, i) => !arg.startsWith('-') && !(name === 'mkdir' && args[i - 1] === '-m'))
    switch (name) {
      case 'cp': return [existsSync(paths.at(-1)) && lstatSync(paths.at(-1)).isDirectory() ? join(paths.at(-1), 'new') : paths.at(-1)]
      case 'chmod': return paths.slice(1)
      case 'chown': return paths.slice(1)
      case 'tar': return args.includes('-xf') ? [join(args[args.indexOf('-C') + 1], 'new')] : []
      case 'find': return args.includes('-delete') ? [join(args.find(arg => arg !== '-x'), 'any')] : []
      case 'rm': return paths.filter(path => existsSync(path) || this.isLink(path))
      case 'mv': case 'mkdir': case 'rmdir': case 'touch': case 'tee': return paths
      case 'launchctl': return args[0] === 'print' ? [] : ['launchd']
      case 'dscl': return args[1] === '-create' ? ['record'] : []
      case 'dseditgroup': return ['record']
      case 'cli': return args[0] === 'import' ? ['library'] : []
      default: return []
    }
  }

  isLink(path) { try { return lstatSync(path).isSymbolicLink() } catch { return false } }

  kill(signal) {
    this.killed = true
    try { process.kill(signal === 'SIGKILL' ? -this.child.pid : this.child.pid, signal) } catch { /* It just ended. */ }
  }

  answer([phase, user, name, self, ...args]) {
    if (phase === 'after') {
      if (!this.targets(name, args).length) return {}
      this.sweep(ids[user])
      return this.finished()
    }
    const targets = this.targets(name, args)
    const looks = !targets.length && lookingCommands.includes(name)
    if (!looks) this.sweep()
    if (user !== 'root' && !this.records['/Users/' + user]) return { code: 1, stream: 'err', text: 'sudo: unknown user\n' }
    this.calls.push({ user, name, args })
    if (targets.length) {
      this.changes++
      const files = targets.filter(path => path.startsWith('/'))
      const wrong = files.filter(path => !this.mayChange(user, path))
      if (wrong.length) {
        const problem = `${user} can't safely ${name} ${wrong[0]}`
        if (user === 'root') this.problems.push(problem)
        return { code: 1, stream: 'err', text: problem + '\n' }
      }
      if (this.changes === this.stopAt && this.how === 'fail') return { code: 1, stream: 'err', text: `${name}: No space left on device\n` }
      if (this.changes === this.stopAt && this.how === 'SIGTERM') this.kill('SIGTERM')
      if (this.changes === this.stopAt && this.how === 'SIGKILL' && this.halfDone(name, args, targets)) return this.kill('SIGKILL')
    }
    if (name === 'node') return { real: process.execPath }
    if (name === 'chmod' && args[0] === '-N') { if (existsSync(args[1])) this.acls.delete(this.key(args[1])); return {} }
    if (name === 'ls' && args[0] === '-lde') return this.lsAcl(args.slice(1))
    if (name === 'plutil' && systemCommand('plutil')) return { real: systemCommand('plutil') }
    if (name === 'test') return { code: this.test(user, args) ? 0 : 1 }
    if (name === 'find' && args[0] === '-x' && process.platform !== 'darwin') { // Only the Mac's has -x.
      const { status, stderr } = spawnSync(systemCommand('find'), [args[1], '-xdev', ...args.slice(2)], { encoding: 'utf8' })
      return { code: status, stream: 'err', text: stderr }
    }
    if (fileCommands.includes(name)) return { real: systemCommand(name) }
    const reply = this[name === 'hafa-tv-home' ? 'tvProgram' : name](args, user, self)
    if (!looks) this.sweep()
    return targets.length ? this.finished(reply) : reply
  }

  finished(reply = {}) {
    if (this.changes === this.stopAt && this.how === 'SIGKILL') return this.kill('SIGKILL')
    return reply
  }

  // Stops a copy or a delete in the middle. Other commands are stopped once they're done.
  halfDone(name, args, targets) {
    const victims = []
    if (name === 'rm') victims.push(targets[0])
    else if (name === 'cp' && args[0].startsWith('-R')) {
      cpSync(args.at(-2), args.at(-1), { recursive: true })
      this.sweep()
      victims.push(args.at(-1))
    } else return false
    const files = []
    if (lstatSync(victims[0]).isDirectory()) this.walk(victims[0], path => lstatSync(path).isDirectory() || files.push(path))
    for (const file of files.filter((_, i) => i % 2)) unlinkSync(file)
    return true
  }

  test(user, [flag, path]) {
    if (flag === '-L') return this.isLink(path)
    if (flag === '-e') return existsSync(path)
    if (flag === '-d') return existsSync(path) && readdirSafe(path)
    return existsSync(path) && this.access(user, path, flag[1])
  }

  lsAcl(paths) {
    let text = '', code = 0
    for (const path of paths) {
      let stat
      try { stat = lstatSync(path) } catch { code = 1; continue }
      const rules = this.acls.get(this.key(path)) ?? []
      const link = stat.isSymbolicLink()
      const bits = [...'rwxrwxrwx'].map((letter, i) => (stat.mode >> (8 - i)) & 1 ? letter : '-').join('')
      text += `${link ? 'l' : stat.isDirectory() ? 'd' : '-'}${bits}${rules.length ? '+' : ''} 1 root wheel 0 Jan 1 00:00 ${path}\n`
      for (const rule of rules) text += ` ${rule}\n`
    }
    return { code, text }
  }

  stat([, format, ...paths]) {
    let text = '', code = 0
    for (const path of paths) {
      let stat
      try { stat = lstatSync(path) } catch { code = 1; continue }
      const { uid, gid } = this.owner(path)
      const link = stat.isSymbolicLink()
      const bits = [...'rwxrwxrwx'].map((letter, i) => (stat.mode >> (8 - i)) & 1 ? letter : '-').join('')
      text += format.replace('%u', uid).replace('%g', gid).replace('%Lp', (stat.mode & 0o777).toString(8))
        .replace('%Sp', (link ? 'l' : stat.isDirectory() ? 'd' : '-') + bits)
        .replace('%HT', link ? 'Symbolic Link' : stat.isDirectory() ? 'Directory' : 'Regular File').replace('%m', Math.floor(stat.mtimeMs / 1000)).replace('%N', () => path) + '\n'
    }
    return { code, text }
  }

  chown(args) {
    const [who, ...paths] = args.filter(arg => arg !== '-R')
    const [uid, gid] = who.split(':').map(Number)
    const own = path => {
      this.owners.set(this.key(path), { uid, gid })
      if (this.gid === gid) chownSync(path, -1, gid)
    }
    for (const path of paths) args.includes('-R') ? this.walk(path, own) : own(path)
    return {}
  }

  dscl([, verb, path, name, value]) {
    if (verb === '-list') {
      return { text: Object.entries(this.records).filter(([key]) => key.startsWith(path + '/'))
        .map(([key, record]) => `${basename(key).padEnd(24)} ${record[name]}\n`).join('') }
    }
    const record = this.records[path]
    if (verb === '-create') {
      if (name === undefined) this.records[path] ??= path.startsWith('/Users/') ? { GeneratedUID: guid(basename(path)) } : {}
      else if (!record) return { code: 56, stream: 'err', text: 'eDSRecordNotFound\n' }
      else record[name] = value
      return {}
    }
    if (!record) return { code: 56, stream: 'err', text: '<dscl_cmd> DS Error: -14136 (eDSRecordNotFound)\n' }
    const show = key => (key === 'IsHidden' ? 'dsAttrTypeNative:' : '') + key + ':' +
      (record[key].includes(' ') && key === 'RealName' ? '\n ' : ' ') + record[key] + '\n'
    if (name && !(name in record)) return { text: `No such key: ${name}\n` }
    return { text: (name ? [name] : Object.keys(record).sort()).map(show).join('') }
  }

  dseditgroup(args) {
    const member = args[args.indexOf(args.includes('checkmember') ? '-m' : '-a') + 1]
    const group = this.records['/Groups/' + args.at(-1)]
    // The real command also says yes when it's only the account's primary group.
    if (args.includes('checkmember')) {
      return { code: this.groups(member).includes(Number(group?.PrimaryGroupID)) ? 0 : 1 }
    }
    if (!group || !this.records['/Users/' + member]) return { code: 1 }
    const add = (list, value) => [...new Set([...list?.split(' ') ?? [], value])].join(' ')
    group.GroupMembership = add(group.GroupMembership, member)
    group.GroupMembers = add(group.GroupMembers, this.records['/Users/' + member].GeneratedUID)
    return {}
  }

  ipconfig() { return { text: '192.0.2.10\n' } }
  curl(args) {
    const { mode, door } = this.jobs[controlJob]
    const open = args[args.indexOf('--resolve') + 1].split(':')[1] === '443' ? door && !this.portTaken : mode === 'network'
    return { code: this.controlRuns() && open ? 0 : 7 }
  }
  // Only the try before anything stops. What the job starts is in startControl, and open-door.test.mjs runs the real one.
  perl([script, ...args], user) {
    const right = user === 'root' && existsSync(script) && args.join(' ') === '_hafacontrol'
    if (!right) this.problems.push(`perl ran as ${user} with ${args.join(' ')}`)
    return right && !this.staysRoot ? {} : { code: 1, stream: 'err', text: 'openDoorFailed: this can still be root.\n' }
  }
  plutil([, path]) { return { code: /@[A-Z_]+@/.test(readFileSync(path)) ? 1 : 0 } }

  sleep() {
    this.clock++
    for (const [label, job] of Object.entries(this.jobs)) {
      if (job.stopping !== undefined && --job.stopping === 0) this.stopNow(label)
    }
    this.fillGamePhotos()
    this.tick()
    return {}
  }

  // ---- launchd

  processes() {
    const list = [[900, `/bin/bash ${this.state}/bin/dns-cert-keeper.sh`]] // The certificate keeper's path contains the service's name.
    const tv = this.jobs[tvJob], control = this.jobs[controlJob]
    if (tv.running) list.push([901, `${this.lib}/hafa-tv-home run`, 8754], [902, `/opt/homebrew/bin/node ${this.lib}/assets/favorites-operator.mjs`, 8753])
    if (control.running) list.push([903, `${this.path('opt/homebrew/bin/node')} ${this.code}/control/cli.mjs serve`, control.mode === 'network' ? 8755 : 0])
    return list
  }

  pgrep([, pattern]) {
    const found = this.processes().filter(([, command]) => new RegExp(pattern).test(command))
    return { code: found.length ? 0 : 1, text: found.map(([pid]) => pid + '\n').join('') }
  }

  lsof(args) {
    const ports = args.filter(arg => arg.startsWith('-iTCP:')).map(arg => Number(arg.slice(6)))
    const found = this.processes().filter(([, , port]) => ports.includes(port))
    return { code: found.length === ports.length ? 0 : 1, text: found.map(([pid]) => pid + '\n').join('') }
  }

  launchctl([verb, target, plist]) {
    const label = verb === 'bootstrap' ? basename(plist, '.plist') : target.replace('system/', '')
    const job = this.jobs[label]
    if (verb === 'print') return { code: job?.loaded ? 0 : 113 }
    if (verb === 'bootstrap') {
      if (job.loaded || !existsSync(plist)) return { code: 5, stream: 'err', text: 'Bootstrap failed: 5: Input/output error\n' }
      this.bootstrap(label)
      return {}
    }
    if (verb === 'kickstart') {
      this.stopNow(label)
      this.bootstrap(label)
      return {}
    }
    if (!job.loaded) return { code: 3, stream: 'err', text: 'Boot-out failed: 3: No such process\n' }
    job.stopping ??= this.stopSeconds
    this.whileStopping?.()
    return { code: 36, stream: 'err', text: 'Boot-out failed: 36: Operation now in progress\n' }
  }

  bootstrap(label) {
    this.jobs[label] = { loaded: true }
    if (label === tvJob) this.startTV()
    else this.startControl()
  }

  stopNow(label) {
    if (label === controlJob) this.realServer?.kill()
    this.jobs[label] = { loaded: false } // The TV service was killed, so its last status stays behind.
  }

  startTV() {
    const job = this.jobs[tvJob]
    try {
      job.program = readFileSync(join(this.lib, 'hafa-tv-home'), 'utf8').split('# ').at(-1)
      job.config = JSON.parse(readFileSync(join(this.lib, 'config.json')))
      this.checkTV(this.lib)
      job.running = !job.program.includes('crashes')
      job.ready = this.clock + 3
      if (!job.config.publishedDir) job.showing = readdirSync(job.config.photosDir).map(name => readFileSync(join(job.config.photosDir, name), 'utf8'))
    } catch (error) { job.error = error }
    this.tick()
  }

  checkTV(lib) {
    const config = JSON.parse(readFileSync(join(lib, 'config.json')))
    const { uid } = this.owner(join(lib, 'config.json'))
    if (uid !== 501 || !existsSync(join(lib, 'assets/home.html'))) throw Error('bad version')
    if (config.publishedDir) {
      if (config.publishedOwner !== '_hafacontrol' || config.sharedGroup !== '_hafashare' || !config.statusDir) throw Error('bad config')
    } else if (this.isLink(config.photosDir) || (lstatSync(config.photosDir).mode & 0o777) !== 0o700) throw Error('bad photo folder')
  }

  // What the TV has on it now. Nothing hidden may ever be here.
  showing() {
    const job = this.jobs[tvJob]
    if (!job.running) return []
    if (job.showing) return job.showing
    const { publishedDir } = job.config
    const manifest = join(publishedDir, 'manifest.json')
    if (!existsSync(manifest) || !this.access('agent', manifest, 'r')) return []
    return JSON.parse(readFileSync(manifest)).photos.map(id => readFileSync(join(publishedDir, 'photos', id + '.jpg'), 'utf8'))
  }

  tick() {
    const job = this.jobs[tvJob]
    if (job.running) {
      const listening = this.clock >= job.ready
      this.write(join(this.state, 'Status.json'), JSON.stringify({ app: listening ? this.app ?? 'launcher' : 'unreachable', listening, at: this.clock }), 0o600)
      for (const photo of this.showing()) if (this.isHidden(photo)) this.problems.push(`The TV showed a hidden photo: ${photo}`)
    }
  }

  isHidden(photo) {
    return this.library.get(sha(photo)) === 'hidden' || ['photo x', 'photo y'].includes(photo)
  }

  settle(seconds = 5) { while (seconds--) this.sleep() }
  listening() { return !!this.jobs[tvJob].running && this.clock >= this.jobs[tvJob].ready }

  // Everything stops, then launchd starts whatever is installed.
  reboot() {
    for (const label of [tvJob, controlJob]) {
      const installed = existsSync(this.path(`Library/LaunchDaemons/${label}.plist`))
      this.stopNow(label)
      if (installed) this.bootstrap(label)
    }
    this.settle()
  }

  tvProgram([command], user, self) {
    if (user !== 'agent') { this.problems.push('The TV program ran as ' + user); return { code: 1 } }
    if (command === 'validate') {
      try { this.checkTV(dirname(self)); return {} } catch (error) { return { code: 1, stream: 'err', text: `Fatal: ${error.message}\n` } }
    }
    let status = { app: 'unreachable', listening: false }
    try {
      const saved = JSON.parse(readFileSync(join(this.state, 'Status.json')))
      if (this.clock - saved.at < 35) status = saved
    } catch { /* No status yet. */ }
    return { text: `paired=yes reachable=yes power=on app=${status.app} takeover=watching host=${status.listening ? 'listening' : 'down'}\n` }
  }

  // ---- The control server

  controlRuns() { return this.jobs[controlJob].running }

  startControl() {
    const job = this.jobs[controlJob]
    const plist = readFileSync(this.path(`Library/LaunchDaemons/${controlJob}.plist`), 'utf8')
    job.mode = plist.includes('<string>--private</string>') ? 'private' : 'network'
    job.env = Object.fromEntries([...plist.matchAll(/<key>(\w+)<\/key><string>([^<]*)<\/string>/g)].map(match => match.slice(1)))
    const list = [...plist.match(/<array>(.*?)<\/array>/s)[1].matchAll(/<string>(.*?)<\/string>/g)].map(match => match[1])
    job.door = list[0] === this.path('usr/bin/perl')
    // The server may only start as its own account: by launchd itself, or by the program that opens the port.
    const start = job.door ? list.splice(0, 4).slice(1).join(' ') : job.env.UserName
    if (start !== (job.door ? `${this.code}/open-door.pl _hafacontrol en0` : '_hafacontrol') || (job.door && 'UserName' in job.env)) this.problems.push('The control server would start as ' + start)
    if (list.slice(0, 3).join(' ') !== `${this.path('opt/homebrew/bin/node')} ${this.code}/control/cli.mjs serve`) this.problems.push('The control job starts ' + list.join(' '))
    if (this.realControl) {
      this.realServer = spawn(process.execPath, list.slice(1), { env: { ...job.env, HOME: '/var/empty' }, stdio: ['ignore', 'ignore', 'pipe'] })
      this.realServer.stderr.on('data', text => { this.log = (this.log ?? '') + text })
      job.running = true
      return
    }
    if (!existsSync(join(this.code, 'control/cli.mjs')) || readFileSync(join(this.code, 'control/cli.mjs'), 'utf8').startsWith('// two crashes')) return
    // Like the real server, it doesn't start with only some of the games settings.
    const games = Object.keys(job.env).filter(name => name.startsWith('HAFA_CONTROL_GAMES')).length
    if (games !== 0 && games !== 4) return
    if (job.env.HAFA_CONTROL_MESSENGER !== undefined && !games) return
    job.groups = this.groups('_hafacontrol') // A process keeps the groups it started with.
    job.version = readFileSync(join(this.code, 'control/cli.mjs'), 'utf8').split(' ')[1]
    job.running = true
    this.write(join(job.env.HAFA_CONTROL_STATE, 'control.sqlite'), 'database', 0o600)
    this.publish()
    this.fillGamePhotos()
  }

  // What the games installer's 'account' and 'folders' leave for the control service.
  gamesInstalled() {
    this.records['/Users/_hafagames'] = { UniqueID: '370', PrimaryGroupID: '371', GeneratedUID: guid('_hafagames') }
    this.records['/Groups/_hafagamectl'] = { PrimaryGroupID: '372', GroupMembership: '_hafacontrol _hafagames' }
    const dir = this.gamePhotos = join(this.shared, 'games-photos')
    mkdirSync(dir)
    chmodSync(dir, 0o750)
    this.owners.set(this.key(dir), { uid: ids._hafacontrol, gid: 372 })
  }

  // The real server does this when it starts and every few seconds, so also when somebody emptied the folder.
  fillGamePhotos() {
    const { running, env } = this.jobs[controlJob]
    if (!running || !env?.HAFA_CONTROL_GAME_PHOTOS) return
    for (const name of ['list.json', '0123456789abcdef0123456789abcdef-4.jpg']) this.write(join(env.HAFA_CONTROL_GAME_PHOTOS, name), 'for the games', 0o640)
    this.sweep()
  }

  publish() {
    const dir = join(this.shared, 'published')
    if (!existsSync(join(dir, 'photos'))) mkdirSync(join(dir, 'photos'))
    chmodSync(join(dir, 'photos'), 0o750)
    const shown = [...this.library].filter(([, state]) => state === 'shown').map(([hash]) => hash).slice(0, 5000)
    for (const hash of shown) {
      const file = join(dir, 'photos', hash.slice(0, 32) + '.jpg')
      if (!existsSync(file)) this.write(file, this.bytes.get(hash), 0o640)
    }
    this.write(join(dir, 'manifest.json'), JSON.stringify({ v: 1, revision: 1, photos: shown.map(hash => hash.slice(0, 32)) }), 0o640)
    for (const name of readdirSync(join(dir, 'photos'))) {
      if (!shown.some(hash => name.startsWith(hash.slice(0, 32)))) unlinkSync(join(dir, 'photos', name))
    }
    this.sweep()
  }

  hide(photo) { // From the control page
    this.library.set(sha(photo), 'hidden')
    this.publish()
    this.tick()
  }

  cli([command, ...args], user, state) {
    const reply = value => ({ text: JSON.stringify(value) })
    if (user !== '_hafacontrol' || state !== this.path('Library/Application Support/HafaControl')) return reply({ error: 'invalid-state-directory' })
    if (!this.controlRuns()) return reply({ error: 'controlUnavailable' })
    if (command === 'devices') return reply({ data: [] })
    return reply(this.importPhotos(new Map(args.map((arg, i) => [arg, args[i + 1]]).filter((_, i) => i % 2 === 0))))
  }

  importPhotos(options) {
    if (!['--shown', '--hidden', '--expect-hidden'].every(name => options.has(name))) return { error: 'invalid-import-arguments' }
    const names = option => options.has(option) ? readFileSync(options.get(option), 'utf8').split(/\r?\n/).filter(Boolean) : []
    const expected = names('--expect-hidden'), accepted = names('--accept-missing-hidden')
    if (accepted.some(name => !expected.includes(name))) return { error: 'invalid-accepted-missing-list' }
    const summary = () => ({ added: 0, duplicate: 0, skipped: 0, failed: [] })
    const result = { hidden: summary(), shown: summary(), missingHidden: [], acceptedMissingHidden: [], keptHidden: [] }
    this.bytes ??= new Map()
    const side = state => {
      const entries = readdirSync(options.get('--' + state), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)
      if (state === 'hidden') {
        for (const name of expected.filter(name => !entries.some(entry => entry.name === name))) {
          (accepted.includes(name) ? result.acceptedMissingHidden : result.missingHidden).push(name)
        }
      }
      for (const entry of entries) {
        const file = join(options.get('--' + state), entry.name)
        if (entry.name.startsWith('.')) { result[state].skipped++; continue }
        if (state === 'shown' && accepted.includes(entry.name)) { result.shown.failed.push({ name: entry.name, reason: 'accepted-missing-hidden-name' }); continue }
        if (!entry.isFile()) { result[state].failed.push({ name: entry.name, reason: entry.isDirectory() ? 'subfolder' : 'symlink' }); continue }
        if (!this.access('_hafacontrol', file, 'r')) { result[state].failed.push({ name: entry.name, reason: 'EACCES' }); continue }
        const bytes = readFileSync(file, 'utf8'), hash = sha(bytes), known = this.library.get(hash)
        if (bytes.includes('damaged')) { result[state].failed.push({ name: entry.name, reason: 'damaged' }); continue }
        if (known) {
          result[state].duplicate++
          if (state === 'hidden' && known === 'shown') result.hidden.failed.push({ name: entry.name, reason: 'already-shown' })
          if (state === 'shown' && known === 'hidden') result.keptHidden.push(entry.name)
          continue
        }
        this.bytes.set(hash, bytes)
        this.library.set(hash, state)
        result[state].added++
      }
    }
    side('hidden')
    result.shownBlocked = !!(result.hidden.failed.length || result.missingHidden.length)
    if (!result.shownBlocked) side('shown')
    this.publish()
    return { data: result }
  }

  // ---- Running the installer

  async run(step, { dry, stopAt = 0, how } = {}) {
    Object.assign(this, { changes: 0, calls: [], stopAt, how, killed: false })
    const script = join(this.source, 'control/deploy/install-control.sh')
    const child = this.child = spawn('/bin/bash', [script, step, ...(dry ? ['--dry-run'] : [])], {
      detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { HAFA_TEST_ROOT: this.given, HOME: '/', PATH: '/nowhere', BASH_ENV: this.path('fakes/functions') }
    })
    let text = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { text += chunk })
    const code = await new Promise(resolve => child.on('close', (code, signal) => resolve(code ?? signal)))
    this.sweep()
    return { code, text, changes: this.changes }
  }

  // What the certificate keeper leaves for the control server.
  certificate() {
    const file = join(this.shared, 'control-tls/identity.pem')
    this.write(file, 'certificate and key', 0o640)
    this.owners.set(this.key(file), { uid: 501, gid: sharedGid })
  }

  // Types the start command the installer printed.
  follow(text) {
    const command = [...text.matchAll(/^ {2}sudo launchctl (.+)$/gm)].at(-1)?.[1]
    if (!command) return false
    const [verb, ...rest] = command.split(' ')
    const { code = 0 } = this.launchctl(verb === 'kickstart' ? [verb, rest[1]] : [verb, ...rest])
    this.settle()
    return code === 0
  }

  async setup(...steps) {
    for (const step of steps) {
      if (step === 'network') this.certificate()
      const { code, text } = await this.run(step)
      if (code !== 0) throw Error(`${step} failed:\n${text}`)
    }
  }

  // Every path with its owner, mode and contents.
  picture() {
    this.sweep()
    const lines = []
    this.walk(this.root, path => {
      if (path === this.path('fakes') || path.startsWith(this.path('fakes/'))) return
      const stat = lstatSync(path), { uid, gid } = this.owner(path)
      const body = stat.isSymbolicLink() ? readlinkSync(path) : stat.isFile() && basename(path) !== 'Status.json' ? sha(readFileSync(path)) : ''
      lines.push([path.slice(this.root.length), uid, gid, (stat.mode & 0o777).toString(8), body].join(' '))
    })
    return lines.sort().join('\n') + JSON.stringify([this.records, [...this.library]])
  }

  save() {
    const copy = mkdtempSync(join(tmpdir(), 'hafa-saved-'))
    rmSync(copy, { recursive: true })
    cpSync(this.root, copy, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true })
    const owners = []
    this.walk(this.root, path => owners.push([path, lstatSync(path).mode & 0o777, this.owner(path), this.acls.get(this.key(path))]))
    const rest = structuredClone({ records: this.records, library: this.library, bytes: this.bytes, clock: this.clock })
    const jobs = [tvJob, controlJob].filter(label => this.jobs[label].loaded)
    return {
      restore: () => {
        for (const name of readdirSync(this.root)) rmSync(join(this.root, name), { recursive: true, force: true })
        cpSync(copy, this.root, { recursive: true, verbatimSymlinks: true })
        this.owners.clear()
        this.acls.clear()
        for (const [path, mode, owner, acl] of owners) {
          if (!this.isLink(path)) chmodSync(path, mode)
          this.owners.set(this.key(path), owner)
          if (acl) this.acls.set(this.key(path), [...acl])
        }
        Object.assign(this, structuredClone(rest), { problems: [] })
        for (const label of [tvJob, controlJob]) this.jobs[label] = { loaded: false }
        for (const label of jobs) this.bootstrap(label)
        this.settle()
      },
      remove: () => rmSync(copy, { recursive: true, force: true })
    }
  }
}

function readdirSafe(path) { try { readdirSync(path); return true } catch { return false } }
