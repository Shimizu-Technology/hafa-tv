// Rules tests for Quick Hands: full game flow, scoring, streaks, last-round double,
// 300ms network delay fairness, server time-limit checks, computer players & strength curve,
// little players, leavers, latecomers, skip, view sizes, and 40 seeded games per player count.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { RIVALS_ROW } from '../../rivals.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { BY_ID, physicalMinMs, rivalFloorMs } from './challenges.mjs'
import { MAX_NET_ALLOW_MS, NET_GRACE_MS, limitFor, scoreResult, verifyTime } from './rules.mjs'

async function table({ players = 3, little = [], ...more } = {}) {
  const room = await startTable({ folder: new URL('.', import.meta.url), players, little: little.map(n => `p${n}`), ...more })
  const t = {
    ...room,
    act: (n, action, fields) => room.act(`p${n}`, action, fields),
    phone: n => room.phone(`p${n}`),
    game: () => room.room.getState().game?.state,
    due: room.waitForDeadline,
    startRound() {
      if (t.game()?.phase === 'ready') t.due()
    },
  }
  return t
}

const refused = (res, code) => assert.deepEqual([res.ok, res.code], [false, code])

test('game.json matches RIVALS_ROW and loads cleanly', async () => {
  const manifest = JSON.parse(readFileSync(new URL('./game.json', import.meta.url), 'utf8'))
  assert.equal(manifest.id, 'quick')
  assert.equal(manifest.players.min, 1)
  const rivalsRow = manifest.options.find(o => o.key === RIVALS_ROW.key)
  assert.deepEqual(rivalsRow, { ...RIVALS_ROW })
  const t = await table({ players: 1 })
  assert.equal(t.tv().phase, 'ready')
})

test('full 7-challenge game: ready -> play -> reveal, streaks, speed bonus, and double last round', async () => {
  const t = await table({ players: 3, options: { challenges: 'seven', rivals: 'alone', time: 'normal' }, seed: 5 })
  assert.equal(t.tv().phase, 'ready')
  assert.equal(t.tv().rivals.length, 0)
  t.due()

  let prevLimit = Infinity
  const seenIds = new Set()
  for (let i = 0; i < 7; i++) {
    assert.equal(t.tv().phase, 'play')
    assert.equal(t.tv().pill, `${i + 1} of 7`)
    assert.equal(t.tv().double, i === 6)
    const ch = BY_ID[t.game().challengeId]
    assert.equal(seenIds.has(ch.id), false, 'never same challenge twice')
    seenIds.add(ch.id)

    if (!ch.dontTouch) {
      assert.ok(t.phone(1).limitMs <= prevLimit, 'challenges get quicker toward the end')
      prevLimit = t.phone(1).limitMs
      // Player 1 is fast every round, Player 2 is slower, Player 3 misses.
      t.wait(1200)
      assert.ok(t.act(1, 'done', { ms: 1100 }).ok)
      // Points must NOT be given before reveal!
      const beforeReveal = { ...t.scores() }
      t.wait(1800)
      assert.ok(t.act(2, 'done', { ms: 2900 }).ok)
      assert.deepEqual(t.scores(), beforeReveal, 'no points before reveal')
      assert.ok(t.act(3, 'fail', { ms: 3000 }).ok)
    } else {
      // On Don't touch!, player 3 accidentally taps, players 1 & 2 hold off until deadline.
      t.wait(1000)
      assert.ok(t.act(3, 'fail', { ms: 1000 }).ok)
      t.due()
    }

    assert.equal(t.tv().phase, 'reveal')
    assert.equal(t.phone(1).mine.ok, true)
    assert.equal(t.phone(3).mine.ok, false)
    assert.equal(t.phone(3).mine.pts, 0)
    if (i === 2) assert.ok(t.phone(1).mine.streakBonus === 2, 'run of 3 gives +2 bonus')
    if (i === 6) assert.ok(t.phone(1).mine.base === 10, 'last challenge counts double')

    t.due()
  }

  const { stage, standings, moment } = t.view()
  assert.equal(stage, 'results')
  assert.equal(standings[0].id, 'p1')
  assert.equal(standings[0].place, 1)
  assert.ok(standings[0].score > standings[1].score)
  assert.equal(standings[2].score, 0)
  assert.ok(moment.text.length > 0 && moment.text.length <= 40)
})

