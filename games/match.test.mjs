import test from 'node:test'
import assert from 'node:assert/strict'

import { loadContent } from './content.mjs'
import { createRoom } from './room.mjs'
import {
  MATCH_GET_READY_MS,
  MATCH_QUESTION_KIDS_MS,
  MATCH_QUESTION_KIDS_RELAXED_MS,
  MATCH_QUESTION_WORDS_MS,
  MATCH_QUESTION_WORDS_RELAXED_MS,
  MATCH_REVEAL_MS,
} from './match.mjs'
import { ANSWER_GRACE_MS, scoreWordAnswer } from './scoring.mjs'
import {
  assertEventsSafe,
  assertViewSafe,
  makeKidsPack,
  makeWordsPack,
  mulberry32,
} from './test-helpers.mjs'

function setupMatchRoom(seed = 1) {
  const rng = mulberry32(seed)
  const room = createRoom({
    now: 0,
    random: rng,
    packs: [makeKidsPack(), makeWordsPack()],
  })
  return { room, rng }
}

test('Picture Match-Up kids pack: 10/6/3/1 tries, repeated faded tap costs nothing, no speed bonus, 8 non-repeating questions', () => {
  const { room } = setupMatchRoom(11)
  const code = room.getState().code
  assert.equal(room.dispatch({ type: 'join', code, tokenHash: 'tok-a', avatar: 'avatar-01' }, 10).ok, true)
  assert.equal(room.dispatch({ type: 'join', code, tokenHash: 'tok-b', avatar: 'avatar-02' }, 20).ok, true)

  const start = room.dispatch({
    type: 'start-game',
    tokenHash: 'tok-a',
    game: 'match',
    packId: 'test-kids',
    stage: room.getState().stageNumber,
  }, 100)
  assert.equal(start.ok, true)
  assert.equal(room.getState().game.stage, 'get-ready')

  // TV preloads picture in get-ready; phones do not
  const tvReady = room.view({ role: 'tv' }, 100)
  assert.equal(tvReady.stage, 'get-ready')
  assert.equal(tvReady.timeLeftMs, MATCH_GET_READY_MS)
  assert.ok(tvReady.preloadKey)
  const phoneReady = room.view({ role: 'player', tokenHash: 'tok-a' }, 100)
  assertViewSafe(phoneReady, { role: 'player', stage: 'get-ready', packKind: 'kids' })

  const seenPrompts = new Set()
  let now = 100
  const expectedA = [10, 6, 3, 1, 10, 6, 3, 1]
  let cumulativeA = 0

  for (let q = 0; q < 8; q++) {
    // Advance through get-ready (3 s) -> question
    now += MATCH_GET_READY_MS
    room.tick(now)
    const state = room.getState()
    assert.equal(state.game.stage, 'question')
    assert.equal(state.game.questionIndex, q)
    const { answerIndex, promptKey } = state.game.question
    assert.ok(!seenPrompts.has(promptKey), `Question ${q + 1} repeated prompt ${promptKey}`)
    seenPrompts.add(promptKey)

    // Verify phone views show 4 picture keys and zero answer leaks
    const tvQ = room.view({ role: 'tv' }, now)
    assert.equal(tvQ.timeLeftMs, MATCH_QUESTION_KIDS_MS)
    assert.equal(tvQ.promptKey, promptKey)
    const phoneA = room.view({ role: 'player', tokenHash: 'tok-a' }, now)
    assert.equal(phoneA.choices.length, 4)
    assertViewSafe(phoneA, { role: 'player', stage: 'question', packKind: 'kids', secretAnswerIndex: answerIndex })

    const wrongIndices = [0, 1, 2, 3].filter(i => i !== answerIndex)
    const wrongNeeded = q % 4

    // Player A makes `wrongNeeded` distinct wrong taps, plus repeats a faded tap (costs nothing!)
    for (let w = 0; w < wrongNeeded; w++) {
      const r1 = room.dispatch({
        type: 'answer',
        tokenHash: 'tok-a',
        stage: state.stageNumber,
        choice: wrongIndices[w],
      }, now + 500 + w * 100)
      assert.equal(r1.ok, true)
      assert.equal(r1.reply.faded, true)
      assert.equal(r1.reply.finished, false)
      assertEventsSafe(r1.events)

      // Repeat tap on the SAME faded choice costs nothing!
      const rDup = room.dispatch({
        type: 'answer',
        tokenHash: 'tok-a',
        stage: state.stageNumber,
        choice: wrongIndices[w],
      }, now + 550 + w * 100)
      assert.equal(rDup.ok, true)
      assert.equal(rDup.reply.duplicate, true)
      assert.equal(rDup.reply.faded, true)
      assert.equal(rDup.reply.finished, false)
    }

    // Player A answers right near the end of 30 s — kids pack gives NO speed bonus
    const answerTime = now + MATCH_QUESTION_KIDS_MS - 100
    const rRight = room.dispatch({
      type: 'answer',
      tokenHash: 'tok-a',
      stage: state.stageNumber,
      choice: answerIndex,
    }, answerTime)
    assert.equal(rRight.ok, true)
    assert.equal(rRight.reply.finished, true)
    assertEventsSafe(rRight.events)

    // Repeated tap after finishing returns first result and doesn't change score
    const rRepeat = room.dispatch({
      type: 'answer',
      tokenHash: 'tok-a',
      stage: state.stageNumber,
      choice: wrongIndices[0],
    }, answerTime + 10)
    assert.equal(rRepeat.ok, true)
    assert.equal(rRepeat.reply.duplicate, true)
    assert.equal(rRepeat.reply.choice, answerIndex)

    // Player B answers right -> all connected eligible finished -> ends early to reveal!
    now = answerTime + 20
    const rB = room.dispatch({
      type: 'answer',
      tokenHash: 'tok-b',
      stage: state.stageNumber,
      choice: answerIndex,
    }, now)
    assert.equal(rB.ok, true)
    assert.equal(room.getState().game.stage, 'reveal')

    cumulativeA += expectedA[q]
    const revealPhoneA = room.view({ role: 'player', tokenHash: 'tok-a' }, now)
    assert.equal(revealPhoneA.stage, 'reveal')
    assert.equal(revealPhoneA.answerIndex, answerIndex)
    assert.equal(revealPhoneA.ownPoints, expectedA[q])
    assert.equal(revealPhoneA.score, cumulativeA)

    // Advance past reveal (4 s)
    now += MATCH_REVEAL_MS
    room.tick(now)
  }

  assert.equal(room.getState().status, 'results')
  assert.equal(room.getState().lastResult.endReason, 'completed')
  const tvResults = room.view({ role: 'tv' }, now)
  assert.equal(tvResults.standings[0].score, 80) // Player B got 10 * 8
  assert.equal(tvResults.standings[1].score, cumulativeA) // 40
  assert.equal(tvResults.standings[0].place, 1)
  assert.equal(tvResults.standings[1].place, 2)
})

