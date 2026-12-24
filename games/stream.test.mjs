import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { loadContent } from './content.mjs'
import { createRoom } from './room.mjs'
import { hashToken } from './http.mjs'
import { mulberry32 } from './test-helpers.mjs'
import {
  ALL_AWAY_CLOSE_MS,
  BEAT_INTERVAL_MS,
  HERE_TIMEOUT_MS,
  JOIN_STREAM_TIMEOUT_MS,
  MAX_PHONE_VIEW_BYTES,
  MAX_TV_VIEW_BYTES,
  STREAM_HIGH_WATER_BYTES,
  createRoomHub,
} from './stream.mjs'

const content = loadContent()

function makeMockStream({ writableLength = 0 } = {}) {
  const res = new EventEmitter()
  const req = new EventEmitter()
  req.socket = {
    writableLength,
    setTimeout() {},
    setNoDelay() {},
  }
  req.setTimeout = () => {}
  res.socket = req.socket
  res.writableLength = 0
  res.writableEnded = false
  res.destroyed = false
  res.chunks = []
  res.statusCode = null
  res.headers = null
  res.writeHead = (status, headers) => {
    res.statusCode = status
    res.headers = headers
  }
  res.flushHeaders = () => {
    res.flushed = true
  }
  res.write = chunk => {
    if (res.destroyed || res.writableEnded) throw new Error('write after end')
    res.chunks.push(String(chunk))
    return true
  }
  res.end = chunk => {
    if (chunk) res.chunks.push(String(chunk))
    res.writableEnded = true
    res.emit('close')
  }
  res.destroy = () => {
    res.destroyed = true
    res.emit('close')
  }
  res.events = () => parseSSE(res.chunks.join(''))
  return { req, res }
}

function parseSSE(raw) {
  const out = []
  for (const frame of raw.split('\n\n')) {
    if (!frame.trim()) continue
    let event = null
    const dataLines = []
    for (const line of frame.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7)
      else if (line.startsWith('data: ')) dataLines.push(line.slice(6))
    }
    if (event) {
      out.push({ event, data: JSON.parse(dataLines.join('\n')) })
    }
  }
  return out
}

function makeFixture() {
  let time = 10_000
  let connSeq = 0
  const random = mulberry32(42)
  const room = createRoom({ now: time, random, packs: content.packs })
  const closedReasons = []
  const meta = {
    address: 'https://games.example.test:8756/',
    code: room.getState().code,
    qr: Array(33).fill('0'.repeat(33)),
  }
  const hub = createRoomHub({
    room,
    roomMeta: meta,
    now: () => time,
    random,
    nextConnectionId: () => `conn-${++connSeq}`,
    onRoomClosed: reason => closedReasons.push(reason),
    autoTimer: false,
  })
  return {
    hub,
    room,
    meta,
    closedReasons,
    now: () => time,
    advance: ms => {
      time += ms
      hub.tick()
    },
    setTime: t => {
      time = t
    },
  }
}

test('join without stream disconnects after 10 s, then marks player away 10 s later', () => {
  const f = makeFixture()
  const code = f.room.getState().code
  const tokA = hashToken('player-a')
  const tokB = hashToken('player-b')

  const jA = f.hub.join(tokA, code, 'avatar-01')
  assert.equal(jA.ok, true)
  const sA = makeMockStream()
  assert.equal(f.hub.openPlayerStream(tokA, sA.req, sA.res).ok, true)

  // Player B joins, never opens a stream.
  const jB = f.hub.join(tokB, code, 'avatar-02')
  assert.equal(jB.ok, true)
  assert.equal(f.room.getState().players.find(p => p.tokenHash === tokB).connected, true)

  // Keep A alive via `here` while 10 s elapse.
  const connA = sA.res.events().find(e => e.event === 'connection').data.connection
  f.advance(4_000)
  assert.equal(f.hub.here(tokA, connA).ok, true)
  f.advance(4_000)
  assert.equal(f.hub.here(tokA, connA).ok, true)
  // At +8 s, B is still connected.
  assert.equal(f.room.getState().players.find(p => p.tokenHash === tokB).connected, true)

  // At +10 s, B disconnects due to no stream.
  f.advance(JOIN_STREAM_TIMEOUT_MS - 8_000)
  const bAfter10 = f.room.getState().players.find(p => p.tokenHash === tokB)
  assert.equal(bAfter10.connected, false)
  assert.equal(bAfter10.away, false)

  // Keep A alive for another 10 s -> B becomes away at +20 s.
  assert.equal(f.hub.here(tokA, connA).ok, true)
  f.advance(5_000)
  assert.equal(f.hub.here(tokA, connA).ok, true)
  f.advance(5_000)
  assert.equal(f.room.getState().players.find(p => p.tokenHash === tokB).away, true)
})

