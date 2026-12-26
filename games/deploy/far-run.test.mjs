// far-run.sh for a whole evening, with a made-up firewall, account and relay. The real rule and the real sandbox are in far-wall.test.mjs.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('far-run.sh', import.meta.url))
const skip = process.getuid() === 0 ? 'as root it only does the real thing' : false

// Every one writes down what it was asked. `$S` is the folder with what is so now.
const FAKES = {
  pfctl: `case "$*" in
    '-s info') if [ -e "$S/on" ]; then echo 'Status: Enabled for 0 days'; else echo 'Status: Disabled'; fi ;;
    '-sr') [ -e "$S/no-anchor" ] || echo 'anchor "com.apple/*" all' ;;
    *' -sr') [ ! -s "$S/rules" ] || printf 'block drop quick proto tcp all user = 373\\nblock drop quick proto udp all user = 373\\n' ;;
    *' -f -') cat > "$S/rules" ;;
    *'-F rules') rm -f "$S/rules" ;;
    '-E') touch "$S/on"; echo 'Token : 4711' >&2 ;;
    '-X 4711') rm -f "$S/on" ;;
  esac`,
  sudo: `while [ "$1" != -- ]; do shift; done; shift; exec "$@"`,
  'sandbox-exec': `[ "$1" = -f ] && [ -f "$2" ] && [ "$3" = -D ] || exit 9; shift 4; IN_SANDBOX=1 exec "$@"`,
  node: `case $1 in
    */wall.mjs) if [ -e "$S/broken" ]; then echo 'unknown unknown'; elif [ -s "$S/rules" ] && [ -e "$S/on" ] && [ ! -e "$S/leaks" ]; then echo 'shut shut'; else echo 'open open'; fi ;;
    */service.mjs)
      echo "sandbox=\${IN_SANDBOX:-} rules=$([ -s "$S/rules" ] && echo in) socket=$HAFA_FAR_SOCKET messenger=$HAFA_FAR_MESSENGER key=$HAFA_FAR_KEY" >> "$S/started"
      [ ! -e "$S/dies" ] || exit 1
      trap 'exit 0' TERM; echo $$ > "$S/relay"; while :; do /bin/sleep 0.05; done ;;
  esac`,
  pgrep: `[ ! -e "$S/stubborn" ] || exit 0; [ -s "$S/relay" ] && kill -0 "$(cat "$S/relay")" 2>/dev/null`,
  pkill: `[ ! -s "$S/relay" ] || kill "$1" "$(cat "$S/relay")" 2>/dev/null`,
  sleep: `exec /bin/sleep 0.02`,
}

function table(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-far-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ['fakes', 'now', 'sockets', 'private/var/run']) mkdirSync(join(root, dir), { recursive: true })
  for (const [name, code] of Object.entries(FAKES)) {
    writeFileSync(join(root, 'fakes', name), `#!/bin/bash\nS=${root}/now\necho "${name} $*" >> "$S/calls"\n${code}\n`)
    chmodSync(join(root, 'fakes', name), 0o755)
  }
  const now = name => join(root, 'now', name)
  const token = join(root, 'private/var/run/hafa-far.token')
  const open = join(root, 'sockets/open')
  const self = {
    root, now, token, open,
    set: (...names) => { for (const name of names) writeFileSync(now(name), 'so\n') },
    is: name => existsSync(now(name)),
    calls: () => (existsSync(now('calls')) ? readFileSync(now('calls'), 'utf8').trim().split('\n') : []),
    started: () => (existsSync(now('started')) ? readFileSync(now('started'), 'utf8').trim().split('\n') : []),
    openEvening: () => writeFileSync(open, ''),
    closeEvening: () => rmSync(open),
    run(what = 'evening', env = {}) {
      const child = spawn('/bin/bash', [script, what], {
        env: {
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HAFA_TEST_ROOT: root, HAFA_FAR_ACCOUNT: '_hafafar', HAFA_FAR_UID: '373', HAFA_FAR_NODE: join(root, 'fakes/node'),
          HAFA_FAR_SOCKETS: join(root, 'sockets'), HAFA_FAR_MESSENGER: 'https://messenger.example.test', HAFA_FAR_KEY: '/made/up/key', ...env,
        },
      })
      const run = { child, text: '' }
      for (const from of [child.stdout, child.stderr]) from.on('data', chunk => { run.text += chunk })
      run.ended = new Promise(resolve => child.on('close', code => resolve(code)))
      t.after(() => child.kill('SIGKILL'))
      return run
    },
    async until(check, what) {
      for (let tries = 0; tries < 1_500; tries++) {
        if (check()) return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error(`never: ${what}`)
    },
    isClean: () => !self.is('on') && !self.is('rules') && !existsSync(token),
  }
  t.after(() => { if (self.is('relay')) try { process.kill(Number(readFileSync(now('relay'), 'utf8')), 'SIGKILL') } catch {} })
  return self
}