test('Picture Match-Up word pack: speed scoring, 1 ms before/after 750 ms grace deadline, wrong answer ends tries, no leaks', () => {
  const { room } = setupMatchRoom(22)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 'tok-3', avatar: 'avatar-03' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 'tok-4', avatar: 'avatar-04' }, 0)

  room.dispatch({
    type: 'start-game',
    tokenHash: 'tok-1',
    game: 'match',
    packId: 'test-words',
    stage: room.getState().stageNumber,
  }, 0)

  // Q1 starts at t = 3000; displayEndsAt = 23000; deadlineAt = 23750
  room.tick(MATCH_GET_READY_MS)
  const q1Stage = room.getState().stageNumber
  const q1 = room.getState().game.question
  const right = q1.answerIndex
  const wrong = (right + 1) % 4

  // Verify word-pack phone view never contains picture key or answerIndex
  const phone1 = room.view({ role: 'player', tokenHash: 'tok-1' }, MATCH_GET_READY_MS)
  assertViewSafe(phone1, {
    role: 'player',
    stage: 'question',
    packKind: 'words',
    secretPromptKey: q1.promptKey,
    secretAnswerIndex: right,
  })
  assert.equal(phone1.choices.length, 4)
  assert.equal(typeof phone1.choices[0].word, 'string')

  // Player 1 answers immediately at t=3000 -> 10 + ceil(5 * 20000 / 20000) = 15
  const r1 = room.dispatch({ type: 'answer', tokenHash: 'tok-1', stage: q1Stage, choice: right }, 3000)
  assert.equal(r1.ok, true)
  assert.equal(Object.hasOwn(r1.reply, 'correct'), false)
  assert.equal(Object.hasOwn(r1.reply, 'points'), false)

  // Player 2 answers wrong at t=4000 -> 0 points, no more tries; second tap returns first choice
  const r2a = room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: q1Stage, choice: wrong }, 4000)
  assert.equal(r2a.ok, true)
  assert.equal(r2a.reply.finished, true)
  const r2b = room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: q1Stage, choice: right }, 4100)
  assert.equal(r2b.ok, true)
  assert.equal(r2b.reply.duplicate, true)
  assert.equal(r2b.reply.choice, wrong)

  // Player 3 answers right at 1 ms before deadline (23749, inside 750 ms grace) -> clamped bonus = 0 -> 10 pts!
  const deadline = MATCH_GET_READY_MS + MATCH_QUESTION_WORDS_MS + ANSWER_GRACE_MS // 23750
  const r3 = room.dispatch({ type: 'answer', tokenHash: 'tok-3', stage: q1Stage, choice: right }, deadline - 1)
  assert.equal(r3.ok, true)
  assert.equal(room.getState().game.stage, 'question') // player 4 hasn't answered yet

  // Player 4 answers 1 ms AFTER deadline (23751) -> auto-advances to reveal first, answer refused with 409!
  const r4 = room.dispatch({ type: 'answer', tokenHash: 'tok-4', stage: q1Stage, choice: right }, deadline + 1)
  assert.equal(r4.ok, false)
  assert.equal(r4.status, 409)
  assert.equal(r4.code, 'stale-stage')
  assert.equal(room.getState().game.stage, 'reveal')

  // Check exact scores committed at reveal
  assert.equal(room.view({ role: 'player', tokenHash: 'tok-1' }, deadline + 1).ownPoints, 15)
  assert.equal(room.view({ role: 'player', tokenHash: 'tok-2' }, deadline + 1).ownPoints, 0)
  assert.equal(room.view({ role: 'player', tokenHash: 'tok-3' }, deadline + 1).ownPoints, 10)
  assert.equal(room.view({ role: 'player', tokenHash: 'tok-4' }, deadline + 1).ownPoints, 0)

  // Direct clamp verification: time left clamped strictly to 0..full
  assert.equal(scoreWordAnswer(30_000, 20_000, 20_000), 10) // negative rawLeft clamped to 0
  assert.equal(scoreWordAnswer(-10_000, 20_000, 20_000), 15) // > fullDurationMs clamped to full
})

