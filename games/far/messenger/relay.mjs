// The relay: the one program at home that talks to the messenger. It calls out, only while an evening is open, and
// nobody can call it. On the other side it has the game server's private socket (../link.mjs).
//
//   const relay = createRelay({ messenger, houseKey, tell, giveUp })
//   relay.hear(line)      a line from evening.mjs
//   relay.houseGone()     the game server isn't there. Then the evening is over
//   startRelay({ socketPath, messenger, houseKey })      the same with the real socket. It waits for the game server
//
// It makes the link, and only its fingerprint leaves the house. Everything from the messenger is looked at again here.
// One thing that isn't in the list ends the evening: our own messenger never sends it.
//
// service.mjs is this as a program of its own, which runs only while an evening is open (games/deploy/far-run.sh).

import { randomBytes } from 'node:crypto'
import { createConnection } from 'node:net'
import { KEY, MAX_GUESTS, MAX_KNOCKS, createLimit, hasExactly, isSaid } from '../rules.mjs'
import { printOf } from './messenger.mjs'

// A host may turn away a program that gives only its library's name. It's the same for every house.
const CALLER = 'hafa-far-relay/1.0'
const PING_MS = 2_000
const SILENT_MS = 8_000
const LOOK_MS = 500
const AGAIN_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000]
const HOUSE_AGAIN_MS = 3_000
const MAX_TEXT = 6 * 1024
const MAX_LINE_BYTES = 1024 * 1024
const MAX_UNSENT_BYTES = 1024 * 1024
const MAX_UNSENT_HOME_BYTES = 512 * 1024
// Who's in, who's at the door, and a few that the house and the messenger don't agree about yet. The messenger never
// lets more knock.
export const MAX_THERE = MAX_GUESTS + MAX_KNOCKS + 8
// All guests together. A line that stood still brings a few seconds at once.
const MAX_AT_ONCE = 1_200
const MAX_A_SECOND = 200

// Only encrypted, or on this computer.
export function addressOf(messenger) {
  const { protocol, hostname, origin, pathname, search, hash, username } = new URL(messenger)
  const isHere = protocol === 'http:' && hostname === '127.0.0.1'
  if ((protocol !== 'https:' && !isHere) || pathname !== '/' || search || hash || username) throw new Error('invalid-messenger')
  return origin
}

