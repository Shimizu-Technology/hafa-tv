// far-run.sh for a whole evening, with a made-up firewall, account and relay. The real rule and the real sandbox are in far-wall.test.mjs.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { EVENING_MS } from '../far/rules.mjs'

const script = fileURLToPath(new URL('far-run.sh', import.meta.url))
const skip = process.getuid() === 0 ? 'as root it only does the real thing' : false
const timeout = 600_000
const MAIN = 'scrub-anchor "com.apple/*" all fragment reassemble\nanchor "com.apple/*" all\n'
const PASS = 'pass quick all flags S/SA keep state\n'

// Every one writes down what it was asked. `$S` is the folder with what is so now. pfctl keeps count as the real one does:
// everybody who switches it on gets a number, in `held`, and it's off once the last one is given back.
const FAKES = {
  pfctl: `[ ! -e "$S/mute" ] || exit 1
  say_rules() { uid=$(grep -o 'user = [0-9]*' | tail -1); printf 'pass out quick proto tcp from any to <hafa_far_cloudflare> port = 443 %s flags S/SA keep state\\nblock drop quick proto tcp all %s\\nblock drop quick proto udp all %s\\n' "$uid" "$uid" "$uid"; }
  addresses() { grep -v '^#' | grep -Eo '[0-9a-f:.]+/[0-9]+'; }
  case "$*" in
    '-s info') if [ -e "$S/on" ]; then echo 'Status: Enabled for 0 days'; else echo 'Status: Disabled'; fi ;;
    '-s References') if [ -s "$S/held" ]; then echo 'TOKENS:'; echo 'PID      Process Name                 TOKEN                    TIMESTAMP'
      while read -r number; do echo "901      pfctl                        $number                     0 days 00:00:01"; done < "$S/held"; else echo 'No pf starter references held'; fi ;;
    '-sr') printf 'No ALTQ support in kernel\\nALTQ related functions disabled\\n' >&2
      if [ -e "$S/main" ]; then cat "$S/main"; else printf 'scrub-anchor "com.apple/*" all fragment reassemble\\nanchor "com.apple/*" all\\n'; fi ;;
    '-v -s Interfaces') if [ -e "$S/interfaces" ]; then cat "$S/interfaces"; else printf 'ap1\\nen0\\nlo\\nlo0\\n'; fi ;;
    '-a com.apple -s Anchors') [ ! -e "$S/no-corners" ] || exit 1; [ ! -e "$S/early" ] || echo '  com.apple/000.a'
      [ ! -e "$S/table" ] || [ -e "$S/hides-ours" ] || echo '  com.apple/000.hafa-far'; printf '  com.apple/000.hafa-far-trial\\n  com.apple/200.AirDrop\\n' ;;
    '-a com.apple/000.a -sr') printf 'No ALTQ support in kernel\\nALTQ related functions disabled\\n' >&2; grep -v '^empty$' "$S/early" ;;
    *' -sr') [ ! -e "$S/rules" ] || cat "$S/rules" ;;
    *' -s Tables') [ ! -e "$S/table" ] || echo hafa_far_cloudflare ;;
    *' -t hafa_far_cloudflare -T show') [ ! -e "$S/table" ] || sed 's/^/   /' "$S/table" ;;
    *' -nvf -') text=$(cat); echo "table <hafa_far_cloudflare> const persist { $(addresses <<< "$text" | tr '\\n' ' ')}"; say_rules <<< "$text" ;;
    *' -f -') text=$(cat); say_rules <<< "$text" > "$S/rules"; addresses <<< "$text" | sort -r > "$S/table" ;;
    *'-F rules') [ -e "$S/keeps-rules" ] || rm -f "$S/rules" ;;
    *'-F Tables') [ -e "$S/table" ] || exit 1; rm -f "$S/table" ;;
    '-E') number=$(($(cat "$S/numbers" 2>/dev/null || echo 4710) + 1)); echo "$number" > "$S/numbers"; echo "$number" >> "$S/held"; touch "$S/on"
      printf 'pf enabled\\nToken : %s\\n' "$number" >&2; [ ! -e "$S/killed-at-E" ] || kill -KILL "$PPID" ;;
    '-X '*) [ ! -e "$S/keeps-number" ] || exit 1
      grep -qx "$2" "$S/held" 2>/dev/null || { echo "$2" >> "$S/never-got"; exit 1; }
      grep -vx "$2" "$S/held" > "$S/held.new"; mv "$S/held.new" "$S/held"; [ -s "$S/held" ] || rm -f "$S/on" "$S/held" ;;
    *) echo "$*" >> "$S/unknown"; exit 1 ;;
  esac`,
  sudo: `while [ "$1" != -- ]; do shift; done; shift; exec "$@"`,
  'sandbox-exec': `[ "$1" = -f ] && [ -f "$2" ] && [ "$3" = -D ] || exit 9; shift 4; IN_SANDBOX=1 exec "$@"`,
  node: `case $1 in
    */wall.mjs) if [ -e "$S/broken" ]; then echo 'unknown unknown unknown unknown'; elif [ ! -s "$S/rules" ] || [ ! -e "$S/on" ] || [ -e "$S/leaks" ]; then echo 'open open open open'
      elif [ -e "$S/leaks-v6" ]; then echo 'shut shut open open'; else echo 'shut shut shut shut'; fi ;;
    */service.mjs)
      echo "sandbox=\${IN_SANDBOX:-} rules=$([ -s "$S/rules" ] && echo in) socket=$HAFA_FAR_SOCKET messenger=$HAFA_FAR_MESSENGER key=$HAFA_FAR_KEY core=$(ulimit -Hc)" >> "$S/started"
      [ ! -e "$S/dies" ] || exit 1
      trap 'echo bye >> "$S/said-goodbye"; exit 0' TERM; echo $$ > "$S/relay"; while :; do /bin/sleep 0.05; done ;;
  esac`,
  pgrep: `[ ! -e "$S/stubborn" ] || exit 0; [ -s "$S/relay" ] && kill -0 "$(cat "$S/relay")" 2>/dev/null`,
  pkill: `[ ! -s "$S/relay" ] || kill "$1" "$(cat "$S/relay")" 2>/dev/null`,
  sleep: `exec /bin/sleep 0.02`,
  // These three are other programs on Linux.
  stat: `[ ! -e "$S/no-file-time" ] || exit 1; /usr/bin/stat -f %m "$3" 2>/dev/null | grep -x '[0-9]*' || /usr/bin/stat -c %Y "$3"`,
  sysctl: `[ ! -e "$S/no-boot-time" ] || exit 1; echo "{ sec = $(cat "$S/booted" 2>/dev/null || echo 1000), usec = 0 } Thu Jan  1 00:16:40 1970"`,
  lockf: `if [ -x /usr/bin/lockf ]; then exec /usr/bin/lockf -s -t 0 "$4"; else exec /usr/bin/flock -n "$4"; fi`,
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
    lines: name => (existsSync(now(name)) ? readFileSync(now(name), 'utf8').trim().split('\n').filter(Boolean) : []),
    // What a run that was killed after it had the firewall left there. `others` had switched it on too.
    leave(number = '4711', others = []) {
      for (const name of ['rules', 'table', 'on']) writeFileSync(now(name), 'left\n')
      writeFileSync(now('held'), [number, ...others].map(line => line + '\n').join(''))
      writeFileSync(now('numbers'), '4800\n')
      writeFileSync(token, `pf enabled\nToken : ${number}\n`)
    },
    age: (path, seconds) => utimesSync(path, Date.now() / 1000 - seconds, Date.now() / 1000 - seconds),
    relayRuns: () => { try { process.kill(Number(readFileSync(now('relay'), 'utf8')), 0); return true } catch { return false } },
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
    isClean: () => !['on', 'rules', 'table', 'held', 'never-got', 'unknown'].some(self.is) && !existsSync(token),
  }
  t.after(() => { if (self.is('relay')) try { process.kill(Number(readFileSync(now('relay'), 'utf8')), 'SIGKILL') } catch {} })
  return self
}