test('repeated join with active stream keeps existing connectionId; silent phone ends after 6 s', () => {
  const f = makeFixture()
  const code = f.room.getState().code
  const tokA = hashToken('player-a')

  assert.equal(f.hub.join(tokA, code, 'avatar-01').ok, true)
  const sA = makeMockStream()
  const open = f.hub.openPlayerStream(tokA, sA.req, sA.res)
  assert.equal(open.ok, true)

  // Retrying join while stream is open leaves connectionId untouched.
  const retry = f.hub.join(tokA, code, 'avatar-01')
  assert.equal(retry.ok, true)
  assert.equal(retry.reply.rejoined, true)
  assert.equal(retry.reply.connectionId, open.connectionId)
  assert.equal(f.hub.here(tokA, open.connectionId).ok, true)

  // Silent for 5999 ms -> still alive.
  f.advance(HERE_TIMEOUT_MS - 1)
  assert.equal(sA.res.writableEnded, false)
  assert.equal(f.room.getState().players[0].connected, true)

  // 1 ms later (6000 ms total without here) -> stream ends and room gets disconnect.
  // Because no other stream holds the seat, here/do get 409 not-connected (not replaced).
  f.advance(1)
  assert.equal(sA.res.writableEnded, true)
  assert.equal(f.room.getState().players[0].connected, false)
  const afterHere = f.hub.here(tokA, open.connectionId)
  assert.equal(afterHere.status, 409)
  assert.equal(afterHere.code, 'not-connected')
  const afterDo = f.hub.playerCommand(tokA, open.connectionId, { type: 'set-name', name: 'AfterBlink' })
  assert.equal(afterDo.status, 409)
  assert.equal(afterDo.code, 'not-connected')
})

test('second tab gets fresh connectionId, old tab receives replaced and gets 409 on here/do', () => {
  const f = makeFixture()
  const code = f.room.getState().code
  const tokA = hashToken('player-a')

  f.hub.join(tokA, code, 'avatar-01')
  const tab1 = makeMockStream()
  const open1 = f.hub.openPlayerStream(tokA, tab1.req, tab1.res)
  assert.equal(open1.ok, true)

  const tab2 = makeMockStream()
  const open2 = f.hub.openPlayerStream(tokA, tab2.req, tab2.res)
  assert.equal(open2.ok, true)
  assert.notEqual(open2.connectionId, open1.connectionId)

  // Old tab received replaced event and ended; player stays connected!
  assert.equal(tab1.res.writableEnded, true)
  assert.ok(tab1.res.events().some(e => e.event === 'replaced'))
  assert.equal(f.room.getState().players[0].connected, true)

  // Old tab cannot keep seat alive or send commands.
  const oldHere = f.hub.here(tokA, open1.connectionId)
  assert.equal(oldHere.status, 409)
  assert.equal(oldHere.code, 'replaced')
  const oldDo = f.hub.playerCommand(tokA, open1.connectionId, { type: 'set-name', name: 'OldTab' })
  assert.equal(oldDo.status, 409)
  assert.equal(oldDo.code, 'replaced')
  assert.equal(f.room.getState().players[0].name, null)

  // New tab works normally.
  assert.equal(f.hub.here(tokA, open2.connectionId).ok, true)
  assert.equal(f.hub.playerCommand(tokA, open2.connectionId, { type: 'set-name', name: 'NewTab' }).ok, true)
  assert.equal(f.room.getState().players[0].name, 'NewTab')
})

