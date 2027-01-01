import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AWAY_MS,
  HOST_HANDOVER_MS,
  MAX_SEATS,
  ROOM_FULL_MESSAGE,
  LEAVING_MS,
  NOBODY_MS,
  createRoom,
} from './room.mjs'
import { MATCH_GET_READY_MS, MATCH_REVEAL_MS } from './match.mjs'
import { DRAW_READY_MS, DRAW_WATCH_MS } from './draw.mjs'
import {
  assertEventsSafe,
  assertViewSafe,
  makeKidsPack,
  makeWordsPack,
  mulberry32,
} from './test-helpers.mjs'

function makeRoom(seed = 7) {
  return createRoom({
    now: 0,
    random: mulberry32(seed),
    packs: [makeKidsPack(), makeWordsPack()],
  })
}

test('room joining: two taps on one avatar, 9th player sees full, lost join reply is idempotent, wrong code 404', () => {
  const room = makeRoom(1)
  const code = room.getState().code

  // Wrong code
  assert.equal(room.dispatch({ type: 'room-info', code: 'ZZZZ' }, 0).status, 404)
  assert.equal(room.dispatch({ type: 'join', code: 'ZZZZ', tokenHash: 't1', avatar: 'avatar-01' }, 0).status, 404)

  // First join succeeds and becomes host
  const j1 = room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 10)
  assert.equal(j1.ok, true)
  assert.equal(j1.reply.isHost, true)

  // Two taps on the same avatar: second gets 409 with takenAvatars, then picks another
  const collision = room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-01' }, 20)
  assert.equal(collision.ok, false)
  assert.equal(collision.status, 409)
  assert.equal(collision.code, 'avatar-taken')
  assert.deepEqual(collision.details.takenAvatars, ['avatar-01'])

  // Lost join reply: repeating join with same cookie returns existing seat idempotently
  const retry = room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 30)
  assert.equal(retry.ok, true)
  assert.equal(retry.reply.rejoined, true)
  assert.equal(retry.reply.playerId, j1.reply.playerId)
  assert.equal(room.getState().players.length, 1)

  // Fill all 8 seats
  for (let i = 2; i <= MAX_SEATS; i++) {
    const r = room.dispatch({
      type: 'join',
      code,
      tokenHash: `t${i}`,
      avatar: `avatar-0${i}`,
    }, 30 + i * 10)
    assert.equal(r.ok, true)
  }
  assert.equal(room.getState().players.length, 8)

  // Two people racing for last seat -> 9th gets room-full with exact message
  const ninth = room.dispatch({ type: 'join', code, tokenHash: 't9', avatar: 'avatar-09' }, 200)
  assert.equal(ninth.ok, false)
  assert.equal(ninth.status, 409)
  assert.equal(ninth.code, 'room-full')
  assert.equal(ninth.message, ROOM_FULL_MESSAGE)

  const info = room.dispatch({ type: 'room-info', code }, 210)
  assert.equal(info.reply.full, true)
  assert.equal(info.reply.message, ROOM_FULL_MESSAGE)

  // Unjoined viewer sees room full without leaking room code
  const unjoinedView = room.view({ role: 'player', tokenHash: 't9' }, 210)
  assert.equal(unjoinedView.status, 'unjoined')
  assert.equal(unjoinedView.full, true)
  assert.equal(Object.hasOwn(unjoinedView, 'code'), false)
})

test('host handover: immediate on leave, after 30 s away until they are back, return before 30 s keeps host, nobody connected -> next return gets it', () => {
  const room = makeRoom(2)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-02' }, 10)
  room.dispatch({ type: 'join', code, tokenHash: 't3', avatar: 'avatar-03' }, 20)
  assert.equal(room.getState().hostId, 'p1')

  // Host locks phone (disconnect) and unlocks after 29.999 s -> keeps host!
  room.dispatch({ type: 'disconnect', tokenHash: 't1' }, 1000)
  room.tick(1000 + HOST_HANDOVER_MS - 1)
  assert.equal(room.getState().hostId, 'p1')
  room.dispatch({ type: 'connect', tokenHash: 't1' }, 1000 + HOST_HANDOVER_MS - 1)
  assert.equal(room.getState().hostId, 'p1')

  // Host locks phone for 30 s -> moves to longest-joined connected player (p2), and back when they return.
  room.dispatch({ type: 'disconnect', tokenHash: 't1' }, 50_000)
  room.tick(50_000 + HOST_HANDOVER_MS)
  assert.equal(room.getState().hostId, 'p2')
  room.dispatch({ type: 'connect', tokenHash: 't1' }, 90_000)
  assert.equal(room.getState().hostId, 'p1')
  room.dispatch({ type: 'leave', tokenHash: 't2' }, 91_000)

  // Everyone's Wi-Fi blinks: the first phone back doesn't take the crown from a host gone 3 s.
  room.dispatch({ type: 'disconnect', tokenHash: 't1' }, 92_000)
  room.dispatch({ type: 'disconnect', tokenHash: 't3' }, 92_000)
  room.dispatch({ type: 'connect', tokenHash: 't3' }, 95_000)
  assert.equal(room.getState().hostId, 'p1')
  // The host stays away 30 s in all: then it moves.
  room.tick(92_000 + HOST_HANDOVER_MS)
  assert.equal(room.getState().hostId, 'p3')

  // Nobody is left for 30 s: the first phone back gets it.
  room.dispatch({ type: 'disconnect', tokenHash: 't3' }, 130_000)
  room.tick(130_000 + HOST_HANDOVER_MS)
  room.dispatch({ type: 'connect', tokenHash: 't1' }, 165_000)
  assert.equal(room.getState().hostId, 'p1')
})

test('the crown goes back in the order it was lent, and not to somebody who left', () => {
  const room = makeRoom(4)
  const { code } = room.getState()
  const host = () => room.getState().hostId
  for (const n of [1, 2, 3]) room.dispatch({ type: 'join', code, tokenHash: 't' + n, avatar: 'avatar-0' + n }, n)
  const away = (n, at) => { room.dispatch({ type: 'disconnect', tokenHash: 't' + n }, at); room.tick(at + 40_000) }
  away(1, 1_000)
  away(2, 50_000)
  assert.equal(host(), 'p3')
  room.dispatch({ type: 'connect', tokenHash: 't2' }, 100_000)
  assert.equal(host(), 'p2', 'the second one had it from the first')
  room.dispatch({ type: 'connect', tokenHash: 't1' }, 101_000)
  assert.equal(host(), 'p1')
  assert.deepEqual(room.getState().lent, [])

  // Whoever leaves for good doesn't get it back by joining again.
  away(1, 110_000)
  assert.equal(host(), 'p2')
  room.dispatch({ type: 'leave', tokenHash: 't1' }, 151_000)
  room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 152_000)
  room.dispatch({ type: 'connect', tokenHash: 't1' }, 152_100)
  assert.equal(host(), 'p2')
})

