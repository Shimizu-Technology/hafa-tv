import test from 'node:test'
import assert from 'node:assert/strict'

import { loadContent } from './content.mjs'
import { createRoom, AWAY_MS } from './room.mjs'
import {
  DRAW_GUESS_MS,
  DRAW_GUESS_RELAXED_MS,
  DRAW_NO_DRAW_SKIP_MS,
  DRAW_READY_MS,
  DRAW_REVEAL_MS,
  DRAW_TOO_FEW_MESSAGE,
  DRAW_TWICE_MAX_TURNS,
  DRAW_WATCH_MS,
} from './draw.mjs'
import { ANSWER_GRACE_MS } from './scoring.mjs'
import {
  assertEventsSafe,
  assertViewSafe,
  makeKidsPack,
  makeWordsPack,
  mulberry32,
} from './test-helpers.mjs'

function setupDrawRoom(seed = 1) {
  const rng = mulberry32(seed)
  const room = createRoom({
    now: 0,
    random: rng,
    packs: [makeKidsPack(), makeWordsPack()],
  })
  return { room, rng }
}

function drawLine(room, now, { seq = 1, stage = room.getState().stageNumber } = {}) {
  const { game, players } = room.getState()
  const { tokenHash } = players.find(p => p.id === game.turn.drawerId)
  const ops = [{ op: 'start', color: 0, points: [[10, 10], [20, 10]] }]
  return room.dispatch({ type: 'draw-batch', tokenHash, stage, seq, ops }, now)
}

test('Draw and Guess full lifecycle: ready -> draw-watch (guesses refused) -> draw-guess -> reveal, drawer +10, drawing dropped on next turn', () => {
  const { room } = setupDrawRoom(101)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 'tok-a', avatar: 'avatar-01' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 'tok-b', avatar: 'avatar-02' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 'tok-c', avatar: 'avatar-03' }, 0)

  const start = room.dispatch({
    type: 'start-game',
    tokenHash: 'tok-a',
    game: 'draw',
    packId: 'test-words',
    stage: room.getState().stageNumber,
  }, 0)
  assert.equal(start.ok, true)
  assert.equal(room.getState().game.stage, 'ready')
  assert.equal(room.getState().game.turn.drawerId, 'p1')

  // Ready stage views: drawer sees prompt, guessers see Watch the TV, TV sees drawerId (no prompt)
  const drawerReady = room.view({ role: 'player', tokenHash: 'tok-a' }, 0)
  assert.equal(drawerReady.role, 'drawer')
  assert.ok(drawerReady.prompt.key)
  assert.ok(drawerReady.prompt.word)
  assertViewSafe(drawerReady, { role: 'player', isDrawer: true, stage: 'ready', packKind: 'words' })

  const guesserReady = room.view({ role: 'player', tokenHash: 'tok-b' }, 0)
  assert.equal(guesserReady.role, 'guesser')
  assert.equal(guesserReady.message, 'Watch the TV')
  assertViewSafe(guesserReady, {
    role: 'player',
    stage: 'ready',
    packKind: 'words',
    secretPromptKey: drawerReady.prompt.key,
  })

  // Drawing refused in ready
  assert.equal(
    room.dispatch({
      type: 'draw-batch',
      tokenHash: 'tok-a',
      stage: room.getState().stageNumber,
      seq: 1,
      ops: [{ op: 'start', color: 0, points: [[10, 10]] }],
    }, 1000).code,
    'wrong-stage',
  )

  // Advance to draw-watch (5 s)
  let now = DRAW_READY_MS
  room.tick(now)
  assert.equal(room.getState().game.stage, 'draw-watch')
  const watchStage = room.getState().stageNumber

  // Guesses are REFUSED during draw-watch!
  const earlyGuess = room.dispatch({
    type: 'answer',
    tokenHash: 'tok-b',
    stage: watchStage,
    choice: 0,
  }, now + 1000)
  assert.equal(earlyGuess.ok, false)
  assert.equal(earlyGuess.status, 409)
  assert.equal(earlyGuess.code, 'wrong-stage')

  // Drawer CAN draw during draw-watch
  const batch1 = room.dispatch({
    type: 'draw-batch',
    tokenHash: 'tok-a',
    stage: watchStage,
    seq: 1,
    ops: [{ op: 'start', color: 2, points: [[100, 100], [110, 100]] }],
  }, now + 1500)
  assert.equal(batch1.ok, true)
  assert.ok(batch1.events.some(e => e.type === 'draw-batch'))

  // TV sees drawing snapshot; phones NEVER see drawing lines
  const tvWatch = room.view({ role: 'tv' }, now + 1500)
  assert.equal(tvWatch.drawing.pointCount, 2)
  assertViewSafe(room.view({ role: 'player', tokenHash: 'tok-a' }, now + 1500), {
    role: 'player', isDrawer: true, stage: 'draw-watch', packKind: 'words',
  })
  assertViewSafe(room.view({ role: 'player', tokenHash: 'tok-b' }, now + 1500), {
    role: 'player', stage: 'draw-watch', packKind: 'words', secretPromptKey: drawerReady.prompt.key,
  })

  // Advance to draw-guess (55 s)
  now += DRAW_WATCH_MS
  room.tick(now)
  assert.equal(room.getState().game.stage, 'draw-guess')
  const guessStage = room.getState().stageNumber

  // In-flight batch tagged with draw-watch stage number still succeeds cleanly at boundary!
  const boundaryBatch = room.dispatch({
    type: 'draw-batch',
    tokenHash: 'tok-a',
    stage: watchStage,
    seq: 2,
    ops: [{ op: 'extend', points: [[120, 100]] }],
  }, now + 50)
  assert.equal(boundaryBatch.ok, true)

  // Non-drawer cannot draw
  assert.equal(
    room.dispatch({
      type: 'draw-batch',
      tokenHash: 'tok-b',
      stage: guessStage,
      seq: 3,
      ops: [{ op: 'start', color: 0, points: [[50, 50]] }],
    }, now + 100).code,
    'not-drawer',
  )

  // Drawer cannot guess
  assert.equal(
    room.dispatch({
      type: 'answer',
      tokenHash: 'tok-a',
      stage: guessStage,
      choice: 0,
    }, now + 100).code,
    'drawer-cannot-guess',
  )

  // Guesser B gets it right fast (55s full -> +5 bonus -> 15 pts), Guesser C gets it wrong -> ends early!
  const answerIndex = room.getState().game.turn.answerIndex
  const wrongIndex = (answerIndex + 1) % 4
  const gB = room.dispatch({ type: 'answer', tokenHash: 'tok-b', stage: guessStage, choice: answerIndex }, now + 100)
  assert.equal(gB.ok, true)
  assertEventsSafe(gB.events)
  const gC = room.dispatch({ type: 'answer', tokenHash: 'tok-c', stage: guessStage, choice: wrongIndex }, now + 200)
  assert.equal(gC.ok, true)
  assert.equal(room.getState().game.stage, 'reveal')

  // Reveal: drawer gets 10 pts (since B got it right!), B gets 15 pts, C gets 0, drawing still visible on TV
  const tvReveal = room.view({ role: 'tv' }, now + 200)
  assert.equal(tvReveal.drawing.pointCount, 3)
  assert.deepEqual(tvReveal.correctPlayerIds, ['p2'])
  assert.equal(room.view({ role: 'player', tokenHash: 'tok-a' }, now + 200).ownPoints, 10)
  assert.equal(room.view({ role: 'player', tokenHash: 'tok-b' }, now + 200).ownPoints, 15)
  assert.equal(room.view({ role: 'player', tokenHash: 'tok-c' }, now + 200).ownPoints, 0)

  // Advance past reveal (6 s) -> Turn 2 starts (p2 draws), previous drawing is dropped!
  now += 200 + DRAW_REVEAL_MS
  room.tick(now)
  assert.equal(room.getState().game.stage, 'ready')
  assert.equal(room.getState().game.turnNumber, 2)
  assert.equal(room.getState().game.turn.drawerId, 'p2')
  assert.equal(room.getState().game.turn.drawing, null)
})

