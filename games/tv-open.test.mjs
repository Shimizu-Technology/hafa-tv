import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RENEW_MS, TV_OPEN_NAME, startTvOpen } from './tv-open.mjs'

test('the file is there while the games are open, is made new again and again, and goes with them', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tv-open-')), path = join(dir, TV_OPEN_NAME), lines = []
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path, '') // From a server that was killed.
  let isOpen = false, time = 0
  const file = startTvOpen({ dir, isOpen: () => isOpen, now: () => time, report: line => lines.push(line), everyMs: 60_000 })
  t.after(() => file.close())
  assert.equal(existsSync(path), false)
  file.look()
  assert.deepEqual(readdirSync(dir), [])

  const old = new Date(1_000_000_000_000), isOld = () => statSync(path).mtimeMs === old.getTime()
  isOpen = true
  file.look()
  assert.equal(statSync(path).mode & 0o777, 0o600)
  utimesSync(path, old, old)
  time = RENEW_MS - 1
  file.look()
  assert.ok(isOld())
  time = RENEW_MS
  file.look()
  assert.ok(!isOld())
  isOpen = false
  file.look()
  assert.equal(existsSync(path), false)
  isOpen = true
  file.look()
  assert.ok(existsSync(path)) // At once, and not when the last one would have been due.
  file.close()
  assert.equal(existsSync(path), false)

  rmSync(dir, { recursive: true })
  for (time = 100_000; time < 200_000; time += RENEW_MS) file.look()
  assert.deepEqual(lines, ['gamesTvOpenFailed']) // And the games go on.
})