test('whoever chooses can hand it on for good, stop a game, and close the games; nobody else can', () => {
  const room = makeRoom(6)
  const { code } = room.getState()
  const now = () => room.getState()
  const send = (n, command, at) => room.dispatch({ tokenHash: 't' + n, ...command }, at)
  for (const n of [1, 2, 3]) send(n, { type: 'join', code, avatar: 'avatar-0' + n }, n)
  for (const command of [{ type: 'let-choose', targetPlayerId: 'p2' }, { type: 'stop-game', game: 'match', stage: 1 }, { type: 'end-games' }]) {
    assert.equal(send(2, command, 5).code, 'not-host')
  }

  // Handed on: it doesn't come back by itself, as it does after a locked phone.
  send(3, { type: 'disconnect' }, 10)
  assert.equal(send(1, { type: 'let-choose', targetPlayerId: 'p3' }, 20).code, 'player-away')
  assert.equal(send(1, { type: 'let-choose', targetPlayerId: 'p9' }, 20).code, 'player-not-found')
  assert.equal(send(1, { type: 'let-choose', targetPlayerId: 'p2' }, 20).ok, true)
  send(1, { type: 'disconnect' }, 30)
  send(1, { type: 'connect' }, 40)
  assert.equal(now().hostId, 'p2')

  // Stopped in the middle, whatever the round is by now, and only the game it names.
  assert.equal(send(2, { type: 'stop-game', game: 'match', stage: now().stageNumber }, 50).code, 'not-now')
  assert.equal(send(2, { type: 'start-game', game: 'match', stage: now().stageNumber }, 60).ok, true)
  const asked = now().stageNumber
  room.tick(60 + MATCH_GET_READY_MS)
  const { stageNumber } = now()
  assert.ok(stageNumber > asked)
  assert.equal(send(2, { type: 'stop-game', game: 'draw', stage: asked }, 5_000).code, 'not-now')
  assert.equal(send(2, { type: 'stop-game', game: 'match' }, 5_000).code, 'invalid-stage')
  const stop = { type: 'stop-game', game: 'match', stage: asked }
  assert.equal(send(2, stop, 5_000).ok, true)
  assert.deepEqual([now().status, now().game, now().stageNumber > stageNumber, now().players.length], ['lobby', null, true, 3])
  // The same word once more, late, when the game was started again: that one goes on.
  assert.equal(send(2, { type: 'start-game', game: 'match', stage: now().stageNumber }, 5_010).ok, true)
  assert.equal(send(2, stop, 5_020).code, 'stage-changed')
  assert.equal(now().status, 'playing')
  assert.equal(send(2, { ...stop, stage: now().stageNumber }, 5_030).ok, true)

  // Everybody says for themselves whether they're a Little player, and nobody for others.
  assert.equal(send(1, { type: 'set-little', targetPlayerId: 'p1', little: true }, 5_100).ok, true)
  assert.equal(send(1, { type: 'set-little', targetPlayerId: 'p2', little: true }, 5_100).code, 'not-host')

  // The TV hears the same as when it closes them itself, so it goes back to the photos.
  assert.equal(send(2, { type: 'end-games' }, 5_200).ok, true)
  assert.deepEqual([now().status, now().closeReason], ['closed', 'tv-end-game'])
})

test('to hand the choosing to oneself changes nothing: whoever lent it by a locked phone gets it back', () => {
  const room = makeRoom(6)
  const { code } = room.getState()
  const send = (n, command, at) => room.dispatch({ tokenHash: 't' + n, ...command }, at)
  for (const n of [1, 2]) send(n, { type: 'join', code, avatar: 'avatar-0' + n }, n)
  send(1, { type: 'disconnect' }, 10)
  room.tick(10 + HOST_HANDOVER_MS)
  assert.equal(room.getState().hostId, 'p2')
  const before = room.getState()
  assert.equal(send(2, { type: 'let-choose', targetPlayerId: 'p2' }, 11 + HOST_HANDOVER_MS).ok, true)
  assert.deepEqual(room.getState().lent, before.lent)
  send(1, { type: 'connect' }, 12 + HOST_HANDOVER_MS)
  assert.equal(room.getState().hostId, 'p1')
})

test('a family phone that may run games chooses, also when a guest was first, and takes no crown out of another one’s game', () => {
  const room = makeRoom(5)
  const { code } = room.getState()
  const host = () => room.getState().hostId
  const come = (n, at) => room.dispatch({ type: 'join', code, tokenHash: 't' + n, avatar: 'avatar-0' + n }, at)
  come(1, 1)
  come(2, 2)
  assert.equal(host(), 'p1')
  assert.equal(room.dispatch({ type: 'run-games', tokenHash: 't2' }, 3).reply.isHost, true)
  assert.equal(host(), 'p2')

  // Locked for 40 seconds with others in: the choosing goes on, and comes back.
  room.dispatch({ type: 'disconnect', tokenHash: 't2' }, 1_000)
  room.tick(41_000)
  assert.equal(host(), 'p1')
  room.dispatch({ type: 'connect', tokenHash: 't2' }, 41_100)
  assert.equal(host(), 'p2')

  come(3, 42_000)
  const { stageNumber } = room.getState()
  assert.equal(room.dispatch({ type: 'start-game', tokenHash: 't2', game: 'match', stage: stageNumber }, 43_000).ok, true)
  assert.equal(room.dispatch({ type: 'run-games', tokenHash: 't3' }, 44_000).reply.isHost, false)
  assert.equal(host(), 'p2', 'in the middle of a game it stays')
  // While that one is away, another family phone goes before a guest who came earlier.
  room.dispatch({ type: 'disconnect', tokenHash: 't2' }, 45_000)
  room.tick(45_000 + HOST_HANDOVER_MS)
  assert.equal(host(), 'p3')
})

test('an animal can be changed between games, never to somebody else’s, and a known game skips the how-to', () => {
  const room = createRoom({ now: 0, random: mulberry32(6), packs: [makeKidsPack(), makeWordsPack()], howToMs: 15_000 })
  const { code } = room.getState()
  for (const n of [1, 2]) room.dispatch({ type: 'join', code, tokenHash: 't' + n, avatar: 'avatar-0' + n, little: n === 2 }, n)
  const change = (tokenHash, avatar, at = 10) => room.dispatch({ type: 'set-avatar', tokenHash, avatar }, at)
  assert.equal(change('t1', 'avatar-02').code, 'avatar-taken')
  assert.equal(change('t1', 'avatar-99').code, 'invalid-avatar')
  assert.equal(change('t9', 'avatar-05').code, 'unknown-player')
  assert.equal(change('t1', 'avatar-05').ok, true)
  const view = room.view({ role: 'player', tokenHash: 't2' }, 10)
  assert.deepEqual(view.takenAvatars, ['avatar-05', 'avatar-02'])
  assert.equal(view.you.little, true)

  const start = known => room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'match', stage: room.getState().stageNumber, ...known }, 20)
  assert.equal(start({ known: true }).ok, true)
  assert.notEqual(room.getState().game.stage, 'how-to')
  assert.equal(change('t1', 'avatar-06', 20).code, 'not-now')
})

