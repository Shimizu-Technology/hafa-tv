// Run as an ordinary account in made-up folders, so not here: that the files then belong to root.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./place-camera-model.pl', import.meta.url))
const NAMES = ['a.mjs', 'b.wasm']

function release(t) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-place-')))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const [from, camera, deploy] = [join(top, 'from'), join(top, 'release/games/camera'), join(top, 'release/games/deploy')]
  for (const dir of [from, camera, deploy]) mkdirSync(dir, { recursive: true, mode: 0o755 })
  copyFileSync(script, join(deploy, 'place.pl'))
  const lines = NAMES.map(name => {
    writeFileSync(join(from, name), `bytes of ${name}`)
    return `${createHash('sha256').update(`bytes of ${name}`).digest('hex')}  ${`bytes of ${name}`.length}  ${name}\n`
  })
  writeFileSync(join(camera, 'model.sha256'), lines.join(''))
  const run = () => spawnSync('/usr/bin/perl', [join(deploy, 'place.pl'), from], { encoding: 'utf8', timeout: 20_000 })
  return { top, from, camera, to: join(camera, 'files'), run }
}

test('puts exactly the named files into the release, also over older ones', t => {
  const { from, to, run } = release(t)
  writeFileSync(join(from, 'other.js'), 'not on the list')
  for (let i = 0; i < 2; i++) {
    const { status, stdout, stderr } = run()
    assert.equal(status, 0, stderr)
    assert.match(stdout, /^OK/)
    assert.deepEqual(readdirSync(to).sort(), NAMES)
    assert.equal(lstatSync(to).mode & 0o777, 0o755)
    for (const name of NAMES) {
      assert.equal(readFileSync(join(to, name), 'utf8'), `bytes of ${name}`)
      assert.equal(lstatSync(join(to, name)).mode & 0o777, 0o644)
      chmodSync(join(to, name), 0o600)
    }
  }
})

test('a link, a pipe, another size, other bytes or a missing file: nothing is written and nothing is waited for', t => {
  const wrong = {
    'a link to the right bytes': path => { renameSync(path, `${path}.real`); symlinkSync(`${path}.real`, path) },
    'a link to something without an end': path => { rmSync(path); symlinkSync('/dev/zero', path) },
    'a pipe': path => { rmSync(path); execFileSync('mkfifo', [path]) },
    'far too big': path => truncateSync(path, 2 ** 40),
    'too short': path => truncateSync(path, 3),
    'other bytes': path => writeFileSync(path, 'bytes of c.wasm'),
    'missing': path => rmSync(path),
  }
  for (const [what, spoil] of Object.entries(wrong)) {
    const { from, to, run } = release(t)
    spoil(join(from, NAMES[1])) // The last one: the first is good, and isn't written either.
    const { status, signal, stderr } = run()
    assert.equal(signal, null, what)
    assert.notEqual(status, 0, what)
    assert.match(stderr, /b\.wasm .* isn't the file it should be\. Nothing was changed/, what)
    assert.ok(!existsSync(to), what)
  }
})

test('writes nowhere but in a real folder of its own', t => {
  const { top, to, camera, run } = release(t)
  mkdirSync(join(top, 'elsewhere'))
  symlinkSync(join(top, 'elsewhere'), to)
  assert.match(run().stderr, /isn't a folder that only this account can change/)
  assert.deepEqual(readdirSync(join(top, 'elsewhere')), [])
  rmSync(to)
  chmodSync(camera, 0o777)
  assert.match(run().stderr, /isn't a folder that only this account can change/)
  assert.ok(!existsSync(to))
})

test('the runbook has root take the files with this script, and never with a copy command', () => {
  const book = readFileSync(new URL('./README.md', import.meta.url), 'utf8')
  const section = book.slice(book.indexOf('## The camera page'), book.indexOf('## Update and go back'))
  const [commands] = [...section.matchAll(/```sh\n([^]*?)```/g)].map(match => match[1].trim().split('\n'))
  assert.equal(commands.length, 2)
  assert.doesNotMatch(commands[0], /sudo/)
  assert.match(commands[1], /^sudo \/usr\/bin\/perl "\$release\/games\/deploy\/place-camera-model\.pl" "[^"*]+"$/)
})