test('Draw and Guess: needs >=1 connected guesser to end early; clamped speed bonus; 1 ms before/after deadline', () => {
  const { room } = setupDrawRoom(202)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 'tok-a', avatar: 'avatar-01' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 'tok-b', avatar: 'avatar-02' }, 0)

  room.dispatch({
    type: 'start-game',
    tokenHash: 'tok-a',
    game: 'draw',
    packId: 'test-words',
    stage: room.getState().stageNumber,
  }, 0)

  let now = DRAW_READY_MS
  room.tick(now)
  // Drawer draws a line so 20 s no-draw skip does not fire
  room.dispatch({
    type: 'draw-batch',
    tokenHash: 'tok-a',
    stage: room.getState().stageNumber,
    seq: 1,
    ops: [{ op: 'start', color: 0, points: [[10, 10], [20, 10]] }],
  }, now + 100)

  now += DRAW_WATCH_MS
  room.tick(now)
  const guessStage = room.getState().stageNumber

  // Sole guesser B disconnects and becomes away (10 s) -> 0 connected guessers -> turn must NOT end early!
  room.dispatch({ type: 'disconnect', tokenHash: 'tok-b' }, now + 1000)
  room.tick(now + 1000 + AWAY_MS)
  assert.equal(room.getState().game.stage, 'draw-guess')
  // It waits for B, so the deadline does too.
  room.tick(now + 1000 + AWAY_MS + 60_000)
  assert.equal(room.getState().game.stage, 'draw-guess')
  room.dispatch({ type: 'connect', tokenHash: 'tok-b' }, now + 1000 + AWAY_MS + 60_000)

  // B answers right 1 ms before the deadline (grace period) -> clamped bonus 0 -> 10 pts!
  const deadline = now + 60_000 + DRAW_GUESS_MS + ANSWER_GRACE_MS
  const ans = room.getState().game.turn.answerIndex
  const res = room.dispatch({ type: 'answer', tokenHash: 'tok-b', stage: guessStage, choice: ans }, deadline - 1)
  assert.equal(res.ok, true)
  assert.equal(room.getState().game.stage, 'reveal')
  assert.equal(room.view({ role: 'player', tokenHash: 'tok-b' }, deadline - 1).ownPoints, 10)
  assert.equal(room.view({ role: 'player', tokenHash: 'tok-a' }, deadline - 1).ownPoints, 10)

  // Turn 2: test 1 ms AFTER deadline refused
  now = deadline - 1 + DRAW_REVEAL_MS
  room.tick(now) // ready (p2 draws)
  now += DRAW_READY_MS
  room.tick(now) // draw-watch
  room.dispatch({
    type: 'draw-batch',
    tokenHash: 'tok-b',
    stage: room.getState().stageNumber,
    seq: 1,
    ops: [{ op: 'start', color: 0, points: [[10, 10], [20, 10]] }],
  }, now + 100)
  now += DRAW_WATCH_MS
  room.tick(now) // draw-guess
  const st2 = room.getState().stageNumber
  const deadline2 = now + DRAW_GUESS_MS + ANSWER_GRACE_MS
  const lateAns = room.dispatch({ type: 'answer', tokenHash: 'tok-a', stage: st2, choice: 0 }, deadline2 + 1)
  assert.equal(lateAns.ok, false)
  assert.equal(lateAns.status, 409)
  assert.equal(room.getState().game.stage, 'reveal')
})

