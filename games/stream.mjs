// SSE stream hub and room lifecycle coordinator shared by the guest server
// and the screen (party screen in part 1, TV screen in part 2).

import { randomBytes } from 'node:crypto'
import { isFar } from './far/seat.mjs'
import { HOUSE } from './house-camera.mjs'
import { createLiveClock } from './live/world.mjs'
import { createCameraLine, roundLine } from './camera-line.mjs'
import { cameraSeat, createMirror, takesLargePicture } from './mirror-picture.mjs'
import { createPasses } from './passes.mjs'
import { GUESTS, PEOPLE } from './people.mjs'
import { createPhotoNames } from './photo-names.mjs'
import { everyone, phoneWith, phonesOf, whoIsIn } from './who.mjs'

export const STREAM_HIGH_WATER_BYTES = 256 * 1024
// `more` of an input is at most this long, except from the camera of a body game: http.mjs has the limit for that one.
const MAX_MORE = 40
// The results hold the menu, the options, everyone twice and their notes: up to 12 KiB with 32 games, on the
// TV and on the crown player's phone. The TV takes drawings of 80 KB on the same stream, and the cut-off for
// what a page hasn't read yet is far above this.
export const MAX_TV_VIEW_BYTES = 16 * 1024
export const MAX_PHONE_VIEW_BYTES = 16 * 1024
export const BEAT_INTERVAL_MS = 3_000
export const HERE_TIMEOUT_MS = 6_000
export const JOIN_STREAM_TIMEOUT_MS = 10_000

// A timer this late means that the server itself stood still. Then it hasn't read yet what the phones said meanwhile,
// so a phone that seems silent gets a little longer, once.
const STOOD_STILL_MS = 50
const HEAR_AGAIN_MS = 4_000 // Phones speak every 3 s.
const MAX_TIMER_DELAY_MS = 2_147_483_647

export function formatSSE(event, data) {
  const payload = data === undefined ? '{}' : JSON.stringify(data)
  return `event: ${event}\ndata: ${payload}\n\n`
}

function bufferedBytes(res) {
  const resLen = typeof res.writableLength === 'number' ? res.writableLength : 0
  const sockLen = typeof res.socket?.writableLength === 'number' ? res.socket.writableLength : 0
  return resLen + sockLen
}

function stripDrawing(tvView) {
  if (!tvView || typeof tvView !== 'object' || !Object.hasOwn(tvView, 'drawing')) {
    return { view: tvView, drawing: null }
  }
  const { drawing, ...rest } = tvView
  return { view: rest, drawing: drawing ?? null }
}

// Stable signature for change detection: ignores countdown fields (`timeLeftMs`,
// `drawTimeLeftMs`, `leavingInMs`) that tick continuously without any room state change.
function viewSignature(view) {
  if (!view || typeof view !== 'object') return ''
  const copy = { ...view }
  delete copy.timeLeftMs
  delete copy.drawTimeLeftMs
  delete copy.leavingInMs
  return JSON.stringify(copy)
}

function defaultConnectionId() {
  return randomBytes(16).toString('hex')
}