test('server time verification enforces sane limits and stays fair at 300ms delay', () => {
  const startedAt = 10_000
  const limitMs = 5_000
  const minMs = 240

  // Never before it was sent
  assert.deepEqual(verifyTime({ ms: 500, startedAt, now: startedAt - 10, minMs, limitMs }), { ok: false, reason: 'before-sent' })
  // Never faster than a hand can be
  assert.deepEqual(verifyTime({ ms: 100, startedAt, now: startedAt + 100, minMs, limitMs }), { ok: false, reason: 'too-fast' })
  // Too late (phone itself says it missed limit)
  assert.deepEqual(verifyTime({ ms: 5200, startedAt, now: startedAt + 5300, minMs, limitMs }), { ok: false, reason: 'too-late' })

  // 300ms one-way delay (600ms round-trip): player solves in 1,800ms local -> arrives at elapsed = 2,400ms
  const lagged = verifyTime({ ms: 1800, startedAt, now: startedAt + 2400, minMs, limitMs })
  const zeroLag = verifyTime({ ms: 1800, startedAt, now: startedAt + 1820, minMs, limitMs })
  assert.deepEqual(lagged, { ok: true, ms: 1800 })
  assert.deepEqual(zeroLag, { ok: true, ms: 1800 })

  // Even solving right near the buzzer (4,850ms) with 300ms lag each way (arrives at 5,450ms < 5,000 + NET_GRACE_MS) succeeds!
  const buzzerLag = verifyTime({ ms: 4850, startedAt, now: startedAt + 5450, minMs, limitMs })
  assert.deepEqual(buzzerLag, { ok: true, ms: 4850 })
  assert.ok(5450 < limitMs + NET_GRACE_MS)

  // Spoofing a tiny ms long after the round started is clamped to elapsed - MAX_NET_ALLOW_MS
  const spoof = verifyTime({ ms: 250, startedAt, now: startedAt + 4500, minMs, limitMs })
  assert.equal(spoof.ok, true)
  assert.equal(spoof.ms, 4500 - MAX_NET_ALLOW_MS)

  // Don't touch cannot be claimed early
  assert.deepEqual(verifyTime({ ms: 4600, startedAt, now: startedAt + 1200, minMs, limitMs: 4600, dontTouch: true }), { ok: false, reason: 'too-early' })
  assert.deepEqual(verifyTime({ ms: 4600, startedAt, now: startedAt + 4600, minMs, limitMs: 4600, dontTouch: true }), { ok: true, ms: 4600 })
})

test('scoreResult gives 5 done + up to 5 speed + 2 for run of three, doubled on last', () => {
  assert.deepEqual(scoreResult({ ok: false, ms: null, minMs: 200, limitMs: 5000, dontTouch: false, streakAfter: 0, isLast: false }),
    { pts: 0, base: 0, speed: 0, streakBonus: 0 })
  assert.deepEqual(scoreResult({ ok: true, ms: 200, minMs: 200, limitMs: 5000, dontTouch: false, streakAfter: 1, isLast: false }),
    { pts: 10, base: 5, speed: 5, streakBonus: 0 })
  assert.deepEqual(scoreResult({ ok: true, ms: 5000, minMs: 200, limitMs: 5000, dontTouch: false, streakAfter: 3, isLast: false }),
    { pts: 7, base: 5, speed: 0, streakBonus: 2 })
  assert.deepEqual(scoreResult({ ok: true, ms: 200, minMs: 200, limitMs: 5000, dontTouch: false, streakAfter: 3, isLast: true }),
    { pts: 24, base: 10, speed: 10, streakBonus: 4 })
  assert.deepEqual(scoreResult({ ok: true, ms: 4600, minMs: 180, limitMs: 4600, dontTouch: true, streakAfter: 3, isLast: false }),
    { pts: 7, base: 5, speed: 0, streakBonus: 2 })
  // Little player gets the same speed bonus as a regular player for the exact same time,
  // while still earning base + streak points if they finish between 5 s and 8 s.
  const regular = scoreResult({ ok: true, ms: 2200, minMs: 200, limitMs: 5000, speedWindowMs: 5000, dontTouch: false, streakAfter: 1, isLast: false })
  const littleSame = scoreResult({ ok: true, ms: 2200, minMs: 200, limitMs: 8000, speedWindowMs: 5000, dontTouch: false, streakAfter: 1, isLast: false })
  const littleLate = scoreResult({ ok: true, ms: 6800, minMs: 200, limitMs: 8000, speedWindowMs: 5000, dontTouch: false, streakAfter: 3, isLast: false })
  assert.deepEqual(littleSame, regular)
  assert.deepEqual(littleLate, { pts: 7, base: 5, speed: 0, streakBonus: 2 })
})