test('Draw and Guess skips: drawer leaves at once, drawer away 10 s, nothing drawn 20 s, host Skip clears canvas & gives 0 points', () => {
  // 1. Host "Skip this drawing": clears canvas at once, 0 points even if someone already guessed right!
  {
    const { room } = setupDrawRoom(301)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-host', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-d', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-g', avatar: 'avatar-03' }, 0)
    // Make tok-d draw on turn 2 or let host skip on turn 1
    room.dispatch({ type: 'start-game', tokenHash: 'tok-host', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
    let now = DRAW_READY_MS
    room.tick(now)
    room.dispatch({
      type: 'draw-batch',
      tokenHash: 'tok-host',
      stage: room.getState().stageNumber,
      seq: 1,
      ops: [{ op: 'start', color: 0, points: [[10, 10], [20, 10]] }],
    }, now + 100)
    now += DRAW_WATCH_MS
    room.tick(now)
    const st = room.getState().stageNumber
    const ans = room.getState().game.turn.answerIndex
    // tok-g guesses right before host skips
    room.dispatch({ type: 'answer', tokenHash: 'tok-g', stage: st, choice: ans }, now + 500)
    // Non-host cannot skip
    assert.equal(room.dispatch({ type: 'skip-drawing', tokenHash: 'tok-d', stage: st }, now + 600).code, 'not-host')
    // Host skips drawing -> canvas cleared at once, 0 points for everyone (and points never went down!)
    const skipRes = room.dispatch({ type: 'skip-drawing', tokenHash: 'tok-host', stage: st }, now + 700)
    assert.equal(skipRes.ok, true)
    assert.ok(skipRes.events.some(e => e.type === 'draw-cleared'))
    assert.ok(skipRes.events.some(e => e.type === 'turn-skipped' && e.reason === 'host-skipped'))
    assert.equal(room.getState().game.stage, 'reveal')
    assert.equal(room.view({ role: 'tv' }, now + 700).drawing.pointCount, 0)
    assert.equal(room.view({ role: 'player', tokenHash: 'tok-g' }, now + 700).score, 0)
    assert.equal(room.view({ role: 'player', tokenHash: 'tok-host' }, now + 700).score, 0)
  }

  // 2. Drawer leaves mid-turn -> skipped at once, already-earned guesser points stay!
  {
    const { room } = setupDrawRoom(302)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-3', avatar: 'avatar-03' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
    let now = DRAW_READY_MS + DRAW_WATCH_MS
    room.tick(now)
    const st = room.getState().stageNumber
    const ans = room.getState().game.turn.answerIndex
    // Player 2 guesses right before drawer leaves
    room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: st, choice: ans }, now + 500)
    // Drawer (tok-1) leaves -> turn skipped immediately AND host moves to tok-2!
    const leaveRes = room.dispatch({ type: 'leave', tokenHash: 'tok-1' }, now + 600)
    assert.equal(leaveRes.ok, true)
    assert.equal(room.getState().game.stage, 'reveal')
    assert.equal(room.getState().game.turn.skipReason, 'drawer-left')
    assert.equal(room.getState().hostId, 'p2')
    assert.equal(room.view({ role: 'player', tokenHash: 'tok-2' }, now + 600).score, 10)
  }

  // 3. Drawer away for 10 s -> skipped, points already earned stay!
  {
    const { room } = setupDrawRoom(303)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-3', avatar: 'avatar-03' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
    let now = DRAW_READY_MS + DRAW_WATCH_MS
    room.tick(now)
    room.dispatch({ type: 'disconnect', tokenHash: 'tok-1' }, now + 1000)
    // At 9,999 ms disconnected: still in draw-guess
    room.tick(now + 1000 + AWAY_MS - 1)
    assert.equal(room.getState().game.stage, 'draw-guess')
    // At 10,000 ms disconnected: drawer becomes away -> turn skipped!
    const tickRes = room.tick(now + 1000 + AWAY_MS)
    assert.equal(room.getState().game.stage, 'reveal')
    assert.equal(room.getState().game.turn.skipReason, 'drawer-away')
    assert.ok(tickRes.events.some(e => e.type === 'turn-skipped' && e.reason === 'drawer-away'))
  }

  // 4. Nothing drawn after 20 s -> skipped ('nothing-drawn'), already-earned guesser points stay, drawer gets 0
  {
    const { room } = setupDrawRoom(304)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-3', avatar: 'avatar-03' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
    let now = DRAW_READY_MS
    room.tick(now) // draw-watch starts at 5000; 20 s later is 25000
    room.tick(now + DRAW_WATCH_MS) // draw-guess starts at 10000
    const st = room.getState().stageNumber
    const ans = room.getState().game.turn.answerIndex
    // Player 2 guesses lucky at 12000; player 3 does not guess
    room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: st, choice: ans }, 12000)
    // At 24,999 ms (1 ms before 20 s): still in draw-guess
    room.tick(now + DRAW_NO_DRAW_SKIP_MS - 1)
    assert.equal(room.getState().game.stage, 'draw-guess')
    // At 25,000 ms (20 s with nothing drawn): skipped!
    room.tick(now + DRAW_NO_DRAW_SKIP_MS)
    assert.equal(room.getState().game.stage, 'reveal')
    assert.equal(room.getState().game.turn.skipReason, 'nothing-drawn')
    assert.equal(room.view({ role: 'player', tokenHash: 'tok-2' }, now + DRAW_NO_DRAW_SKIP_MS).score, 10)
    assert.equal(room.view({ role: 'player', tokenHash: 'tok-1' }, now + DRAW_NO_DRAW_SKIP_MS).score, 0)
  }
})

