// quiet-radio.sh with a made-up ifconfig, whose awdl0 is the file `radio`. Nothing here touches this computer's own radio.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { RENEW_MS, TV_OPEN_NAME, startTvOpen } from '../tv-open.mjs'

const script = fileURLToPath(new URL('quiet-radio.sh', import.meta.url))
const skip = process.getuid() === 0 ? 'as root it only does the real thing' : false
const options = { skip, timeout: 120_000 }

const FAKES = {
  ifconfig: `case "$*" in
    '-v en0') printf 'en0: flags=8863<UP,BROADCAST,RUNNING> mtu 1500 index 15\\n\\tstatus: active\\n\\ttype: %s\\n\\tagent domain:x type:NetIf\\n' "$(cat "$S/type")" ;;
    awdl0) [ -e "$S/radio" ] || exit 1; up=; [ "$(cat "$S/radio")" != on ] || up=UP,
      printf 'awdl0: flags=8863<%sBROADCAST,SMART,RUNNING> mtu 1500\\n\\tstatus: active\\n' "$up" ;;
    'awdl0 up') [ -e "$S/stuck" ] || echo on > "$S/radio" ;;
    'awdl0 down') [ -e "$S/stuck" ] || echo off > "$S/radio" ;;
    *) echo "$*" >> "$S/unknown"; exit 1 ;;
  esac`,
  sleep: `exec /bin/sleep 0.02`,
  // These two are other programs on Linux.
  stat: `/usr/bin/stat -f "$2" "$3" 2>/dev/null | grep '^[0-9][0-9]* [0-9][0-9]* ' || { set -- "$(/usr/bin/stat -c '%Y %u %F' "$3")"; set -- "\${1/regular empty file/Regular File}"; set -- "\${1/regular file/Regular File}"; echo "$1"; }`,
  lockf: `if [ -x /usr/bin/lockf ]; then exec /usr/bin/lockf -s -t 0 "$4"; else exec /usr/bin/flock -n "$4"; fi`,
}