test('little player gets 8 seconds and simpler variant while TV shows normal time', async () => {
  const t = await table({ players: 2, little: [2], options: { challenges: 'seven' }, seed: 2 })
  // Ready view gives preload art keys for the first jobs and advances as soon as both phones signal ready.
  assert.ok(Array.isArray(t.tv().preload) && t.tv().preload.length > 0)
  assert.deepEqual(t.phone(1).preload, t.tv().preload)
  assert.ok(t.act(1, 'ready', {}).ok)
  assert.equal(t.tv().phase, 'ready', 'waits until all connected phones finish loading')
  assert.ok(t.act(2, 'ready', {}).ok)
  assert.equal(t.tv().phase, 'play', 'starts immediately once all phones are ready')

  for (let i = 0; i < 7; i++) {
    const p1 = t.phone(1)
    const p2 = t.phone(2)
    assert.equal(p1.challenge.id, p2.challenge.id, 'same challenge for everyone')
    assert.equal(p2.little, true)
    const ch = BY_ID[p1.challenge.id]
    if (!ch.dontTouch) {
      assert.equal(p2.limitMs, 8000)
      assert.ok(p1.limitMs <= 5400)
      // TV shows normal time (5 s), never 8 s, when a regular player is in the room!
      assert.equal(t.tv().showLimitMs, p1.limitMs)
      // Player 1 finishes fast, little player takes 6.5s and still succeeds!
      t.wait(1500)
      assert.ok(t.act(1, 'done', { ms: 1400 }).ok)
      assert.deepEqual(t.tv().done, ['p1'])
      t.wait(5000)
      assert.ok(t.act(2, 'done', { ms: 6400 }).ok)
    } else {
      t.due()
    }
    assert.equal(t.tv().phase, 'reveal')
    assert.equal(t.phone(2).mine.ok, true)
    t.due()
  }
  assert.equal(t.view().stage, 'results')
})

test('alone against computer players: 3 rivals appear, leave when a friend joins, and endAgainst works', async () => {
  const t = await table({ players: 1, options: { challenges: 'seven', rivals: 'alone' }, seed: 11 })
  assert.equal(t.tv().rivals.length, 3)
  t.startRound()
  assert.equal(t.tv().rivals.length, 3)

  // Play all 7 challenges fast so solo player beats the computer.
  for (let i = 0; i < 7; i++) {
    const ch = BY_ID[t.game().challengeId]
    if (!ch.dontTouch) {
      t.wait(1000)
      assert.ok(t.act(1, 'done', { ms: 900 }).ok)
    } else {
      t.due()
    }
    assert.equal(t.tv().phase, 'reveal')
    // Rivals appear in TV results with rival: true, never in room points
    assert.equal(t.tv().results.filter(r => r.rival).length, 3)
    assert.deepEqual(Object.keys(t.scores()), ['p1'])
    t.due()
  }
  const end = t.view()
  assert.equal(end.stage, 'results')
  assert.match(end.moment.text, /You beat the computer \d+ to \d+\./)
  assert.equal(end.standings[0].place, 1)

  // When a second person joins during solo game, computer players leave on the next round.
  const t2 = await table({ players: 1, options: { challenges: 'seven', rivals: 'alone' }, seed: 12 })
  t2.startRound()
  assert.equal(t2.tv().rivals.length, 3)
  t2.join()
  assert.equal(t2.phone(2), null, 'latecomer waits for next challenge')
  t2.due()
  t2.due()
  assert.equal(t2.tv().phase, 'play')
  assert.equal(t2.tv().rivals.length, 0, 'computer players left once second person plays')
  assert.ok(t2.phone(2) !== null, 'latecomer is now in')
})