test('second tab takeover emits tab-replaced and ignores old tab disconnect', () => {
  const room = makeRoom(3)
  const code = room.getState().code
  const j = room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01', connectionId: 'tab-1' }, 0)
  assert.equal(j.ok, true)

  const takeover = room.dispatch({ type: 'connect', tokenHash: 't1', connectionId: 'tab-2' }, 100)
  assert.equal(takeover.ok, true)
  assert.equal(takeover.reply.replacedTab, true)
  assert.ok(takeover.events.some(e => e.type === 'tab-replaced' && e.previousConnectionId === 'tab-1' && e.connectionId === 'tab-2'))

  // Old tab closing must NOT disconnect the player!
  const oldClose = room.dispatch({ type: 'disconnect', tokenHash: 't1', connectionId: 'tab-1' }, 200)
  assert.equal(oldClose.reply.ignored, true)
  assert.equal(room.getState().players[0].connected, true)

  // New tab closing DOES disconnect
  room.dispatch({ type: 'disconnect', tokenHash: 't1', connectionId: 'tab-2' }, 300)
  assert.equal(room.getState().players[0].connected, false)
})

test('removing a player frees their seat and refuses their cookie until room closes; voluntary leave can rejoin', () => {
  const room = makeRoom(4)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-02' }, 10)
  room.dispatch({ type: 'join', code, tokenHash: 't3', avatar: 'avatar-03' }, 20)

  // Non-host cannot remove
  assert.equal(room.dispatch({ type: 'remove-player', tokenHash: 't2', targetPlayerId: 'p3' }, 30).code, 'not-host')
  // Host cannot remove self
  assert.equal(room.dispatch({ type: 'remove-player', tokenHash: 't1', targetPlayerId: 'p1' }, 35).code, 'cannot-remove-self')

  // Host removes p2 -> seat & avatar freed, cookie refused on every command
  const rm = room.dispatch({ type: 'remove-player', tokenHash: 't1', targetPlayerId: 'p2' }, 40)
  assert.equal(rm.ok, true)
  assert.equal(room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-04' }, 50).code, 'player-removed')
  assert.equal(room.dispatch({ type: 'connect', tokenHash: 't2' }, 55).code, 'player-removed')
  assert.equal(room.view({ role: 'player', tokenHash: 't2' }, 60).status, 'removed')

  // Another player can now take avatar-02
  const j4 = room.dispatch({ type: 'join', code, tokenHash: 't4', avatar: 'avatar-02' }, 70)
  assert.equal(j4.ok, true)

  // Voluntary leave allows rejoining
  room.dispatch({ type: 'leave', tokenHash: 't3' }, 80)
  assert.equal(room.dispatch({ type: 'join', code, tokenHash: 't3', avatar: 'avatar-03' }, 90).ok, true)
})

test('an evening nobody is at ends; remote keys and player taps start the time anew; connect/disconnect do not; close first cause wins', () => {
  const room = makeRoom(5)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 0)

  // A line that blinks does NOT start it anew
  room.dispatch({ type: 'disconnect', tokenHash: 't1' }, 5 * 60_000)
  room.dispatch({ type: 'connect', tokenHash: 't1' }, 5 * 60_000 + 5_000)
  assert.equal(room.getState().lastActivityAt, 0)

  // A key on the remote does, at 8 minutes
  room.dispatch({ type: 'remote-key', key: 'move' }, 8 * 60_000)
  assert.equal(room.getState().lastActivityAt, 8 * 60_000)

  // In the last minute the TV says so, and up to the last moment it's still open.
  room.tick(8 * 60_000 + NOBODY_MS - LEAVING_MS)
  assert.equal(room.view({ role: 'tv' }).leaving, true)
  room.tick(8 * 60_000 + NOBODY_MS - 1)
  assert.equal(room.getState().status, 'lobby')

  // Then it closes, drops all data, emits `over`
  const closed = room.tick(8 * 60_000 + NOBODY_MS)
  assert.equal(room.getState().status, 'closed')
  assert.equal(room.getState().closeReason, 'idle-timeout')
  assert.equal(room.getState().players.length, 0)
  assert.ok(closed.events.some(e => e.type === 'over' && e.reason === 'idle-timeout'))

  // Second close does nothing; first cause wins!
  const secondClose = room.dispatch({ type: 'close', reason: 'tv-gone' }, 8 * 60_000 + NOBODY_MS + 100)
  assert.equal(secondClose.ok, true)
  assert.equal(secondClose.reply.alreadyClosed, true)
  assert.equal(room.getState().closeReason, 'idle-timeout')
  assert.equal(secondClose.events.length, 0)

  // Further commands refused with 410
  assert.equal(room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-01' }, 30 * 60_000).status, 410)
})

test('client-sent points, times, choice 4, and unknown fields are refused', () => {
  const room = makeRoom(6)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 0)
  room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'match', packId: 'test-words', stage: room.getState().stageNumber }, 0)
  room.tick(MATCH_GET_READY_MS)
  const stage = room.getState().stageNumber

  // Client-smuggled fields refused with 400
  for (const extra of [{ points: 100 }, { score: 99 }, { time: 0 }, { timeLeft: 20000 }, { now: 1 }, { correct: true }]) {
    const res = room.dispatch({ type: 'answer', tokenHash: 't1', stage, choice: 0, ...extra }, MATCH_GET_READY_MS + 100)
    assert.equal(res.ok, false)
    assert.equal(res.status, 400)
    assert.equal(res.code, 'unexpected-field')
  }

  // Choice 4, -1, float, string refused
  for (const badChoice of [4, -1, 1.5, '0', null, undefined]) {
    const res = room.dispatch({ type: 'answer', tokenHash: 't1', stage, choice: badChoice }, MATCH_GET_READY_MS + 100)
    assert.equal(res.ok, false)
    assert.equal(res.status, 400)
    assert.equal(res.code, 'invalid-choice')
  }
})