test('screen stream strips drawing from state, sends drawing snapshot on connect, and receives draw/clear/beat', () => {
  const f = makeFixture()
  const code = f.room.getState().code
  const tokA = hashToken('player-a')
  const tokB = hashToken('player-b')

  const screen1 = makeMockStream()
  f.hub.openScreenStream(screen1.req, screen1.res)
  assert.equal(screen1.res.flushed, true)
  const initialEvents = screen1.res.events()
  assert.equal(initialEvents[0].event, 'room')
  assert.deepEqual(initialEvents[0].data, f.meta)
  assert.equal(initialEvents[1].event, 'state')
  assert.equal(initialEvents[1].data.status, 'lobby')

  f.hub.join(tokA, code, 'avatar-01')
  f.hub.join(tokB, code, 'avatar-02')
  const sA = makeMockStream()
  const sB = makeMockStream()
  const openA = f.hub.openPlayerStream(tokA, sA.req, sA.res)
  const openB = f.hub.openPlayerStream(tokB, sB.req, sB.res)

  // Start Draw and Guess.
  const start = f.hub.playerCommand(tokA, openA.connectionId, {
    type: 'start-game', game: 'draw', packId: 'kids', stage: f.room.getState().stageNumber,
  })
  assert.equal(start.ok, true)

  // Advance past 5 s ready stage (keeping both phones alive).
  f.advance(3_000)
  assert.ok(screen1.res.events().some(e => e.event === 'beat'))
  assert.ok(sA.res.events().some(e => e.event === 'beat'))
  f.hub.here(tokA, openA.connectionId)
  f.hub.here(tokB, openB.connectionId)
  f.advance(2_000)
  assert.equal(f.room.getState().game.stage, 'draw-watch')

  // Identify drawer and send a draw batch.
  const drawerId = f.room.getState().game.turn.drawerId
  const drawerTok = drawerId === 'p1' ? tokA : tokB
  const drawerConn = drawerId === 'p1' ? openA.connectionId : openB.connectionId
  const guesserStream = drawerId === 'p1' ? sB : sA

  const drawRes = f.hub.playerCommand(drawerTok, drawerConn, {
    type: 'draw-batch',
    stage: f.room.getState().stageNumber,
    seq: 1,
    ops: [{ op: 'start', color: 1, points: [[100, 100], [150, 150]] }],
  })
  assert.equal(drawRes.ok, true)

  // Screen received draw event, NEVER has `drawing` inside `state`; guesser phone got NO draw event.
  const screen1Events = screen1.res.events()
  assert.ok(screen1Events.some(e => e.event === 'draw' && e.data.seq === 1))
  assert.ok(screen1Events.filter(e => e.event === 'state').every(e => !Object.hasOwn(e.data, 'drawing')))
  assert.ok(guesserStream.res.events().every(e => e.event !== 'draw' && e.event !== 'clear'))

  // A reconnecting screen replaces the old one, sends `replaced`, and gets room + state (no drawing) + drawing snapshot.
  const screen2 = makeMockStream()
  f.hub.openScreenStream(screen2.req, screen2.res)
  assert.equal(screen1.res.writableEnded, true)
  assert.ok(screen1.res.events().some(e => e.event === 'replaced'))
  const s2Events = screen2.res.events()
  assert.equal(s2Events[0].event, 'room')
  assert.equal(s2Events[1].event, 'state')
  assert.equal(Object.hasOwn(s2Events[1].data, 'drawing'), false)
  assert.equal(s2Events[2].event, 'drawing')
  assert.equal(s2Events[2].data.lines.length, 1)

  // Clear sends `clear` event to screen only.
  const clearRes = f.hub.playerCommand(drawerTok, drawerConn, {
    type: 'draw-clear',
    stage: f.room.getState().stageNumber,
  })
  assert.equal(clearRes.ok, true)
  assert.ok(screen2.res.events().some(e => e.event === 'clear'))
  assert.ok(guesserStream.res.events().every(e => e.event !== 'clear'))
})

