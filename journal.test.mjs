import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { journal } from './journal.mjs'
import { recovery } from './recovery.mjs'

test('a new supervisor recovers pending dispatch and rejects corrupt files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'htv-test-'))
  t.after(() => rm(dir, { recursive: true }))
  const path = join(dir, 'recovery.json')
  async function restart() {
    const host = recovery({ store: journal(dir), now: () => 0, tiles: {} })
    await host.load()
    return host
  }
  const first = await restart()
  const id = (await first.start()).attempt
  assert(first.dispatch(id))
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const next = await restart()
  assert.equal((await next.start()).reason, 'warning')
  assert.equal(next.status().warning.reason, 'interrupted')
  assert(await next.acknowledge(id))
  assert.equal((await restart()).status().warning, null)
  for (const data of ['{', 'null', '']) {
    await writeFile(path, data)
    assert.equal((await restart()).status().warning.reason, 'unreadable')
  }
})
