import test from 'node:test'
import assert from 'node:assert/strict'

import {
  HOST_HANDOVER_MS,
  MAX_SEATS,
  createRoom,
  nextDeadline,
} from './room.mjs'
import {
  assertEventsSafe,
  assertViewSafe,
  makeKidsPack,
  makeWordsPack,
  mulberry32,
} from './test-helpers.mjs'

function assertRoomInvariants(room, now, prevScores, prevEvents) {
  const state = room.getState()
  assertEventsSafe(prevEvents)

  // 1. Points never go down for any seated player (except explicit reset on new start-game, tracked by caller).
  for (const p of state.players) {
    assert.ok(Number.isInteger(p.score) && p.score >= 0, `Invalid score ${p.score} for ${p.id}`)
    const prev = prevScores.get(p.id)
    if (prev !== undefined) {
      assert.ok(p.score >= prev, `Player ${p.id} score went down from ${prev} to ${p.score}`)
    }
    prevScores.set(p.id, p.score)
  }

  // Seat count invariant
  assert.ok(state.players.length <= MAX_SEATS)

  // 2. Host invariant:
  // - Never more than 1 host, hostId must refer to a seated player when non-null.
  // - Whenever anyone is connected, either host is connected OR host is within the 30 s disconnect grace window.
  // - Never a host whose 30 s disconnect grace has expired while someone is connected.
  if (state.status !== 'closed') {
    const connected = state.players.filter(p => p.connected)
    if (state.hostId !== null) {
      const host = state.players.find(p => p.id === state.hostId)
      assert.ok(host, `hostId ${state.hostId} is not in players`)
      if (connected.length > 0 && !host.connected) {
        assert.ok(
          host.disconnectedAt !== null && now < host.disconnectedAt + HOST_HANDOVER_MS,
          `Host ${host.id} stayed disconnected past 30 s handover while players were connected`,
        )
      }
    } else {
      assert.equal(connected.length, 0, 'Someone is connected but hostId is null')
    }
  }

  // 3. No stage lasts past its limit.
  if (state.status !== 'closed') {
    const due = nextDeadline(state)
    assert.ok(due === null || due > now, `Deadline ${due} is at or before current time ${now}`)
  }

  // 4. Nobody sees an answer early, no raw *At fields, no drawing/token leaks on any phone view.
  const tvView = room.view({ role: 'tv' }, now)
  assertViewSafe(tvView, { role: 'tv', stage: tvView.stage })

  const secretPromptKey = state.status === 'playing'
    ? (state.game.kind === 'match' ? state.game.question.promptKey : state.game.turn.promptKey)
    : null
  const secretAnswerIndex = state.status === 'playing'
    ? (state.game.kind === 'match' ? state.game.question.answerIndex : state.game.turn.answerIndex)
    : null
  const drawerId = state.status === 'playing' && state.game.kind === 'draw'
    ? state.game.turn.drawerId
    : null

  for (const p of state.players) {
    const phoneView = room.view({ role: 'player', tokenHash: p.tokenHash }, now)
    assertViewSafe(phoneView, {
      role: 'player',
      isDrawer: p.id === drawerId,
      stage: phoneView.stage,
      packKind: phoneView.packKind,
      secretPromptKey,
      secretAnswerIndex,
    })
  }
}

const OWNER_COMMANDS = new Set(['choose', 'set-up', 'operator-start', 'operator-skip', 'operator-remove'])

// What an owner can send, now and then with something wrong in it.
function ownerCommand(room, pick) {
  const { games, players, stageNumber } = room.getState()
  const oneOf = list => list[pick(list.length)]
  const game = oneOf([...games.values()])
  const row = oneOf(game.options)
  const stage = stageNumber - (pick(6) === 0 ? 1 : 0)
  return oneOf([
    { type: 'choose', game: pick(8) === 0 ? 'chess' : game.id },
    { type: 'set-up', game: game.id, key: row.key, value: pick(8) === 0 ? '__proto__' : oneOf(row.values).value },
    { type: 'operator-start', stage, ...(pick(2) === 0 ? { game: game.id } : {}) },
    { type: 'operator-skip', stage },
    { type: 'operator-remove', targetPlayerId: players.length === 0 ? 'p1' : oneOf(players).id, ...(pick(2) === 0 ? { stage } : {}) },
  ])
}

