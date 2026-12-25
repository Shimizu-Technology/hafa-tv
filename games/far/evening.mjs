// An evening with people who are far away: who knocked, who's in, what they say and what they get to see.
//
// It's closed until somebody opens it with open(), and there is nothing at home that calls that yet. While it's closed
// it looks at nothing and sends nothing.
//
// The other side is one program on this computer, at the socket in link.mjs. A line from it:
//   { from: KEY, m: { knock: { name, place, zone, avatar } } }        KEY is that program's name for a guest
//   { from: KEY, m: { do: { n, type, ... } } }                        one of the commands in SAYS
//   { from: KEY, m: { thumb: { round, n, x, y, button } } }           as in games/live/world.mjs
//   { from: KEY, m: { wave: 'heart' } }                               one of WAVES
//   { from: KEY, line: true } or { from: KEY, line: false }           their page is there, or isn't. For a new page in the place of
//                                                                   an old one that's still there: false, then true
// A line to it:
//   { open: { ms, names } } { closed: true }                          for the program itself
//   { all: MESSAGE }                                                  for every guest who's in
//   { to: KEY, m: MESSAGE }                                           for one of them, and nobody else
// A MESSAGE is one of:
//   in: true          let in                          out: why          'over' (the evening), 'removed', or true: not let in,
//                                                                       they left, or no reason is given
//   wait: why         no seat now: 'full', 'home' (a game for the living room), 'over' (no game on the TV), 'busy'
//   screen: {...}     what the TV shows               me: {...}         what their own phone shows
//   scene, frame      a live round's picture          note: {...}       for one phone, as in games/live/world.mjs
//   drawing, draw, clear                              wave: { id, what }
//   did: { n, ok, code?, reply? }                     the answer to their `do` number n
//
// What's in a view is decided in list.mjs. What a player from far away may do in the room, in seat.mjs.

import { randomBytes } from 'node:crypto'
import { COMMAND_PER_SEC_LIMIT } from '../http.mjs'
import { MAX_SEATS } from '../room.mjs'
import { cleanText, validateName } from '../packs.mjs'
import { clearFrom, drawingFrom, isShown, lineFrom, nameFor, noteFrom, phoneFrom, pictureFrom, replyFrom, screenFrom } from './pictures.mjs'
import { canSitDown } from './seat.mjs'

export const EVENING_MS = 3 * 60 * 60_000
export const MAX_GUESTS = 4
export const MAX_KNOCKS = 3
export const KNOCK_MS = 2 * 60_000
export const MAX_PLACE_LETTERS = 20
export const MAX_SAID_BYTES = 1024
export const MAX_DRAWN_BYTES = 4 * 1024
export const MAX_SAID_A_SECOND = 25
export const MAX_SAID_AT_ONCE = 75 // A line that stops for a moment brings everything together. Over time it's never more.
// From everybody together who isn't in: knocks, and whatever else. More than that isn't looked at and gets no answer.
export const MAX_OUTSIDE_A_SECOND = 2
export const MAX_OUTSIDE_AT_ONCE = 20
export const MAX_BACK_A_SECOND = 0.5 // How often a guest who's in can come back. Everybody at home sees each time.
export const MAX_BACK_AT_ONCE = 5
export const WAVES = Object.freeze(['wave', 'heart', 'laugh', 'star'])
export const WAVE_GAP_MS = 1_000
export const WAVE_ON_TV_MS = 3_000
export const MAX_WAVES_ON_TV = 3
const LOOK_AGAIN_MS = 1_000

const KEY = /^[0-9a-f]{32}$/

// What a guest can say to the room, with exactly these fields. The room looks at what's in them.
export const SAYS = Object.freeze({
  'set-name': ['name'],
  answer: ['stage', 'choice'],
  'draw-batch': ['stage', 'seq', 'ops'],
  'draw-clear': ['stage'],
  act: ['stage', 'action', 'fields'],
  leave: [],
})

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isWhole = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max
const hasExactly = (value, names) =>
  isObject(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8')

function isZone(value) {
  if (typeof value !== 'string' || !/^[A-Za-z][\w+/-]{0,63}$/.test(value)) return false
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: value }))
  } catch {
    return false
  }
}