test('every command in every wrong stage and from every wrong person is refused cleanly', () => {
  // Test across lobby, match (get-ready, question, reveal), draw (ready, draw-watch, draw-guess, reveal), results, closed
  const room = makeRoom(7)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 'host', avatar: 'avatar-01' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 'guest', avatar: 'avatar-02' }, 0)

  // Lobby: non-host start-game, answer, draw-batch, draw-clear, skip-drawing all refused
  const lobbyStage = room.getState().stageNumber
  assert.equal(room.dispatch({ type: 'start-game', tokenHash: 'guest', game: 'match', packId: 'test-kids', stage: lobbyStage }, 10).code, 'not-host')
  assert.equal(room.dispatch({ type: 'start-game', tokenHash: 'host', game: 'match', packId: 'test-kids', stage: 999 }, 10).code, 'stale-stage')
  assert.equal(room.dispatch({ type: 'answer', tokenHash: 'host', stage: lobbyStage, choice: 0 }, 10).code, 'wrong-stage')
  assert.equal(room.dispatch({ type: 'draw-batch', tokenHash: 'host', stage: lobbyStage, seq: 1, ops: [{ op: 'start', color: 0, points: [[1, 1]] }] }, 10).code, 'wrong-stage')
  assert.equal(room.dispatch({ type: 'draw-clear', tokenHash: 'host', stage: lobbyStage }, 10).code, 'wrong-stage')
  assert.equal(room.dispatch({ type: 'skip-drawing', tokenHash: 'host', stage: lobbyStage }, 10).code, 'wrong-stage')

  // Start match -> get-ready
  room.dispatch({ type: 'start-game', tokenHash: 'host', game: 'match', packId: 'test-kids', stage: lobbyStage }, 20)
  const grStage = room.getState().stageNumber
  assert.equal(room.dispatch({ type: 'start-game', tokenHash: 'host', game: 'match', packId: 'test-kids', stage: grStage }, 30).code, 'wrong-stage')
  assert.equal(room.dispatch({ type: 'answer', tokenHash: 'host', stage: grStage, choice: 0 }, 30).code, 'wrong-stage')
  assert.equal(room.dispatch({ type: 'draw-batch', tokenHash: 'host', stage: grStage, seq: 1, ops: [{ op: 'start', color: 0, points: [[1, 1]] }] }, 30).code, 'wrong-stage')
  assert.equal(room.dispatch({ type: 'skip-drawing', tokenHash: 'host', stage: grStage }, 30).code, 'wrong-stage')

  // Match question: stale stage refused, draw commands refused, skip-drawing refused
  room.tick(20 + MATCH_GET_READY_MS)
  const qStage = room.getState().stageNumber
  assert.equal(room.dispatch({ type: 'answer', tokenHash: 'host', stage: grStage, choice: 0 }, 20 + MATCH_GET_READY_MS).code, 'stale-stage')
  assert.equal(room.dispatch({ type: 'draw-clear', tokenHash: 'host', stage: qStage }, 20 + MATCH_GET_READY_MS).code, 'wrong-stage')
  assert.equal(room.dispatch({ type: 'skip-drawing', tokenHash: 'host', stage: qStage }, 20 + MATCH_GET_READY_MS).code, 'wrong-stage')

  // Finish question -> reveal: answer refused, start-game refused
  const ans = room.getState().game.question.answerIndex
  room.dispatch({ type: 'answer', tokenHash: 'host', stage: qStage, choice: ans }, 20 + MATCH_GET_READY_MS + 10)
  room.dispatch({ type: 'answer', tokenHash: 'guest', stage: qStage, choice: ans }, 20 + MATCH_GET_READY_MS + 20)
  const revStage = room.getState().stageNumber
  assert.equal(room.getState().game.stage, 'reveal')
  assert.equal(room.dispatch({ type: 'answer', tokenHash: 'host', stage: revStage, choice: 0 }, 20 + MATCH_GET_READY_MS + 30).code, 'wrong-stage')
  assert.equal(room.dispatch({ type: 'start-game', tokenHash: 'host', game: 'draw', packId: 'test-kids', stage: revStage }, 20 + MATCH_GET_READY_MS + 30).code, 'wrong-stage')

  // Start a fresh room for Draw & Guess wrong-stage / wrong-person checks
  const dRoom = makeRoom(8)
  const dCode = dRoom.getState().code
  dRoom.dispatch({ type: 'join', code: dCode, tokenHash: 'host', avatar: 'avatar-01' }, 0)
  // Cannot start Draw and Guess with only 1 connected player
  assert.equal(
    dRoom.dispatch({ type: 'start-game', tokenHash: 'host', game: 'draw', packId: 'test-kids', stage: dRoom.getState().stageNumber }, 10).code,
    'too-few-players',
  )
  dRoom.dispatch({ type: 'join', code: dCode, tokenHash: 'guest', avatar: 'avatar-02' }, 20)
  dRoom.dispatch({ type: 'start-game', tokenHash: 'host', game: 'draw', packId: 'test-kids', stage: dRoom.getState().stageNumber }, 30)

  // Draw ready: answer, draw-batch, draw-clear, skip-drawing all refused
  const readySt = dRoom.getState().stageNumber
  assert.equal(dRoom.dispatch({ type: 'answer', tokenHash: 'guest', stage: readySt, choice: 0 }, 40).code, 'wrong-stage')
  assert.equal(dRoom.dispatch({ type: 'draw-batch', tokenHash: 'host', stage: readySt, seq: 1, ops: [{ op: 'start', color: 0, points: [[1, 1]] }] }, 40).code, 'wrong-stage')
  assert.equal(dRoom.dispatch({ type: 'draw-clear', tokenHash: 'host', stage: readySt }, 40).code, 'wrong-stage')
  assert.equal(dRoom.dispatch({ type: 'skip-drawing', tokenHash: 'host', stage: readySt }, 40).code, 'wrong-stage')

  // Draw draw-watch: guess refused, non-drawer draw/clear refused, non-host skip refused
  let now = 30 + DRAW_READY_MS
  dRoom.tick(now)
  const watchSt = dRoom.getState().stageNumber
  assert.equal(dRoom.dispatch({ type: 'answer', tokenHash: 'guest', stage: watchSt, choice: 0 }, now + 10).code, 'wrong-stage')
  assert.equal(dRoom.dispatch({ type: 'draw-batch', tokenHash: 'guest', stage: watchSt, seq: 1, ops: [{ op: 'start', color: 0, points: [[1, 1]] }] }, now + 10).code, 'not-drawer')
  assert.equal(dRoom.dispatch({ type: 'draw-clear', tokenHash: 'guest', stage: watchSt }, now + 10).code, 'not-drawer')
  assert.equal(dRoom.dispatch({ type: 'skip-drawing', tokenHash: 'guest', stage: watchSt }, now + 10).code, 'not-host')

  // Draw draw-guess: drawer guess refused, non-drawer draw refused
  now += DRAW_WATCH_MS
  dRoom.tick(now)
  const guessSt = dRoom.getState().stageNumber
  assert.equal(dRoom.dispatch({ type: 'answer', tokenHash: 'host', stage: guessSt, choice: 0 }, now + 10).code, 'drawer-cannot-guess')
  assert.equal(dRoom.dispatch({ type: 'draw-clear', tokenHash: 'guest', stage: guessSt }, now + 10).code, 'not-drawer')
})