function mac(t, { uid = process.getuid(), type = 'Wi-Fi' } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-radio-')))
  const control = join(root, 'Library/Application Support/HafaTVShared/games-control'), install = join(root, 'private/var/db/hafa-games-install')
  for (const dir of [join(root, 'fakes'), join(root, 'now'), control, install]) mkdirSync(dir, { recursive: true })
  for (const [name, code] of Object.entries(FAKES)) {
    writeFileSync(join(root, 'fakes', name), `#!/bin/bash\nS=${root}/now\necho "${name} $*" >> "$S/calls"\n${code}\n`)
    chmodSync(join(root, 'fakes', name), 0o755)
  }
  const now = name => join(root, 'now', name), read = name => readFileSync(now(name), 'utf8').trim()
  const note = join(install, 'radio-off'), open = join(control, TV_OPEN_NAME)
  writeFileSync(now('type'), type)
  writeFileSync(now('radio'), 'on')
  writeFileSync(join(install, 'config'), `# settings\nGAMES_INTERFACE=en0\nGAMES_UID=${uid}\n`)
  const runs = []
  t.after(() => { for (const { child } of runs) child.kill('SIGKILL'); rmSync(root, { recursive: true, force: true, maxRetries: 5 }) })
  const self = {
    root, control, open, note, now, runs,
    radio: () => read('radio'),
    say: (ageMs = 0) => { writeFileSync(open, 'open\n'); utimesSync(open, new Date(Date.now() - ageMs), new Date(Date.now() - ageMs)) },
    rounds: () => (existsSync(now('calls')) ? read('calls').split('\n').filter(call => call === 'sleep 2').length : 0),
    async until(check, what) {
      for (let tries = 0; tries < 1_500; tries++) {
        if (check()) return
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error(`never: ${what}\n${runs.map(({ text }) => text).join('---\n')}`)
    },
    async looks(times = 3) { const from = self.rounds(); await self.until(() => self.rounds() >= from + times, 'a few looks') },
    run(what = 'keep') {
      const child = spawn('/bin/bash', [script, what], { env: { PATH: '/usr/bin:/bin', HAFA_TEST_ROOT: root } })
      const run = { child, text: '', lines: () => run.text.trim().split('\n').filter(Boolean).map(line => line.replace(/^\S+Z /, '')) }
      child.stderr.on('data', chunk => { run.text += chunk })
      run.ended = new Promise(resolve => child.on('close', code => resolve(code)))
      runs.push(run)
      return run
    },
    async off() { // It runs, the games are open, and the radio is off.
      self.say()
      const run = self.run()
      await self.until(() => self.radio() === 'off', 'the radio to go off')
      return run
    },
    async on(run, reason) {
      await self.until(() => self.radio() === 'on' && !existsSync(note), 'the radio to come back')
      if (run) await self.until(() => run.lines().at(-1)?.startsWith(`radioOn:reason=${reason}:`), reason)
      assert.ok(!existsSync(now('unknown')), 'nothing but awdl0, up or down')
    },
  }
  return self
}

describe('the radio', { concurrency: 4 }, () => {
  test('the radio is off while the games are open on the TV and comes back when they close, and macOS can\'t turn it on in between', options, async t => {
    const m = mac(t), run = m.run()
    await m.looks()
    assert.deepEqual([m.radio(), existsSync(m.note), run.lines()], ['on', false, ['radioHelperStarted']])
    m.say()
    await m.until(() => m.radio() === 'off', 'the radio to go off')
    for (let n = 0; n < 2; n++) {
      await m.looks(2)
      writeFileSync(m.now('radio'), 'on')
      await m.until(() => m.radio() === 'off', 'it to go off again')
    }
    await m.looks(2)
    rmSync(m.open)
    await m.on(run, 'gamesClosed')
    assert.deepEqual(run.lines(), ['radioHelperStarted', 'radioOff:reason=gamesOpen', 'radioOn:reason=gamesClosed:again=2'])
    m.say() // And the next evening.
    await m.until(() => m.radio() === 'off', 'the radio to go off')
  })

  test('a yes that isn\'t said again is over after a minute, also one that was there before', options, async t => {
    const m = mac(t), run = await m.off()
    m.say(50_000)
    await m.looks()
    assert.equal(m.radio(), 'off')
    m.say(62_000)
    await m.on(run, 'gamesSilent')
    await m.looks()
    assert.equal(m.radio(), 'on')
    m.say(-60_000) // From the future, so nobody knows how old it is.
    await m.looks()
    assert.equal(m.radio(), 'on')
    assert.equal(run.lines().at(-1), 'radioLeftAlone:reason=gamesSilent')
  })

  test('however its program ends, the radio comes back: stopped it does it itself, and after a kill the next one does', options, async t => {
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      const m = mac(t), run = await m.off()
      run.child.kill(signal)
      assert.equal(await run.ended, 143)
      await m.on(run, 'helperStopped') // The games are still open.
    }
    const m = mac(t)
    for (const next of ['keep', 'up']) {
      const run = await m.off()
      run.child.kill('SIGKILL')
      await run.ended
      assert.deepEqual([m.radio(), existsSync(m.note)], ['off', true])
      rmSync(m.open)
      const after = m.run(next)
      await m.on(after, next === 'up' ? 'byHand' : 'gamesClosed')
      after.child.kill()
      await after.ended
    }
  })

  test('killed while the games are open, the next one keeps it off and still brings it back', options, async t => {
    const m = mac(t), run = await m.off()
    run.child.kill('SIGKILL')
    await run.ended
    const after = m.run()
    await m.looks()
    assert.equal(m.radio(), 'off')
    rmSync(m.open)
    await m.on(after, 'gamesClosed')
  })

  test('a radio that won\'t come on is tried until it does, and that is said once', options, async t => {
    const m = mac(t), run = await m.off()
    writeFileSync(m.now('stuck'), '')
    rmSync(m.open)
    await m.looks(5)
    assert.ok(existsSync(m.note))
    assert.equal(run.lines().filter(line => line === 'radioOnFailed').length, 1)
    rmSync(m.now('stuck'))
    await m.on(run, 'gamesClosed')
  })

  test('a radio that won\'t go off is on afterwards, and that is said once', options, async t => {
    const m = mac(t), run = m.run()
    writeFileSync(m.now('stuck'), '')
    m.say()
    await m.looks(4)
    assert.deepEqual([m.radio(), run.lines()], ['on', ['radioHelperStarted', 'radioOffFailed']])
    rmSync(m.open)
    await m.on(run, 'gamesClosed')
  })

  test('whatever isn\'t clear leaves the radio alone', options, async t => {
    const cases = [
      ['notWifi', { type: 'Ethernet' }, m => m.say()],
      ['notClear', { uid: process.getuid() + 1 }, m => m.say()], // Somebody else's.
      ['notClear', {}, m => { writeFileSync(m.now('a'), ''); symlinkSync(m.now('a'), m.open) }],
      ['notClear', {}, m => mkdirSync(m.open)],
      ['notClear', {}, m => { m.say(); rmSync(join(m.root, 'private/var/db/hafa-games-install/config')) }],
      [null, {}, m => { m.say(); rmSync(m.now('radio')) }], // There is no such radio.
    ]
    for (const [reason, how, prepare] of cases) {
      const m = mac(t, how)
      prepare(m)
      const run = m.run()
      await m.looks(4)
      assert.deepEqual(run.lines(), ['radioHelperStarted', ...(reason ? [`radioLeftAlone:reason=${reason}`] : [])])
      assert.ok(!existsSync(m.note))
      assert.ok(!readFileSync(m.now('calls'), 'utf8').includes('awdl0 down'), reason)
    }
    // It becomes unclear while it's off.
    const m = mac(t), run = await m.off()
    writeFileSync(m.now('type'), 'Ethernet')
    await m.on(run, 'notWifi')
  })

  test('a radio that somebody else turned off stays off', options, async t => {
    const m = mac(t)
    writeFileSync(m.now('radio'), 'off')
    m.say()
    const run = m.run()
    await m.looks()
    rmSync(m.open)
    await m.looks()
    assert.equal(m.radio(), 'off')
    run.child.kill()
    await run.ended
    assert.equal(await m.run('up').ended, 0)
    assert.equal(m.radio(), 'off')
  })

  test('only one at a time, and no other word is taken', options, async t => {
    const m = mac(t)
    await m.off()
    const second = m.run()
    assert.equal(await second.ended, 1)
    assert.deepEqual(second.lines(), ['radioLeftAlone:reason=anotherOne'])
    assert.equal(m.radio(), 'off')
    assert.equal(await m.run('down').ended, 2)
  })

  test('a server that says it, closes, or is killed: the radio follows, and the server never says it less than twice a minute', options, async t => {
    assert.ok(RENEW_MS * 3 < 60_000)
    const m = mac(t), run = m.run()
    let isOpen = true
    const server = startTvOpen({ dir: m.control, isOpen: () => isOpen, everyMs: 20 })
    t.after(() => server.close())
    await m.until(() => m.radio() === 'off', 'the radio to go off')
    isOpen = false
    await m.on(run, 'gamesClosed')
    isOpen = true
    await m.until(() => m.radio() === 'off', 'the radio to go off')
    server.close()
    await m.on(run, 'gamesClosed')
    m.say(70_000) // What a killed one left.
    await m.looks()
    assert.equal(m.radio(), 'on')
    startTvOpen({ dir: m.control, isOpen: () => false }).close()
    assert.ok(!existsSync(m.open))
  })
})