function readKnock(said) {
  if (!hasExactly(said, ['name', 'place', 'zone', 'avatar'])) return null
  const { ok, name } = validateName(said.name)
  const place = said.place === null || said.place === '' ? null : cleanText(said.place, MAX_PLACE_LETTERS)
  if (!ok || name === null || (place === null && said.place)) return null
  if (said.zone !== null && !isZone(said.zone)) return null
  if (said.avatar !== null && (typeof said.avatar !== 'string' || said.avatar.length > 40)) return null
  return { name, place, zone: said.zone, avatar: said.avatar }
}

function readThumb(said) {
  if (!hasExactly(said, ['round', 'n', 'x', 'y', 'button'])) return null
  const { round, n, x, y, button } = said
  const thumb = (x === null && y === null) || (isWhole(x, -100, 100) && isWhole(y, -100, 100))
  return thumb && isWhole(round, 1, Infinity) && isWhole(n, 1, Infinity) && isWhole(button, 0, Infinity) ? { round, n, x, y, button } : null
}

function readDo(said) {
  if (!isObject(said) || typeof said.type !== 'string' || !Object.hasOwn(SAYS, said.type)) return null
  if (!hasExactly(said, ['n', 'type', ...SAYS[said.type]]) || !isWhole(said.n, 0, Infinity)) return null
  const { n, ...command } = said
  return { n, command }
}

// So many at once, and so many a second over time. A clock that goes back gives nothing and takes nothing.
export function createLimit(atOnce, aSecond, now) {
  let used = 0
  let at = now()
  return {
    // Is there room for one more? Then it's counted.
    take() {
      const time = now()
      used = Math.max(0, used - Math.max(0, time - at) * aSecond / 1_000)
      at = time
      if (used + 1 > atOnce) return false
      used += 1
      return true
    },
  }
}

// Without the times that only run down.
const signature = view => JSON.stringify(view, (name, value) => (name === 'timeLeftMs' || name === 'drawTimeLeftMs' ? undefined : value))