test('Draw and Guess: <2 players present at turn start ends with message; latecomers join queue up to 8 turns', () => {
  // < 2 connected at turn start -> results with "Draw and Guess needs 2 players."
  {
    const { room } = setupDrawRoom(401)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)

    // Turn 1: tok-2 leaves during reveal -> only 1 connected at start of turn 2 -> results!
    let now = DRAW_READY_MS + DRAW_WATCH_MS
    room.tick(now)
    drawLine(room, now)
    const ans = room.getState().game.turn.answerIndex
    room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: room.getState().stageNumber, choice: ans }, now + 500)
    assert.equal(room.getState().game.stage, 'reveal')
    room.dispatch({ type: 'leave', tokenHash: 'tok-2' }, now + 1000)

    now += 500 + DRAW_REVEAL_MS
    room.tick(now)
    assert.equal(room.getState().status, 'results')
    assert.equal(room.getState().lastResult.endReason, 'too-few-players')
    assert.equal(room.getState().lastResult.endMessage, DRAW_TOO_FEW_MESSAGE)
    assert.equal(room.view({ role: 'tv' }, now).endMessage, DRAW_TOO_FEW_MESSAGE)
  }

  // A blink between turns ends nothing and costs nobody a turn. Staying away costs the turn only while enough others are here; here the game waits.
  {
    const { room } = setupDrawRoom(403)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
    let now = DRAW_READY_MS + DRAW_WATCH_MS
    room.tick(now)
    const first = room.getState().game.turn.drawerId
    const guesser = first === 'p1' ? 'tok-2' : 'tok-1'
    drawLine(room, now)
    room.dispatch({ type: 'answer', tokenHash: guesser, stage: room.getState().stageNumber, choice: room.getState().game.turn.answerIndex }, now + 500)
    assert.equal(room.getState().game.stage, 'reveal')

    now += 500 + DRAW_REVEAL_MS
    room.dispatch({ type: 'disconnect', tokenHash: guesser }, now - 500)
    room.tick(now)
    assert.equal(room.getState().status, 'playing')
    assert.equal(room.getState().game.turn.drawerId, first === 'p1' ? 'p2' : 'p1')
    room.tick(now - 500 + AWAY_MS)
    assert.deepEqual([room.getState().game.turn.skipReason, room.view({ role: 'tv' }, now - 500 + AWAY_MS).paused], [null, 'away'])
  }

  // Latecomers added while < 8 turns, capped at 8 turns total
  {
    const { room } = setupDrawRoom(402)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)

    // Latecomer tok-3 joins during turn 1 ready -> cannot guess turn 1, added to turn queue!
    const lateJoin = room.dispatch({ type: 'join', code, tokenHash: 'tok-3', avatar: 'avatar-03' }, 1000)
    assert.equal(lateJoin.ok, true)
    assert.equal(lateJoin.reply.lateJoiner, true)
    assert.deepEqual(room.getState().game.turnQueue, ['p2', 'p3'])
    assert.equal(room.view({ role: 'player', tokenHash: 'tok-3' }, 1000).role, 'late-joiner')
    assert.equal(room.view({ role: 'player', tokenHash: 'tok-3' }, 1000).message, "You're in next")

    // Latecomer refused if trying to guess in turn 1 draw-guess
    let now = DRAW_READY_MS + DRAW_WATCH_MS
    room.tick(now)
    const lateGuess = room.dispatch({ type: 'answer', tokenHash: 'tok-3', stage: room.getState().stageNumber, choice: 0 }, now + 100)
    assert.equal(lateGuess.ok, false)
    assert.equal(lateGuess.status, 403)
    assert.equal(lateGuess.code, 'not-in-round')
  }
})

