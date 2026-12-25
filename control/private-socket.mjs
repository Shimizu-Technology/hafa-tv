// What the control server's two private sockets share: the TV service's (tv.mjs) and the
// game server's (games.mjs). Each file keeps its own words, limits and messages.
import { lstatSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SHARED_DIR_MODE } from '../published-manifest.mjs'

const SOCKET_MODE = 0o660

export function hasExactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const present = Object.keys(value)
  return present.length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

export function waitWithSignal(pending, signal) {
  if (!signal) return pending
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    pending.then(
      value => { signal.removeEventListener('abort', onAbort); resolvePromise(value) },
      error => { signal.removeEventListener('abort', onAbort); rejectPromise(error) }
    )
  })
}

// Both the folder and the socket must belong to the service, with nobody else let in and no links.
export function checkSocket({ dir, path, uid, gid }, lstat = lstatSync) {
  const ours = info => info.uid === uid && (gid === undefined || info.gid === gid)
  const folder = lstat(dir)
  if (realpathSync(dir) !== resolve(dir) || !folder.isDirectory() ||
      (folder.mode & 0o7777) !== SHARED_DIR_MODE || !ours(folder)) throw Error('invalid-socket-directory')
  const socket = lstat(path)
  if (!socket.isSocket() || (socket.mode & 0o7777) !== SOCKET_MODE || !ours(socket)) throw Error('invalid-socket')
}

// One connection per call. `admit` takes a place or throws, and returns how to give it back.
// `start` opens the connection and reports with finish(error, value), once.
export function privateSocket({ dir, name, uid, gid, unavailable, beforeConnect, lstat }) {
  const path = join(dir, name)
  const open = new Set()
  let closed = false

  function check() {
    if (closed) throw unavailable()
    try { checkSocket({ dir, path, uid, gid }, lstat) } catch { throw unavailable() }
  }

  async function call({ label, admit, start, timeoutMs, signal, recheck }) {
    if (signal?.aborted) throw signal.reason
    check()
    if (beforeConnect) {
      await waitWithSignal(Promise.resolve(beforeConnect(label)), signal)
      check()
    }
    recheck?.()
    const release = admit()
    return new Promise((resolvePromise, rejectPromise) => {
      let connection
      let done = false
      const onAbort = () => finish(signal.reason)
      const timer = setTimeout(() => finish(unavailable()), timeoutMs)
      function finish(error, value) {
        if (done) return
        done = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        open.delete(connection)
        connection?.destroy()
        release()
        if (error) rejectPromise(error)
        else resolvePromise(value)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        connection = start(path, finish)
        open.add(connection)
        connection.once('error', () => finish(unavailable()))
        connection.once('close', () => finish(unavailable()))
      } catch {
        finish(unavailable())
      }
    })
  }

  return {
    call,
    close() {
      closed = true
      for (const connection of open) connection.destroy()
      open.clear()
    }
  }
}

// The service's state, read once for every page that's watching. A read that began before an
// action is never kept, because it may show how things were before it.
// With `soonDown` a second read that fails a poll later is enough to say that nobody answers. One alone is a hiccup.
export function sharedState({ read, clock, pollMs, maxAgeMs, watchTtlMs, onDown, soonDown = false }) {
  let generation = 0
  let kept = null
  let reading = null
  let lastWatched = -Infinity
  let timer = null
  let closed = false
  let toldDown = false
  let missedSince = null
  let isDown = false

  function refresh() {
    if (closed) return Promise.resolve()
    if (reading) {
      if (reading.generation === generation) return reading.promise
      return reading.promise.then(() => {
        if (kept?.generation === generation && clock() - kept.at < pollMs) return
        return refresh()
      })
    }
    const mine = { generation }
    const at = clock()
    mine.promise = (async () => {
      try {
        const state = await read()
        if (!closed && mine.generation === generation) keep(state, at)
      } catch {
        missedSince ??= clock()
        if (soonDown && clock() - missedSince >= pollMs) isDown = true
        if (!closed && !toldDown) {
          toldDown = true
          onDown()
        }
      } finally {
        reading = null
      }
    })()
    reading = mine
    return mine.promise
  }

  function schedule() {
    if (closed || timer || clock() - lastWatched > watchTtlMs) return
    timer = setTimeout(() => {
      timer = null
      if (closed || clock() - lastWatched > watchTtlMs) return
      void refresh().finally(schedule)
    }, pollMs)
    timer.unref?.()
  }

  function keep(state, at = clock()) {
    if (closed) return
    kept = { state, at, generation }
    toldDown = false
    missedSince = null
    isDown = false
  }

  return {
    keep,
    // An action is about to be sent, or was answered. It returns how many times that has happened.
    changed() { return generation += 1 },
    get state() { return kept?.state ?? null },
    get at() { return kept?.at },
    // Changes the kept copy. Unless it's `current`, the next page to look still asks the service.
    patch(change, { current = true } = {}) {
      if (kept) kept = { ...kept, state: { ...kept.state, ...change }, ...(current && { generation }) }
    },
    forget() { kept = null },
    async latest({ signal, recheck } = {}) {
      lastWatched = clock()
      schedule()
      if (!kept || kept.generation < generation || clock() - kept.at >= pollMs) {
        recheck?.()
        await waitWithSignal(refresh(), signal)
      }
      if (!kept || isDown) return null
      const age = Math.max(0, clock() - kept.at)
      return age > maxAgeMs ? null : { state: kept.state, age }
    },
    close() {
      closed = true
      clearTimeout(timer)
      timer = null
    }
  }
}

export const clockFrom = now => now === Date.now ? () => Math.trunc(performance.now()) : now