function sendAsOwner(room, command, now) {
  room.tick(now)
  const before = room.getState()
  const result = room.dispatch(command, now)
  const after = room.getState()
  if (!result.ok) assert.deepEqual(after, before, `a refused ${command.type} changed something`)
  if (command.type === 'choose' || command.type === 'set-up') {
    assert.equal(after.game, before.game, `${command.type} reached the game being played`)
    for (const [id, options] of Object.entries(after.settings.options)) {
      for (const { key, values } of after.games.get(id).options) assert.ok(values.some(({ value }) => value === options[key]))
    }
  } else {
    assert.equal(after.settings, before.settings)
  }
  return result
}

test('long seeded random fuzz run: 2,000 games across both modes with invariant checks after every step', () => {
  const packs = [makeKidsPack(), makeWordsPack()]
  const avatars = [
    'avatar-01', 'avatar-02', 'avatar-03', 'avatar-04',
    'avatar-05', 'avatar-06', 'avatar-07', 'avatar-08',
    'avatar-09', 'avatar-10', 'avatar-11', 'avatar-12',
  ]

  let gamesCompleted = 0
  let totalSteps = 0
  const ownerWins = {}
  const TOTAL_GAMES = 2000

  for (let seed = 1; seed <= TOTAL_GAMES; seed++) {
    const rng = mulberry32(seed * 7919 + 17)
    const pickInt = n => Math.floor(rng() * n)
    let now = 0

    const room = createRoom({ now, random: rng, packs })
    const code = room.getState().code
    const prevScores = new Map()
    let nextTokenNum = 1
    const knownTokens = []

    // Join 1 to 6 initial players
    const initialCount = 1 + pickInt(6)
    for (let i = 0; i < initialCount; i++) {
      const tok = `tok-${seed}-${nextTokenNum++}`
      const av = avatars[i]
      const res = room.dispatch({ type: 'join', code, tokenHash: tok, avatar: av }, now)
      assert.equal(res.ok, true)
      knownTokens.push(tok)
      assertRoomInvariants(room, now, prevScores, res.events)
    }

    // Start either match or draw (if >= 2 connected)
    const connectedCount = room.getState().players.filter(p => p.connected).length
    const gameKind = connectedCount >= 2 && rng() < 0.5 ? 'draw' : 'match'
    const packId = rng() < 0.5 ? 'test-kids' : 'test-words'
    const hostTok = room.getState().players.find(p => p.id === room.getState().hostId).tokenHash

    const startRes = room.dispatch({
      type: 'start-game',
      tokenHash: hostTok,
      game: gameKind,
      packId,
      stage: room.getState().stageNumber,
    }, now)
    assert.equal(startRes.ok, true)
    prevScores.clear()
    assertRoomInvariants(room, now, prevScores, startRes.events)

    // Drive random actions until the game reaches `results` or `closed`
    let drawSeq = 1
    let lastDrawTurn = -1
    let stepsInGame = 0
    const MAX_STEPS = 120

    while (room.getState().status === 'playing' && stepsInGame < MAX_STEPS) {
      stepsInGame++
      totalSteps++

      const state = room.getState()
      if (state.game?.kind === 'draw' && state.game.turnNumber !== lastDrawTurn) {
        lastDrawTurn = state.game.turnNumber
        drawSeq = 1
      }

      // Advance time randomly (sometimes jumping to exact next deadline, sometimes small step)
      const due = nextDeadline(state)
      const roll = rng()
      if (roll < 0.25 && due !== null) {
        now = due
      } else {
        now += 100 + pickInt(8000)
      }

      const players = room.getState().players
      let res

      if (players.length === 0 || roll < 0.3) {
        res = room.tick(now)
      } else {
        const actor = players[pickInt(players.length)]
        const actionRoll = rng()
        const stNum = room.getState().stageNumber

        if (rng() < 0.1) {
          const command = ownerCommand(room, pickInt)
          res = sendAsOwner(room, command, now)
          if (res.ok) ownerWins[command.type] = (ownerWins[command.type] ?? 0) + 1
        } else if (actionRoll < 0.35) {
          // Answer (random choice 0..4, including invalid 4 occasionally)
          const choice = pickInt(5)
          res = room.dispatch({ type: 'answer', tokenHash: actor.tokenHash, stage: stNum, choice }, now)
        } else if (actionRoll < 0.52) {
          // Draw batch
          const x = pickInt(990)
          const y = pickInt(990)
          res = room.dispatch({
            type: 'draw-batch',
            tokenHash: actor.tokenHash,
            stage: stNum,
            seq: drawSeq,
            ops: [{ op: 'start', color: pickInt(6), points: [[x, y], [x + 5, y]] }],
          }, now)
          if (res.ok && !res.reply.duplicate) drawSeq = res.reply.expectedSeq
        } else if (actionRoll < 0.57) {
          // Draw clear
          res = room.dispatch({ type: 'draw-clear', tokenHash: actor.tokenHash, stage: stNum }, now)
        } else if (actionRoll < 0.62) {
          // Skip drawing
          res = room.dispatch({ type: 'skip-drawing', tokenHash: actor.tokenHash, stage: stNum }, now)
        } else if (actionRoll < 0.72) {
          // Disconnect
          res = room.dispatch({ type: 'disconnect', tokenHash: actor.tokenHash }, now)
        } else if (actionRoll < 0.82) {
          // Reconnect
          res = room.dispatch({ type: 'connect', tokenHash: actor.tokenHash }, now)
        } else if (actionRoll < 0.88) {
          // Late joiner
          const tok = `tok-${seed}-${nextTokenNum++}`
          const av = avatars[pickInt(avatars.length)]
          res = room.dispatch({ type: 'join', code, tokenHash: tok, avatar: av }, now)
          if (res.ok) knownTokens.push(tok)
        } else if (actionRoll < 0.93) {
          // Leave
          res = room.dispatch({ type: 'leave', tokenHash: actor.tokenHash }, now)
        } else if (actionRoll < 0.97 && players.length >= 2) {
          // Remove player
          const target = players[pickInt(players.length)]
          res = room.dispatch({ type: 'remove-player', tokenHash: actor.tokenHash, targetPlayerId: target.id }, now)
        } else {
          // Set name
          const names = ['Player', 'Åña', null, '<b>bad</b>', 'Guam-1']
          res = room.dispatch({ type: 'set-name', tokenHash: actor.tokenHash, name: names[pickInt(names.length)] }, now)
        }
      }

      assertRoomInvariants(room, now, prevScores, res.events)
    }

    // If still playing after MAX_STEPS random actions, advance via deadlines to prove room NEVER gets stuck!
    let finishGuard = 0
    while (room.getState().status === 'playing' && finishGuard++ < 100) {
      const due = nextDeadline(room.getState())
      assert.ok(due !== null, 'Playing room must always have a finite next deadline')
      now = due
      const res = room.tick(now)
      assertRoomInvariants(room, now, prevScores, res.events)
    }

    assert.ok(
      room.getState().status === 'results' || room.getState().status === 'closed',
      `Seed ${seed}: game got stuck in status=${room.getState().status} stage=${room.getState().game?.stage}`,
    )

    // Verify 30 s host handover holds if anyone is connected at results
    if (room.getState().status === 'results') {
      const connected = room.getState().players.filter(p => p.connected)
      if (connected.length > 0) {
        now += HOST_HANDOVER_MS
        const res = room.tick(now)
        assertRoomInvariants(room, now, prevScores, res.events)
        if (room.getState().status === 'results') {
          const host = room.getState().players.find(p => p.id === room.getState().hostId)
          assert.ok(host && host.connected, `Seed ${seed}: expected connected host after 30 s`)
        }
      }
    }

    // An owner picks the next game. Every start resets the scores.
    for (let i = 0; i < 12 && room.getState().status === 'results'; i++) {
      const command = ownerCommand(room, pickInt)
      const res = sendAsOwner(room, command, now)
      if (!res.ok) continue
      ownerWins[command.type] = (ownerWins[command.type] ?? 0) + 1
      if (command.type === 'operator-start') {
        assert.ok(room.getState().players.every(p => p.score === 0))
        prevScores.clear()
      }
      assertRoomInvariants(room, now, prevScores, res.events)
    }

    gamesCompleted++
  }

  assert.equal(gamesCompleted, TOTAL_GAMES)
  assert.deepEqual(Object.keys(ownerWins).sort(), [...OWNER_COMMANDS].sort(), 'every owner command has worked at least once')
  assert.ok(totalSteps > 10_000, `Expected >10,000 fuzzed steps, got ${totalSteps}`)
})