test('Draw and Guess: kids pack tries + free faded repeats, 3 consecutive idle turns -> results, removing drawer clears canvas', () => {
  // Kids pack scoring & free faded repeats in Draw and Guess
  {
    const { room } = setupDrawRoom(501)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
    let now = DRAW_READY_MS
    room.tick(now)
    room.dispatch({
      type: 'draw-batch',
      tokenHash: 'tok-1',
      stage: room.getState().stageNumber,
      seq: 1,
      ops: [{ op: 'start', color: 0, points: [[10, 10], [20, 10]] }],
    }, now + 100)
    now += DRAW_WATCH_MS
    room.tick(now)
    const st = room.getState().stageNumber
    const ans = room.getState().game.turn.answerIndex
    const wrongs = [0, 1, 2, 3].filter(i => i !== ans)

    // Wrong 1, then repeat Wrong 1 (free!), then Wrong 2, then Right -> 3rd try = 3 pts!
    room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: st, choice: wrongs[0] }, now + 100)
    const freeRepeat = room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: st, choice: wrongs[0] }, now + 150)
    assert.equal(freeRepeat.reply.duplicate, true)
    room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: st, choice: wrongs[1] }, now + 200)
    room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: st, choice: ans }, now + 300)
    assert.equal(room.getState().game.stage, 'reveal')
    assert.equal(room.view({ role: 'player', tokenHash: 'tok-2' }, now + 300).ownPoints, 3)
    assert.equal(room.view({ role: 'player', tokenHash: 'tok-1' }, now + 300).ownPoints, 10)
  }

  // 3 consecutive idle turns (nothing drawn, no guess) -> results ('idle-rounds')
  {
    const { room } = setupDrawRoom(502)
    const code = room.getState().code
    for (let i = 1; i <= 4; i++) {
      room.dispatch({ type: 'join', code, tokenHash: `tok-${i}`, avatar: `avatar-0${i}` }, 0)
    }
    room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
    // Each idle turn: 5s ready + 20s no-draw skip + 6s reveal = 31s -> 3 turns = 93s
    room.tick(93_000)
    assert.equal(room.getState().status, 'results')
    assert.equal(room.getState().lastResult.endReason, 'idle-rounds')
  }

  // Host removes drawer mid-drawing -> clears canvas at once, skips turn, bans drawer cookie
  {
    const { room } = setupDrawRoom(503)
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-host', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-3', avatar: 'avatar-03' }, 0)
    room.dispatch({ type: 'start-game', tokenHash: 'tok-host', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
    // Complete turn 1 quickly so tok-2 becomes drawer on turn 2
    let now = DRAW_READY_MS + DRAW_WATCH_MS
    room.tick(now)
    const ans1 = room.getState().game.turn.answerIndex
    drawLine(room, now)
    room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: room.getState().stageNumber, choice: ans1 }, now + 100)
    room.dispatch({ type: 'answer', tokenHash: 'tok-3', stage: room.getState().stageNumber, choice: ans1 }, now + 200)
    now += 200 + DRAW_REVEAL_MS + DRAW_READY_MS
    room.tick(now) // turn 2 draw-watch (tok-2 is drawer)
    assert.equal(room.getState().game.turn.drawerId, 'p2')
    room.dispatch({
      type: 'draw-batch',
      tokenHash: 'tok-2',
      stage: room.getState().stageNumber,
      seq: 1,
      ops: [{ op: 'start', color: 0, points: [[10, 10], [20, 10]] }],
    }, now + 100)
    const rm = room.dispatch({ type: 'remove-player', tokenHash: 'tok-host', targetPlayerId: 'p2' }, now + 200)
    assert.equal(rm.ok, true)
    assert.ok(rm.events.some(e => e.type === 'draw-cleared'))
    assert.equal(room.getState().game.stage, 'reveal')
    assert.equal(room.getState().game.turn.skipReason, 'drawer-removed')
    assert.equal(room.view({ role: 'tv' }, now + 200).drawing.pointCount, 0)
    assert.equal(room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, now + 300).code, 'player-removed')
  }
})