export function createRelay({
  messenger, houseKey, tell, giveUp = () => {}, report = () => {}, now = () => performance.now(), random = Math.random,
  secret = () => randomBytes(16).toString('hex'),
  open = (url, headers) => new WebSocket(url, { headers }),
  later = (run, ms) => { const id = setTimeout(run, ms); return () => clearTimeout(id) },
}) {
  const origin = addressOf(messenger)
  let evening = null // { link, endsAt, in: Set }
  let socket = null
  let isReady = false
  let tries = 0
  let stop = () => {}
  let heardAt = 0
  let pingedAt = 0
  let pings = 0
  let limit = null
  const there = new Set() // Whom the house believes to be there.

  const say = message => socket.send(JSON.stringify(message))
  const sayEvening = () => say({ evening: { print: printOf(evening.link), ms: Math.max(1, Math.round(evening.endsAt - now())), in: [...evening.in] } })

  function connect() {
    stop()
    const mine = open(`${origin.replace(/^http/, 'ws')}/house`, { Authorization: `Bearer ${houseKey}`, 'User-Agent': CALLER })
    socket = mine
    heardAt = pingedAt = now()
    limit = createLimit(MAX_AT_ONCE, MAX_A_SECOND, now)
    mine.onopen = () => { if (mine === socket) sayEvening() }
    mine.onmessage = ({ data }) => { if (mine === socket) hearMessenger(data) }
    // A line that was never made gives only the second of these.
    mine.onclose = mine.onerror = () => { if (mine === socket) lose() }
    stop = later(look, LOOK_MS)
  }

  function hangUp() {
    const old = socket
    socket = null
    isReady = false
    stop()
    try { old?.close() } catch {}
  }

  // The house goes on, and its guests are away until the line is back.
  function lose() {
    const wasReady = isReady
    hangUp()
    if (wasReady) {
      report('messengerLost')
      tell({ link: null })
    }
    for (const key of there) tell({ from: key, line: false })
    there.clear()
    if (!evening) return
    const wait = AGAIN_MS[Math.min(tries++, AGAIN_MS.length - 1)]
    stop = later(connect, wait * (0.75 + random() / 2))
  }

  function look() {
    const time = now()
    if (time - heardAt >= SILENT_MS || socket.bufferedAmount > MAX_UNSENT_BYTES) return void lose()
    if (isReady && time - pingedAt >= PING_MS) {
      pingedAt = time
      say({ ping: ++pings })
    }
    stop = later(look, LOOK_MS)
  }

  function wrong() {
    report('messengerBadLine')
    end()
    giveUp()
  }

  function hearMessenger(text) {
    heardAt = now()
    if (!limit.take()) return lose()
    let said
    try { said = typeof text === 'string' && text.length <= MAX_TEXT ? JSON.parse(text) : undefined } catch {}
    if (hasExactly(said, ['ready']) && said.ready === true) {
      if (!isReady) report('messengerReady')
      isReady = true
      tries = 0
      return tell({ link: `${origin}/#${evening.link}` })
    }
    if (!isReady) return wrong()
    if (hasExactly(said, ['pong'])) return undefined
    if (typeof said?.from !== 'string' || !KEY.test(said.from)) return wrong()
    if (hasExactly(said, ['from', 'line']) && typeof said.line === 'boolean') {
      if (!said.line) there.delete(said.from)
      else if (evening.in.has(said.from)) there.add(said.from)
      else return undefined // Taken out a moment ago.
    } else if (hasExactly(said, ['from', 'm']) && isSaid(said.m)) {
      if (Object.hasOwn(said.m, 'knock')) there.add(said.from)
    } else return wrong()
    if (there.size > MAX_THERE) return wrong()
    return tell(said)
  }

  function end() {
    evening = null
    there.clear()
    hangUp()
  }

  function hear(line) {
    if (line.open) {
      end()
      evening = { link: secret(), endsAt: now() + line.open.ms, in: new Set() }
      tries = 0
      return connect()
    }
    if (!evening) return undefined
    if (line.closed) {
      if (isReady) say(line)
      return end()
    }
    if (line.newLink) {
      evening.link = secret()
      if (isReady) sayEvening()
      return undefined
    }
    if (line.m?.in) evening.in.add(line.to)
    if (line.m?.out) {
      evening.in.delete(line.to)
      there.delete(line.to)
    }
    if (line.m?.wait === 'busy') there.delete(line.to) // Not even at the door.
    if (isReady) say(line)
    return undefined
  }

  return { hear, houseGone: end, state: () => ({ isOpen: evening !== null, isReady, there: there.size }) }
}

export function startRelay({ socketPath, report = () => {}, houseAgainMs = HOUSE_AGAIN_MS, ...options }) {
  let house = null
  let again = null
  let closed = false
  const relay = createRelay({
    ...options,
    report,
    tell(line) {
      if (!house?.writable) return
      house.write(`${JSON.stringify(line)}\n`)
      if (house.writableLength <= MAX_UNSENT_HOME_BYTES) return
      report('houseBehind') // It isn't listening any more. The evening is over.
      house.destroy()
    },
    giveUp: () => house?.destroy(),
  })

  function join() {
    const mine = createConnection(socketPath)
    let rest = Buffer.alloc(0)
    house = mine
    mine.on('data', chunk => {
      rest = Buffer.concat([rest, chunk])
      for (let at = rest.indexOf(0x0a); at !== -1; at = rest.indexOf(0x0a)) {
        const line = rest.subarray(0, at).toString()
        rest = rest.subarray(at + 1)
        let said
        try { said = JSON.parse(line) } catch { return mine.destroy() }
        relay.hear(said)
      }
      if (rest.length > MAX_LINE_BYTES) mine.destroy()
      return undefined
    })
    mine.on('connect', () => report('houseJoined'))
    mine.on('error', () => {})
    mine.on('end', () => mine.destroy())
    mine.on('close', () => {
      house = null
      relay.houseGone()
      if (!closed) again = setTimeout(join, houseAgainMs)
    })
  }
  join()

  return {
    state: relay.state,
    close() {
      closed = true
      clearTimeout(again)
      relay.houseGone()
      house?.destroy()
    },
  }
}