test('everyone leaving at each stage ends active game immediately and never leaves room stuck', () => {
  const stages = [
    'lobby',
    'match:get-ready',
    'match:question',
    'match:reveal',
    'draw:ready',
    'draw:draw-watch',
    'draw:draw-guess',
    'draw:reveal',
    'results',
  ]

  for (const target of stages) {
    const room = makeRoom(50)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-02' }, 0)
    let now = 0

    if (target.startsWith('match:')) {
      room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'match', packId: 'test-kids', stage: room.getState().stageNumber }, now)
      if (target !== 'match:get-ready') {
        now += MATCH_GET_READY_MS
        room.tick(now)
      }
      if (target === 'match:reveal') {
        const ans = room.getState().game.question.answerIndex
        room.dispatch({ type: 'answer', tokenHash: 't1', stage: room.getState().stageNumber, choice: ans }, now + 10)
        room.dispatch({ type: 'answer', tokenHash: 't2', stage: room.getState().stageNumber, choice: ans }, now + 20)
        now += 20
      }
    } else if (target.startsWith('draw:')) {
      room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, now)
      if (target !== 'draw:ready') {
        now += DRAW_READY_MS
        room.tick(now)
      }
      if (target === 'draw:draw-guess' || target === 'draw:reveal') {
        now += DRAW_WATCH_MS
        room.tick(now)
      }
      if (target === 'draw:reveal') {
        const ans = room.getState().game.turn.answerIndex
        room.dispatch({ type: 'answer', tokenHash: 't2', stage: room.getState().stageNumber, choice: ans }, now + 10)
        now += 10
      }
    } else if (target === 'results') {
      room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'match', packId: 'test-kids', stage: room.getState().stageNumber }, now)
      // Leave both during playing to reach results cleanly
      room.dispatch({ type: 'leave', tokenHash: 't1' }, now + 10)
      room.dispatch({ type: 'leave', tokenHash: 't2' }, now + 20)
      now += 20
      room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, now + 30)
      room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-02' }, now + 40)
      now += 40
    }

    // Both players leave at `target`
    room.dispatch({ type: 'leave', tokenHash: 't1' }, now + 100)
    const lastLeave = room.dispatch({ type: 'leave', tokenHash: 't2' }, now + 200)
    assert.equal(lastLeave.ok, true)
    assert.equal(room.getState().players.length, 0)
    assert.equal(room.getState().hostId, null)

    if (target === 'lobby') {
      assert.equal(room.getState().status, 'lobby')
    } else {
      assert.equal(room.getState().status, 'results', `Stage ${target} should end to results when everyone leaves`)
      assert.equal(room.getState().game, null)
    }

    // A new player can join and immediately start a fresh game (never stuck!)
    const fresh = room.dispatch({ type: 'join', code, tokenHash: 't-new', avatar: 'avatar-05' }, now + 300)
    assert.equal(fresh.ok, true)
    assert.equal(fresh.reply.isHost, true)
    const restart = room.dispatch({
      type: 'start-game',
      tokenHash: 't-new',
      game: 'match',
      packId: 'test-kids',
      stage: room.getState().stageNumber,
    }, now + 400)
    assert.equal(restart.ok, true, `Room stuck after everyone left in ${target}`)
  }
})

test('player away and back at each stage keeps seat and score, and host leaving mid-turn transfers crown cleanly', () => {
  // Match-Up: player away & back during get-ready, question, reveal
  {
    const room = makeRoom(60)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'match', packId: 'test-kids', stage: room.getState().stageNumber }, 0)

    // Away during get-ready -> returns during question -> still eligible and can score!
    room.dispatch({ type: 'disconnect', tokenHash: 't2' }, 500)
    let now = MATCH_GET_READY_MS + AWAY_MS
    room.tick(now)
    assert.equal(room.getState().players[1].away, true)
    room.dispatch({ type: 'connect', tokenHash: 't2' }, now + 100)
    assert.equal(room.getState().players[1].away, false)
    assert.equal(room.getState().players[1].connected, true)

    const ans = room.getState().game.question.answerIndex
    const st = room.getState().stageNumber
    assert.equal(room.dispatch({ type: 'answer', tokenHash: 't2', stage: st, choice: ans }, now + 200).ok, true)
    // Host leaves mid-question -> crown moves to t2, t2 is already finished -> ends early to reveal!
    room.dispatch({ type: 'leave', tokenHash: 't1' }, now + 300)
    assert.equal(room.getState().hostId, 'p2')
    assert.equal(room.getState().game.stage, 'reveal')
    assert.equal(room.getState().players[0].score, 10)

    // Away & back during reveal keeps score
    room.dispatch({ type: 'disconnect', tokenHash: 't2' }, now + 400)
    room.dispatch({ type: 'connect', tokenHash: 't2' }, now + 1000)
    assert.equal(room.getState().players[0].score, 10)
    assertViewSafe(room.view({ role: 'player', tokenHash: 't2' }, now + 1000), { role: 'player', stage: 'reveal', packKind: 'kids' })
    assertEventsSafe(room.tick(now + 300 + MATCH_REVEAL_MS).events)
  }

  // Draw and Guess: guesser away & back in ready, draw-watch, draw-guess, reveal; host leaves mid-turn
  {
    const room = makeRoom(61)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 't3', avatar: 'avatar-03' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'draw', packId: 'test-words', stage: room.getState().stageNumber }, 0)

    // Guesser t2 disconnects in ready, becomes away in draw-guess, then returns and guesses!
    room.dispatch({ type: 'disconnect', tokenHash: 't2' }, 1000)
    let now = DRAW_READY_MS
    room.tick(now) // draw-watch
    room.dispatch({
      type: 'draw-batch',
      tokenHash: 't1',
      stage: room.getState().stageNumber,
      seq: 1,
      ops: [{ op: 'start', color: 0, points: [[10, 10], [20, 10]] }],
    }, now + 100)
    now += DRAW_WATCH_MS + 2000 // t = 12000 (t2 became away at 11000)
    room.tick(now)
    assert.equal(room.getState().players[1].away, true)
    room.dispatch({ type: 'connect', tokenHash: 't2' }, now + 100)
    assert.equal(room.getState().players[1].away, false)

    // Host t1 (also drawer) leaves mid-turn -> crown moves to t2 AND turn skips at once!
    const leaveRes = room.dispatch({ type: 'leave', tokenHash: 't1' }, now + 200)
    assert.equal(leaveRes.ok, true)
    assert.equal(room.getState().hostId, 'p2')
    assert.equal(room.getState().game.stage, 'reveal')
    assert.equal(room.getState().game.turn.skipReason, 'drawer-left')
  }
})

