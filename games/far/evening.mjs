// An evening with people who are far away: who knocked, who's in, what they say and what they get to see.
//
// It's closed until an owner opens it (`owner` in link.mjs), and no page at home asks for that yet. While it's closed
// it looks at nothing and sends nothing.
//
// The other side is one program on this computer, at the socket in link.mjs. A line from it:
//   { from: KEY, m: { knock: { name, place, zone, avatar } } }        KEY is that program's name for a guest
//   { from: KEY, m: { do: { n, type, ... } } }                        one of the commands in SAYS
//   { from: KEY, m: { thumb: { round, n, x, y, button } } }           as in games/live/world.mjs
//   { from: KEY, m: { wave: 'heart' } }                               one of WAVES
//   { from: KEY, line: true } or { from: KEY, line: false }           their page is there, or isn't. For a new page in the place of
//                                                                   an old one that's still there: false, then true
//   { link: 'https://…/#…' }                                        the address to share now, or null while the line is down
// A line to it:
//   { open: { ms, names } } { closed: true }                          for the program itself
//   { newLink: true }                                                 the old address is worth nothing from now on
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
// What the house hears of them goes to the TV and the phones at home by itself, beside their views. Nothing of it is
// there without a guest, so without one everything is as in a house that never opens:
//   TV:      guests  { waves, hello, guests: [{ id, place, time }] }   hello: whose name stands there big now, or null
//            wave    { id, what }
//   phones:  waves   { on, guest, evening }                            whether the button for waving back is there. While it is,
//                                                                      also who came last, for whoever has that name in their
//                                                                      view, and another word every evening
// When there's room for a wave or a hello is in pauses.mjs.
//
// What's in a view is decided in list.mjs. What a player from far away may do in the room, in seat.mjs.

import { randomBytes } from 'node:crypto'
import { COMMAND_PER_SEC_LIMIT } from '../http.mjs'
import { MAX_SEATS } from '../room.mjs'
import { cleanText, validateName } from '../packs.mjs'
import { createClock } from './clock.mjs'
import { pauseOf, stepOf } from './pauses.mjs'
import { everyone } from '../who.mjs'
import { clearFrom, drawingFrom, isShown, lineFrom, nameFor, noteFrom, phoneFrom, pictureFrom, replyFrom, screenFrom } from './pictures.mjs'
import { canSitDown, isFar } from './seat.mjs'
import {
  EVENING_MS, GONE_MS, HELLO_AGAIN_MS, HELLO_LEAST_MS, HELLO_MS, KEY, KNOCK_MS, MAX_BACK_AT_ONCE, MAX_BACK_A_SECOND, MAX_DRAWN_BYTES, MAX_GUESTS, MAX_KNOCKS, MAX_OUTSIDE_AT_ONCE,
  MAX_OUTSIDE_A_SECOND, MAX_PLACE_LETTERS, MAX_SAID_AT_ONCE, MAX_SAID_A_SECOND, MAX_SAID_BYTES, MAX_WAVES_ON_TV, WAVES, WAVE_GAP_MS,
  WAVE_ON_TV_MS, bytes, createLimit, hasExactly, isObject, readDo, readThumb,
} from './rules.mjs'

const LOOK_AGAIN_MS = 1_000
const LINK = /^https?:\/\/[a-z0-9.:-]{1,200}\/#[0-9a-f]{32}$/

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

// Without the times that only run down.
const signature = view => JSON.stringify(view, (name, value) => (name === 'timeLeftMs' || name === 'drawTimeLeftMs' ? undefined : value))

