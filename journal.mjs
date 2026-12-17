// One supervisor owns this journal in its private application data directory.
import { DatabaseSync } from 'node:sqlite'
import { link, open, readFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import { BINDING } from './recovery.mjs'

// The signed parent's opaque digest of the verified TV, never the identity itself.
export function recoveryBinding(env) {
  const value = env.TV_BINDING
  if (typeof value !== 'string' || !BINDING.test(value)) throw Error()
  return value
}

// Every future real page launch uses this directory, separate from Simulation.
export function supervisedDirectory(home = userInfo().homedir) {
  return join(home, 'Library', 'Application Support', 'Hafa TV', 'Supervised')
}

// One lock and one journal for the account, whichever TV is selected. A binding
// ties each record this host writes to that TV. Only tests open it unbound.
export function supervisedJournal(home, binding) {
  if (binding !== undefined && !BINDING.test(binding)) throw Error('Invalid TV binding')
  const directory = supervisedDirectory(home)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const store = journal(directory)
  if (binding !== undefined) store.binding = binding
  return store
}

export function journal(directory) {
  const path = join(directory, 'recovery.json')
  const previous = join(directory, 'recovery.previous')
  // A transaction on a separate empty file holds the OS lock even as JSON
  // is replaced. Process exit releases it without stale PID recovery.
  const lock = new DatabaseSync(join(directory, 'owner.sqlite'))
  try {
    lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
  } catch (cause) {
    lock.close()
    throw new Error('Cannot acquire exclusive journal ownership', { cause })
  }
  let closed = false
  let busy = false
  async function exclusive(operation) {
    if (closed || busy) throw new Error('Journal unavailable')
    busy = true
    try { return await operation() } finally { busy = false }
  }
  return {
    get closed() { return closed },
    close() {
      if (busy) throw new Error('Journal busy')
      if (!closed) lock.close()
      closed = true
    },
    load: () => exclusive(load),
    save: value => exclusive(() => save(value))
  }

  async function read(file) {
    let data
    try {
      data = await readFile(file, 'utf8')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return null
    }
    // Only a missing file means first use. Corrupt content must trigger recovery.
    try { return JSON.parse(data) ?? {} } catch { return {} }
  }

  function needsRecovery(current) {
    return current !== null && !(current.v === 1 && current.unresolved === null)
  }

  async function load() {
    const current = await read(path)
    // A replaced but unsynced clear cannot erase an unresolved dispatch.
    // Prefer any newer pending/warning record, including corrupt data.
    if (needsRecovery(current)) return current
    return await read(previous) ?? current
  }

  async function syncDirectory() {
    const dir = await open(directory, 'r')
    try { await dir.sync() } finally { await dir.close() }
  }

  async function protectClear() {
    // Follow the same precedence as load(). On a retry the backup may
    // already be the only unresolved record. Never replace it with a clear.
    if (!needsRecovery(await read(path))) return
    try { await link(path, previous) } catch (error) {
      if (error.code !== 'EEXIST') throw error
      // A crash may restore an older link. Make the authoritative primary
      // durable before dropping that link, then protect the current inode.
      await syncDirectory()
      await unlink(previous)
      await link(path, previous)
    }
    await syncDirectory()
  }

  async function save(value) {
    const tmp = join(directory, randomUUID() + '.tmp')
    const file = await open(tmp, 'wx', 0o600)
    try {
      try {
        await file.writeFile(JSON.stringify(value))
        await file.sync()
      } finally {
        await file.close()
      }
      if (value.unresolved === null) await protectClear()
      await rename(tmp, path)
    } catch (error) {
      await unlink(tmp).catch(() => {})
      throw error
    }
    await syncDirectory()
    // No fallible commit step follows removal. A power loss that restores
    // the link can only require an extra acknowledgment. The next durable
    // pending record takes precedence over any leftover link.
    try { await unlink(previous) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}