test('late joiner in Match-Up cannot answer current question, plays next; results allows play-again and removes kicked player from standings; remote end-game closes room', () => {
  const room = makeRoom(70)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-02' }, 0)
  room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'match', packId: 'test-kids', stage: room.getState().stageNumber }, 0)

  // Advance to Q1 question
  let now = MATCH_GET_READY_MS
  room.tick(now)
  const q1Stage = room.getState().stageNumber

  // Late joiner t3 joins mid-question
  const lj = room.dispatch({ type: 'join', code, tokenHash: 't3', avatar: 'avatar-03' }, now + 50)
  assert.equal(lj.ok, true)
  assert.equal(lj.reply.lateJoiner, true)

  // Check all viewer roles in Match-Up: TV, host, guesser, finished player, late joiner
  const ans1 = room.getState().game.question.answerIndex
  room.dispatch({ type: 'answer', tokenHash: 't1', stage: q1Stage, choice: ans1 }, now + 100)
  const tvV = room.view({ role: 'tv' }, now + 100)
  const finishedV = room.view({ role: 'player', tokenHash: 't1' }, now + 100)
  const guesserV = room.view({ role: 'player', tokenHash: 't2' }, now + 100)
  const lateV = room.view({ role: 'player', tokenHash: 't3' }, now + 100)
  assert.equal(tvV.viewer, 'tv')
  assert.equal(finishedV.role, 'finished')
  assert.equal(finishedV.you.isHost, true)
  assert.equal(guesserV.role, 'guesser')
  assert.equal(lateV.role, 'late-joiner')
  assert.equal(lateV.message, "You're in next")
  assertViewSafe(finishedV, { role: 'player', stage: 'question', packKind: 'kids' })
  assertViewSafe(guesserV, { role: 'player', stage: 'question', packKind: 'kids' })
  assertViewSafe(lateV, { role: 'player', stage: 'question', packKind: 'kids' })

  // Late joiner answering current question is refused
  const lateAns = room.dispatch({ type: 'answer', tokenHash: 't3', stage: q1Stage, choice: ans1 }, now + 150)
  assert.equal(lateAns.ok, false)
  assert.equal(lateAns.status, 403)
  assert.equal(lateAns.code, 'not-in-round')

  // t2 answers -> Q1 ends early to reveal -> advance to Q2 -> t3 can now answer!
  room.dispatch({ type: 'answer', tokenHash: 't2', stage: q1Stage, choice: ans1 }, now + 200)
  now += 200 + MATCH_REVEAL_MS + MATCH_GET_READY_MS
  room.tick(now)
  const q2Stage = room.getState().stageNumber
  const ans2 = room.getState().game.question.answerIndex
  assert.equal(room.dispatch({ type: 'answer', tokenHash: 't3', stage: q2Stage, choice: ans2 }, now + 100).ok, true)

  // Finish remaining questions quickly via early end to reach results
  for (let i = 0; i < 7; i++) {
    const st = room.getState()
    if (st.status === 'results') break
    if (st.game.stage === 'question') {
      const a = st.game.question.answerIndex
      for (const tok of ['t1', 't2', 't3']) {
        room.dispatch({ type: 'answer', tokenHash: tok, stage: st.stageNumber, choice: a }, now + 200)
      }
      now += 200 + MATCH_REVEAL_MS
      room.tick(now)
    }
    if (room.getState().status === 'playing' && room.getState().game.stage === 'get-ready') {
      now += MATCH_GET_READY_MS
      room.tick(now)
    }
  }
  assert.equal(room.getState().status, 'results')
  assert.equal(room.view({ role: 'tv' }, now).standings.length, 3)

  // Removing t2 during results removes t2 from standings immediately
  room.dispatch({ type: 'remove-player', tokenHash: 't1', targetPlayerId: 'p2' }, now + 100)
  assert.equal(room.view({ role: 'tv' }, now + 100).standings.length, 2)

  // Host can start another game from results, resetting scores to 0
  const replay = room.dispatch({
    type: 'start-game',
    tokenHash: 't1',
    game: 'draw',
    packId: 'test-words',
    stage: room.getState().stageNumber,
  }, now + 200)
  assert.equal(replay.ok, true)
  assert.equal(room.getState().players.every(p => p.score === 0), true)

  // Remote Back -> End game closes the room
  const endRes = room.dispatch({ type: 'remote-key', key: 'end-game' }, now + 300)
  assert.equal(endRes.ok, true)
  assert.equal(room.getState().status, 'closed')
  assert.equal(room.getState().closeReason, 'tv-end-game')
})