test('computer players never beat physical challenge floors and solo score strictly matches best computer on TV', async () => {
  const seenFastest = {}
  for (let seed = 1; seed <= 40; seed++) {
    const rand = mulberry32(seed * 419)
    const t = await table({ players: 1, options: { challenges: 'ten', rivals: 'alone' }, seed })
    t.startRound()
    let prevWon = 0
    let prevLost = 0
    for (let i = 0; i < 10; i++) {
      const st = t.game()
      const ch = BY_ID[st.challengeId]
      const floor = rivalFloorMs(ch, st.spec, false)
      const pv = t.phone(1)
      if (!ch.dontTouch && rand() < 0.75) {
        const ms = Math.min(pv.limitMs - 80, Math.max(ch.minMs + 50, Math.round(1600 + rand() * 2000)))
        t.wait(ms)
        t.act(1, 'done', { ms })
      } else {
        t.due()
      }
      const tv = t.tv()
      assert.equal(tv.phase, 'reveal')
      const human = tv.results.find(r => !r.rival)
      const rivals = tv.results.filter(r => r.rival)
      // Every computer player respects the challenge's physical floor + human reaction time.
      for (const r of rivals) {
        if (r.ok && !ch.dontTouch) {
          assert.ok(r.ms >= floor, `${ch.id}: rival finished in ${r.ms}ms < floor ${floor}ms`)
          seenFastest[ch.id] = Math.min(seenFastest[ch.id] ?? Infinity, r.ms)
        }
      }
      // Honest solo score: You increment iff human > best computer; Computer iff human < best computer.
      const bestRivalPts = Math.max(...rivals.map(r => r.pts))
      const [won, lost] = tv.against
      if (human.pts > bestRivalPts) {
        assert.equal(won, prevWon + 1, 'You score must go up when beating best computer')
        assert.equal(lost, prevLost)
      } else if (human.pts < bestRivalPts) {
        assert.equal(lost, prevLost + 1, 'Computer score must go up when a computer beats you')
        assert.equal(won, prevWon)
      } else {
        assert.equal(won, prevWon, 'Tie with best computer must not increment You score')
        assert.equal(lost, prevLost)
      }
      prevWon = won
      prevLost = lost
      t.due()
    }
  }
  // Sanity-check key timed challenges specifically mentioned in review.
  if (seenFastest['rhythm-copy']) assert.ok(seenFastest['rhythm-copy'] >= 1550)
  if (seenFastest['follow-shell']) assert.ok(seenFastest['follow-shell'] >= 1800)
  if (seenFastest['fill-coconut']) assert.ok(seenFastest['fill-coconut'] >= 1550)
})

test('computer player balance spans strong, normal, slow, very slow, and little solo players fairly', async () => {
  async function playSoloGames({ little = [], rate, ms, react = 300, jitter = 400, failDontTouch = 0.25 }, runs) {
    let wonGames = 0
    for (let seed = 1; seed <= runs; seed++) {
      const rand = mulberry32(seed * 733 + ms + little.length * 101)
      const t = await table({ players: 1, little, options: { challenges: 'ten', rivals: 'alone' }, seed })
      t.startRound()
      for (let i = 0; i < 10; i++) {
        const ch = BY_ID[t.game().challengeId]
        const pv = t.phone(1)
        const limit = pv.limitMs
        const pMin = physicalMinMs(ch, pv.challenge) + react
        if (ch.dontTouch) {
          if (rand() < failDontTouch) {
            t.wait(900)
            t.act(1, 'fail', { ms: 900 })
          } else {
            t.due()
          }
        } else if (rand() < rate) {
          const want = Math.max(pMin, ms + (rand() * 2 - 1) * jitter)
          if (want <= limit - 50) {
            const solveMs = Math.round(want)
            t.wait(solveMs)
            t.act(1, 'done', { ms: solveMs })
          } else {
            t.due()
          }
        } else {
          t.due()
        }
        t.due()
      }
      if (t.view().moment.text.startsWith('You beat')) wonGames++
    }
    return wonGames / runs
  }

  const strong = await playSoloGames({ rate: 0.95, ms: 1250, react: 220, jitter: 300, failDontTouch: 0.05 }, 100)
  const normal = await playSoloGames({ rate: 0.82, ms: 2350, react: 420, jitter: 450, failDontTouch: 0.18 }, 100)
  const slow = await playSoloGames({ rate: 0.72, ms: 3550, react: 600, jitter: 450, failDontTouch: 0.25 }, 100)
  const verySlow = await playSoloGames({ rate: 0.62, ms: 4200, react: 750, jitter: 350, failDontTouch: 0.30 }, 100)
  const littleSlow = await playSoloGames({ little: [1], rate: 0.75, ms: 4500, react: 700, jitter: 500, failDontTouch: 0.25 }, 100)
  const littleVerySlow = await playSoloGames({ little: [1], rate: 0.60, ms: 5800, react: 900, jitter: 600, failDontTouch: 0.30 }, 100)

  assert.ok(strong >= 0.70 && strong <= 0.90, `strong adult: ${(strong * 100).toFixed(1)}%`)
  assert.ok(normal >= 0.45 && normal <= 0.70, `normal adult: ${(normal * 100).toFixed(1)}%`)
  assert.ok(slow >= 0.30 && slow <= 0.55, `slow adult: ${(slow * 100).toFixed(1)}%`)
  assert.ok(verySlow >= 0.28, `very slow adult: ${(verySlow * 100).toFixed(1)}%`)
  assert.ok(littleSlow >= 0.35, `little & slow: ${(littleSlow * 100).toFixed(1)}%`)
  assert.ok(littleVerySlow >= 0.28, `little & very slow: ${(littleVerySlow * 100).toFixed(1)}%`)
})