function playOutDrawGame(room, startNow, onTurnStart = null) {
  let now = startNow
  const drawers = []
  const prompts = new Set()
  let guard = 0
  while (room.getState().status === 'playing' && guard++ < 120) {
    const st = room.getState()
    if (st.game.stage === 'ready') {
      const drawerId = st.game.turn.drawerId
      const promptKey = st.game.turn.promptKey
      assert.equal(prompts.has(promptKey), false, `Repeated draw prompt ${promptKey}`)
      prompts.add(promptKey)
      drawers.push(drawerId)
      if (onTurnStart) {
        now = onTurnStart({ room, turnNumber: st.game.turnNumber, drawerId, now }) ?? now
      }
      if (room.getState().status !== 'playing') break
      if (room.getState().game.stage === 'ready') {
        now += DRAW_READY_MS
        room.tick(now)
      }
      continue
    }
    if (st.game.stage === 'draw-watch') {
      const drawer = st.players.find(p => p.id === st.game.turn.drawerId)
      if (drawer) {
        now += 100
        room.dispatch({
          type: 'draw-batch',
          tokenHash: drawer.tokenHash,
          stage: st.stageNumber,
          seq: 1,
          ops: [{ op: 'start', color: 0, points: [[10, 10], [20, 10]] }],
        }, now)
      }
      now += DRAW_WATCH_MS
      room.tick(now)
      continue
    }
    if (st.game.stage === 'draw-guess') {
      const ans = st.game.turn.answerIndex
      for (const p of st.players) {
        if (p.id === st.game.turn.drawerId) continue
        if (!Object.hasOwn(st.game.turn.responses, p.id)) continue
        now += 50
        room.dispatch({ type: 'answer', tokenHash: p.tokenHash, stage: st.stageNumber, choice: ans }, now)
        if (room.getState().game?.stage !== 'draw-guess') break
      }
      if (room.getState().status === 'playing' && room.getState().game.stage === 'draw-guess') {
        now = room.getState().game.turn.deadlineAt
        room.tick(now)
      }
      continue
    }
    if (st.game.stage === 'reveal') {
      now += DRAW_REVEAL_MS
      room.tick(now)
    }
  }
  assert.equal(room.getState().status, 'results')
  return { drawers, prompts, now }
}

test('Draw and Guess twice: 2, 7, and 8 players, leaver, and latecomer never exceed 16 turns; relaxed time is 90 s', () => {
  const realContent = loadContent()

  // 1. 2, 7, and 8 players each draw twice (4, 14, 16 turns).
  for (const count of [2, 7, 8]) {
    const room = createRoom({
      now: 0,
      random: mulberry32(count * 13),
      packs: realContent.packs,
      settings: { chosen: 'draw', options: { draw: { length: 'twice' } } },
    })
    const code = room.getState().code
    for (let i = 1; i <= count; i++) {
      room.dispatch({ type: 'join', code, tokenHash: `tok-${i}`, avatar: `avatar-${String(i).padStart(2, '0')}` }, i)
    }
    const started = room.dispatch({ type: 'operator-start', stage: room.getState().stageNumber }, 100)
    assert.equal(started.ok, true)
    const { drawers } = playOutDrawGame(room, 100)
    assert.equal(drawers.length, count * 2)
    assert.ok(drawers.length <= DRAW_TWICE_MAX_TURNS)
    for (let i = 1; i <= count; i++) {
      const id = `p${i}`
      assert.equal(drawers.filter(d => d === id).length, 2, `${count} players: ${id} should draw twice`)
    }
  }

  // 2. 7 players + latecomer (8th) -> 16 turns (never over 16), latecomer draws twice.
  {
    const room = createRoom({
      now: 0,
      random: mulberry32(77),
      packs: realContent.packs,
      settings: { chosen: 'draw', options: { draw: { length: 'twice' } } },
    })
    const code = room.getState().code
    for (let i = 1; i <= 7; i++) {
      room.dispatch({ type: 'join', code, tokenHash: `tok-${i}`, avatar: `avatar-${String(i).padStart(2, '0')}` }, i)
    }
    assert.equal(room.dispatch({ type: 'operator-start', stage: room.getState().stageNumber }, 100).ok, true)
    let joinedLate = false
    const { drawers } = playOutDrawGame(room, 100, ({ room: r, turnNumber, now }) => {
      if (turnNumber === 2 && !joinedLate) {
        joinedLate = true
        assert.equal(r.dispatch({ type: 'join', code, tokenHash: 'tok-late', avatar: 'avatar-08' }, now + 10).ok, true)
        return now + 10
      }
      return now
    })
    assert.equal(drawers.length, 16)
    assert.equal(drawers.filter(d => d === 'p8').length, 2)
  }

  // 3. 8 players: one leaves after drawing once, a latecomer takes their seat -> never over 16 turns!
  {
    const room = createRoom({
      now: 0,
      random: mulberry32(88),
      packs: realContent.packs,
      settings: { chosen: 'draw', options: { draw: { length: 'twice' } } },
    })
    const code = room.getState().code
    for (let i = 1; i <= 8; i++) {
      room.dispatch({ type: 'join', code, tokenHash: `tok-${i}`, avatar: `avatar-${String(i).padStart(2, '0')}` }, i)
    }
    assert.equal(room.dispatch({ type: 'operator-start', stage: room.getState().stageNumber }, 100).ok, true)
    let swapped = false
    const { drawers } = playOutDrawGame(room, 100, ({ room: r, turnNumber, now }) => {
      if (turnNumber === 2 && !swapped) {
        swapped = true
        // p1 already drew turn 1 and leaves -> loses round 2 turn (total drops 16 -> 15).
        assert.equal(r.dispatch({ type: 'leave', tokenHash: 'tok-1' }, now + 10).ok, true)
        // Latecomer p9 joins -> capped at 1 turn so total stays 16, never 17!
        assert.equal(r.dispatch({ type: 'join', code, tokenHash: 'tok-9', avatar: 'avatar-09' }, now + 20).ok, true)
        return now + 20
      }
      return now
    })
    assert.equal(drawers.length, 16)
    assert.equal(drawers.filter(d => d === 'p1').length, 1)
    assert.equal(drawers.filter(d => d === 'p9').length, 1)
  }

  // 4. 2 players + leaver + latecomer with relaxed 90 s draw-guess timer.
  {
    const room = createRoom({
      now: 0,
      random: mulberry32(99),
      packs: realContent.packs,
      settings: { chosen: 'draw', options: { draw: { length: 'twice', time: 'relaxed' } } },
    })
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
    room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
    assert.equal(room.dispatch({ type: 'operator-start', stage: room.getState().stageNumber }, 0).ok, true)

    let now = DRAW_READY_MS
    room.tick(now)
    assert.equal(room.view({ role: 'tv' }, now).drawDurationMs, DRAW_WATCH_MS + DRAW_GUESS_RELAXED_MS)
    room.dispatch({
      type: 'draw-batch',
      tokenHash: 'tok-1',
      stage: room.getState().stageNumber,
      seq: 1,
      ops: [{ op: 'start', color: 0, points: [[10, 10], [20, 10]] }],
    }, now + 100)
    now += DRAW_WATCH_MS
    room.tick(now)
    const tvGuess = room.view({ role: 'tv' }, now)
    const phoneGuess = room.view({ role: 'player', tokenHash: 'tok-2' }, now)
    assert.equal(tvGuess.durationMs, DRAW_GUESS_RELAXED_MS)
    assert.equal(tvGuess.drawDurationMs, DRAW_WATCH_MS + DRAW_GUESS_RELAXED_MS)
    assert.equal(phoneGuess.durationMs, DRAW_GUESS_RELAXED_MS)
    assert.equal(phoneGuess.timeLeftMs, 90_000)

    // Still open at 80 s into draw-guess (well past normal 55 s), closes at 90 s + grace.
    room.tick(now + 80_000)
    assert.equal(room.getState().game.stage, 'draw-guess')
    room.tick(now + DRAW_GUESS_RELAXED_MS + ANSWER_GRACE_MS)
    assert.equal(room.getState().game.stage, 'reveal')
  }
})

