// A pass takes one phone into the room without its four letters. The control page's server asks for one over its
// private socket, for a phone that's signed in there. It's a secret nobody can guess, for this room only. It works
// once, and not for long.
//
// `holder` is what the control server calls that phone: a word that says nothing here, and is only good for asking
// later which seat the phone has. A pass without one is for a guest, whoever scans it. `home` is the address of the
// control page, for the way back. It comes from that server's own settings. `runs` says that this phone may run games,
// so it's the one that chooses.

import { createHash, randomBytes } from 'node:crypto'

export const PASS_MS = 60_000
export const MAX_PASSES = 12
export const PASS_RE = /^[A-Za-z0-9_-]{32}$/ // 24 random bytes
export const HOLDER_RE = /^[0-9a-f]{32}$/

const digest = pass => createHash('sha256').update(pass).digest('hex')

// Only the address of a page: https, a name, maybe a port, and nothing after it.
export function isHomeAddress(value) {
  if (typeof value !== 'string' || value.length > 300) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && `${url.origin}/` === value
  } catch {
    return false
  }
}

export function createPasses({ now, newPass = () => randomBytes(24).toString('base64url') }) {
  let open = new Map() // what a pass digests to -> { room, holder, home, runs, until }
  let seats = { room: null, of: new Map() } // holder -> the cookie's digest that took a seat with its pass

  function tidy() {
    const time = now()
    for (const [key, { until }] of open) if (until <= time) open.delete(key)
  }

  return {
    give(room, holder, home, runs = false) {
      tidy()
      // One phone needs one pass. A guest's code may still be in somebody's camera, so those stay.
      if (holder) for (const [key, pass] of open) if (pass.holder === holder) open.delete(key)
      while (open.size >= MAX_PASSES) open.delete(open.keys().next().value)
      const pass = newPass()
      open.set(digest(pass), { room, holder, home, runs, until: now() + PASS_MS })
      return pass
    },
    // What it's for, without using it up. Null for one that's unknown, used, too old or for an earlier room.
    look(pass, room) {
      tidy()
      const found = typeof pass === 'string' && PASS_RE.test(pass) ? open.get(digest(pass)) : null
      return found && found.room === room ? found : null
    },
    // Whether a page at this origin has just asked for a pass.
    isHome(origin) {
      tidy()
      return [...open.values()].some(({ home }) => home === origin + '/')
    },
    use(pass, tokenHash) {
      const key = digest(pass)
      const { room, holder } = open.get(key)
      open.delete(key)
      if (!holder) return
      if (seats.room !== room) seats = { room, of: new Map() }
      seats.of.set(holder, tokenHash)
    },
    // Which cookie each phone came in with, in this room.
    holders: room => (seats.room === room ? seats.of : new Map()),
  }
}