test('refused late command still publishes deadline transition to all viewers', () => {
  const f = makeFixture()
  const code = f.room.getState().code
  const tokA = hashToken('player-a')

  f.hub.join(tokA, code, 'avatar-01')
  const sA = makeMockStream()
  const openA = f.hub.openPlayerStream(tokA, sA.req, sA.res)
  const screen = makeMockStream()
  f.hub.openScreenStream(screen.req, screen.res)

  f.hub.playerCommand(tokA, openA.connectionId, {
    type: 'start-game', game: 'match', packId: 'kids', stage: f.room.getState().stageNumber,
  })
  // Advance past 3 s get-ready into question stage.
  f.advance(3_000)
  f.hub.here(tokA, openA.connectionId)
  const questionStage = f.room.getState().stageNumber
  assert.equal(f.room.getState().game.stage, 'question')

  // Move time past the 30.75 s question deadline WITHOUT calling hub.tick() yet,
  // keeping player alive right before sending a late answer.
  for (let i = 0; i < 6; i++) {
    f.advance(5_000)
    f.hub.here(tokA, openA.connectionId)
  }
  assert.equal(f.room.getState().game.stage, 'question')
  // Jump past the remaining 750 ms grace without calling tick(); send late answer directly.
  f.setTime(f.now() + 800)
  const late = f.hub.playerCommand(tokA, openA.connectionId, {
    type: 'answer', stage: questionStage, choice: 0,
  })
  assert.equal(late.ok, false)
  assert.equal(late.status, 409)
  assert.equal(late.code, 'stale-stage')

  // Both screen and phone received the reveal state even though the command was refused!
  assert.equal(screen.res.events().filter(e => e.event === 'state').at(-1).data.stage, 'reveal')
  assert.equal(sA.res.events().filter(e => e.event === 'state').at(-1).data.stage, 'reveal')
})

test('slow screen past 256 KiB unsent is cut off without delaying or affecting phones', () => {
  const f = makeFixture()
  const code = f.room.getState().code
  const tokA = hashToken('player-a')

  assert.equal(STREAM_HIGH_WATER_BYTES, 256 * 1024)
  const slowScreen = makeMockStream({ writableLength: 256 * 1024 + 1 })
  f.hub.openScreenStream(slowScreen.req, slowScreen.res)
  // Screen exceeded high water mark immediately on first write and was cut off.
  assert.equal(slowScreen.res.destroyed, true)
  assert.equal(f.hub.hasScreenStream(), false)

  // Phone joins and receives state immediately with no delay or error.
  assert.equal(f.hub.join(tokA, code, 'avatar-01').ok, true)
  const sA = makeMockStream()
  const openA = f.hub.openPlayerStream(tokA, sA.req, sA.res)
  assert.equal(openA.ok, true)
  assert.equal(sA.res.events().find(e => e.event === 'state').data.status, 'lobby')
})

test('a view that is too big is reported with who it was for, and never sent', () => {
  const { room } = makeFixture()
  const reports = []
  let extra = 0
  const hub = createRoomHub({
    room: { ...room, view: viewer => ({ viewer: viewer.role, x: 'a'.repeat(extra) }) },
    now: () => 10_000, random: mulberry32(1), autoTimer: false, report: event => reports.push(event),
  })
  const tv = makeMockStream()
  hub.openScreenStream(tv.req, tv.res)
  const views = () => tv.res.events().filter(({ event }) => event === 'state').length
  const empty = JSON.stringify({ viewer: 'tv', x: '' }).length
  assert.equal(views(), 1)
  extra = MAX_TV_VIEW_BYTES - empty
  hub.dispatch({ type: 'choose', game: 'draw' })
  assert.deepEqual([views(), reports], [2, []])
  extra++
  hub.dispatch({ type: 'choose', game: 'match' })
  assert.deepEqual([views(), reports], [2, [`stateViewOversized:tv:${MAX_TV_VIEW_BYTES + 1}`]])

  hub.dispatch({ type: 'join', code: room.getState().code, tokenHash: 't1', avatar: content.avatars[0], connectionId: 'c1' })
  reports.length = 0
  extra = MAX_PHONE_VIEW_BYTES
  const phone = makeMockStream()
  hub.openPlayerStream('t1', phone.req, phone.res)
  assert.match(reports[0], /^stateViewOversized:phone:\d+$/)
  assert.equal(phone.res.events().some(({ event }) => event === 'state'), false)
  hub.destroy()
})

