// The relay as a program of its own, for the account that far-run.sh gives it. It isn't started by hand: far-run.sh
// (games/deploy) puts the firewall rule in first, and ends this program with the evening.
//
//   HAFA_FAR_SOCKET      the game server's private socket
//   HAFA_FAR_MESSENGER   the one address it calls
//   HAFA_FAR_KEY         the file with the key. The key itself is never in a setting, an argument or a line of the log

import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { startRelay } from './relay.mjs'

const MODE = 0o440
const MAX_BYTES = 200
const HOUSE_KEY = /^[A-Za-z0-9_-]{43,128}$/

// Only root can change the file, and nobody but this account can read it.
export function readKey(path, { uid = 0, gid = process.getegid() } = {}) {
  let file
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(file)
    if (stat.isFile() && stat.uid === uid && stat.gid === gid && (stat.mode & 0o7777) === MODE && stat.size <= MAX_BYTES) {
      const key = readFileSync(file, 'utf8').replace(/\n$/, '')
      if (HOUSE_KEY.test(key)) return key
    }
  } catch {} finally {
    if (file !== undefined) closeSync(file)
  }
  throw new Error('invalid-key-file')
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const report = what => process.stderr.write(`${new Date().toISOString()} ${what}\n`)
  try {
    const { HAFA_FAR_SOCKET: socketPath, HAFA_FAR_MESSENGER: messenger, HAFA_FAR_KEY: key } = process.env
    if (process.geteuid() === 0) throw new Error('never-as-root')
    const relay = startRelay({ socketPath, messenger, houseKey: readKey(key), report })
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
      relay.close()
      setTimeout(() => process.exit(0), 500) // The messenger still hears that it's over.
    })
  } catch (error) {
    report(/^[a-z-]+$/.test(error.message) ? error.message : 'relay-problem')
    process.exitCode = 1
  }
}