export function createRoomHub({
  room: initialRoom = null,
  roomMeta: initialMeta = null,
  now = () => performance.now(),
  processorTime, // For tests: games/live/world.mjs has its own.
  random,
  nextConnectionId = defaultConnectionId,
  onRoomClosed = () => {},
  onSettingsChanged = () => {},
  report = () => {},
  autoTimer = true,
  sseHeaders = {},
  keepsMirror = false, // Only the signed TV page may have the camera's picture, and party mode has none.
  houseCamera = null, // house-camera.mjs, on a server that has the camera's page.
  cameraQr = () => null, // The picture of the address that adds a camera, from its code.
  cameraVersion = '',
  show = null, // show.mjs, on a server that can draw a game for the TV's video.
  people = null, // The people of the house: people.mjs.
} = {}) {
  let room = initialRoom
  let roomMeta = initialMeta
  let lastCloseReason = room?.getState().status === 'closed' ? room.getState().closeReason : null
  if (room?.getState().status === 'closed') {
    room = null
    roomMeta = null
  }

  // tokenHash -> { res, req, connectionId, lastHereAt, lastSig, closed, onClose }
  const playerStreams = new Map()
  // tokenHash -> { connectionId, deadline }
  const pendingJoins = new Map()
  // { res, req, lastSig, closeOnRoomClose, closed, onClose } | null
  let screenStream = null
  // The page of the house's camera. It stays open between games and rooms: { res, req, connectionId, ... } | null
  let cameraStream = null
  let codeOnTv = null // The code that adds a camera, as the TV has it now.
  let nextBeatAt = null
  let timer = null
  let timerDueAt = null
  let destroyed = false
  // Who gets to know everything that happens, to pass on what may leave the house: games/far/evening.mjs. Mostly nobody.
  let far = null

  // Live rounds run beside the room. Their frames go only to the TV, on the same stream as its views, and a note goes
  // only to the phone it's for.
  const live = createLiveClock({
    now,
    processorTime,
    random: random ?? Math.random,
    autoTimer,
    tv: {
      here: () => screenStream !== null,
      unsent: () => bufferedBytes(screenStream.res),
      send: (event, json) => writeChunkToScreen(screenStream, `event: ${event}\ndata: ${json}\n\n${event === 'intent' ? '' : mirrorNews()}`),
      drop() {
        report('liveScreenBehind')
        const behind = screenStream
        detachScreenStream(behind)
        endStreamSafely(behind, true)
      },
    },
    others: {
      here: () => far?.watching() ?? false,
      send: (event, json) => far.picture(event, json),
    },
    ...(show && { show: { here: show.watching, send: show.picture } }),
    // Only to that player's own phone, and never on top of something it hasn't read yet: then the next one is newer.
    phones: {
      send(id, json) {
        const seat = room && phonesOf(room.getState()).find(player => player.id === id)
        if (isFar(seat)) return far?.note(id, json) ?? false
        const tokenHash = seat?.tokenHash
        const stream = playerStreams.get(tokenHash)
        return Boolean(stream) && bufferedBytes(stream.res) === 0 && writeChunkToPlayer(tokenHash, stream, `event: note\ndata: ${json}\n\n`)
      },
    },
    noteProblem: game => report(`liveNoteProblem:${game}`),
    finish: command => {
      if (room?.getState().game?.kind === 'lantern' && command.outcome?.result) {
        const runners = command.outcome.result.runners
        const counts = runners.map(({ byMove, late, endedAt, distance, delivered }) =>
          [byMove, late, endedAt, distance, Number(delivered)])
        // Which level, how much kinder it was, and the pace: 0 is the course for measuring.
        const { run, pace } = room.getState().game.state.options
        report(`gamesLanternRound:${JSON.stringify(counts)}:${run ? `${run.level},${run.kind}` : '0,0'},${pace}`)
      }
      // How late the video was, the level, the pace, and then for each of them every wall: settle() in games/modules/shapes/rules.mjs.
      if (room?.getState().game?.kind === 'shapes' && command.outcome?.result) {
        const { late, level, pace, walls } = command.outcome.result
        report(`gamesShapesRound:${JSON.stringify([late, level, ['easy', 'standard', 'fast'].indexOf(pace), ...walls])}`)
      }
      return dispatch(command)
    },
  })
  show?.onWatcher(() => live.newPainter())
  show?.onTv?.(said => live.video(said))

  // The camera's picture for the TV. In a live round its number goes out together with the next frame, so it never
  // holds one up. Without a round it goes by itself, and a TV that's behind hears of a later one.
  const mirror = createMirror({
    now,
    autoTimer,
    here: () => keepsMirror && screenStream !== null,
    changed: tellMirror,
    house: houseSeat,
  })
  // And the large one, which goes past here: camera-line.mjs.
  const line = createCameraLine({ here: () => keepsMirror && Boolean(show?.watching()), ask: offer => show?.camera(offer) ?? null, house: houseSeat })
  function tellMirror(gone) {
    if (!screenStream || live.isOn() || (!gone && bufferedBytes(screenStream.res) > 0)) return
    const news = mirrorNews()
    if (news) writeChunkToScreen(screenStream, news)
  }
  // One that went away in a round waits for the next frame, and the round can be over before that.
  function checkMirror() {
    mirror.check(room?.getState())
    line.check(room?.getState())
    if (!mirror.has()) tellMirror(true)
  }
  function mirrorNews() {
    const news = mirror.news()
    return news ? formatSSE('mirror', news) : ''
  }

  // The TV's view as it leaves here: a family photo in it gets a made-up name and address.
  const photoNames = createPhotoNames()
  const passes = createPasses({ now })
  function screenView(time) {
    const view = room.view({ role: 'tv' }, time)
    const { games, game } = room.getState()
    const shows = Boolean(game && games.get(game.kind).needs?.includes('photos'))
    return photoNames.rename(view, shows)
  }

  function hasAnyStream() {
    return screenStream !== null || cameraStream !== null || playerStreams.size > 0
  }

  function clearScheduledTimer() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function detachPlayerStream(tokenHash, stream) {
    if (playerStreams.get(tokenHash) === stream) {
      playerStreams.delete(tokenHash)
      // A page that closes, a phone out of the Wi-Fi or a new tab: whatever the thumb held, it holds no more.
      const player = room && phoneWith(room.getState(), tokenHash)
      if (player) live.letGo(player.id)
    }
    if (stream.onClose) {
      stream.res.off?.('close', stream.onClose)
      stream.res.off?.('error', stream.onClose)
      stream.req?.off?.('close', stream.onClose)
      stream.onClose = null
    }
    if (!hasAnyStream()) nextBeatAt = null
  }

  function detachScreenStream(stream) {
    if (screenStream === stream) {
      screenStream = null
      mirror.screenGone()
    }
    if (stream.onClose) {
      stream.res.off?.('close', stream.onClose)
      stream.res.off?.('error', stream.onClose)
      stream.req?.off?.('close', stream.onClose)
      stream.onClose = null
    }
    if (!hasAnyStream()) nextBeatAt = null
  }

  function endStreamSafely(stream, destroy = false) {
    if (stream.closed) return
    stream.closed = true
    try {
      if (destroy) {
        stream.res.destroy?.()
      } else if (!stream.res.writableEnded && !stream.res.destroyed) {
        stream.res.end()
      }
    } catch {
      // Ignore already-closed sockets.
    }
  }

  function writeToStream(stream, chunk, onDrop) {
    if (stream.closed || stream.res.destroyed || stream.res.writableEnded) {
      onDrop()
      return false
    }
    if (bufferedBytes(stream.res) + Buffer.byteLength(chunk, 'utf8') > STREAM_HIGH_WATER_BYTES) {
      report('streamBackpressureDrop')
      onDrop()
      endStreamSafely(stream, true)
      return false
    }
    try {
      stream.res.write(chunk)
    } catch {
      onDrop()
      endStreamSafely(stream, true)
      return false
    }
    if (bufferedBytes(stream.res) > STREAM_HIGH_WATER_BYTES) {
      report('streamBackpressureDrop')
      onDrop()
      endStreamSafely(stream, true)
      return false
    }
    return true
  }

  const writePlayerEvent = (tokenHash, stream, event, data) => writeChunkToPlayer(tokenHash, stream, formatSSE(event, data))

  function writeChunkToPlayer(tokenHash, stream, chunk) {
    return writeToStream(stream, chunk, () => {
      const wasActive = playerStreams.get(tokenHash) === stream
      detachPlayerStream(tokenHash, stream)
      if (wasActive && room && room.getState().status !== 'closed') {
        const dropTime = Math.max(room.getState().lastNow, now())
        const disc = room.dispatch(
          { type: 'disconnect', tokenHash, connectionId: stream.connectionId },
          dropTime,
          random,
        )
        publish(disc, dropTime)
        schedule()
      }
    })
  }

  const writeScreenEvent = (stream, event, data) => writeChunkToScreen(stream, formatSSE(event, data))

  function writeChunkToScreen(stream, chunk) {
    return writeToStream(stream, chunk, () => {
      detachScreenStream(stream)
    })
  }

  function fits(view, limit, who) {
    const size = Buffer.byteLength(JSON.stringify(view), 'utf8')
    if (size > limit) report(`stateViewOversized:${who}:${size}`)
    return size <= limit
  }

  function sendStateToPlayer(tokenHash, stream, view, force = false) {
    const sig = viewSignature(view)
    if (!force && sig === stream.lastSig) return true
    if (!fits(view, MAX_PHONE_VIEW_BYTES, 'phone')) return false
    stream.lastSig = sig
    return writePlayerEvent(tokenHash, stream, 'state', view)
  }

  function sendStateToScreen(stream, rawView, force = false) {
    const { view } = stripDrawing(rawView)
    const sig = viewSignature(view)
    if (!force && sig === stream.lastSig) return true
    if (!fits(view, MAX_TV_VIEW_BYTES, 'tv')) return false
    stream.lastSig = sig
    return writeScreenEvent(stream, 'state', view)
  }

  function prepareSSEResponse(req, res) {
    req?.setTimeout?.(0)
    req?.socket?.setTimeout?.(0)
    req?.socket?.setNoDelay?.(true)
    const headers = {
      ...sseHeaders,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
    }
    res.writeHead(200, headers)
    res.flushHeaders?.()
  }

  function publish(result, time, { skipPlayerTokenHash = null } = {}) {
    const state = result.state
    const events = result.events ?? []

    if (state?.settings && events.some(ev => ev.type === 'set-up-changed')) {
      onSettingsChanged(state.settings)
    }
    const who = events.filter(ev => ev.type === 'who-changed')
    if (people && who.length > 0 && state.status !== 'closed') people.sat(whoIsIn(state), who.some(({ played }) => played))

    for (const event of events) {
      if (people && event.type === 'won') people.won(event.people)
      if (people && event.type === 'game-began') people.plays(event.game)
      if (people && event.type === 'progress') people.cameTo(event.game, event.progress)
    }

    // 1. Forward drawing events only to the screen (never phones).
    if (screenStream) {
      for (const ev of events) {
        if (!screenStream) break
        if (ev.type === 'draw-batch') {
          writeScreenEvent(screenStream, 'draw', ev)
        } else if (ev.type === 'draw-cleared') {
          writeScreenEvent(screenStream, 'clear', ev)
        }
      }
    }

    // 2. Send updated views to all active streams whose view changed.
    if (screenStream || show) {
      const tvView = room ? screenView(time) : { viewer: 'tv', status: 'closed', reason: state.closeReason }
      show?.published(state, tvView)
      if (screenStream) sendStateToScreen(screenStream, tvView, state.status === 'closed')
    }

    for (const [tokenHash, stream] of [...playerStreams.entries()]) {
      if (tokenHash === skipPlayerTokenHash) continue
      if (stream.closed || playerStreams.get(tokenHash) !== stream) continue
      const playerView = room
        ? room.view({ role: 'player', tokenHash }, time)
        : { viewer: 'player', status: 'closed', reason: state.closeReason }
      sendStateToPlayer(tokenHash, stream, playerView, state.status === 'closed')
    }

    // 3. Handle player removals and voluntary leaves: close their streams cleanly.
    for (const ev of events) {
      if (ev.type === 'player-removed' || ev.type === 'player-left') {
        for (const [tokenHash, stream] of [...playerStreams.entries()]) {
          const v = room?.view({ role: 'player', tokenHash }, time)
          if (!v || v.status === 'removed' || v.status === 'unjoined') {
            pendingJoins.delete(tokenHash)
            detachPlayerStream(tokenHash, stream)
            endStreamSafely(stream, false)
          }
        }
        // Also clear pending join if any unstreamed player was removed.
        for (const tokenHash of [...pendingJoins.keys()]) {
          const v = room?.view({ role: 'player', tokenHash }, time)
          if (!v || v.status === 'removed' || v.status === 'unjoined') {
            pendingJoins.delete(tokenHash)
          }
        }
      }
    }

    // 4. Room closed: one atomic step (final state already sent above, end player streams, forget room, notify).
    if (state.status === 'closed') {
      lastCloseReason = state.closeReason
      for (const [tokenHash, stream] of [...playerStreams.entries()]) {
        detachPlayerStream(tokenHash, stream)
        endStreamSafely(stream, false)
      }
      pendingJoins.clear()
      if (screenStream?.closeOnRoomClose) {
        const s = screenStream
        detachScreenStream(s)
        endStreamSafely(s, false)
      }
      const hadRoom = room !== null
      room = null
      roomMeta = null
      if (hadRoom) {
        onRoomClosed(lastCloseReason)
      }
    }

    far?.published(events, time)
    tellCamera(time)

    // 5. After the views, so the TV knows the round before its scene comes.
    live.sync(room)
    checkMirror()
  }

  function processOverdue(targetNow) {
    const stoodStill = timerDueAt !== null && targetNow - timerDueAt > STOOD_STILL_MS
    let guard = 0
    while (room && ++guard <= 2000) {
      // Find the earliest overdue timeout among silence, pending joins and room deadlines.
      let earliestTime = Infinity
      let earliestKind = null
      let earliestData = null

      for (const [tokenHash, stream] of playerStreams) {
        if (stoodStill && !stream.waitedFor && stream.lastHereAt + HERE_TIMEOUT_MS <= targetNow) {
          stream.waitedFor = true
          stream.lastHereAt = targetNow + HEAR_AGAIN_MS - HERE_TIMEOUT_MS
        }
        const due = stream.lastHereAt + HERE_TIMEOUT_MS
        if (due <= targetNow && due < earliestTime) {
          earliestTime = due
          earliestKind = 'silence'
          earliestData = { tokenHash, stream }
        }
      }
      for (const [tokenHash, pending] of pendingJoins) {
        if (pending.deadline <= targetNow && pending.deadline < earliestTime) {
          earliestTime = pending.deadline
          earliestKind = 'pending-join'
          earliestData = { tokenHash, pending }
        }
      }
      const roomDue = room.nextDeadline()
      if (roomDue !== null && roomDue <= targetNow && roomDue < earliestTime) {
        earliestTime = roomDue
        earliestKind = 'room'
      }

      if (earliestKind === null) break

      const stepTime = Math.max(room.getState().lastNow, earliestTime)

      if (earliestKind === 'silence') {
        const { tokenHash, stream } = earliestData
        detachPlayerStream(tokenHash, stream)
        endStreamSafely(stream, false)
        const result = room.dispatch(
          { type: 'disconnect', tokenHash, connectionId: stream.connectionId },
          stepTime,
          random,
        )
        publish(result, stepTime)
      } else if (earliestKind === 'pending-join') {
        const { tokenHash, pending } = earliestData
        pendingJoins.delete(tokenHash)
        const result = room.dispatch(
          { type: 'disconnect', tokenHash, connectionId: pending.connectionId },
          stepTime,
          random,
        )
        publish(result, stepTime)
      } else if (earliestKind === 'room') {
        const result = room.tick(stepTime, random)
        publish(result, stepTime)
      }
    }
  }

  function nextTimerAt() {
    if (destroyed) return null
    let earliest = Infinity
    if (room) {
      const roomDue = room.nextDeadline()
      if (roomDue !== null && roomDue < earliest) earliest = roomDue
      for (const stream of playerStreams.values()) {
        const due = stream.lastHereAt + HERE_TIMEOUT_MS
        if (due < earliest) earliest = due
      }
      for (const pending of pendingJoins.values()) {
        if (pending.deadline < earliest) earliest = pending.deadline
      }
    }
    if (hasAnyStream() && nextBeatAt !== null && nextBeatAt < earliest) {
      earliest = nextBeatAt
    }
    const houseDue = houseCamera?.nextAt() ?? null
    if (houseDue !== null && houseDue < earliest) earliest = houseDue
    return Number.isFinite(earliest) ? earliest : null
  }

  function schedule() {
    clearScheduledTimer()
    timerDueAt = null
    if (!autoTimer || destroyed) return
    const next = nextTimerAt()
    timerDueAt = next
    if (next === null) return
    const delay = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, Math.ceil(next - now())))
    timer = setTimeout(() => {
      timer = null
      tick()
    }, delay)
    timer.unref?.()
  }

  function ensureBeatSchedule(time) {
    if (hasAnyStream() && nextBeatAt === null) {
      nextBeatAt = time + BEAT_INTERVAL_MS
    }
  }

  function sendBeats(time) {
    if (!hasAnyStream()) {
      nextBeatAt = null
      return
    }
    if (nextBeatAt === null) {
      nextBeatAt = time + BEAT_INTERVAL_MS
      return
    }
    if (time < nextBeatAt) return
    while (nextBeatAt <= time) nextBeatAt += BEAT_INTERVAL_MS
    if (screenStream) {
      writeScreenEvent(screenStream, 'beat', {})
    }
    if (cameraStream) writeCameraEvent('beat', {})
    for (const [tokenHash, stream] of [...playerStreams.entries()]) {
      writePlayerEvent(tokenHash, stream, 'beat', {})
    }
  }

  function tick() {
    if (destroyed) return
    const time = now()
    if (timerDueAt !== null && time - timerDueAt > STOOD_STILL_MS) houseCamera?.waitLonger(HEAR_AGAIN_MS)
    processOverdue(time)
    checkCamera()
    live.tick()
    checkMirror()
    sendBeats(time)
    schedule()
  }

  function setRoom(nextRoom, meta = null) {
    if (destroyed) return
    room = nextRoom
    roomMeta = meta
    lastCloseReason = null
    pendingJoins.clear()
    const time = now()
    if (room && houseCamera) room.dispatch({ type: 'house-camera', camera: houseCamera.who() }, Math.max(room.getState().lastNow, time), random)
    codeOnTv = null
    if (screenStream && room) {
      if (roomMeta) {
        writeScreenEvent(screenStream, 'room', roomMeta)
      }
      if (screenStream) {
        const rawTvView = screenView(time)
        sendStateToScreen(screenStream, rawTvView, true)
        const { drawing } = stripDrawing(rawTvView)
        if (drawing && screenStream) {
          writeScreenEvent(screenStream, 'drawing', drawing)
        }
      }
    }
    live.sync(room)
    mirror.drop()
    line.off()
    tellCamera(time)
    schedule()
    far?.newRoom()
  }

  function sessionView(tokenHash) {
    const time = now()
    processOverdue(time)
    schedule()
    if (!room || room.getState().status === 'closed') {
      return { open: false }
    }
    return room.view({ role: 'player', tokenHash }, time)
  }

  function dispatch(command, time = now()) {
    processOverdue(time)
    if (!room || room.getState().status === 'closed') {
      schedule()
      return { ok: false, status: 410, code: 'room-closed', events: [] }
    }
    const stepTime = Math.max(room.getState().lastNow, time)
    const result = room.dispatch(command, stepTime, random)
    publish(result, stepTime)
    schedule()
    return result
  }

  // `as` is { person } or { remote: true }, in place of an animal.
  function join(tokenHash, code, avatar, little, as = null) {
    const time = now()
    processOverdue(time)
    if (!room || room.getState().status === 'closed') {
      schedule()
      return { ok: false, status: 410, code: 'room-closed', events: [] }
    }
    const stepTime = Math.max(room.getState().lastNow, time)
    const hasStream = playerStreams.has(tokenHash)
    const command = { type: 'join', code, tokenHash, ...(as ?? { avatar, ...(little === undefined ? {} : { little }) }) }
    if (!hasStream) {
      command.connectionId = nextConnectionId()
    }
    const result = room.dispatch(command, stepTime, random)
    if (result.ok && !hasStream) {
      pendingJoins.set(tokenHash, {
        connectionId: result.reply.connectionId,
        deadline: stepTime + JOIN_STREAM_TIMEOUT_MS,
      })
    }
    publish(result, stepTime)
    schedule()
    return result
  }

  const openRoom = () => (room && room.getState().status !== 'closed' ? room.getState() : null)

  function givePass(roomId, holder, home, runs) {
    const state = openRoom()
    if (!state) return { ok: false, code: 'room-closed' }
    if (state.id !== roomId) return { ok: false, code: 'stage-changed' }
    return { ok: true, pass: passes.give(state.id, holder, home, runs) }
  }

  // Straight into a seat: no letters and nothing to fill in first. The animal is the one this phone had last time if
  // it's free, or else any that is.
  //
  // In a house that wrote its people down, a phone that runs games is nobody's until somebody says so, and any other one
  // is asked first when somebody is in who has none.
  function joinWithPass(tokenHash, pass, { avatar, name, little, person, remote } = {}) {
    processOverdue(now())
    const state = openRoom()
    if (!state) return { ok: false, status: 410, code: 'room-closed' }
    const found = passes.look(pass, state.id)
    if (!found) return { ok: false, status: 404, code: 'wrong-pass' }
    const isBack = phoneWith(state, tokenHash) !== undefined
    const wants = person !== undefined ? { person } : remote || (found.runs && state.people.length > 0) ? { remote: true } : null
    const noPhone = state.noPhone.map(one => ({ person: one.person, name: one.name, avatar: one.avatar }))
    if (!isBack && !wants && noPhone.length > 0) return { ok: false, status: 409, code: 'who-are-you', details: { noPhone } }
    const free = state.avatars.filter(id => !everyone(state).some(player => player.avatar === id))
    const animal = free.includes(avatar) ? avatar : free[Math.floor((random ?? Math.random)() * free.length)]
    let result = join(tokenHash, state.code, animal, little, wants)
    // Somebody else has become that person meanwhile, or they aren't on the list any more.
    if (!result.ok && person !== undefined && found.runs) result = join(tokenHash, state.code, null, undefined, { remote: true })
    if (!result.ok) return result
    passes.use(pass, tokenHash)
    // A name that isn't allowed any more is no reason to keep anybody out.
    if (name && !wants && !result.reply.rejoined) dispatch({ type: 'set-name', tokenHash, name })
    const isHost = found.runs ? dispatch({ type: 'run-games', tokenHash }).reply?.isHost : result.reply.isHost
    return { ...result, reply: { ...result.reply, isHost, home: found.holder ? found.home : null } }
  }

  // Which player each phone with a pass has become: { holder: playerId }. Someone who left has no seat.
  function seatsOfHolders() {
    const state = openRoom()
    if (!state) return {}
    return Object.fromEntries([...passes.holders(state.id)]
      .map(([holder, tokenHash]) => [holder, phoneWith(state, tokenHash)?.id])
      .filter(([, id]) => id))
  }

  function openPlayerStream(tokenHash, req, res, { onOpen = null } = {}) {
    const time = now()
    processOverdue(time)
    if (!room || room.getState().status === 'closed') {
      schedule()
      return { ok: false, status: 410, code: 'room-closed' }
    }
    const stepTime = Math.max(room.getState().lastNow, time)
    const connectionId = nextConnectionId()
    const result = room.dispatch({ type: 'connect', tokenHash, connectionId }, stepTime, random)
    if (!result.ok) {
      publish(result, stepTime)
      schedule()
      if (result.code === 'unknown-player') {
        return { ok: false, status: 409, code: 'not-joined' }
      }
      return { ok: false, status: result.status, code: result.code, details: result.details, message: result.message }
    }

    pendingJoins.delete(tokenHash)

    // Replace any existing stream for this cookie: send `replaced` and end it.
    const previous = playerStreams.get(tokenHash)
    if (previous) {
      detachPlayerStream(tokenHash, previous)
      writeToStream(previous, formatSSE('replaced', {}), () => {})
      endStreamSafely(previous, false)
    }

    onOpen?.()
    prepareSSEResponse(req, res)
    const stream = {
      res,
      req,
      connectionId: result.reply.connectionId,
      lastHereAt: stepTime,
      waitedFor: false,
      lastSig: null,
      closed: false,
      onClose: null,
    }
    const onClose = () => {
      if (stream.closed) return
      stream.closed = true
      const wasActive = playerStreams.get(tokenHash) === stream
      detachPlayerStream(tokenHash, stream)
      if (wasActive && room && room.getState().status !== 'closed') {
        const closeTime = Math.max(room.getState().lastNow, now())
        const disc = room.dispatch(
          { type: 'disconnect', tokenHash, connectionId: stream.connectionId },
          closeTime,
          random,
        )
        publish(disc, closeTime)
        schedule()
      }
    }
    stream.onClose = onClose
    res.once?.('close', onClose)
    res.once?.('error', onClose)
    req?.once?.('close', onClose)
    playerStreams.set(tokenHash, stream)
    ensureBeatSchedule(stepTime)

    // First event on a phone stream is its connection ID, then its view.
    writePlayerEvent(tokenHash, stream, 'connection', { connection: stream.connectionId })
    if (playerStreams.get(tokenHash) === stream) {
      const playerView = room.view({ role: 'player', tokenHash }, stepTime)
      sendStateToPlayer(tokenHash, stream, playerView, true)
    }

    // Publish any state changes from `connect` to other viewers (e.g., player returned).
    publish(result, stepTime, { skipPlayerTokenHash: tokenHash })
    far?.newPhone((event, data) => writePlayerEvent(tokenHash, stream, event, data))
    schedule()
    return { ok: true, status: 200, connectionId: stream.connectionId }
  }

  function openScreenStream(req, res, { closeOnRoomClose = false } = {}) {
    const time = now()
    processOverdue(time)

    // A new screen stream replaces the old one cleanly: tell the old screen `replaced`.
    if (screenStream) {
      const prev = screenStream
      detachScreenStream(prev)
      writeToStream(prev, formatSSE('replaced', {}), () => {})
      endStreamSafely(prev, false)
    }

    prepareSSEResponse(req, res)
    const stream = {
      res,
      req,
      lastSig: null,
      closeOnRoomClose,
      closed: false,
      onClose: null,
    }
    const onClose = () => {
      if (stream.closed) return
      stream.closed = true
      detachScreenStream(stream)
      schedule()
    }
    stream.onClose = onClose
    res.once?.('close', onClose)
    res.once?.('error', onClose)
    req?.once?.('close', onClose)
    screenStream = stream
    codeOnTv = undefined // It may still have one from before its line broke, so it's told either way.
    ensureBeatSchedule(time)

    if (room && room.getState().status !== 'closed') {
      if (roomMeta) {
        writeScreenEvent(stream, 'room', roomMeta)
      }
      if (screenStream === stream) {
        const rawTvView = screenView(time)
        sendStateToScreen(stream, rawTvView, true)
        const { drawing } = stripDrawing(rawTvView)
        if (drawing && screenStream === stream) {
          writeScreenEvent(stream, 'drawing', drawing)
        }
      }
    } else {
      const closedView = { viewer: 'tv', status: 'closed', reason: lastCloseReason ?? 'closed' }
      sendStateToScreen(stream, closedView, true)
    }
    tellCode()
    live.newScreen()
    far?.newTv()

    schedule()
    return { ok: true, status: 200 }
  }

  // The photo and step behind an address the TV was given, or null once the game has moved on from it.
  function screenPhoto(file) {
    if (!room) return null
    screenView(Math.max(room.getState().lastNow, now()))
    return photoNames.find(file)
  }

  function checkPlayerConnection(tokenHash, connection) {
    const state = room.getState()
    if (state.removedTokenHashes.has(tokenHash)) {
      return { ok: false, status: 403, code: 'player-removed' }
    }
    const player = phoneWith(state, tokenHash)
    if (!player) {
      return { ok: false, status: 409, code: 'not-joined' }
    }
    const stream = playerStreams.get(tokenHash)
    if (!stream) {
      return { ok: false, status: 409, code: 'not-connected' }
    }
    if (stream.connectionId !== connection || player.connectionId !== connection) {
      return { ok: false, status: 409, code: 'replaced' }
    }
    return { ok: true, stream, player }
  }

  function here(tokenHash, connection) {
    const time = now()
    processOverdue(time)
    if (!room || room.getState().status === 'closed') {
      schedule()
      return { ok: false, status: 410, code: 'room-closed' }
    }
    const check = checkPlayerConnection(tokenHash, connection)
    if (!check.ok) {
      schedule()
      return check
    }
    check.stream.lastHereAt = time
    check.stream.waitedFor = false
    schedule()
    return { ok: true, status: 200, reply: { ok: true } }
  }

  // A local input goes straight to its seat's slot: no command, no view.
  function input(tokenHash, connection, thumb) {
    if (!room) return { ok: false, status: 410, code: 'room-closed' }
    const check = checkPlayerConnection(tokenHash, connection)
    if (!check.ok) return check
    if (thumb.more?.length > MAX_MORE) {
      const state = room.getState()
      if (!state.games?.get(state.game?.kind)?.body) return { ok: false, status: 400, code: 'invalid-input' }
      if (cameraSeat(state) !== check.player.id) return { ok: false, status: 409, code: 'not-camera' }
    }
    const code = live.input(check.player.id, connection, thumb, now())
    return code ? { ok: false, status: 409, code } : { ok: true, status: 200 }
  }

  // The camera's picture, or without `bytes` only whether it would be taken.
  function takeMirror(tokenHash, ask, bytes = null, pose = null) {
    if (!room) return { ok: false, status: 410, code: 'room-closed' }
    const { player, refuse } = pictureOf(tokenHash, ask)
    if (refuse) return refuse
    const state = room.getState()
    const code = mirror.refuse(state, player, ask)
    if (code) return { ok: false, status: 409, code }
    const large = takesLargePicture(state)
    if (bytes && large !== Boolean(pose)) return { ok: false, status: 409, code: 'old-round' }
    if (large) {
      mirror.check(state)
      if (mirror.waiting()) return { ok: false, status: 429, code: 'picture-wait' }
    }
    if (bytes) mirror.keep(player, ask, bytes, pose)
    return { ok: true, status: 200, large }
  }

  function mirrorOff(tokenHash, ask) {
    if (!room) return { ok: false, status: 410, code: 'room-closed' }
    const { player, refuse } = pictureOf(tokenHash, ask)
    if (refuse) return refuse
    const code = mirror.off(room.getState(), player, ask)
    return code ? { ok: false, status: 409, code } : { ok: true, status: 200 }
  }

  // The phone's offer for the line of its large picture. Without one it only asks whether it's the camera at all, `false` ends the line, and
  // { round } needs none.
  async function cameraLine(tokenHash, ask, offer = null) {
    if (!room) return { ok: false, status: 410, code: 'room-closed' }
    const { player, refuse } = pictureOf(tokenHash, ask)
    if (refuse) return refuse
    const code = line.refuse(room.getState(), player, offer === null || Boolean(offer.round))
    if (code) return { ok: false, status: 409, code }
    if (offer === false) line.off()
    if (!offer) return { ok: true, status: 200 }
    if (offer.round) {
      const said = roundLine(offer.round)
      if (said) report(`gamesCamera:${room.getState().game.kind}:${said}`)
      return said ? { ok: true, status: 200 } : { ok: false, status: 400, code: 'invalid-round' }
    }
    const answer = await line.offer(room.getState(), player, ask, offer)
    return answer ? { ok: true, status: 200, reply: { sdp: answer } } : { ok: false, status: 409, code: 'no-stage' }
  }

  // The picture behind an address this TV page was given, or null.
  function screenMirror(ask) {
    mirror.check(room?.getState())
    return mirror.find(ask)
  }

  // ---- The house's camera (house-camera.mjs). It has a page of its own and no seat, and it's here also without a room.

  function writeCameraEvent(event, data) {
    const stream = cameraStream
    return writeToStream(stream, formatSSE(event, data), () => closeCamera(stream))
  }

  // Its line is gone. Whether that's sleep, the owner of its state decides.
  function closeCamera(stream) {
    if (cameraStream === stream) cameraStream = null
    if (stream.onClose) {
      for (const [from, type] of [[stream.res, 'close'], [stream.res, 'error'], [stream.req, 'close']]) from?.off?.(type, stream.onClose)
      stream.onClose = null
    }
    houseCamera.closed(stream.connectionId)
    live.letGo(HOUSE)
    if (!hasAnyStream()) nextBeatAt = null
    checkMirror()
  }

  function houseSeat() {
    return cameraStream && houseCamera.who() ? { id: HOUSE, connected: true, connectionId: cameraStream.connectionId } : null
  }

  // A game in front of a camera that has none yet. Its first screen counts too, so the code is there when that's over.
  function waitsForCamera() {
    const { status, game, games } = room?.getState() ?? {}
    if (status !== 'playing' || !(game.kind === 'pier' || games.get(game.kind).body)) return false
    return ['ready', 'camera'].includes(game.state?.step) && game.state.camera === null
  }

  // The code only exists while it's good for something, and the TV has it only while its game waits.
  function tellCode() {
    if (!houseCamera) return
    const waits = waitsForCamera()
    if (!waits) houseCamera.gameHasCamera()
    else if (!houseCamera.who()) houseCamera.giveCode(false)
    const code = waits ? houseCamera.code() : null
    if (!screenStream || code === codeOnTv) return
    codeOnTv = code
    writeScreenEvent(screenStream, 'camera-code', { qr: code && cameraQr(code) })
  }

  // The camera's page hears only of the game it's wanted for. After everything that happens in the room.
  function tellCamera(time) {
    if (!houseCamera) return
    tellCode()
    if (!cameraStream) return
    const view = room ? room.view({ role: 'camera' }, time) : { viewer: 'camera', status: 'waiting' }
    const sig = viewSignature(view)
    if (sig === cameraStream.lastSig || !fits(view, MAX_PHONE_VIEW_BYTES, 'camera')) return
    cameraStream.lastSig = sig
    writeCameraEvent('state', view)
  }

  // Everybody hears what it is now. The room takes it like any other command.
  function houseChanged() {
    if (room && room.getState().status !== 'closed') dispatch({ type: 'house-camera', camera: houseCamera.who() })
    else tellCamera(now())
    checkMirror()
    schedule()
  }

  function checkCamera() {
    if (!houseCamera) return
    const before = JSON.stringify(houseCamera.who())
    const silent = houseCamera.check()
    if (silent !== null && cameraStream?.connectionId === silent) {
      const stream = cameraStream
      closeCamera(stream)
      endStreamSafely(stream, false)
    }
    if (JSON.stringify(houseCamera.who()) !== before) houseChanged()
    else tellCode() // One that ran out is a new one now.
  }

  function dropCamera(event) {
    const stream = cameraStream
    if (!stream) return
    writeCameraEvent(event, {})
    if (cameraStream === stream) closeCamera(stream)
    endStreamSafely(stream, false)
  }

  const refusedChange = code => ({ ok: false, status: 409, code })

  // First for good, and only then anybody hears of it.
  function removeCamera() {
    const why = houseCamera.remove()
    if (why) return refusedChange(why)
    dropCamera('removed')
    live.letGo(HOUSE)
    houseChanged()
    return { ok: true, status: 200 }
  }

  // For its page, and for any other device that asks. What the page remembers of itself is only good together with this.
  function aboutCamera(digest) {
    const who = houseCamera.who()
    const mine = houseCamera.isMine(digest)
    return { mine, name: who?.name ?? null, ...(mine ? { rev: who.rev, isNew: who.isNew ?? false, kept: houseCamera.isKept() } : {}) }
  }

  // Takes the place of whichever there was. The room hears of each of them by itself.
  function addCamera(digest, code, name) {
    const isSame = houseCamera.isMine(digest)
    const had = houseCamera.who() !== null
    const why = houseCamera.add(digest, code, name)
    if (why === 'not-saved') return refusedChange(why)
    if (why) return { ok: false, status: why === 'bad-name' ? 400 : 404, code: why }
    if (had && !isSame) {
      dropCamera('removed')
      live.letGo(HOUSE)
      if (room && room.getState().status !== 'closed') dispatch({ type: 'house-camera', camera: null })
    }
    houseChanged()
    return { ok: true, status: 200, reply: aboutCamera(digest) }
  }

  // From a player's phone: whoever chooses the games, or anybody at home while a game waits and there's no camera. `of` is
  // the camera the new one is for, or null for none: what somebody's page still shows takes no other's place.
  function cameraCode(tokenHash, connection, of) {
    if (!room) return { ok: false, status: 410, code: 'room-closed' }
    const check = checkPlayerConnection(tokenHash, connection)
    if (!check.ok) return check
    const mayRun = check.player.id === room.getState().hostId
    if (isFar(check.player) || (!mayRun && (houseCamera.who() || !waitsForCamera()))) return { ok: false, status: 403, code: 'not-host' }
    if (!houseCamera.isIt(of)) return refusedChange('changed')
    const { code, msLeft } = houseCamera.giveCode(mayRun)
    tellCode()
    schedule()
    return { ok: true, status: 200, reply: { code, msLeft, qr: cameraQr(code) } }
  }

  function removeCameraFrom(tokenHash, connection, of) {
    if (!room) return { ok: false, status: 410, code: 'room-closed' }
    const check = checkPlayerConnection(tokenHash, connection)
    if (!check.ok) return check
    if (isFar(check.player) || check.player.id !== room.getState().hostId) return { ok: false, status: 403, code: 'not-host' }
    return houseCamera.isIt(of) ? removeCamera() : refusedChange('changed')
  }

  function openCameraStream(digest, req, res, { onOpen = null } = {}) {
    const time = now()
    processOverdue(time)
    if (!houseCamera.isMine(digest)) return { ok: false, status: 403, code: 'not-camera' }
    dropCamera('replaced')
    onOpen?.()
    prepareSSEResponse(req, res)
    const stream = cameraStream = { res, req, connectionId: nextConnectionId(), lastSig: null, closed: false, onClose: null }
    houseCamera.opened(stream.connectionId)
    stream.onClose = () => {
      if (stream.closed) return
      stream.closed = true
      closeCamera(stream)
      schedule()
    }
    res.once?.('close', stream.onClose)
    res.once?.('error', stream.onClose)
    req?.once?.('close', stream.onClose)
    ensureBeatSchedule(time)
    writeCameraEvent('connection', { connection: stream.connectionId, version: cameraVersion })
    tellCamera(time)
    schedule()
    return { ok: true, status: 200 }
  }

  // Everything it sends is held against the device as it is now, so one that was removed can send nothing.
  function checkCameraConnection(digest, connection) {
    if (!houseCamera.isMine(digest)) return { ok: false, status: 403, code: 'not-camera' }
    if (!cameraStream) return { ok: false, status: 409, code: 'not-connected' }
    return cameraStream.connectionId === connection ? { ok: true } : { ok: false, status: 409, code: 'replaced' }
  }

  const ofCamera = {
    about: aboutCamera,
    who: () => houseCamera.who(),
    isWanted: () => waitsForCamera(),
    add: addCamera,
    code: cameraCode,
    removeFrom: removeCameraFrom,
    openStream: openCameraStream,
    here(digest, connection, doing) {
      const time = now()
      processOverdue(time)
      const check = checkCameraConnection(digest, connection)
      if (check.ok && houseCamera.says(connection, doing)) houseChanged()
      schedule()
      return check.ok ? { ok: true, status: 200 } : check
    },
    act(digest, connection, { stage, action, fields }) {
      const check = checkCameraConnection(digest, connection)
      return check.ok ? dispatch({ type: 'house-act', stage, action, fields }) : check
    },
    input(digest, connection, thumb) {
      const check = checkCameraConnection(digest, connection)
      if (!check.ok) return check
      // It only looks whether anybody is still here (room.mjs), and its page tells that by itself.
      if (room?.getState().hands) return { ok: true, status: 200 }
      if (cameraSeat(room?.getState()) !== HOUSE) return { ok: false, status: 409, code: 'not-camera' }
      const code = live.input(HOUSE, connection, thumb, now())
      return code ? { ok: false, status: 409, code } : { ok: true, status: 200 }
    },
    stop(digest) {
      if (!houseCamera.isMine(digest)) return { ok: false, status: 403, code: 'not-camera' }
      return removeCamera()
    },
    // For the family's page, which knows by itself who may ask (control-link.mjs).
    giveCode(of) {
      if (!houseCamera.isIt(of)) return refusedChange('changed')
      const given = houseCamera.giveCode(true)
      tellCode()
      schedule()
      return { ok: true, ...given }
    },
    remove: of => (houseCamera.isIt(of) ? removeCamera() : refusedChange('changed')),
  }

  // ---- The people of the house (people.mjs), from the family's page or a phone at home that runs games. In a room that's
  // open they come in there, and otherwise they're in for the next one.

  const isOpen = () => room !== null && room.getState().status !== 'closed'
  // A game that's over by now gives its medal first. What the room hears after this is about the same moment, so it's told
  // with the same time: one that ends in between gives its medal after that, and not into a list from before it.
  function catchUp() {
    const time = now()
    processOverdue(time)
    schedule()
    return time
  }
  const ofPeople = people && {
    state() {
      const state = isOpen() ? room.getState() : null
      const places = state ? whoIsIn(state) : people.tonight()
      const last = people.last()
      return {
        people: people.list().map(one => ({ ...one, in: places.includes(one.person), last: last.includes(one.person) })),
        guests: places.filter(place => GUESTS.includes(place)),
        medals: people.medals() !== null,
      }
    },
    countMedals(on) {
      const time = catchUp()
      const result = people.countMedals(on)
      if (result.ok && isOpen()) dispatch({ type: 'people', people: people.list(), medals: people.medals() }, time)
      return result.ok ? { ok: true, status: 200, reply: {} } : refusedChange(result.code)
    },
    edit(what, { person, ...rest }) {
      const time = catchUp()
      const result = what === 'add' ? people.add(rest) : what === 'change' ? people.change(person, rest) : people.remove(person)
      if (result.ok && isOpen()) dispatch({ type: 'people', people: people.list(), medals: people.medals() }, time)
      // Whoever was just written down is here.
      if (result.ok && what === 'add') ofPeople.come(result.person)
      return result.ok ? { ok: true, status: 200, reply: {} } : refusedChange(result.code)
    },
    come(place) {
      if (isOpen()) return dispatch(place === 'guest' ? { type: 'operator-guest' } : { type: 'operator-in', person: place })
      const places = people.tonight()
      const next = place === 'guest' ? GUESTS.find(id => !places.includes(id)) : place
      if (!places.includes(next)) {
        if (places.length >= GUESTS.length) return refusedChange('room-full')
        if (PEOPLE.includes(next) && !people.list().some(({ person }) => person === next)) return refusedChange('unknown-person')
        people.sat([...places, next], false)
      }
      return { ok: true, status: 200, reply: {} }
    },
    go(place) {
      if (isOpen()) return dispatch({ type: 'operator-out', person: place })
      people.sat(people.tonight().filter(other => other !== place), false)
      return { ok: true, status: 200, reply: {} }
    },
  }

  // From a phone in the room: only the one that chooses, and only when the house lets it run games. A guest's phone may
  // choose too, and puts people in, but changes nobody's name.
  function editPeople(tokenHash, connection, what, fields) {
    if (!room || !ofPeople) return { ok: false, status: 410, code: 'room-closed' }
    const check = checkPlayerConnection(tokenHash, connection)
    if (!check.ok) return check
    if (isFar(check.player) || !check.player.runs || check.player.id !== room.getState().hostId) return { ok: false, status: 403, code: 'not-host' }
    return ofPeople.edit(what, fields)
  }

  // Whose picture it is: the seat's, or the house's camera.
  function pictureOf(tokenHash, ask) {
    if (!ask.house) {
      const check = checkPlayerConnection(tokenHash, ask.connection)
      return check.ok ? { player: check.player } : { refuse: check }
    }
    const check = houseCamera ? checkCameraConnection(tokenHash, ask.connection) : { ok: false, status: 404, code: 'not-found' }
    return check.ok ? { player: houseSeat() } : { refuse: check }
  }

  // What games/far/evening.mjs may do besides dispatch(). Its players have no stream here.
  const forFar = {
    thumb: (id, connection, { round, n, x, y, button }) => live.input(id, connection, { round, n, x, y, button }, now()),
    letGo: id => live.letGo(id),
    newWatcher: () => live.newOther(),
    isLive: () => live.isOn(),
    hasTv: () => screenStream !== null,
    toTv: (event, data) => screenStream !== null && writeScreenEvent(screenStream, event, data),
    toPhones(event, data) {
      for (const [tokenHash, stream] of [...playerStreams]) {
        if (playerStreams.get(tokenHash) === stream) writePlayerEvent(tokenHash, stream, event, data)
      }
    },
  }
  function letFarIn(evening) {
    far = evening
    return forFar
  }

  // Somebody at home waves back. It's no command: the room never hears of it.
  function wave(tokenHash, connection, what) {
    if (!room) return { ok: false, status: 410, code: 'room-closed' }
    const check = checkPlayerConnection(tokenHash, connection)
    if (!check.ok) return check
    const { ok, code } = far?.wave(check.player.id, what) ?? { ok: false, code: 'not-now' }
    return ok ? { ok, status: 200 } : { ok, status: 409, code }
  }

  function playerCommand(tokenHash, connection, command) {
    const time = now()
    processOverdue(time)
    if (!room || room.getState().status === 'closed') {
      schedule()
      return { ok: false, status: 410, code: 'room-closed', events: [] }
    }
    const check = checkPlayerConnection(tokenHash, connection)
    if (!check.ok) {
      schedule()
      return { ...check, events: [] }
    }
    const stepTime = Math.max(room.getState().lastNow, time)
    const result = room.dispatch({ ...command, tokenHash }, stepTime, random)
    publish(result, stepTime)
    schedule()
    return result
  }

  function closeRoom(reason = 'closed') {
    const time = now()
    if (!room || room.getState().status === 'closed') {
      schedule()
      return { ok: true, alreadyClosed: true }
    }
    const stepTime = Math.max(room.getState().lastNow, time)
    const result = room.dispatch({ type: 'close', reason }, stepTime, random)
    publish(result, stepTime)
    schedule()
    return result
  }

  function closeScreenStream() {
    if (!screenStream) return
    const s = screenStream
    detachScreenStream(s)
    endStreamSafely(s, false)
    schedule()
  }

  function destroy() {
    destroyed = true
    clearScheduledTimer()
    live.stop()
    mirror.drop()
    line.off()
    for (const [tokenHash, stream] of [...playerStreams.entries()]) {
      detachPlayerStream(tokenHash, stream)
      endStreamSafely(stream, true)
    }
    pendingJoins.clear()
    if (screenStream) {
      const s = screenStream
      detachScreenStream(s)
      endStreamSafely(s, true)
    }
    if (cameraStream) {
      const s = cameraStream
      closeCamera(s)
      endStreamSafely(s, true)
    }
    room = null
    roomMeta = null
  }

  schedule()

  return {
    getRoom: () => room,
    setRoom,
    sessionView,
    dispatch,
    join,
    givePass,
    joinWithPass,
    seatsOfHolders,
    openPlayerStream,
    openScreenStream,
    screenPhoto,
    screenMirror,
    here,
    input,
    mirror: takeMirror,
    mirrorOff,
    cameraLine,
    camera: houseCamera ? ofCamera : null,
    people: ofPeople,
    played: () => people?.played() ?? null,
    editPeople,
    playerCommand,
    wave,
    letFarIn,
    closeRoom,
    closeScreenStream,
    tick,
    destroy,
    hasScreenStream: () => screenStream !== null,
  }
}
