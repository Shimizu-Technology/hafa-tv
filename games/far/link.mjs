// The private socket `far.sock`, for the one program on this computer that talks to people far away. The game server
// itself never does. Lines of JSON in both directions: evening.mjs says which.
//
// The folder and the socket are checked and made as for the control server. One connection at a time. When it ends,
// or says something that isn't a line from the list, the evening is over.
//
// That program needn't run while nobody plays from far away. owner.open() makes the file `open` beside the socket and waits
// until it's there. The file goes when the evening is over. games/deploy/far-run.sh is what looks at it.

import { once } from 'node:events'
import { lstatSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { StartupError } from '../../lan-tls.mjs'
import { hasNoAcl, probeSocketLive, removeOwnStaleSocket, verifyControlDirectory } from '../control-link.mjs'
import { createEvening } from './evening.mjs'
import { createLimit } from './rules.mjs'

export const FAR_SOCKET_NAME = 'far.sock'
export const FAR_OPEN_NAME = 'open'
export const OPEN_MS = 30_000 // launchd starts a program that has just ended only after ten seconds, and the firewall is tried first.
export const MAX_LINE_BYTES = 5 * 1024
export const MAX_UNSENT_BYTES = 1024 * 1024
// Far more than four guests with a thumb down need, and little enough to cost the round at home nothing. The rest waits
// its turn, unread.
export const MAX_LINES_A_SECOND = 500
export const MAX_LINES_AT_ONCE = 150
const READ_ON_MS = 20
const SOCKET_MODE = 0o660
const SOCKET_UMASK = 0o117

const decoder = new TextDecoder('utf-8', { fatal: true })
function parse(line) {
  try {
    return JSON.parse(decoder.decode(line))
  } catch {
    return undefined
  }
}

// A folder or socket that isn't right is named by its own code.
async function checked(run) {
  try {
    return await run()
  } catch (error) {
    if (error instanceof StartupError) throw new StartupError(error.message.replace('control', 'far'))
    throw error
  }
}

export async function startFarLink({
  dir, hub, report = () => {}, expectedUid = process.geteuid(), statFn = lstatSync, unlinkFn = unlinkSync, checkNoAcl = hasNoAcl,
  probeFn = probeSocketLive, openMs = OPEN_MS, ...options
}) {
  await checked(() => verifyControlDirectory(dir, { expectedUid, statFn, checkNoAcl }))
  const socketPath = join(dir, FAR_SOCKET_NAME)
  await checked(() => removeOwnStaleSocket(socketPath, { expectedUid, statFn, unlinkFn, probeFn }))

  const openPath = join(dir, FAR_OPEN_NAME)
  const notWanted = () => rmSync(openPath, { force: true })
  notWanted() // From a server that was killed. No evening goes on after a restart.

  let line = null // The one connection.
  let closed = false
  let cameTo = null // While owner.open() waits for it.

  const evening = createEvening({
    ...options,
    hub,
    isUp: () => line !== null,
    onClosed: notWanted,
    send(text) {
      if (line === null || line.destroyed || !line.writable) return
      line.write(`${text}\n`)
      if (line.writableLength > MAX_UNSENT_BYTES) hangUp(line, 'farLinkBehind')
    },
  })

  // The evening ends when the socket says that it's closed, and never in the middle of something it's doing.
  function hangUp(socket, why) {
    report(why)
    socket.destroy()
  }

  function listen(socket) {
    if (closed || line !== null) return void socket.destroy()
    line = socket
    report('farLinkConnected')
    cameTo?.()
    let rest = Buffer.alloc(0)
    let waiting = null
    const limit = createLimit(MAX_LINES_AT_ONCE, MAX_LINES_A_SECOND, () => performance.now())
    function read() {
      waiting = null
      for (let end = rest.indexOf(0x0a); end !== -1; end = rest.indexOf(0x0a)) {
        if (!limit.take()) {
          socket.pause()
          waiting = setTimeout(read, READ_ON_MS)
          return undefined
        }
        const said = end < MAX_LINE_BYTES ? parse(rest.subarray(0, end)) : undefined
        rest = rest.subarray(end + 1)
        if (said === undefined || !evening.receive(said)) return hangUp(socket, 'farLinkBadLine')
        if (socket.destroyed) return undefined
      }
      if (rest.length >= MAX_LINE_BYTES) return hangUp(socket, 'farLinkBadLine')
      socket.resume()
      return undefined
    }
    socket.on('data', chunk => {
      rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk])
      if (waiting === null) read()
    })
    socket.on('end', () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      clearTimeout(waiting)
      line = null
      evening.close('no-line')
      if (!closed) report('farLinkDisconnected')
    })
    return undefined
  }

  // ---- For the owner: evening.mjs, and before it the time until the program is there

  const no = code => ({ ok: false, code })
  let isLeft = false // They closed it again before it was open.

  function open(asked = {}) {
    if (closed) return no('no-line')
    if (cameTo !== null || evening.state().phase !== 'closed') return no('already')
    if (typeof (asked.names ?? false) !== 'boolean') return no('invalid')
    try {
      writeFileSync(openPath, '', { flag: 'w', mode: 0o640 })
    } catch {
      return no('no-line')
    }
    isLeft = false
    line?.destroy() // From the evening before, and about to end. Whoever comes now has seen the file.
    const timer = setTimeout(() => cameTo(), openMs)
    cameTo = () => {
      clearTimeout(timer)
      cameTo = null
      if (closed || isLeft || !evening.open(asked).ok) notWanted()
    }
    return { ok: true }
  }

  const owner = {
    open,
    close() {
      isLeft = true
      cameTo?.()
      return evening.close()
    },
    state() {
      const state = evening.state()
      if (cameTo !== null) return { ...state, phase: 'opening', ended: null }
      return state.phase === 'broken' ? { ...state, phase: 'closed', ended: 'problem' } : state // It's over within a second.
    },
    letIn: evening.letIn,
    remove: evening.remove,
    newLink: evening.newLink,
    showNames: evening.showNames,
  }

  const server = createServer(listen)

  let closing = null
  function close() {
    closing ??= new Promise(resolve => {
      closed = true
      cameTo?.()
      evening.close()
      notWanted()
      line?.destroy()
      if (server.listening) server.close(() => resolve())
      else resolve()
    })
    return closing
  }

  const invalid = () => new StartupError('invalid-far-socket')
  try {
    // listen() makes the socket file before it returns, so no other code ever runs under this mask.
    const before = process.umask(SOCKET_UMASK)
    try {
      server.listen(socketPath)
    } finally {
      process.umask(before)
    }
    await once(server, 'listening')
    const stat = statFn(socketPath)
    if (stat.isSymbolicLink?.() || !stat.isSocket() || stat.uid !== expectedUid || (stat.mode & 0o7777) !== SOCKET_MODE) throw invalid()
  } catch {
    await close()
    throw invalid()
  }

  return { socketPath, evening, owner, close }
}
