// The relay as a program: the file with its key, and that it says no more than a word when something is wrong. The relay itself is in
// relay.test.mjs, and how it's started in deploy/far-run.test.mjs.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { readKey } from './service.mjs'

const KEY = 'Mangotown_'.repeat(5)
const me = { uid: process.getuid(), gid: process.getgid() }

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa-key-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let files = 0
  return {
    dir,
    key(text = `${KEY}\n`, mode = 0o440) {
      const path = join(dir, `key-${++files}`)
      writeFileSync(path, text)
      chmodSync(path, mode)
      return path
    },
  }
}

test('one good key in a file that only root can change and only its own account can read', t => {
  const { dir, key } = folder(t)
  assert.equal(readKey(key(), me), KEY)
  assert.equal(readKey(key(KEY), me), KEY)
  const bad = [
    join(dir, 'none'), key(`${KEY}\n`, 0o444), key(`${KEY}\n`, 0o640), key(`${KEY}\n`, 0o400), key(''), key('short\n'), key(`${KEY}\n${KEY}\n`), key(`${KEY} \n`),
    key('k'.repeat(129)), key('k'.repeat(5_000)),
  ]
  const link = join(dir, 'link')
  symlinkSync(key(), link)
  mkdirSync(join(dir, 'folder'))
  bad.push(link, join(dir, 'folder'))
  for (const path of bad) assert.throws(() => readKey(path, me), { message: 'invalid-key-file' }, path)
  assert.throws(() => readKey(key(), { ...me, uid: me.uid + 1 }), { message: 'invalid-key-file' })
  assert.throws(() => readKey(key(), { ...me, gid: me.gid + 1 }), { message: 'invalid-key-file' })
})

test('the program ends at once without a good key, and says one word and nothing of the key', { skip: me.uid === 0 && 'root never runs it' }, t => {
  const { key } = folder(t)
  const env = { HAFA_FAR_SOCKET: '/made/up.sock', HAFA_FAR_MESSENGER: 'https://messenger.example.test' }
  for (const path of [key(), '/made/up/key']) { // The first one isn't root's.
    const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('service.mjs', import.meta.url))], { encoding: 'utf8', env: { ...env, HAFA_FAR_KEY: path } })
    assert.deepEqual([status, stdout], [1, ''])
    assert.match(stderr, /^\S+ invalid-key-file\n$/)
  }
})