test('Picture Match-Up: 3 idle questions in a row go to results; nobody connected lets clock run out; ties share place', () => {
  const { room } = setupMatchRoom(33)
  const code = room.getState().code
  room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 'tok-2', avatar: 'avatar-02' }, 0)
  room.dispatch({ type: 'join', code, tokenHash: 'tok-3', avatar: 'avatar-03' }, 0)

  room.dispatch({
    type: 'start-game',
    tokenHash: 'tok-1',
    game: 'match',
    packId: 'test-kids',
    stage: room.getState().stageNumber,
  }, 0)

  // Q1: players 1 and 2 both get 10 pts (tie!), player 3 gets 6 pts -> places 1, 1, 3
  let now = MATCH_GET_READY_MS
  room.tick(now)
  const st1 = room.getState().stageNumber
  const ans1 = room.getState().game.question.answerIndex
  const wr1 = (ans1 + 1) % 4
  room.dispatch({ type: 'answer', tokenHash: 'tok-1', stage: st1, choice: ans1 }, now + 100)
  room.dispatch({ type: 'answer', tokenHash: 'tok-2', stage: st1, choice: ans1 }, now + 200)
  room.dispatch({ type: 'answer', tokenHash: 'tok-3', stage: st1, choice: wr1 }, now + 300)
  room.dispatch({ type: 'answer', tokenHash: 'tok-3', stage: st1, choice: ans1 }, now + 400)
  now += 400
  assert.equal(room.getState().game.stage, 'reveal')

  // Disconnect everyone before Q2 -> nobody connected, so clock runs out (not early end)
  room.dispatch({ type: 'disconnect', tokenHash: 'tok-1' }, now + 10)
  room.dispatch({ type: 'disconnect', tokenHash: 'tok-2' }, now + 10)
  room.dispatch({ type: 'disconnect', tokenHash: 'tok-3' }, now + 10)

  // Q2, Q3, Q4 all expire with zero taps -> 3 consecutive idle questions -> results!
  now += MATCH_REVEAL_MS
  room.tick(now)
  assert.equal(room.getState().game.stage, 'get-ready')
  // Wait through Q2 (get-ready + 30.75s question + 4s reveal)
  now += MATCH_GET_READY_MS + MATCH_QUESTION_KIDS_MS + ANSWER_GRACE_MS - 1
  room.tick(now)
  // Still in question right before deadline even though everyone is away!
  assert.equal(room.getState().game.stage, 'question')

  // Jump past Q2, Q3, Q4 (each full cycle ~37.75s; 3 cycles = ~114s)
  now += 120_000
  room.tick(now)
  assert.equal(room.getState().status, 'results')
  assert.equal(room.getState().lastResult.endReason, 'idle-rounds')

  const standings = room.view({ role: 'tv' }, now).standings
  assert.deepEqual(
    standings.map(s => ({ id: s.id, score: s.score, place: s.place })),
    [
      { id: 'p1', score: 10, place: 1 },
      { id: 'p2', score: 10, place: 1 },
      { id: 'p3', score: 6, place: 3 },
    ],
  )
})