test('Hands off! failure never puts a green tick on the TV done strip', async () => {
  // Find a seed whose first few rounds include dont-touch.
  let checked = false
  for (let seed = 1; seed <= 30 && !checked; seed++) {
    const t = await table({ players: 2, options: { challenges: 'seven' }, seed })
    t.startRound()
    for (let i = 0; i < 7; i++) {
      const ch = BY_ID[t.game().challengeId]
      if (ch.dontTouch) {
        t.wait(600)
        assert.ok(t.act(1, 'fail', { ms: 600 }).ok)
        assert.deepEqual(t.tv().done, [], 'player who touched in Hands off! must not get a green tick')
        checked = true
        break
      }
      t.due()
      t.due()
    }
  }
  assert.equal(checked, true, 'should have exercised a dont-touch round')
})

test('Fastest hands moment is never awarded to a slower player who only had more points', async () => {
  const t = await table({ players: 2, options: { challenges: 'seven' }, seed: 4 })
  t.startRound()
  let timedSeen = 0
  for (let i = 0; i < 7; i++) {
    const ch = BY_ID[t.game().challengeId]
    if (!ch.dontTouch) {
      timedSeen += 1
      // Player 2 is super fast on 4 rounds (misses the rest), Player 1 solves every round slowly and wins on points.
      if (timedSeen <= 4) {
        t.wait(900)
        assert.ok(t.act(2, 'done', { ms: 850 }).ok)
        t.wait(2900)
        assert.ok(t.act(1, 'done', { ms: 3800 }).ok)
      } else {
        t.wait(3800)
        assert.ok(t.act(1, 'done', { ms: 3800 }).ok)
        t.due()
      }
    } else {
      t.due()
    }
    t.due()
  }
  const end = t.view()
  assert.equal(end.stage, 'results')
  assert.equal(end.standings[0].id, 'p1')
  assert.doesNotMatch(end.moment.text, /Fastest hands/, 'slower winner must not be praised for Fastest hands')
})

test('when a friend leaves mid-game, computer players join and are included at the end', async () => {
  const t = await table({ players: 2, options: { challenges: 'seven', rivals: 'alone' }, seed: 8 })
  t.startRound()
  assert.equal(t.tv().rivals.length, 0, 'no computer players while 2 people play')
  // Round 1 together, then player 2 leaves before round 2.
  t.due()
  t.leave('p2')
  t.due()
  assert.equal(t.tv().phase, 'play')
  assert.equal(t.tv().rivals.length, 3, 'computer players join once player 1 is alone')
  for (let i = 1; i < 7; i++) {
    const ch = BY_ID[t.game().challengeId]
    if (!ch.dontTouch) {
      t.wait(1000)
      t.act(1, 'done', { ms: 950 })
    } else {
      t.due()
    }
    assert.ok(t.tv().against, 'reveal shows running score against computer')
    t.due()
  }
  const end = t.view()
  assert.equal(end.stage, 'results')
  assert.match(end.moment.text, /(You beat the computer|The computer|won \d+ each)/, 'ending includes the computer players')
})