test('closing a room sends final closed state, ends phone streams, keeps party screen open, and notifies', () => {
  const f = makeFixture()
  const code = f.room.getState().code
  const tokA = hashToken('player-a')

  const screen = makeMockStream()
  f.hub.openScreenStream(screen.req, screen.res, { closeOnRoomClose: false })
  f.hub.join(tokA, code, 'avatar-01')
  const sA = makeMockStream()
  f.hub.openPlayerStream(tokA, sA.req, sA.res)

  f.hub.closeRoom('party-end')

  assert.deepEqual(f.closedReasons, ['party-end'])
  assert.equal(f.hub.getRoom(), null)
  assert.equal(sA.res.writableEnded, true)
  assert.equal(sA.res.events().filter(e => e.event === 'state').at(-1).data.status, 'closed')
  assert.equal(screen.res.writableEnded, false)
  assert.equal(screen.res.events().filter(e => e.event === 'state').at(-1).data.status, 'closed')
  assert.deepEqual(f.hub.sessionView(tokA), { open: false })
})

test('room closes after every player has been away for 60 s using the injected clock', () => {
  const f = makeFixture()
  const code = f.room.getState().code
  const tokA = hashToken('player-a')
  const tokB = hashToken('player-b')

  const screen = makeMockStream()
  f.hub.openScreenStream(screen.req, screen.res, { closeOnRoomClose: false })
  f.hub.join(tokA, code, 'avatar-01')
  f.hub.join(tokB, code, 'avatar-02')
  const sA = makeMockStream()
  const sB = makeMockStream()
  const openA = f.hub.openPlayerStream(tokA, sA.req, sA.res)
  const openB = f.hub.openPlayerStream(tokB, sB.req, sB.res)

  // Player A goes silent -> disconnected at +6s, away at +16s. Player B stays connected.
  f.advance(5_000)
  f.hub.here(tokB, openB.connectionId)
  f.advance(2_000) // A disconnected at 6s
  f.hub.here(tokB, openB.connectionId)
  f.advance(5_000)
  f.hub.here(tokB, openB.connectionId)
  f.advance(5_000) // A is now away (17s > 16s); B still active
  f.hub.here(tokB, openB.connectionId)
  assert.equal(f.room.getState().players[0].away, true)
  assert.equal(f.room.getState().players[1].away, false)

  // Now B goes silent too -> disconnected at +6s, away at +16s from B's last here.
  f.advance(6_000)
  assert.equal(f.room.getState().players[1].connected, false)
  f.advance(10_000)
  assert.equal(f.room.getState().players[1].away, true)

  // 1 ms before 60 s after ALL players became away -> room still open!
  f.advance(ALL_AWAY_CLOSE_MS - 1)
  assert.ok(f.hub.getRoom() !== null)
  assert.deepEqual(f.closedReasons, [])

  // At 60 s -> room closes with reason 'all-away' and notifies screen & onRoomClosed!
  f.advance(1)
  assert.equal(f.hub.getRoom(), null)
  assert.deepEqual(f.closedReasons, ['all-away'])
  assert.equal(screen.res.events().filter(e => e.event === 'state').at(-1).data.status, 'closed')
})

test('phone stream cut off for backpressure counts as disconnected and becomes away; unused exports removed', () => {
  const f = makeFixture()
  assert.equal(f.hub.getRoomMeta, undefined)
  assert.equal(f.hub.playerStreamCount, undefined)
  assert.equal(f.hub.nextTimerAt, undefined)

  const code = f.room.getState().code
  const tokA = hashToken('player-a')
  const tokB = hashToken('player-b')
  f.hub.join(tokA, code, 'avatar-01')
  f.hub.join(tokB, code, 'avatar-02')

  const sA = makeMockStream()
  const sB = makeMockStream()
  const openA = f.hub.openPlayerStream(tokA, sA.req, sA.res)
  const openB = f.hub.openPlayerStream(tokB, sB.req, sB.res)

  // Simulate player B falling > 256 KiB behind on its SSE socket when the game starts
  sB.res.socket.writableLength = STREAM_HIGH_WATER_BYTES + 1
  f.hub.playerCommand(tokA, openA.connectionId, {
    type: 'start-game', game: 'match', packId: 'kids', stage: f.room.getState().stageNumber,
  })

  assert.equal(sB.res.destroyed, true, 'lagging phone stream destroyed')
  assert.equal(f.room.getState().players[1].connected, false, 'cut-off phone immediately counts as disconnected')

  // 10 s later, player B is marked away (while player A stays active via here)
  f.advance(5_000)
  f.hub.here(tokA, openA.connectionId)
  f.advance(5_000)
  assert.equal(f.room.getState().players[1].away, true, 'cut-off phone becomes away after 10 s')
})
