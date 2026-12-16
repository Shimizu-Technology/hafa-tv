// One supervisor owns this journal in its private application data directory.
import { open, readFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export function journal(directory) {
  const path = join(directory, 'recovery.json')
  return {
    async load() {
      let data
      try {
        data = await readFile(path, 'utf8')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        return null
      }
      // Only a missing file means first use. Corrupt content must trigger recovery.
      try { return JSON.parse(data) ?? {} } catch { return {} }
    },

    async save(value) {
      const tmp = join(directory, randomUUID() + '.tmp')
      const file = await open(tmp, 'wx', 0o600)
      try {
        try {
          await file.writeFile(JSON.stringify(value))
          await file.sync()
        } finally {
          await file.close()
        }
        await rename(tmp, path)
      } catch (error) {
        await unlink(tmp).catch(() => {})
        throw error
      }
      const dir = await open(directory, 'r')
      try { await dir.sync() } finally { await dir.close() }
    }
  }
}
