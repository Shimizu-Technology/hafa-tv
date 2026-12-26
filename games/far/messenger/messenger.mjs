// The messenger: it stands between the pages of guests far away and the one program at home that calls it (relay.mjs).
// It lets a page with tonight's link knock, passes on what the house and its guests say, and knows nothing else.
// It writes nothing down. What it forgets, the relay tells it again.
//
// This file is only the rules, so that they run the same in a test, in games/try and in worker.mjs. A page's own lines
// are at the top of page/talk.js. A line from the relay:
//   { evening: { print, ms, in: [KEY] } }   first on every line, and again for a new link: the link's fingerprint, how long
//                                           the evening still goes on, and who has been let in. Answered with { ready: true }
//   { closed: true }                        the evening is over
//   { ping: n }                             answered with { pong: n }
//   { all: MESSAGE } { to: KEY, m: MESSAGE }     from evening.mjs, as they are
// To the relay go { from: KEY, m } and { from: KEY, line }, also as in evening.mjs.

import { createHash, randomBytes } from 'node:crypto'
import {
  EVENING_MS, GONE_MS, KEY, KNOCK_MS, MAX_KNOCKS, MAX_DRAWN_BYTES, MAX_SAID_AT_ONCE, MAX_SAID_A_SECOND, createLimit, hasExactly, isObject, isSaid, isWhole,
} from '../rules.mjs'

export const HELLO_MS = 5_000 // To say who they are, and for the house to come back.
export const SILENT_MS = 30_000 // A page says something every second, but one in the background may sleep.
export const HOUSE_SILENT_MS = 8_000
export const HOUSE_GONE_MS = GONE_MS // Then the evening is over here.
export const LATE_MS = 5_000 // So that the house says goodbye first.
export const LOOK_MS = 1_000
// How far behind a page may be with reading. It says how far it has come, and a page that doesn't comes back anew.
export const MARK_EVERY = 16 * 1024
export const BEHIND_MS = 2_000 // From here on only the newest picture of a live round waits for it.
export const UNREAD_MS = 10_000
// One visitor is one address on the internet. A family behind one is several people, but never everybody at the door.
export const MAX_LINES_OF_ONE = 8
export const MAX_KNOCKS_OF_ONE = MAX_KNOCKS - 1
export const MAX_COMES_AT_ONCE = 20
export const MAX_COMES_A_SECOND = 1
export const MAX_KNOCKED_AT_ONCE = 6
export const MAX_KNOCKED_A_SECOND = 0.2
export const MAX_OUTSIDE_LINES = 60 // Everybody together who isn't in.
const VISITOR_KEPT_MS = 60_000
const MAX_VISITORS = 5_000
const MAX_TEXT = MAX_DRAWN_BYTES + 200
const LINK = /^[\w-]{16,64}$/
const PRINT = /^[0-9a-f]{64}$/
const OUT = '{"out":true}'

const hashOf = text => createHash('sha256').update(text).digest('hex')
export const printOf = link => hashOf(`link ${link}`)
// The house's name for a guest. It says nothing about the secret in that guest's tab.
export const keyOf = seat => hashOf(`seat ${seat}`).slice(0, 32)

// Who comes to `path`: 'guest', 'house', or null for nobody we talk to. Without a long key there is no house.
export function whoComes({ path, isUpgrade, origin, own, authorization, houseKey }) {
  if (!isUpgrade) return null
  if (path === '/line') return origin === own ? 'guest' : null
  if (path !== '/house' || origin || typeof houseKey !== 'string' || houseKey.length < 43) return null
  return hashOf(authorization ?? '') === hashOf(`Bearer ${houseKey}`) ? 'house' : null
}

// One home has a whole /64 of the newer addresses, and could come from a new one each time.
export function visitorOf(address) {
  if (typeof address !== 'string' || !address.includes(':')) return String(address)
  const [head, tail] = address.toLowerCase().split('::').map(part => part.split(':').filter(Boolean))
  const mapped = (tail ?? head).at(-1)
  if (mapped?.includes('.')) return mapped
  const groups = tail === undefined ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail]
  return groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, '')).join(':')
}