test('Picture Match-Up settings: short (5), normal (8), long (12) never repeat on 24-picture pack; relaxed time 45 s kids / 30 s words', () => {
  const realContent = loadContent()
  assert.equal(realContent.kidsPack.entries.length, 24)

  // 1. Long (12 pictures) with real 24-picture pack across multiple seeds: never repeats.
  for (const [matchLength, expectedCount] of [['short', 5], ['normal', 8], ['long', 12]]) {
    const room = createRoom({
      now: 0,
      random: mulberry32(expectedCount * 37),
      packs: realContent.packs,
      settings: { game: 'match', pack: 'kids', matchLength, drawLength: 'once', time: 'relaxed' },
    })
    const code = room.getState().code
    room.dispatch({ type: 'join', code, tokenHash: 'tok-1', avatar: 'avatar-01' }, 0)
    const started = room.dispatch({ type: 'operator-start', stage: room.getState().stageNumber }, 10)
    assert.equal(started.ok, true)

    let now = 10
    const seen = new Set()
    for (let q = 0; q < expectedCount; q++) {
      now += MATCH_GET_READY_MS
      room.tick(now)
      const st = room.getState()
      assert.equal(st.status, 'playing')
      assert.equal(st.game.stage, 'question')
      assert.equal(st.game.totalQuestions, expectedCount)
      const tvQ = room.view({ role: 'tv' }, now)
      assert.equal(tvQ.durationMs, MATCH_QUESTION_KIDS_RELAXED_MS)
      assert.equal(tvQ.timeLeftMs, 45_000)
      assert.equal(seen.has(st.game.question.promptKey), false, `Repeated prompt ${st.game.question.promptKey}`)
      seen.add(st.game.question.promptKey)

      // Check relaxed deadline (still open at 45 s + grace - 1, closes at 45 s + grace) on Q1.
      if (q === 0) {
        room.tick(now + MATCH_QUESTION_KIDS_RELAXED_MS + ANSWER_GRACE_MS - 1)
        assert.equal(room.getState().game.stage, 'question')
        room.dispatch({
          type: 'answer',
          tokenHash: 'tok-1',
          stage: st.stageNumber,
          choice: st.game.question.answerIndex,
        }, now + MATCH_QUESTION_KIDS_RELAXED_MS + ANSWER_GRACE_MS - 1)
        now += MATCH_QUESTION_KIDS_RELAXED_MS + ANSWER_GRACE_MS - 1
      } else {
        now += 100
        room.dispatch({
          type: 'answer',
          tokenHash: 'tok-1',
          stage: st.stageNumber,
          choice: st.game.question.answerIndex,
        }, now)
      }
      assert.equal(room.getState().game.stage, 'reveal')
      now += MATCH_REVEAL_MS
      room.tick(now)
    }
    assert.equal(seen.size, expectedCount)
    assert.equal(room.getState().status, 'results')
    assert.equal(room.getState().lastResult.endReason, 'completed')
  }

  // 2. Word pack with relaxed time: 30 s per question (and speed bonus scales to 30 s).
  const wordRoom = createRoom({
    now: 0,
    random: mulberry32(99),
    packs: [makeKidsPack(), makeWordsPack()],
    settings: { game: 'match', pack: 'test-words', matchLength: 'short', drawLength: 'once', time: 'relaxed' },
  })
  const wCode = wordRoom.getState().code
  wordRoom.dispatch({ type: 'join', code: wCode, tokenHash: 'tok-w', avatar: 'avatar-01' }, 0)
  assert.equal(wordRoom.dispatch({ type: 'operator-start', stage: wordRoom.getState().stageNumber }, 0).ok, true)

  let t = MATCH_GET_READY_MS
  wordRoom.tick(t)
  const wView = wordRoom.view({ role: 'player', tokenHash: 'tok-w' }, t)
  assert.equal(wView.durationMs, MATCH_QUESTION_WORDS_RELAXED_MS)
  assert.equal(wView.timeLeftMs, 30_000)

  // Answer at 25 s elapsed (5 s left out of 30 s -> still well within relaxed 30 s, unlike normal 20 s!)
  const wState = wordRoom.getState()
  const ansAt = t + 25_000
  const wAns = wordRoom.dispatch({
    type: 'answer',
    tokenHash: 'tok-w',
    stage: wState.stageNumber,
    choice: wState.game.question.answerIndex,
  }, ansAt)
  assert.equal(wAns.ok, true)
  assert.equal(wordRoom.getState().game.stage, 'reveal')
  assert.equal(
    wordRoom.view({ role: 'player', tokenHash: 'tok-w' }, ansAt).ownPoints,
    scoreWordAnswer(ansAt, t + MATCH_QUESTION_WORDS_RELAXED_MS, MATCH_QUESTION_WORDS_RELAXED_MS),
  )

  // Q2 also inherits relaxed 30 s duration.
  t = ansAt + MATCH_REVEAL_MS + MATCH_GET_READY_MS
  wordRoom.tick(t)
  assert.equal(wordRoom.view({ role: 'tv' }, t).durationMs, MATCH_QUESTION_WORDS_RELAXED_MS)
})