test('settings, operator commands, what the views say about them, mid-game changes, late stage refusals, and __proto__ guards', () => {
  const room = makeRoom(42)
  const code = room.getState().code

  const time = value => ({
    key: 'time', label: 'Time', value, values: [{ value: 'normal', label: 'Normal' }, { value: 'relaxed', label: 'More time' }],
  })
  const tvLobby0 = room.view({ role: 'tv' }, 0)
  assert.deepEqual(tvLobby0.setup, {
    chosen: 'match',
    packKind: 'kids',
    options: [
      {
        key: 'pack', label: 'Pictures', value: 'test-kids',
        values: [{ value: 'test-kids', label: 'Test Pictures' }, { value: 'test-words', label: 'Test Words' }],
      },
      {
        key: 'length', label: 'Questions', value: 'normal',
        values: [{ value: 'short', label: '5' }, { value: 'normal', label: '8' }, { value: 'long', label: '12' }],
      },
      time('normal'),
    ],
    games: [
      { id: 'match', title: 'Picture Match-Up', group: 'little', min: 1, max: 8, ok: false, why: 'players', icon: null, uses: 'phones', count: '1 to 8', plays: '1 to 8 players', alone: false, goal: 'Match the picture on the TV!' },
      { id: 'draw', title: 'Draw and Guess', group: 'everyone', min: 2, max: 8, ok: false, why: 'players', icon: null, uses: 'phones', count: '2 to 8', plays: '2 to 8 players', alone: false, goal: 'One draws. The rest tap the answer!' },
    ],
  })
  assert.equal(tvLobby0.packs.length, 2)

  // operator-start with 0 connected players -> needs-players (1).
  const noPlayers = room.dispatch({ type: 'operator-start', stage: 1 }, 5)
  assert.equal(noPlayers.ok, false)
  assert.equal(noPlayers.status, 409)
  assert.equal(noPlayers.code, 'needs-players')
  assert.equal(noPlayers.details.needed, 1)

  // Unknown games, keys and values are refused, change nothing and never reach Object.prototype.
  const before = room.getState().settings
  for (const bad of [
    { type: 'choose', game: 'chess' },
    { type: 'choose', game: '__proto__' },
    { type: 'choose' },
    { type: 'set-up', game: 'draw' },
    { type: 'set-up', game: 'chess', key: 'pack', value: 'test-kids' },
    { type: 'set-up', key: 'pack', value: 'test-kids' },
    { type: 'set-up', game: '__proto__', key: 'polluted', value: 'x' },
    { type: 'set-up', game: 'match', key: 'unknown', value: 'x' },
    { type: 'set-up', game: 'match', key: 'pack', value: 'missing-pack' },
    { type: 'set-up', game: 'match', key: 'pack', value: '__proto__' },
    { type: 'set-up', game: 'match', key: 'length', value: 'twice' },
    { type: 'set-up', game: 'draw', key: 'length', value: 'long' },
    { type: 'set-up', game: 'match', key: 'time', value: 'fast' },
    { type: 'set-up', game: 'match', key: 'time', value: 1 },
    { type: 'set-up', game: 'match', key: '__proto__', value: 'polluted' },
    { type: 'set-up', game: 'match', key: 'constructor', value: 'polluted' },
  ]) {
    const r = room.dispatch(bad, 10)
    assert.deepEqual([r.ok, r.status, r.code], [false, 409, 'unknown-setting'], JSON.stringify(bad))
    assert.equal(room.getState().settings, before)
  }
  assert.equal(({}).polluted, undefined)
  // Unknown command types, including names every object has, are refused cleanly without throwing.
  for (const type of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'nope', undefined, null, 7, ['tick']]) {
    const r = room.dispatch({ type }, 10)
    assert.equal(r.ok, false)
    assert.equal(r.status, 400)
    assert.equal(r.code, 'unknown-command')
  }

  // Join 1 player: they have the crown.
  room.dispatch({ type: 'join', code, tokenHash: 't1', avatar: 'avatar-01' }, 20)
  const p1View = room.view({ role: 'player', tokenHash: 't1' }, 20)
  assert.deepEqual(Object.keys(p1View.setup).sort(), ['crown', 'game', 'games', 'icon', 'little', 'needed', 'ok', 'options', 'packKind', 'plays', 'title', 'uses', 'why'])
  const { games, options, ...p1Setup } = p1View.setup
  assert.deepEqual(p1Setup, {
    game: 'match', title: 'Picture Match-Up', icon: null, uses: 'phones', plays: '1 to 8 players', ok: true, why: null, packKind: 'kids', needed: 1,
    crown: { id: 'p1', name: null, avatar: 'avatar-01' }, little: [],
  })
  assert.deepEqual(options, tvLobby0.setup.options)
  assert.deepEqual(games.map(({ id, ok, why }) => [id, ok, why]), [['match', true, null], ['draw', false, 'players']])
  assert.equal(p1View.canStartMatch, true)

  // Switch game to draw -> needed becomes 2, operator-start refuses with needs-players (2).
  // Only the family's page chooses it before the second one is in.
  assert.equal(room.dispatch({ type: 'choose', game: 'draw' }, 30).code, 'needs-players')
  const setDraw = room.dispatch({ type: 'choose', game: 'draw', ahead: true }, 30)
  assert.equal(setDraw.ok, true)
  assert.ok(setDraw.events.some(e => e.type === 'set-up-changed'))
  assert.equal(room.view({ role: 'player', tokenHash: 't1' }, 30).setup.needed, 2)
  const needTwo = room.dispatch({ type: 'operator-start', stage: room.getState().stageNumber }, 35)
  assert.equal(needTwo.ok, false)
  assert.equal(needTwo.code, 'needs-players')
  assert.equal(needTwo.details.needed, 2)

  // Each game has its own pack, and the views say which one goes with the chosen game.
  const packKind = () => room.view({ role: 'player', tokenHash: 't1' }).setup.packKind
  assert.equal(room.dispatch({ type: 'set-up', game: 'match', key: 'pack', value: 'test-words' }, 40).ok, true)
  assert.equal(packKind(), 'kids')
  assert.equal(room.dispatch({ type: 'choose', game: 'match' }, 45).ok, true)
  assert.equal(packKind(), 'words')
  assert.equal(room.view({ role: 'tv' }, 45).setup.packKind, 'words')

  // Join a 2nd player, make it short, start as an owner.
  room.dispatch({ type: 'join', code, tokenHash: 't2', avatar: 'avatar-02' }, 50)
  assert.equal(room.dispatch({ type: 'set-up', game: 'match', key: 'length', value: 'short' }, 55).ok, true)
  const lobbyStage = room.getState().stageNumber
  // A slow Start for the game that was chosen before is refused.
  assert.equal(room.dispatch({ type: 'operator-start', game: 'draw', stage: lobbyStage }, 58).code, 'game-changed')
  assert.equal(room.getState().status, 'lobby')
  const started = room.dispatch({ type: 'operator-start', game: 'match', stage: lobbyStage }, 60)
  assert.equal(started.ok, true)
  assert.equal(room.getState().game.kind, 'match')
  assert.equal(room.getState().game.packId, 'test-words')
  assert.equal(room.getState().game.totalQuestions, 5)

  // Late operator-start with old stage is refused as stage-changed; current stage during playing is not-now.
  assert.equal(room.dispatch({ type: 'operator-start', stage: lobbyStage }, 65).code, 'stage-changed')
  assert.equal(room.dispatch({ type: 'operator-start', stage: room.getState().stageNumber }, 65).code, 'not-now')

  // Mid-game set-up change counts only from next game.
  assert.equal(room.dispatch({ type: 'set-up', game: 'match', key: 'length', value: 'long' }, 70).ok, true)
  assert.equal(room.dispatch({ type: 'set-up', game: 'draw', key: 'time', value: 'relaxed' }, 75).ok, true)
  assert.equal(room.getState().game.totalQuestions, 5)
  assert.equal(room.getState().game.question.displayDurationMs, 20_000)

  // operator-skip during Picture Match-Up is not-now; late operator-remove is stage-changed.
  assert.equal(room.dispatch({ type: 'operator-skip', stage: room.getState().stageNumber }, 80).code, 'not-now')
  assert.equal(room.dispatch({ type: 'operator-remove', targetPlayerId: 'p2', stage: lobbyStage }, 80).code, 'stage-changed')
  assert.equal(room.dispatch({ type: 'operator-remove', targetPlayerId: 'p99', stage: room.getState().stageNumber }, 80).code, 'unknown-player')

  // Finish the 5-question game, then crown player starts a new game with start-game:
  // it uses that game's own options, and its pack becomes that game's pack, not the other's.
  let now = 80
  for (let i = 0; i < 5; i++) {
    if (room.getState().game?.stage === 'get-ready') {
      now += MATCH_GET_READY_MS
      room.tick(now)
    }
    const st = room.getState()
    const ans = st.game.question.answerIndex
    room.dispatch({ type: 'answer', tokenHash: 't1', stage: st.stageNumber, choice: ans }, now + 50)
    room.dispatch({ type: 'answer', tokenHash: 't2', stage: st.stageNumber, choice: ans }, now + 100)
    now += 100 + MATCH_REVEAL_MS
    room.tick(now)
  }
  assert.equal(room.getState().status, 'results')

  const phoneStart = room.dispatch({
    type: 'start-game',
    tokenHash: 't1',
    game: 'draw',
    packId: 'test-kids',
    stage: room.getState().stageNumber,
  }, now + 10)
  assert.equal(phoneStart.ok, true)
  assert.ok(phoneStart.events.some(e => e.type === 'set-up-changed'))
  assert.deepEqual(room.getState().settings, {
    chosen: 'draw',
    options: {
      match: { pack: 'test-words', length: 'long', time: 'normal' },
      draw: { pack: 'test-kids', length: 'once', time: 'relaxed' },
    },
  })
  assert.equal(room.getState().game.guessDurationMs, 90_000)
  assert.equal(room.view({ role: 'tv' }).setup, undefined, 'nothing to choose while a game is on')

  // operator-skip in draw-watch -> skips turn 1; late skip on turn 2 is refused and leaves turn 2 untouched.
  now += 10 + DRAW_READY_MS
  room.tick(now)
  const watchStage1 = room.getState().stageNumber
  assert.equal(room.getState().game.stage, 'draw-watch')
  assert.equal(room.getState().game.turn.drawerId, 'p1')
  const skip1 = room.dispatch({ type: 'operator-skip', stage: watchStage1 }, now + 100)
  assert.equal(skip1.ok, true)
  assert.equal(room.getState().game.stage, 'reveal')

  // Advance to turn 2 draw-watch (p2 drawing).
  now += 100 + 6_000 + DRAW_READY_MS
  room.tick(now)
  assert.equal(room.getState().game.stage, 'draw-watch')
  assert.equal(room.getState().game.turn.drawerId, 'p2')
  const lateSkip = room.dispatch({ type: 'operator-skip', stage: watchStage1 }, now + 100)
  assert.equal(lateSkip.ok, false)
  assert.equal(lateSkip.code, 'stage-changed')
  assert.equal(room.getState().game.stage, 'draw-watch')
  assert.equal(room.getState().game.turn.drawerId, 'p2')

  // operator-remove can remove the host and transfers the crown cleanly.
  const rmHost = room.dispatch({ type: 'operator-remove', targetPlayerId: 'p1', stage: room.getState().stageNumber }, now + 200)
  assert.equal(rmHost.ok, true)
  assert.equal(room.getState().hostId, 'p2')
  assert.equal(room.getState().players.length, 1)
})

function seats(room, count) {
  const code = room.getState().code
  for (let i = 1; i <= count; i++) {
    assert.equal(room.dispatch({ type: 'join', code, tokenHash: `t${i}`, avatar: `avatar-0${i}` }, 0).ok, true)
  }
}