test('an evening: the rule, the check, the relay behind both walls, and nothing left when it is over', { skip }, async t => {
  const a = table(t)
  a.openEvening()
  const run = a.run()
  await a.until(() => a.is('relay'), 'the relay')
  assert.deepEqual(a.started(), [`sandbox=1 rules=in socket=${a.root}/sockets/far.sock messenger=https://messenger.example.test key=/made/up/key`])
  const calls = a.calls()
  const at = part => calls.findIndex(call => call.includes(part))
  const probes = calls.flatMap((call, n) => (call.startsWith('node') && call.endsWith('/wall.mjs') ? [n] : []))
  assert.ok(probes[0] < at(' -f -') && at(' -f -') < at('pfctl -E') && at('pfctl -E') < probes[1] && probes[1] < at('sandbox-exec'), calls.join('\n'))
  assert.equal(probes.length, 2)
  for (const call of calls.filter(call => /^sudo/.test(call))) assert.match(call, /^sudo -n -H -u _hafafar -- /)
  assert.ok(calls.filter(call => /^node|^sandbox/.test(call)).length === calls.filter(call => call.startsWith('sudo')).length + 1, 'nothing of it runs as root')
  a.closeEvening()
  assert.equal(await run.ended, 0, run.text)
  assert.ok(a.isClean())
  assert.match(run.text, /relayStarted\n.*relayStopping/)
  assert.ok(!a.calls().some(call => call === 'pkill -KILL -u 373'), 'it may say goodbye')
  assert.equal(await a.run().ended, 0, 'without an evening it does nothing')
  assert.equal(a.started().length, 1)
})

test('the relay is never started behind a rule that does not hold, or when nobody can tell', { skip }, async t => {
  for (const [what, reason] of [['leaks', /doesn't hold/], ['broken', /no telling/], ['no-anchor', /main rules/]]) {
    for (const how of ['evening', 'try']) {
      const a = table(t)
      a.set(what)
      if (how === 'evening') a.openEvening()
      const run = a.run(how)
      assert.equal(await run.ended, 1)
      assert.match(run.text, reason)
      assert.deepEqual(a.started(), [])
      assert.ok(a.isClean(), what)
    }
  }
})

test('a rule that is lost in the middle, and a relay that ends by itself, end the evening', { skip }, async t => {
  for (const [spoil, reason] of [[a => rmSync(a.now('rules')), /doesn't hold any more/], [a => rmSync(a.now('on')), /doesn't hold any more/], [a => a.set('leaks'), /doesn't hold any more/]]) {
    const a = table(t)
    a.openEvening()
    const run = a.run()
    await a.until(() => a.is('relay'), 'the relay')
    spoil(a)
    assert.equal(await run.ended, 1)
    assert.match(run.text, reason)
    assert.throws(() => process.kill(Number(readFileSync(a.now('relay'), 'utf8')), 0), 'the relay is gone')
    assert.ok(a.isClean())
  }
  const a = table(t)
  a.set('dies')
  a.openEvening()
  const run = a.run()
  assert.equal(await run.ended, 1)
  assert.match(run.text, /ended by itself/)
  assert.ok(a.isClean())
})

test('launchd ends it: the relay goes first, then the rule', { skip }, async t => {
  const a = table(t)
  a.openEvening()
  const run = a.run()
  await a.until(() => a.is('relay'), 'the relay')
  run.child.kill('SIGTERM')
  assert.equal(await run.ended, 143)
  assert.ok(a.isClean())
  const calls = a.calls()
  assert.ok(calls.lastIndexOf('pkill -TERM -u 373') < calls.lastIndexOf('pfctl -a com.apple/000.hafa-far -F rules'))
})

test('what a run that was killed left behind is cleaned up first, and while something is left the rule stays', { skip }, async t => {
  const a = table(t)
  a.set('rules', 'on')
  writeFileSync(a.token, '4711\n')
  const tried = a.run('try')
  assert.equal(await tried.ended, 0, tried.text)
  assert.match(tried.text, /The firewall rule holds/)
  assert.ok(a.isClean())

  a.openEvening()
  const early = a.run('try')
  assert.equal(await early.ended, 1)
  assert.match(early.text, /An evening is open/)
  const run = a.run()
  await a.until(() => a.is('relay'), 'the relay')
  a.set('stubborn')
  a.closeEvening()
  assert.equal(await run.ended, 1)
  assert.match(run.text, /still running, so the firewall rule stays in/)
  assert.deepEqual([a.is('rules'), a.is('on'), existsSync(a.token)], [true, true, true])
  a.openEvening()
  const next = a.run()
  assert.equal(await next.ended, 1)
  assert.ok(a.is('rules'))
  assert.equal(a.started().length, 1)
})

test('it takes no number that could be somebody else', { skip }, async t => {
  for (const uid of ['0', '501', '', '373 0']) {
    const a = table(t)
    a.openEvening()
    assert.equal(await a.run('evening', { HAFA_FAR_UID: uid }).ended, 1)
    assert.deepEqual(a.calls(), [])
  }
})