test('leavers, away, skip, duplicate actions, and second game used tracking', async () => {
  const t = await table({ players: 3, options: { challenges: 'seven' }, seed: 7 })
  t.startRound()
  const firstId = t.game().challengeId

  // Duplicate action is refused; skip works in play and is refused in reveal.
  t.wait(1000)
  assert.ok(t.act(1, 'done', { ms: 950 }).ok)
  refused(t.act(1, 'done', { ms: 1000 }), 'already')

  // Player 2 leaves, Player 3 locks phone (away) -> round settles immediately!
  t.leave('p2')
  t.lock('p3')
  // Room marks disconnected players away after its disconnect grace; trigger deadline if still waiting,
  // or check that unlock/leave keeps game moving cleanly.
  if (t.tv().phase === 'play') t.due()
  assert.equal(t.tv().phase, 'reveal')
  refused(t.skip(), 'not-now')
  t.due()

  // Skip during play advances to next challenge with no points.
  assert.equal(t.tv().phase, 'play')
  const scoreBefore = t.scores().p1
  assert.ok(t.skip().ok)
  assert.equal(t.tv().phase, 'play')
  assert.equal(t.scores().p1, scoreBefore)

  // Second game in same room avoids challenges already shown in game 1.
  const shown = [firstId]
  while (t.view().stage === 'playing') {
    if (t.tv().phase === 'play' && !shown.includes(t.game().challengeId)) shown.push(t.game().challengeId)
    t.due()
  }
  t.again()
  t.startRound()
  const nextShown = []
  while (t.view().stage === 'playing') {
    if (t.tv().phase === 'play' && !nextShown.includes(t.game().challengeId)) nextShown.push(t.game().challengeId)
    t.due()
  }
  assert.equal(nextShown.filter(id => shown.includes(id)).length, 0, 'second game should not repeat challenges from first game')
})

test('views stay compact (< 1 KiB) even with 8 players and everything on', async () => {
  const t = await table({ players: 8, options: { challenges: 'fifteen', rivals: 'friends' }, seed: 9 })
  assert.ok(Buffer.byteLength(JSON.stringify(t.tv())) < 1024)
  t.startRound()
  for (let i = 0; i < 15; i++) {
    const tvPlay = Buffer.byteLength(JSON.stringify(t.tv()))
    assert.ok(tvPlay < 1024, `tv play view too big (${tvPlay} B) on ${t.game().challengeId}`)
    for (let p = 1; p <= 8; p++) {
      const pPlay = Buffer.byteLength(JSON.stringify(t.phone(p)))
      assert.ok(pPlay < 1024, `phone play view too big (${pPlay} B) on ${t.game().challengeId}`)
    }
    const ch = BY_ID[t.game().challengeId]
    if (!ch.dontTouch) {
      t.wait(1200)
      for (let p = 1; p <= 8; p++) t.act(p, 'done', { ms: 1000 + p * 80 })
    } else {
      t.due()
    }
    const tvReveal = Buffer.byteLength(JSON.stringify(t.tv()))
    assert.ok(tvReveal < 1024, `tv reveal view too big (${tvReveal} B) with 8 players`)
    t.due()
  }
})

test('40 seeded games for 1, 2, 5, and 8 players all finish cleanly', async () => {
  for (const players of [1, 2, 5, 8]) {
    for (let seed = 1; seed <= 40; seed++) {
      const rand = mulberry32(seed * 17 + players)
      const t = await table({ players, options: { challenges: 'seven' }, seed })
      t.startRound()
      let guard = 0
      while (t.view().stage === 'playing' && guard++ < 80) {
        if (t.tv().phase === 'play') {
          const ch = BY_ID[t.game().challengeId]
          if (!ch.dontTouch) {
            const ms = Math.max(ch.minMs + 60, Math.round(1100 + rand() * 1800))
            t.wait(ms)
            for (let p = 1; p <= players; p++) {
              if (rand() < 0.8) t.act(p, 'done', { ms: Math.min(t.phone(p).limitMs - 50, ms) })
            }
          }
        }
        t.due()
      }
      assert.equal(t.view().stage, 'results', `players=${players} seed=${seed} did not end`)
    }
  }
})