test('an evening: the rule, the check, the relay behind both walls, and nothing left when it is over', { skip, timeout }, async t => {
  const a = table(t)
  a.openEvening()
  const run = a.run()
  await a.until(() => a.is('relay'), 'the relay')
  assert.deepEqual(a.started(), [`sandbox=1 rules=in socket=${a.root}/sockets/far.sock messenger=https://messenger.example.test key=/made/up/key core=0`])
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

test('the relay is never started behind a rule that does not hold, or when nobody can tell', { skip, timeout }, async t => {
  for (const [what, reason] of [['leaks', /doesn't hold/], ['broken', /no telling/], [a => writeFileSync(a.now('main'), PASS + MAIN), /main rules/], [a => writeFileSync(a.now('main'), ''), /main rules/],
    [a => writeFileSync(a.now('interfaces'), 'en0 (skip)\nlo0\n'), /leaves out an interface/], [a => writeFileSync(a.now('interfaces'), ''), /doesn't say which interfaces/],
    [a => writeFileSync(a.now('early'), PASS), /comes before/], ['no-corners', /which corners/], ['hides-ours', /relay's corner/], ['leaks-v6', /doesn't hold/]]) {
    for (const how of ['evening', 'try']) {
      const a = table(t)
      if (typeof what === 'string') a.set(what)
      else what(a)
      if (how === 'evening') a.openEvening()
      const run = a.run(how)
      assert.equal(await run.ended, 1)
      assert.match(run.text, reason)
      assert.deepEqual(a.started(), [])
      assert.ok(a.isClean(), String(what))
    }
  }
  // An empty corner before ours, or whatever comes after it, is nobody's business.
  const a = table(t)
  writeFileSync(a.now('early'), 'empty\n')
  assert.equal(await a.run('try').ended, 0)
})

test('whatever takes the wall away, the relay is killed at the next look and says no goodbye', { skip, timeout }, async t => {
  const change = name => a => writeFileSync(a.now(name), readFileSync(a.now(name), 'utf8').split('\n').slice(1).join('\n'))
  for (const [what, spoil, reason, looks] of [
    ['the firewall is off', a => rmSync(a.now('on')), /The firewall is off/, 1],
    ['the main rules forget our corner', a => writeFileSync(a.now('main'), MAIN.split('\n')[0] + '\n'), /main rules aren't the two/, 1],
    ['a main rule comes first', a => writeFileSync(a.now('main'), PASS + MAIN), /main rules aren't the two/, 1],
    ['an interface is left out', a => writeFileSync(a.now('interfaces'), 'ap1\nen0 (skip)\nlo0\n'), /leaves out an interface/, 1],
    ['there is no list of interfaces', a => writeFileSync(a.now('interfaces'), ''), /doesn't say which interfaces/, 1],
    ['a corner before ours gets a rule', a => writeFileSync(a.now('early'), PASS), /comes before the relay's/, 1],
    ['a corner before ours can\'t be read', a => writeFileSync(a.now('early'), 'pfctl: some error\n'), /comes before the relay's/, 1],
    ['there is no list of corners', a => a.set('no-corners'), /doesn't say which corners/, 1],
    ['the rules are gone', a => rmSync(a.now('rules')), /isn't the one that was loaded/, 1],
    ['the first rule is gone', change('rules'), /isn't the one that was loaded/, 1],
    ['there is a rule more', a => writeFileSync(a.now('rules'), 'pass out quick all\n' + readFileSync(a.now('rules'), 'utf8')), /isn't the one that was loaded/, 1],
    ['an address is gone', change('table'), /addresses aren't the ones/, 1],
    ['there is an address more', a => appendFileSync(a.now('table'), '192.168.0.0/16\n'), /addresses aren't the ones/, 1],
    ['pfctl says nothing any more', a => a.set('mute'), /Stopped: The firewall/, 1],
    ['all of it is there and holds nobody', a => a.set('leaks'), /doesn't hold the relay's account/, 6],
    ['it holds only the old addresses', a => a.set('leaks-v6'), /doesn't hold the relay's account/, 6],
  ]) {
    const a = table(t)
    a.openEvening()
    const run = a.run()
    await a.until(() => a.is('relay'), 'the relay')
    const before = a.calls().length
    spoil(a)
    assert.equal(await run.ended, 1, what)
    assert.match(run.text, reason, what)
    assert.match(run.text, /The relay was killed/, what)
    assert.ok(!a.relayRuns(), what)
    assert.ok(!a.is('said-goodbye'), what)
    const after = a.calls().slice(before)
    // A second of its loop is one sleep. It looks every fifth, and tries every thirtieth.
    const seconds = after.slice(0, after.findIndex(call => call.startsWith('pkill'))).filter(call => call === 'sleep 1').length
    assert.ok(seconds <= looks * 5, `${what}: after ${seconds} s`)
    if (what.startsWith('pfctl')) assert.ok(existsSync(a.token), 'and what it has to give back is still written down')
    else assert.ok(a.isClean(), what)
  }
  const a = table(t)
  a.set('dies')
  a.openEvening()
  const run = a.run()
  assert.equal(await run.ended, 1)
  assert.match(run.text, /ended by itself/)
  assert.ok(a.isClean())
})

test('launchd ends it: the relay goes first, then the rule', { skip, timeout }, async t => {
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

test('what a run that was killed left behind is cleaned up first, and while something is left the rule stays', { skip, timeout }, async t => {
  const a = table(t)
  a.leave()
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

test('it takes no number that could be somebody else', { skip, timeout }, async t => {
  for (const uid of ['0', '501', '', '373 0']) {
    const a = table(t)
    a.openEvening()
    assert.equal(await a.run('evening', { HAFA_FAR_UID: uid }).ended, 1)
    assert.deepEqual(a.calls(), [])
  }
})

test('killed right after it got the firewall, and started again: only its own number is given back', { skip, timeout }, async t => {
  for (const next of ['evening', 'try', 'clear']) {
    const a = table(t)
    writeFileSync(a.now('held'), '88\n') // Somebody else's.
    a.set('on', 'killed-at-E')
    a.openEvening()
    const killed = a.run()
    await killed.ended
    assert.equal(killed.child.signalCode, 'SIGKILL')
    assert.deepEqual(a.lines('held'), ['88', '4711'])
    assert.match(readFileSync(a.token, 'utf8'), /^Token : 4711$/m)
    rmSync(a.now('killed-at-E'))
    if (next !== 'evening') a.closeEvening()
    const run = a.run(next)
    if (next === 'evening') {
      await a.until(() => a.is('relay'), 'the relay')
      assert.deepEqual(a.lines('held'), ['88', '4712'])
      a.closeEvening()
    }
    assert.equal(await run.ended, 0, run.text)
    assert.deepEqual([a.lines('held'), a.is('on'), a.is('rules'), a.is('table'), existsSync(a.token), a.is('never-got')], [['88'], true, false, false, false, false], next)
  }
})

test('a firewall that is not given back, or a rule that stays, is said, written down and tried again', { skip, timeout }, async t => {
  for (const [stuck, reason] of [['keeps-number', /couldn't be given back/], ['keeps-rules', /couldn't be taken out/]]) {
    const a = table(t)
    a.openEvening()
    const run = a.run()
    await a.until(() => a.is('relay'), 'the relay')
    a.set(stuck)
    a.closeEvening()
    assert.equal(await run.ended, 1)
    assert.match(run.text, reason)
    assert.equal(existsSync(a.token), stuck === 'keeps-number')
    a.openEvening()
    for (const what of ['evening', 'clear']) {
      const again = a.run(what)
      assert.equal(await again.ended, 1, what)
      assert.match(again.text, reason)
    }
    assert.equal(a.started().length, 1, 'nothing starts on top of it')
    a.closeEvening()
    rmSync(a.now(stuck))
    const last = a.run('clear', { HAFA_FAR_UID: '', HAFA_FAR_ACCOUNT: '', HAFA_FAR_SOCKETS: '' })
    assert.equal(await last.ended, 0, last.text)
    assert.ok(a.isClean(), stuck)
  }
  // Already given back, by hand or by switching the firewall off: there's nothing to wait for.
  const a = table(t)
  a.leave()
  for (const name of ['held', 'on']) rmSync(a.now(name))
  assert.equal(await a.run('clear').ended, 0)
  assert.ok(!existsSync(a.token))
})

test('a number from before a restart is never given back: it may be somebody else\'s now', { skip, timeout }, async t => {
  const a = table(t)
  a.leave('4711')
  a.age(a.token, 600)
  writeFileSync(a.now('booted'), String(Math.floor(Date.now() / 1000) - 300))
  assert.equal(await a.run('clear').ended, 0)
  assert.deepEqual([a.lines('held'), a.is('on'), existsSync(a.token)], [['4711'], true, false])
  assert.ok(!a.calls().some(call => call.startsWith('pfctl -X')))
})

test('one at a time: a second run touches nothing, and a killed one holds nobody up', { skip, timeout }, async t => {
  const a = table(t)
  a.openEvening()
  const run = a.run()
  await a.until(() => a.is('relay'), 'the relay')
  const relay = readFileSync(a.now('relay'), 'utf8')
  for (const what of ['evening', 'try', 'clear']) {
    const other = a.run(what)
    assert.equal(await other.ended, 1, what)
    assert.match(other.text, /Another far-run\.sh is at work/)
  }
  assert.ok(a.relayRuns() && a.is('rules') && a.is('held') && existsSync(a.token))
  // Its relay outlives it here, and the next run ends that one first.
  run.child.kill('SIGKILL')
  await new Promise(resolve => run.child.on('exit', resolve))
  assert.ok(a.relayRuns())
  await new Promise(resolve => setTimeout(resolve, 500)) // Its last sleep.
  rmSync(a.now('relay'))
  writeFileSync(a.now('relay'), relay)
  const cleared = a.run('clear')
  assert.equal(await cleared.ended, 1)
  assert.match(cleared.text, /still running, so the firewall rule stays in/)
  assert.ok(a.is('rules'))
  const next = a.run()
  await a.until(() => a.started().length === 2 && readFileSync(a.now('relay'), 'utf8') !== relay, 'the next relay')
  assert.throws(() => process.kill(Number(relay), 0))
  a.closeEvening()
  assert.equal(await next.ended, 0, next.text)
  assert.ok(a.isClean())
})

test('an `open` that nobody took away counts for one evening, and never after a restart', { skip, timeout }, async t => {
  const longest = Number(readFileSync(script, 'utf8').match(/^LONGEST=(\d+)/m)[1])
  assert.ok(longest >= EVENING_MS / 1000 + 120 && longest <= EVENING_MS / 1000 + 900)
  const seconds = Math.floor(Date.now() / 1000)
  for (const [what, spoil] of [
    ['old', a => a.age(a.open, longest + 60)],
    ['from before the restart', a => { a.age(a.open, 600); writeFileSync(a.now('booted'), String(seconds - 300)) }],
    ['from the future', a => a.age(a.open, -7_200)],
  ]) {
    // It's there before anything starts.
    let a = table(t)
    a.openEvening()
    spoil(a)
    const early = a.run()
    assert.equal(await early.ended, 0, early.text)
    assert.match(early.text, /from an evening that's over/)
    assert.deepEqual([a.started(), existsSync(a.open)], [[], false], what)
    // It gets there while the relay runs.
    a = table(t)
    a.openEvening()
    const run = a.run()
    await a.until(() => a.is('relay'), 'the relay')
    spoil(a)
    assert.equal(await run.ended, 0, run.text)
    assert.ok(!a.relayRuns() && a.isClean() && !existsSync(a.open), what)
  }
  const a = table(t)
  a.openEvening()
  a.age(a.open, longest - 60)
  const run = a.run()
  await a.until(() => a.is('relay'), 'nearly that old is still an evening')
  a.closeEvening()
  assert.equal(await run.ended, 0)
})

test('without a whole number, or without the times, nothing is given back and the file stays', { skip, timeout }, async t => {
  for (const [what, spoil, reason] of [
    ['no number', a => writeFileSync(a.token, ''), /no whole number in it[^]*restart/],
    ['half the answer', a => writeFileSync(a.token, 'pf enabled\n'), /no whole number in it[^]*restart/],
    ['half a number', a => writeFileSync(a.token, 'pf enabled\nToken : 47'), /no whole number in it[^]*restart/],
    ['no boot time', a => a.set('no-boot-time'), /no telling whether[^]*restart/],
    ['no time of the file', a => a.set('no-file-time'), /no telling whether[^]*restart/],
  ]) {
    const a = table(t)
    a.leave('4711', ['47'])
    spoil(a)
    const text = readFileSync(a.token, 'utf8')
    for (const how of ['clear', 'try']) {
      const run = a.run(how)
      assert.equal(await run.ended, 1, what)
      assert.match(run.text, reason, what)
    }
    assert.deepEqual([a.lines('held'), readFileSync(a.token, 'utf8'), a.started()], [['4711', '47'], text, []], what)
    assert.ok(!a.calls().some(call => /^pfctl -[XE]/.test(call)), what)
    if (!what.includes('number') && !what.includes('answer')) continue
    // Nobody has it on: there's nothing to give back.
    for (const name of ['held', 'on']) rmSync(a.now(name))
    assert.equal(await a.run('clear').ended, 0, what)
    assert.ok(a.isClean(), what)
  }
  const a = table(t)
  a.leave()
  writeFileSync(a.token, '')
  a.openEvening()
  const run = a.run()
  assert.equal(await run.ended, 1)
  assert.match(run.text, /nothing was started/)
  assert.deepEqual(a.started(), [])
})