const parse = text => { try { return JSON.parse(text) } catch { return undefined } }

// Both give what the other end says to hear(text), and say gone() when it's no longer there.
//   guest({ visitor, send, close })   null when this visitor has too many already
//   house({ send, close })            only for somebody whoComes() calls the house
export function createMessenger({
  now = () => performance.now(), secret = () => randomBytes(16).toString('hex'),
  every = (run, ms) => { const id = setInterval(run, ms); return () => clearInterval(id) },
} = {}) {
  let evening = null // { print, until, in: Set }
  let house = null
  let goneAt = null
  let stopLooking = null
  const lines = new Set() // Every page's line, the oldest first.
  const seats = new Map() // KEY -> the line of that guest's page
  const visitors = new Map()

  const toHouse = message => house?.send(JSON.stringify(message))
  const isIn = line => line.key !== null && evening !== null && evening.in.has(line.key)

  function awake() { stopLooking ??= every(look, LOOK_MS) }

  // ---- A guest's line

  function toLine(line, text) {
    line.send(text)
    line.unmarked += text.length
    if (line.mark !== null || line.unmarked < MARK_EVERY) return
    line.mark = secret()
    line.markedAt = now()
    line.unmarked = 0
    line.send(JSON.stringify({ mark: line.mark }))
  }

  // Every frame has the whole picture, so an old one that hasn't gone out is worth nothing.
  function toLineOrLater(line, text, isFrame) {
    const isBehind = line.mark !== null && now() - line.markedAt >= BEHIND_MS
    line.frame = isFrame && isBehind ? text : null
    if (line.frame === null) toLine(line, text)
  }

  // Only somebody who has read it knows it.
  function hasRead(line, mark) {
    if (line.mark === null || mark !== line.mark) return false
    line.mark = null
    const { frame } = line
    line.frame = null
    if (frame !== null) toLine(line, frame)
    return true
  }

  // The line is no more. The house hears it when it knew of it.
  function end(line, { last = null, tell = true } = {}) {
    if (!lines.delete(line)) return
    line.visitor.lines -= 1
    line.visitor.at = now()
    if (seats.get(line.key) === line) seats.delete(line.key)
    if (line.isKnown && tell) toHouse({ from: line.key, line: false })
    if (last !== null) line.send(last)
    line.close()
  }

  // No page of ours does this. Whoever was in gives up their seat with it.
  function throwOut(line) {
    if (isIn(line)) toHouse({ from: line.key, m: { do: { n: 0, type: 'leave' } } })
    end(line, { last: OUT, tell: !isIn(line) })
  }

  // Tonight's link, or somebody who's been let in, whatever link they came with.
  const isGood = ({ print, seat }) => evening !== null && (print === evening.print || (seat !== null && evening.in.has(keyOf(seat))))

  // Lets a page in as far as the door, or back to its seat, as soon as the house is there to hear of it.
  function settle(line) {
    // look() sends the others away, after as long as when nothing is open. So the answer gives nothing away, and a house
    // that is only just calling isn't missed.
    if (house === null || !isGood(line.hello)) return
    const { seat } = line.hello
    const key = seat === null ? null : keyOf(seat)
    const wasIn = key !== null && evening.in.has(key)
    const mine = seat ?? secret()
    const old = key === null ? undefined : seats.get(key)
    if (old) end(old, { last: '{"out":"elsewhere"}' })
    line.key = key ?? keyOf(mine)
    seats.set(line.key, line)
    toLine(line, JSON.stringify({ seat: mine }))
    if (!wasIn) return
    line.isKnown = true
    toLine(line, '{"in":true}')
    toHouse({ from: line.key, line: true })
  }

  function knock(line, m) {
    if (!line.visitor.knocks.take()) return // The page asks again by itself.
    const others = [...lines].filter(one => one !== line && one.visitor === line.visitor && one.isKnown && !isIn(one))
    const isFull = !line.isKnown && [...lines].filter(one => one.isKnown && !isIn(one)).length >= MAX_KNOCKS
    if (isFull || others.length >= MAX_KNOCKS_OF_ONE) return void toLine(line, '{"wait":"busy"}')
    if (!line.isKnown) line.knockedAt = now()
    line.isKnown = true
    toHouse({ from: line.key, m })
  }

  function hearGuest(line, text) {
    if (!lines.has(line)) return undefined
    line.heardAt = now()
    const m = typeof text === 'string' && text.length <= MAX_TEXT ? parse(text) : undefined
    if (line.hello === null) {
      const { link, seat } = hasExactly(m, ['hello']) && hasExactly(m.hello, ['link', 'seat']) ? m.hello : {}
      if (typeof link !== 'string' || !LINK.test(link) || !(seat === null || (typeof seat === 'string' && KEY.test(seat)))) return end(line, { last: OUT })
      line.hello = { print: printOf(link), seat }
      return settle(line)
    }
    if (line.key === null) return end(line, { last: OUT }) // Not a word before the answer.
    if (hasExactly(m, ['ping']) && isWhole(m.ping, 0, Infinity)) {
      return line.pings.take() ? toLine(line, JSON.stringify({ pong: m.ping })) : throwOut(line)
    }
    if (hasExactly(m, ['read'])) return hasRead(line, m.read) ? undefined : throwOut(line)
    if (!line.said.take() || !isSaid(m)) return throwOut(line)
    if (isIn(line)) return toHouse({ from: line.key, m })
    return Object.hasOwn(m, 'knock') ? knock(line, m) : throwOut(line)
  }

  function visitorNamed(name) {
    if (!visitors.has(name)) {
      if (visitors.size >= MAX_VISITORS) {
        const [idle] = [...visitors].find(([, { lines: open }]) => open === 0) ?? []
        if (idle === undefined) return null
        visitors.delete(idle)
      }
      visitors.set(name, {
        lines: 0, at: now(), comes: createLimit(MAX_COMES_AT_ONCE, MAX_COMES_A_SECOND, now),
        knocks: createLimit(MAX_KNOCKED_AT_ONCE, MAX_KNOCKED_A_SECOND, now),
      })
    }
    return visitors.get(name)
  }

  function guest({ visitor: name, send, close }) {
    const visitor = visitorNamed(name)
    if (visitor === null || visitor.lines >= MAX_LINES_OF_ONE || !visitor.comes.take()) return null
    const outside = [...lines].filter(line => !isIn(line))
    // The one that has been there longest without a knock goes. A real page comes back by itself.
    if (outside.length >= MAX_OUTSIDE_LINES) end(outside.find(line => !line.isKnown) ?? outside[0])
    const line = {
      visitor, send, close, hello: null, key: null, isKnown: false, knockedAt: 0, since: now(), heardAt: now(),
      mark: null, markedAt: 0, unmarked: 0, frame: null,
      said: createLimit(MAX_SAID_AT_ONCE, MAX_SAID_A_SECOND, now), pings: createLimit(10, 3, now),
    }
    visitor.lines += 1
    lines.add(line)
    awake()
    return { hear: text => hearGuest(line, text), gone: () => end(line) }
  }

  // ---- The house's line

  // Nobody is told goodbye: every page tries again, and gets its seat back when the house is there.
  function loseHouse() {
    house = null
    goneAt = now()
    for (const line of [...lines]) if (line.key !== null) end(line)
  }

  function endEvening() {
    evening = null
    // Who only has a link that's wrong hears it no earlier than ever, from look(): when an evening ends is nobody's business.
    for (const line of [...lines]) if (line.key !== null) end(line, { last: OUT, tell: false })
    const old = house
    house = null
    old?.close()
  }

  function begin(mine, said) {
    const { print, ms, in: keys } = said
    if (!hasExactly(said, ['print', 'ms', 'in']) || typeof print !== 'string' || !PRINT.test(print) || !isWhole(ms, 1, EVENING_MS)) return false
    if (!Array.isArray(keys) || keys.length > 100 || !keys.every(key => typeof key === 'string' && KEY.test(key))) return false
    if (house !== mine) {
      const old = house
      if (old) loseHouse()
      old?.close()
      house = mine
    }
    evening = { print, until: now() + ms + LATE_MS, in: new Set(keys) }
    mine.send('{"ready":true}')
    for (const line of [...lines]) {
      if (line.key === null) { if (line.hello) settle(line) } else if (!isIn(line)) end(line, { last: OUT })
    }
    return true
  }

  function toGuest(key, m) {
    if (m.in) evening.in.add(key)
    if (m.out) evening.in.delete(key)
    const line = seats.get(key)
    if (!line) return
    if (m.in) line.isKnown = true
    if (m.wait && !isIn(line)) line.isKnown = false // The house was full, and doesn't remember them.
    if (m.out) end(line, { last: JSON.stringify(m), tell: false })
    else toLineOrLater(line, JSON.stringify(m), false)
  }

  // False when it isn't a line from the list.
  function hearHouse(mine, text) {
    const said = typeof text === 'string' ? parse(text) : undefined
    if (hasExactly(said, ['evening']) && isObject(said.evening)) return begin(mine, said.evening)
    if (house !== mine) return false
    if (hasExactly(said, ['ping'])) mine.send(JSON.stringify({ pong: said.ping }))
    else if (hasExactly(said, ['closed'])) endEvening()
    else if (hasExactly(said, ['all']) && isObject(said.all)) {
      const all = JSON.stringify(said.all)
      for (const line of lines) if (isIn(line)) toLineOrLater(line, all, Object.hasOwn(said.all, 'frame'))
    } else if (hasExactly(said, ['to', 'm']) && isObject(said.m)) toGuest(said.to, said.m)
    else return false
    return true
  }

  function connectHouse({ send, close }) {
    const mine = { send, close, heardAt: now() }
    calling.add(mine)
    awake()
    const gone = () => {
      calling.delete(mine)
      if (house === mine) loseHouse()
    }
    return {
      hear(text) {
        if (!calling.has(mine)) return
        mine.heardAt = now()
        if (hearHouse(mine, text)) return
        gone()
        close()
      },
      gone,
    }
  }
  const calling = new Set()

  // ---- Every second while anybody is there

  function look() {
    const time = now()
    for (const one of [...calling]) {
      if (time - one.heardAt < HOUSE_SILENT_MS) continue
      calling.delete(one)
      if (house === one) loseHouse()
      one.close()
    }
    if (evening && (time >= evening.until || (house === null && time - goneAt >= HOUSE_GONE_MS))) endEvening()
    for (const line of [...lines]) {
      if (line.key !== null) {
        // The house has said so by then, if it ever heard the knock.
        if (line.isKnown && !isIn(line) && time - line.knockedAt >= KNOCK_MS + LATE_MS) end(line, { last: OUT })
        else if (time - line.heardAt >= SILENT_MS || (line.mark !== null && time - line.markedAt >= UNREAD_MS)) end(line)
      } else if (time - line.since >= HELLO_MS) end(line, { last: line.hello && !isGood(line.hello) ? OUT : null }) // A slow line's hello may still be on its way.
    }
    for (const [name, { lines: open, at }] of visitors) if (open === 0 && time - at >= VISITOR_KEPT_MS) visitors.delete(name)
    if (lines.size + visitors.size + calling.size > 0 || evening) return
    stopLooking?.()
    stopLooking = null
  }

  return {
    guest,
    house: connectHouse,
    look,
    counts: () => ({ lines: lines.size, seats: seats.size, visitors: visitors.size, isOpen: evening !== null, hasHouse: house !== null }),
  }
}