// send(line)       one line as JSON for the program at the socket
// isUp()           is it there?
// onProblem(error) something here went wrong. The evening is over then, and the games at home go on
export function createEvening({
  hub, now = () => performance.now(), random = Math.random, send, isUp = () => true, onProblem = () => {}, autoTimer = true,
  newConnection = () => randomBytes(16).toString('hex'),
}) {
  let phase = 'closed' // 'waiting' until a game with family photos is over, 'open', or 'broken' until it's cleaned up
  let endsAt = null
  let names = false
  let nextGuest = 1
  let timer = null
  let lastScreen = null
  let waves = [] // When the newest ones went up on the TV.
  const guests = new Map() // KEY -> guest
  // The keys nobody wants to hear from again this evening. Only the owner's own yes or no brings one in here, so nobody
  // else can make it longer.
  const done = new Set()
  const outside = createLimit(MAX_OUTSIDE_AT_ONCE, MAX_OUTSIDE_A_SECOND, now)

  const say = line => send(JSON.stringify(line))
  const tell = (guest, m) => say({ to: guest.key, m })
  const room = () => hub.getRoom()
  const isIn = guest => guest.isIn
  const listIn = () => [...guests.values()].filter(isIn)
  const isWatching = guest => guest.isIn && guest.connection !== null && guest.playerId !== null

  const { thumb: moveThumb, letGo, newWatcher, isLive, toTv } = hub.letFarIn({
    watching: () => safely(() => phase === 'open' && isShown(room().getState()) && listIn().some(isWatching)) ?? false,
    picture: (event, json) => safely(() => {
      const picture = pictureFrom(room().getState(), event, json)
      if (picture !== null) send(`{"all":{"${event}":${picture}}}`)
    }),
    note: (id, json) => safely(() => {
      const guest = listIn().find(({ playerId }) => playerId === id)
      const note = phase === 'open' && guest && isWatching(guest) ? noteFrom(room().getState(), json) : null
      if (note === null) return false
      send(`{"to":"${guest.key}","m":{"note":${note}}}`)
      return true
    }) ?? false,
    published: (events, time) => safely(() => published(events, time)),
    newRoom: () => safely(newRoom),
  })

  // Whatever goes wrong here ends the evening and nothing else.
  function safely(run) {
    try {
      return run()
    } catch (error) {
      if (phase === 'broken') return undefined
      phase = 'broken'
      onProblem(error)
      return undefined
    }
  }

  // ---- What they get to see

  function published(events, time) {
    if (phase !== 'open') return
    if (!room()) {
      for (const guest of listIn()) {
        Object.assign(guest, { playerId: null, connection: null })
        keepWaiting(guest)
      }
      return
    }
    for (const { type, playerId } of events) {
      const guest = type === 'player-removed' && listIn().find(one => one.playerId === playerId)
      if (guest) showOut(guest, { why: 'removed' })
    }
    const watching = listIn().filter(isWatching)
    if (watching.length === 0) {
      lastScreen = null
      return
    }
    const state = room().getState()
    for (const event of events) {
      const [kind, line] = event.type === 'draw-batch' ? ['draw', lineFrom(state, event)]
        : event.type === 'draw-cleared' ? ['clear', clearFrom(state, event)] : []
      if (line) say({ all: { [kind]: line } })
    }
    const screen = screenOf(state, time)
    const now = signature(screen)
    if (now !== lastScreen) say({ all: { screen } })
    lastScreen = now
    for (const guest of watching) showPhone(guest, state, time)
  }

  // The TV opened the games again. It's told before anybody can start one.
  function newRoom() {
    if (phase !== 'open') return
    for (const guest of listIn()) Object.assign(guest, { playerId: null, connection: null })
    lastScreen = null
    if (!room()) return
    hub.dispatch({ type: 'far', open: true })
    for (const guest of listIn().filter(needsSeat)) sitDown(guest)
  }

  const tvView = time => room().view({ role: 'tv' }, time)
  const screenOf = (state, time) => screenFrom(state, tvView(time), nameFor(state, names))

  function showPhone(guest, state, time, always = false) {
    const me = phoneFrom(state, room().view({ role: 'player', playerId: guest.playerId }, time), nameFor(state, names))
    const now = signature(me)
    if (always || now !== guest.lastPhone) tell(guest, { me })
    guest.lastPhone = now
  }

  // Everything there is, for a page that has just come.
  function showAll(guest) {
    const time = Math.max(room().getState().lastNow, now())
    const state = room().getState()
    tell(guest, { screen: screenOf(state, time) })
    const drawing = drawingFrom(state, tvView(time))
    if (drawing) tell(guest, { drawing })
    showPhone(guest, state, time, true)
    newWatcher()
  }

  function keepWaiting(guest) {
    const state = room()?.getState()
    const why = !state ? 'over' : !canSitDown(state) ? 'home' : 'full'
    if (guest.waits !== why) tell(guest, { wait: why })
    guest.waits = why
  }

  // ---- Their seats

  const tokenOf = guest => `far:${guest.key}`

  function sitDown(guest) {
    const state = room()?.getState()
    if (!state || !canSitDown(state)) return keepWaiting(guest)
    const connectionId = newConnection()
    if (guest.playerId === null) {
      const free = state.avatars.filter(id => !state.players.some(({ avatar }) => avatar === id))
      if (state.players.length >= MAX_SEATS) return keepWaiting(guest)
      const avatar = free.includes(guest.avatar) ? guest.avatar : free[Math.floor(random() * free.length)]
      const { ok, code, reply } = hub.dispatch({ type: 'join', code: state.code, tokenHash: tokenOf(guest), avatar, connectionId, far: true })
      if (code === 'player-removed') return showOut(guest, { why: 'removed' }) // In this room's earlier evening. It never takes them back.
      if (!ok) return keepWaiting(guest)
      hub.dispatch({ type: 'set-name', tokenHash: tokenOf(guest), name: guest.name })
      guest.playerId = reply.playerId
      guest.avatar = avatar
    } else if (!hub.dispatch({ type: 'connect', tokenHash: tokenOf(guest), connectionId }).ok) return keepWaiting(guest)
    guest.connection = connectionId
    guest.waits = null
    showAll(guest)
  }

  const needsSeat = guest => guest.isIn && guest.line &&
    !room()?.getState().players.some(player => player.id === guest.playerId && player.connected)

  function getUp(guest) {
    guest.connection = null
    if (guest.playerId === null || !room()) return
    letGo(guest.playerId)
    hub.dispatch({ type: 'disconnect', tokenHash: tokenOf(guest) })
  }

  // They're out. Only somebody who was in hears why, and only when it was the family's doing.
  function showOut(guest, { forGood = guest.isIn, why = true } = {}) {
    guests.delete(guest.key)
    if (forGood) done.add(guest.key)
    tell(guest, { out: guest.isIn ? why : true })
  }

  function sendAway(guest, options) {
    showOut(guest, options)
    if (guest.playerId !== null && room()) hub.dispatch({ type: 'leave', tokenHash: tokenOf(guest) })
  }

  // ---- What they say

  function tooMuch(guest, m) {
    const time = now()
    if (Math.abs(time - guest.since) >= 1_000) Object.assign(guest, { since: time, commands: 0 })
    const most = m?.do?.type === 'draw-batch' ? MAX_DRAWN_BYTES : MAX_SAID_BYTES
    return !guest.said.take() || bytes(m) > most
  }

  function knock(key, said) {
    const profile = bytes(said) <= MAX_SAID_BYTES ? readKnock(said) : null
    if (profile === null) return say({ to: key, m: { out: true } })
    if ([...guests.values()].filter(guest => !guest.isIn).length >= MAX_KNOCKS) return say({ to: key, m: { wait: 'busy' } })
    guests.set(key, {
      key, id: `g${nextGuest++}`, ...profile, isIn: false, there: true, line: true, knockedAt: now(), playerId: null, connection: null, waits: null,
      lastPhone: null, since: -Infinity, commands: 0,
      said: createLimit(MAX_SAID_AT_ONCE, MAX_SAID_A_SECOND, now), back: createLimit(MAX_BACK_AT_ONCE, MAX_BACK_A_SECOND, now),
    })
    return undefined
  }

  // Returns whether it was something a guest's own page says.
  function hear(guest, m) {
    if (!isObject(m) || Object.keys(m).length !== 1) return false
    if (Object.hasOwn(m, 'knock')) return true // Once is enough.
    if (!guest.isIn) return false
    if (Object.hasOwn(m, 'thumb')) {
      const thumb = readThumb(m.thumb)
      if (thumb && isWatching(guest)) moveThumb(guest.playerId, guest.connection, thumb)
      return thumb !== null
    }
    if (Object.hasOwn(m, 'wave')) {
      if (!WAVES.includes(m.wave)) return false
      if (isWatching(guest)) wave(guest.playerId, m.wave)
      return true
    }
    const said = Object.hasOwn(m, 'do') ? readDo(m.do) : null
    if (said === null) return false
    const { n, command } = said
    if (command.type === 'leave') {
      sendAway(guest, { forGood: false })
      return true
    }
    if (!isWatching(guest)) {
      tell(guest, { did: { n, ok: false, code: 'not-now' } })
      return true
    }
    // As many as a phone at home, and lines of a drawing don't count.
    if (!command.type.startsWith('draw-') && ++guest.commands > COMMAND_PER_SEC_LIMIT) {
      tell(guest, { did: { n, ok: false, code: 'slow-down' } })
      return true
    }
    const { game, games } = room().getState()
    const result = hub.dispatch({ ...command, tokenHash: tokenOf(guest) })
    if (command.type === 'set-name' && result.ok) guest.name = result.reply.name
    tell(guest, { did: { n, ...replyFrom(games.get(game?.kind), command.type, result) } })
    return true
  }

  // One line from the program at the socket. False when it isn't one at all.
  function receive(line) {
    if (!isObject(line) || typeof line.from !== 'string' || !KEY.test(line.from)) return false
    const { from: key } = line
    const isLine = hasExactly(line, ['from', 'line']) && typeof line.line === 'boolean'
    if (!isLine && !hasExactly(line, ['from', 'm'])) return false
    safely(() => {
      const guest = guests.get(key)
      if (!isLine && !guest?.isIn && !outside.take()) return
      if (phase !== 'open' || done.has(key)) {
        if (!isLine) say({ to: key, m: { out: true } })
      } else if (isLine) {
        if (guest) lineIs(guest, line.line)
      } else if (!guest) {
        if (hasExactly(line.m, ['knock'])) knock(key, line.m.knock)
        else say({ to: key, m: { out: true } })
      } else if (tooMuch(guest, line.m) || !hear(guest, line.m)) sendAway(guest)
    })
    return true
  }

  function lineIs(guest, there) {
    if (!guest.isIn) {
      if (!there) guests.delete(guest.key)
      return
    }
    guest.there = there
    if (there) return void comeBack(guest)
    if (!guest.line) return
    guest.line = false
    guest.waits = null
    getUp(guest)
  }

  // Who comes and goes too often counts as away until it's calmer. look() tries again.
  function comeBack(guest) {
    if (guest.line || !guest.back.take()) return
    guest.line = true
    guest.waits = null
    sitDown(guest)
  }

  // Somebody waves, from far away or at home. Not while thumbs are steering.
  function wave(playerId, what) {
    const state = room()?.getState()
    const time = now()
    const player = state?.players.find(({ id }) => id === playerId)
    if (phase !== 'open' || !player || !WAVES.includes(what) || isLive()) return { ok: false, code: 'not-now' }
    waves = waves.filter(({ at }) => time - at < WAVE_ON_TV_MS)
    if (waves.length >= MAX_WAVES_ON_TV || waves.some(({ id, at }) => id === playerId && time - at < WAVE_GAP_MS)) {
      return { ok: false, code: 'too-soon' }
    }
    waves.push({ id: playerId, at: time })
    toTv('wave', { id: playerId, what })
    say({ all: { wave: { id: playerId, what } } })
    return { ok: true }
  }

  // ---- For the owner

  const no = code => ({ ok: false, code })
  const OK = Object.freeze({ ok: true })

  function open({ names: showNames = false } = {}) {
    if (phase !== 'closed') return no('already')
    if (typeof showNames !== 'boolean') return no('invalid')
    if (!isUp()) return no('no-line')
    names = showNames
    phase = 'waiting'
    look()
    return { ok: true, waits: phase === 'waiting' }
  }

  function openNow() {
    if (room() && !hub.dispatch({ type: 'far', open: true }).ok) return
    phase = 'open'
    endsAt = now() + EVENING_MS
    say({ open: { ms: EVENING_MS, names } })
  }

  function close() {
    if (phase === 'closed') return OK
    phase = 'closed'
    endsAt = null
    names = false
    lastScreen = null
    waves = []
    clearTimeout(timer)
    timer = null
    for (const guest of [...guests.values()]) sendAway(guest, { why: 'over' })
    done.clear()
    if (room()) hub.dispatch({ type: 'far', open: false })
    say({ closed: true })
    return OK
  }

  const byId = id => [...guests.values()].find(guest => guest.id === id)

  function letIn(id) {
    const guest = byId(id)
    if (phase !== 'open' || !guest || guest.isIn) return no('unknown')
    if (listIn().length >= MAX_GUESTS) return no('full')
    guest.isIn = true
    tell(guest, { in: true })
    safely(() => sitDown(guest))
    return OK
  }

  // Not let in, or removed.
  function remove(id) {
    const guest = byId(id)
    if (!guest) return no('unknown')
    if (guest.playerId !== null && room()) {
      const { playerId } = guest
      showOut(guest, { why: 'removed' })
      hub.dispatch({ type: 'operator-remove', targetPlayerId: playerId })
    } else showOut(guest, { forGood: true, why: 'removed' })
    return OK
  }

  function showNames(show) {
    if (phase !== 'open' || typeof show !== 'boolean') return no('not-now')
    names = show
    hub.dispatch({ type: 'tick' }) // Everybody gets the new picture.
    return OK
  }

  function state() {
    const time = now()
    const about = ({ id, name, place, zone, playerId, line }) => ({ id, name, place, zone, playerId, line })
    return {
      phase,
      msLeft: endsAt === null ? null : Math.max(0, endsAt - time),
      names,
      knocks: [...guests.values()].filter(guest => !guest.isIn).map(about),
      guests: listIn().map(about),
    }
  }

  // ---- Every second while it's open, and at once for a new room

  function look() {
    clearTimeout(timer)
    timer = null
    if (phase === 'broken') return void close()
    if (phase === 'closed') return undefined
    safely(() => {
      if (phase === 'waiting') openNow()
      if (phase !== 'open') return
      const time = now()
      if (time >= endsAt) {
        close()
        return
      }
      for (const guest of [...guests.values()]) {
        if (!guest.isIn && time - guest.knockedAt >= KNOCK_MS) showOut(guest, { forGood: false })
        else if (guest.isIn && guest.there && !guest.line) comeBack(guest)
        else if (needsSeat(guest)) sitDown(guest)
      }
    })
    if (autoTimer && phase !== 'closed') {
      timer = setTimeout(look, LOOK_AGAIN_MS)
      timer.unref?.()
    }
    return undefined
  }

  return { open, close, letIn, remove, showNames, state, wave, receive, look }
}