// send(line)       one line as JSON for the program at the socket
// isUp()           is it there?
// onClosed()       it's over, whyever
// onProblem(error) something here went wrong. The evening is over then, and the games at home go on
export function createEvening({
  hub, now = () => performance.now(), random = Math.random, send, isUp = () => true, onClosed = () => {}, onProblem = () => {}, autoTimer = true,
  newConnection = () => randomBytes(16).toString('hex'), today = () => new Date(), homeZone,
}) {
  let phase = 'closed' // 'waiting' until a game with family photos is over, 'open', or 'broken' until it's cleaned up
  let endsAt = null
  let names = false
  let link = null // Where a guest knocks, for the owner to share.
  let lastLink = null // A line that was down for a moment brings the same one again.
  let linkNo = 0 // Another number is another link.
  let noLinkAt = null // Since when there has been none, while it's open.
  let ended = null // Why the last evening was over: 'owner', 'time', 'no-line' or 'problem'.
  let nextGuest = 1
  let timer = null
  let lastScreen = null
  let wasPaused = false
  let waves = [] // When the newest ones went up on the TV.
  let onTv = null // What the TV page that's there now was last told about the guests, as JSON.
  let phonesWave = null // What the phones at home were told while they have their button.
  let evening = null // Only so that a phone knows a new one.
  let pause = { waves: false, hello: null } // pauses.mjs, for what's on the TV now.
  let step = { of: null, since: 0 }
  let hello = null // { guest, at } while it's on the TV.
  const wereIn = new Map() // Whom the TV greeted this evening, and when they left. Whoever comes back soon isn't greeted again.
  const guests = new Map() // KEY -> guest
  // The keys nobody wants to hear from again this evening. Only the owner's own yes or no brings one in here, so nobody
  // else can make it longer.
  const done = new Set()
  const outside = createLimit(MAX_OUTSIDE_AT_ONCE, MAX_OUTSIDE_A_SECOND, now)

  const no = code => ({ ok: false, code })
  const say = line => send(JSON.stringify(line))
  const tell = (guest, m) => say({ to: guest.key, m })
  const room = () => hub.getRoom()
  const isIn = guest => guest.isIn
  const listIn = () => [...guests.values()].filter(isIn)
  const isWatching = guest => guest.isIn && guest.connection !== null && guest.playerId !== null

  const { thumb: moveThumb, letGo, newWatcher, isLive, hasTv, toTv, toPhones } = hub.letFarIn({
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
    published: (events, time) => safely(() => {
      published(events, time)
      tellHome(time)
    }),
    newRoom: () => safely(newRoom),
    newTv: () => safely(() => {
      onTv = null
      tellHome()
    }),
    newPhone: say => { if (phonesWave) say('waves', phonesWave) },
    wave: (id, what) => safely(() => wave(id, what)) ?? no('not-now'),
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
    // Their page put the picture away meanwhile.
    const goesOn = wasPaused && !state.pause
    wasPaused = Boolean(state.pause)
    for (const guest of watching) goesOn ? showAll(guest) : showPhone(guest, state, time)
  }

  // The TV opened the games again. It's told before anybody can start one.
  function newRoom() {
    if (phase !== 'open') return
    for (const guest of listIn()) Object.assign(guest, { playerId: null, connection: null })
    lastScreen = null
    tellHome() // The seats have the same names in every room, and other people in them.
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

  // ---- What home gets to see of them

  // After everything that happens, and every second for their clocks.
  function tellHome(time = Math.max(now(), room()?.getState().lastNow ?? 0)) {
    const state = phase === 'open' ? room()?.getState() : null
    const seated = state ? listIn().filter(({ playerId }) => state.players.some(({ id }) => id === playerId)) : []
    const view = seated.length > 0 ? tvView(time) : { status: 'closed' }
    pause = pauseOf(view) // Also after the last one has gone: then there's none.
    if (seated.length === 0 && onTv === null && !phonesWave) return
    const of = [view.stageNumber, view.status, stepOf(view)].join()
    if (step.of !== of) step = { of, since: time }
    greet(seated, time)

    const news = JSON.stringify({
      waves: pause.waves,
      hello: hello?.guest.playerId ?? null,
      guests: seated.map(({ playerId, place, clock }) => ({ id: playerId, place, time: place && clock ? clock(today()) : null })),
    })
    if (!hasTv()) onTv = null
    else if (seated.length > 0 || onTv !== null) {
      if (news !== onTv) toTv('guests', JSON.parse(news))
      onTv = seated.length > 0 ? news : null
    }
    const here = pause.waves && seated.findLast(({ playerId }) => state.players.some(({ id, away }) => id === playerId && !away))
    if (Boolean(here) === Boolean(phonesWave)) return
    phonesWave = here ? { on: true, guest: here.playerId, evening } : null
    toPhones('waves', phonesWave ?? { on: false })
  }

  function endHello(time) {
    hello.guest.isGreeted = time - hello.at >= HELLO_LEAST_MS
    hello = null
  }

  // One hello after the other, each once. Never one that would be gone again at once: then it's the next pause.
  function greet(seated, time) {
    const fits = pause.hello !== null && hasTv() && time - step.since >= pause.hello
    if (hello && (!fits || time - hello.at >= HELLO_MS || !seated.includes(hello.guest))) {
      endHello(time)
    }
    if (hello || !fits) return
    const due = room().stepEndsAt()
    const guest = seated.find(({ isGreeted, line }) => line && !isGreeted)
    if (guest && (due === null || due - time >= HELLO_LEAST_MS)) hello = { guest, at: time }
  }

  // ---- Their seats

  const tokenOf = guest => `far:${guest.key}`

  function sitDown(guest) {
    const state = room()?.getState()
    if (!state || !canSitDown(state)) return keepWaiting(guest)
    const connectionId = newConnection()
    if (guest.playerId === null) {
      const free = state.avatars.filter(id => !everyone(state).some(({ avatar }) => avatar === id))
      if (everyone(state).length >= MAX_SEATS) return keepWaiting(guest)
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
    tellHome()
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
    if (hello?.guest === guest) endHello(now())
    if (guest.isGreeted) wereIn.set(guest.who, now())
    tell(guest, { out: guest.isIn ? why : true })
    if (guest.isIn && why === 'removed') newLink() // They know the old one, whoever took them out and wherever.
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
      key, id: `g${nextGuest++}`, ...profile, who: JSON.stringify([profile.name, profile.place]), clock: null, isGreeted: false, isIn: false, there: true, line: true, goneAt: null, knockedAt: now(), playerId: null, connection: null, waits: null,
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
    if (hasExactly(line, ['link'])) {
      if (line.link !== null && !(typeof line.link === 'string' && LINK.test(line.link))) return false
      if (phase !== 'open' || line.link === link) return true
      if (line.link !== null && line.link !== lastLink) linkNo += 1
      noLinkAt = line.link !== null ? null : noLinkAt ?? now()
      link = line.link
      lastLink = link ?? lastLink
      return true
    }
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
    guest.goneAt = there ? null : guest.goneAt ?? now()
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

  // Somebody waves, from far away or at home, and there only while their button is. Not while thumbs are steering.
  function wave(playerId, what) {
    const state = room()?.getState()
    const time = now()
    const player = state?.players.find(({ id }) => id === playerId)
    if (phase !== 'open' || !player || !WAVES.includes(what) || isLive() || (!phonesWave && !isFar(player))) return no('not-now')
    waves = waves.filter(({ at }) => time - at < WAVE_ON_TV_MS)
    if (waves.length >= MAX_WAVES_ON_TV || waves.some(({ id, at }) => id === playerId && time - at < WAVE_GAP_MS)) {
      return no('too-soon')
    }
    waves.push({ id: playerId, at: time })
    if (pause.waves) toTv('wave', { id: playerId, what }) // Over a question only the other guests see it.
    say({ all: { wave: { id: playerId, what } } })
    return { ok: true }
  }

  // ---- For the owner

  const OK = Object.freeze({ ok: true })

  function open({ names: showNames = false } = {}) {
    if (phase !== 'closed') return no('already')
    if (typeof showNames !== 'boolean') return no('invalid')
    if (!isUp()) {
      ended = 'no-line'
      return no('no-line')
    }
    ended = null
    names = showNames
    phase = 'waiting'
    look()
    return { ok: true, waits: phase === 'waiting' }
  }

  function openNow() {
    if (room() && !hub.dispatch({ type: 'far', open: true }).ok) return
    phase = 'open'
    evening = randomBytes(4).toString('hex')
    endsAt = now() + EVENING_MS
    noLinkAt = now()
    say({ open: { ms: EVENING_MS, names } })
  }

  function close(why = 'owner') {
    if (phase === 'closed') return OK
    ended = phase === 'broken' ? 'problem' : why
    phase = 'closed'
    endsAt = null
    names = false
    link = lastLink = noLinkAt = null
    lastScreen = null
    waves = []
    clearTimeout(timer)
    timer = null
    for (const guest of [...guests.values()]) sendAway(guest, { why: 'over' })
    done.clear()
    wereIn.clear()
    if (room()) hub.dispatch({ type: 'far', open: false })
    tellHome()
    say({ closed: true })
    onClosed()
    return OK
  }

  const byId = id => [...guests.values()].find(guest => guest.id === id)

  function letIn(id) {
    const guest = byId(id)
    if (phase !== 'open' || !guest || guest.isIn) return no('unknown')
    if (listIn().length >= MAX_GUESTS) return no('full')
    guest.isIn = true
    guest.clock = guest.zone && createClock(guest.zone, homeZone)
    guest.isGreeted = now() - (wereIn.get(guest.who) ?? -Infinity) < HELLO_AGAIN_MS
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

  // Whoever is in stays in. Everybody else needs the new one, also who is at the door now.
  function newLink() {
    if (phase !== 'open') return no('not-now')
    for (const guest of [...guests.values()]) if (!guest.isIn) showOut(guest)
    link = null
    noLinkAt ??= now()
    say({ newLink: true })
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
    const knocks = [...guests.values()].filter(guest => !guest.isIn)
    const about = ({ id, name, place, zone, playerId, line }) => ({ id, name, place, zone, playerId, line })
    return {
      phase,
      msLeft: endsAt === null ? null : Math.max(0, endsAt - time),
      names,
      link,
      linkNo,
      noLinkMs: noLinkAt === null ? null : Math.max(0, time - noLinkAt),
      ended,
      knocks: knocks.map(about),
      doorIsFull: knocks.length >= MAX_KNOCKS, // Nobody else can knock until one is let in or not, or there's a new link.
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
        close('time')
        return
      }
      for (const guest of [...guests.values()]) {
        if (!guest.isIn && time - guest.knockedAt >= KNOCK_MS) showOut(guest, { forGood: false })
        else if (guest.isIn && !guest.there && time - guest.goneAt >= GONE_MS) sendAway(guest, { forGood: false }) // They can knock again.
        else if (guest.isIn && guest.there && !guest.line) comeBack(guest)
        else if (needsSeat(guest)) sitDown(guest)
      }
      tellHome()
    })
    if (autoTimer && phase !== 'closed') {
      timer = setTimeout(look, LOOK_AGAIN_MS)
      timer.unref?.()
    }
    return undefined
  }

  return { open, close, letIn, remove, newLink, showNames, state, wave, receive, look }
}
