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
  let store
  t.after(() => store?.close())
  async function restart() {
    store?.close()
    store = journal(dir)
    const host = recovery({ store, now: () => 0, tiles: {} })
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

test('a competing process cannot take ownership until the first supervisor closes', async t => {
  const { spawnSync } = await import('node:child_process')
  const dir = await mkdtemp(join(tmpdir(), 'htv-lock-'))
  const store = journal(dir)
  t.after(async () => { store.close(); await rm(dir, { recursive: true }) })
  const host = recovery({ store, now: () => 0, tiles: {} })
  await host.load()
  const id = (await host.start()).attempt
  const check = () => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { journal } from '${new URL('./journal.mjs', import.meta.url)}'
    const store = journal(process.argv[1])
    if ((await store.load()).unresolved.reason !== 'pending') process.exitCode = 2
  `, dir], { encoding: 'utf8', timeout: 5000 })
  assert.throws(() => journal(dir), /exclusive journal ownership/)
  assert.match(check().stderr, /exclusive journal ownership/)
  const saving = store.save(await store.load())
  assert.throws(() => store.close(), /busy/)
  await saving
  store.close()
  assert.equal(host.dispatch(id), null)
  await assert.rejects(store.save(null), /unavailable/)
  assert.equal(check().status, 0)
  // The child exited without closing. Ownership must be available again.
  const next = journal(dir)
  try { assert.equal((await next.load()).unresolved.attempt, id) } finally { next.close() }
})