test("a game's pack is the same however it starts, and every view says which", () => {
  const starts = {
    owner: room => ({ type: 'operator-start', game: 'draw', stage: room.getState().stageNumber }),
    remote: room => ({ type: 'operator-start', stage: room.getState().stageNumber }),
    crown: room => ({ type: 'start-game', tokenHash: 't1', game: 'draw', stage: room.getState().stageNumber }),
  }
  for (const [who, command] of Object.entries(starts)) {
    const room = makeRoom(3)
    seats(room, 2)
    room.dispatch({ type: 'choose', game: 'draw' }, 0)
    room.dispatch({ type: 'set-up', game: 'draw', key: 'pack', value: 'test-words' }, 0)
    assert.equal(room.dispatch(command(room), 0).ok, true, who)
    assert.equal(room.getState().game.packId, 'test-words', who)
    for (const viewer of [{ role: 'tv' }, { role: 'player', tokenHash: 't1' }, { role: 'player', tokenHash: 't2' }]) {
      assert.equal(room.view(viewer).packKind, 'words', who)
    }
    assert.equal(room.view({ role: 'player', tokenHash: 't2' }).setup.packKind, 'words', who)
    assert.equal(room.getState().settings.options.match.pack, 'test-kids', who)
  }

  const room = makeRoom(3)
  seats(room, 2)
  const before = room.getState().settings
  const bad = room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'draw', packId: 'nope', stage: 1 }, 0)
  assert.deepEqual([bad.status, bad.code], [400, 'invalid-pack'])
  assert.equal(room.getState().settings, before)

  // Refused because somebody is missing, it leaves the chosen game and its pack as they were.
  room.dispatch({ type: 'leave', tokenHash: 't2' }, 0)
  const alone = room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'draw', packId: 'test-words', stage: 1 }, 0)
  assert.equal(alone.code, 'too-few-players')
  assert.equal(room.getState().settings, before)
})

test('an owner removes, starts and skips: the phone stays out, only who is there counts, scores start again, a skip gives nothing', () => {
  const room = makeRoom(4)
  const code = room.getState().code
  seats(room, 4)

  // Removed is removed: the same cookie can't come back, and there is nothing to see any more.
  assert.equal(room.dispatch({ type: 'operator-remove', targetPlayerId: 'p4' }, 10).ok, true)
  assert.equal(room.dispatch({ type: 'join', code, tokenHash: 't4', avatar: 'avatar-05' }, 20).code, 'player-removed')
  assert.equal(room.dispatch({ type: 'connect', tokenHash: 't4' }, 20).code, 'player-removed')
  assert.equal(room.view({ role: 'player', tokenHash: 't4' }).status, 'removed')

  // Three seats, but only one phone is there.
  room.dispatch({ type: 'choose', game: 'draw' }, 30)
  room.dispatch({ type: 'set-up', game: 'draw', key: 'time', value: 'relaxed' }, 30)
  room.dispatch({ type: 'disconnect', tokenHash: 't2' }, 30)
  room.dispatch({ type: 'disconnect', tokenHash: 't3' }, 30)
  const tooFew = room.dispatch({ type: 'operator-start', stage: 1 }, 40)
  assert.deepEqual([tooFew.code, tooFew.details], ['needs-players', { needed: 2, connected: 1 }])
  room.dispatch({ type: 'connect', tokenHash: 't2' }, 50)
  room.dispatch({ type: 'connect', tokenHash: 't3' }, 50)
  assert.equal(room.dispatch({ type: 'operator-start', stage: 1 }, 50).ok, true)

  let now = 50
  const toGuess = () => {
    now += DRAW_READY_MS
    room.tick(now)
    const { game, stageNumber } = room.getState()
    const stroke = { type: 'draw-batch', stage: stageNumber, seq: 1, ops: [{ op: 'start', color: 1, points: [[1, 1], [9, 9]] }] }
    assert.equal(room.dispatch({ ...stroke, tokenHash: game.turn.drawerId === 'p1' ? 't1' : 't2' }, now).ok, true)
    now += DRAW_WATCH_MS
    room.tick(now)
    assert.equal(room.getState().game.stage, 'draw-guess')
  }
  const scores = () => room.getState().players.map(p => p.score)
  const { answerIndex } = (toGuess(), room.getState().game.turn)

  // Someone has already guessed right when the owner skips. Nobody gets a point for it.
  room.dispatch({ type: 'answer', tokenHash: 't2', stage: room.getState().stageNumber, choice: answerIndex }, now + 5)
  assert.equal(room.getState().game.stage, 'draw-guess')
  assert.equal(room.dispatch({ type: 'operator-skip', stage: room.getState().stageNumber }, now + 6).ok, true)
  assert.equal(room.getState().game.stage, 'reveal')
  assert.deepEqual(scores(), [0, 0, 0])

  // More time still holds for the second drawing.
  now += 6_006
  room.tick(now)
  toGuess()
  assert.equal(room.getState().game.turnNumber, 2)
  assert.equal(room.view({ role: 'tv' }, now).durationMs, 90_000)

  // Points from this game are gone when an owner starts the next one.
  const right = room.getState().game.turn.answerIndex
  room.dispatch({ type: 'answer', tokenHash: 't1', stage: room.getState().stageNumber, choice: right }, now + 5)
  while (room.getState().status === 'playing') room.tick(room.nextDeadline())
  assert.ok(scores().some(score => score > 0))
  now = room.getState().lastNow
  assert.equal(room.dispatch({ type: 'operator-start', stage: room.getState().stageNumber }, now).ok, true)
  assert.deepEqual(scores(), [0, 0, 0])
})

test('a player keeps their colour until they leave, and a newcomer gets the lowest free one', () => {
  const room = createRoom({ now: 0, random: mulberry32(1), packs: [makeKidsPack()] })
  const run = command => assert.ok(room.dispatch(command, 0).ok)
  const join = n => run({ type: 'join', code: room.getState().code, tokenHash: `t${n}`, avatar: `avatar-${String(n).padStart(2, '0')}` })
  const slots = (list = room.view({ role: 'tv' }, 0).players) => Object.fromEntries(list.map(({ id, colorSlot }) => [id, colorSlot]))
  for (let n = 1; n <= 8; n++) join(n)
  assert.deepEqual(slots(), { p1: 0, p2: 1, p3: 2, p4: 3, p5: 4, p6: 5, p7: 6, p8: 7 })
  run({ type: 'leave', tokenHash: 't5' })
  run({ type: 'leave', tokenHash: 't2' })
  assert.deepEqual(slots(), { p1: 0, p3: 2, p4: 3, p6: 5, p7: 6, p8: 7 })
  join(9)
  join(5) // Someone who left comes back as a newcomer.
  const now = { p1: 0, p3: 2, p4: 3, p6: 5, p7: 6, p8: 7, p9: 1, p10: 4 }
  assert.deepEqual(slots(), now)
  join(3) // The same phone again is still the same player.
  run({ type: 'start-game', tokenHash: 't1', game: 'match', stage: 1 })
  assert.equal(room.view({ role: 'player', tokenHash: 't9' }, 0).you.colorSlot, 1)
  while (room.getState().status === 'playing') room.tick(room.nextDeadline())
  assert.deepEqual(slots(room.view({ role: 'tv' }).standings), now)
})