test('Draw and Guess never plans more drawings than the pack has words, and plans the same number for everyone', () => {
  const full = makeWordsPack('few')
  const pack = { ...full, entries: full.entries.slice(0, 12) }
  // Players who start, latecomers in turn 2, drawings planned at the start, drawings in the end.
  for (const [count, late, planned, inTheEnd] of [[8, 0, 8, 8], [7, 0, 7, 7], [6, 0, 12, 12], [6, 1, 12, 12], [5, 1, 10, 12], [7, 1, 7, 8]]) {
    const room = createRoom({
      now: 0,
      random: mulberry32(count),
      packs: [pack],
      settings: { chosen: 'draw', options: { draw: { length: 'twice' } } },
    })
    const join = (i, now) => room.dispatch({
      type: 'join', code: room.getState().code, tokenHash: `tok-${i}`, avatar: `avatar-0${i}`,
    }, now)
    for (let i = 1; i <= count; i++) join(i, 0)
    assert.equal(room.dispatch({ type: 'operator-start', stage: 1 }, 0).ok, true)
    const name = `${count} players and ${late} late`
    assert.equal(room.view({ role: 'tv' }).totalTurns, planned, name)
    const { drawers } = playOutDrawGame(room, 0, ({ turnNumber, now }) => {
      if (turnNumber === 2 && late) join(count + 1, now)
      return now
    })
    assert.equal(drawers.length, inTheEnd, name)
    const turnsOf = id => drawers.filter(drawer => drawer === id).length
    for (let i = 1; i <= count; i++) assert.equal(turnsOf(`p${i}`), planned / count, `${name}: p${i}`)
    assert.equal(room.getState().lastResult.endReason, 'completed', name)
  }
})

// Two or three players, the first draws, and every other one guesses right before anything is drawn.
function allGuessABlankCanvas(guessers = 1) {
  const { room } = setupDrawRoom(311)
  const { code } = room.getState()
  for (let i = 1; i <= guessers + 1; i++) {
    room.dispatch({ type: 'join', code, tokenHash: `tok-${i}`, avatar: `avatar-0${i}` }, 0)
  }
  room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
  room.tick(DRAW_READY_MS)
  room.tick(DRAW_READY_MS + DRAW_WATCH_MS)
  const stage = room.getState().stageNumber
  const choice = room.getState().game.turn.answerIndex
  for (let i = 2; i <= guessers + 1; i++) {
    assert.equal(room.dispatch({ type: 'answer', tokenHash: `tok-${i}`, stage, choice }, 11_000).ok, true)
  }
  return { room, stage, choice, score: i => room.getState().players.find(p => p.id === `p${i}`).score }
}
const NOTHING_DRAWN_AT = DRAW_READY_MS + DRAW_NO_DRAW_SKIP_MS

test('Draw and Guess: a right guess at a blank canvas waits for the first line, or pays the drawer nothing', () => {
  const drawn = allGuessABlankCanvas()
  assert.equal(drawn.room.getState().game.stage, 'draw-guess', 'nothing is drawn yet, so the turn goes on')
  assert.equal(drawn.room.nextDeadline(), NOTHING_DRAWN_AT)
  const line = drawLine(drawn.room, 12_000)
  assert.equal(line.ok, true)
  assert.deepEqual(line.events.map(e => e.type), ['draw-batch', 'stage-changed'])
  assert.equal(drawn.room.getState().game.stage, 'reveal')
  assert.deepEqual([drawn.score(1), drawn.score(2)], [10, 10])

  // A line sent in the 5 s before the guessing, which arrives after it, is a first line too.
  const late = allGuessABlankCanvas()
  assert.equal(drawLine(late.room, 11_100, { stage: late.stage - 1 }).ok, true)
  assert.equal(late.room.getState().game.stage, 'reveal')

  const blank = allGuessABlankCanvas()
  blank.room.tick(NOTHING_DRAWN_AT)
  assert.equal(blank.room.getState().game.turn.skipReason, 'nothing-drawn')
  assert.deepEqual([blank.score(1), blank.score(2)], [0, 10])
})

test('Draw and Guess: Clear, a reload of the drawer\'s phone and somebody leaving don\'t end a turn before anything is drawn', () => {
  const { room, stage, score } = allGuessABlankCanvas(2)
  const goesOn = what => {
    assert.equal(room.getState().game.stage, 'draw-guess', what)
    assert.equal(room.nextDeadline(), NOTHING_DRAWN_AT, what)
    assert.equal(score(1), 0, what)
  }
  assert.equal(room.dispatch({ type: 'draw-clear', tokenHash: 'tok-1', stage }, 11_100).ok, true)
  goesOn('Clear')
  room.dispatch({ type: 'disconnect', tokenHash: 'tok-1' }, 11_200)
  room.dispatch({ type: 'connect', tokenHash: 'tok-1' }, 12_000)
  goesOn('a reload')
  room.dispatch({ type: 'leave', tokenHash: 'tok-3' }, 12_100)
  goesOn('a guesser leaves')
  // The first line after the reload ends the turn. Its answer got lost, so the phone sends it again.
  assert.equal(drawLine(room, 12_200).ok, true)
  assert.equal(room.getState().game.stage, 'reveal')
  const again = drawLine(room, 12_300, { stage })
  assert.equal(again.events.some(e => e.type === 'stage-changed'), false)
  assert.deepEqual([score(1), score(2)], [10, 10])
})

test('Draw and Guess: a drawing everyone saw still counts after Clear', () => {
  const { room } = setupDrawRoom(312)
  const { code } = room.getState()
  for (const i of [1, 2]) room.dispatch({ type: 'join', code, tokenHash: `tok-${i}`, avatar: `avatar-0${i}` }, 0)
  room.dispatch({ type: 'start-game', tokenHash: 'tok-1', game: 'draw', packId: 'test-kids', stage: room.getState().stageNumber }, 0)
  room.tick(DRAW_READY_MS)
  drawLine(room, DRAW_READY_MS + 100)
  room.tick(DRAW_READY_MS + DRAW_WATCH_MS)
  const stage = room.getState().stageNumber
  assert.equal(room.dispatch({ type: 'draw-clear', tokenHash: 'tok-1', stage }, 10_900).ok, true)
  const choice = room.getState().game.turn.answerIndex
  room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage, choice }, 11_000)
  assert.equal(room.getState().game.stage, 'reveal')
  assert.deepEqual(room.getState().players.map(p => p.score), [10, 10])
})

test('Draw and Guess: with nothing drawn the drawer gets nothing, however the turn ends', () => {
  const skipped = allGuessABlankCanvas()
  skipped.room.dispatch({ type: 'skip-drawing', tokenHash: 'tok-1', stage: skipped.stage }, 11_500)
  assert.equal(skipped.room.getState().game.turn.skipReason, 'host-skipped')
  assert.deepEqual([skipped.score(1), skipped.score(2)], [0, 0], 'Skip gives nobody points')

  const away = allGuessABlankCanvas(2)
  away.room.dispatch({ type: 'disconnect', tokenHash: 'tok-1' }, 11_500)
  away.room.tick(11_500 + AWAY_MS)
  assert.equal(away.room.getState().game.turn.skipReason, 'drawer-away')
  assert.deepEqual([away.score(1), away.score(2)], [0, 10])

  const left = allGuessABlankCanvas(2)
  left.room.dispatch({ type: 'leave', tokenHash: 'tok-1' }, 11_500)
  assert.equal(left.room.getState().game.turn.skipReason, 'drawer-left')
  assert.equal(left.room.getState().game.turn.roundPoints.p1, 0)
})
