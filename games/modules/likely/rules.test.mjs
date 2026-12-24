import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { MAX_NOTE_LETTERS, MAX_REPLY_BYTES, MAX_VIEW_BYTES, SHORT_OF_PLAYERS_MS } from '../../module-game.mjs'
import { loadModules } from '../../modules.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { AWAY_MS, createRoom } from '../../room.mjs'
import { startTable } from '../../table.mjs'
import { makeKidsPack, mulberry32 } from '../../test-helpers.mjs'
import { QUESTIONS } from './questions.mjs'
import * as rules from './rules.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const MANIFEST = JSON.parse(readFileSync(join(HERE, 'game.json'), 'utf8'))
const QUESTION_BY_TEXT = new Map(QUESTIONS.map(q => [q.text, q]))

function table({
  players = 4,
  seed = 7,
  questions = 'q8',
  data = {},
  littleIndices = [],
  names = [],
} = {}) {
  let now = 1_000
  const random = mulberry32(seed)
  const manifest = {
    ...MANIFEST,
    options: MANIFEST.options.map(row => (row.key === 'questions' ? { ...row, value: questions } : row)),
  }
  const room = createRoom({
    now,
    random,
    packs: [makeKidsPack()],
    modules: [{ manifest, rules, data }],
  })
  const { code } = room.getState()
  const run = command => room.dispatch(command, now)
  const stage = () => room.getState().stageNumber
  const join = (n, more = {}) => run({
    type: 'join',
    code,
    tokenHash: `t${n}`,
    avatar: DEFAULT_AVATARS[(n - 1) % DEFAULT_AVATARS.length],
    connectionId: `c${n}`,
    ...more,
  })

  for (let n = 1; n <= players; n++) {
    assert.ok(join(n, { little: littleIndices.includes(n) }).ok)
    if (names[n - 1]) assert.ok(run({ type: 'set-name', tokenHash: `t${n}`, name: names[n - 1] }).ok)
  }

  return {
    room,
    run,
    stage,
    join,
    now: () => now,
    start: () => run({ type: 'start-game', tokenHash: 't1', game: 'likely', stage: stage() }),
    vote: (n, pick, at = stage()) => run({ type: 'act', tokenHash: `t${n}`, stage: at, action: 'vote', fields: { pick } }),
    skip: (n = 1, at = stage()) => run({ type: 'skip', tokenHash: `t${n}`, stage: at }),
    wait: ms => { now += ms; return run({ type: 'tick' }) },
    tv: () => room.view({ role: 'tv' }, now),
    phone: n => room.view({ role: 'player', tokenHash: `t${n}` }, now),
    scores: () => Object.fromEntries(room.getState().players.map(p => [p.id, p.score])),
    advanceToVote() {
      if (this.tv().panel?.phase === 'intro') this.wait(rules.INTRO_MS)
      if (this.tv().panel?.phase === 'prompt') this.wait(rules.PROMPT_MS)
    },
    finishReveal() {
      if (this.tv().panel?.phase === 'tally') this.wait(rules.TALLY_MS)
      if (this.tv().panel?.phase === 'show') this.wait(this.tv().panel.durationMs)
    },
  }
}

function playing(opts) {
  const t = table(opts)
  const started = t.start()
  assert.ok(started.ok, started.code)
  return t
}

function assertPrivacyOfViews(t, playerCount, expectedTitle = null) {
  const forbiddenKeys = new Set(['votes', 'pick', 'choice', 'target', 'votedIds', 'matched', 'crowdPoints', 'little', 'kids'])
  const scan = (obj, path) => {
    if (!obj || typeof obj !== 'object') return
    for (const [key, value] of Object.entries(obj)) {
      if (forbiddenKeys.has(key) && path !== 'root.setup') {
        assert.fail(`Forbidden key "${key}" leaked at ${path}`)
      }
      scan(value, `${path}.${key}`)
    }
  }
  const tv = t.tv()
  scan(tv.panel, 'tv.panel')
  assert.ok(Buffer.byteLength(JSON.stringify(tv.panel ?? {}), 'utf8') <= MAX_VIEW_BYTES)
  // No points are ever awarded in this game ("points": false -> every score is null)!
  for (const p of tv.players) assert.equal(p.score, null, `unexpected score for ${p.id}`)

  // Award title must NEVER leave the server before `show`.
  const beforeShow = tv.status === 'playing' && tv.panel && tv.panel.phase !== 'show'
  if (beforeShow) {
    assert.equal(Object.hasOwn(tv.panel, 'title'), false, `title leaked on TV during ${tv.panel.phase}`)
    if (expectedTitle) {
      assert.equal(JSON.stringify(tv.panel).includes(expectedTitle), false, `title text "${expectedTitle}" leaked on TV during ${tv.panel.phase}`)
    }
  }

  for (let n = 1; n <= playerCount; n++) {
    const view = t.phone(n)
    if (view.status === 'playing' && view.panel !== null) {
      scan(view.panel, `phone(${n}).panel`)
      assert.ok(Buffer.byteLength(JSON.stringify(view.panel), 'utf8') <= MAX_VIEW_BYTES)
      assert.equal(view.you.score, null, `unexpected phone score for p${n}`)
      if (beforeShow) {
        assert.equal(Object.hasOwn(view.panel, 'title'), false, `title leaked on phone(${n}) during ${view.panel.phase}`)
        if (expectedTitle) {
          assert.equal(JSON.stringify(view.panel).includes(expectedTitle), false, `title text leaked on phone(${n})`)
        }
      }
    }
  }
}

test('module loader accepts games/modules/likely and keeps server files and tests private', async () => {
  const { modules, rejected } = await loadModules([dirname(HERE)])
  assert.deepEqual(rejected, [])
  const mod = modules.find(m => m.manifest.id === 'likely')
  assert.ok(mod, 'likely module should load')
  assert.equal(mod.manifest.title, "Who's Most Likely To")
  assert.equal(mod.manifest.group, 'grown')
  assert.deepEqual(mod.manifest.players, { min: 3, max: 8 })
  assert.equal(mod.manifest.kind, 'turns')
  assert.equal(mod.files.phone.has('/games/likely/questions.mjs'), false)
  assert.equal(mod.files.tv.has('/games/likely/questions.mjs'), false)
  assert.equal(mod.files.phone.has('/games/likely/data/titles.json'), false)
  assert.equal(mod.files.tv.has('/games/likely/data/titles.json'), false)
  assert.equal(mod.files.phone.has('/games/likely/rules.test.mjs'), false)
  assert.equal(mod.files.tv.has('/games/likely/bot.test.mjs'), false)
})

test('full 8-question game: phases, self-voting, zero points, unranked titles, and no early title leak', () => {
  const t = playing({ players: 4, questions: 'q8' })
  assert.equal(t.tv().panel.phase, 'intro')
  assert.equal(t.tv().timeLeftMs, rules.INTRO_MS)
  assert.equal(t.vote(1, 0).code, 'not-now')
  assertPrivacyOfViews(t, 4)

  t.wait(rules.INTRO_MS)
  const seenQuestions = new Set()

  for (let round = 1; round <= 8; round++) {
    assert.equal(t.tv().panel.phase, 'prompt')
    assert.equal(t.tv().panel.round, round)
    assert.equal(t.tv().panel.total, 8)
    const qText = t.tv().panel.question
    const expectedTitle = QUESTION_BY_TEXT.get(qText).title
    assert.equal(seenQuestions.has(qText), false, 'questions must never repeat')
    seenQuestions.add(qText)
    assert.equal(t.vote(1, 0).code, 'not-now')
    assertPrivacyOfViews(t, 4, expectedTitle)

    t.wait(rules.PROMPT_MS)
    assert.equal(t.tv().panel.phase, 'vote')
    assert.equal(t.tv().panel.votedCount, 0)
    assert.equal(t.tv().panel.voterCount, 4)
    assertPrivacyOfViews(t, 4, expectedTitle)

    // Pick rotates across players 0, 1, 2 (leaving player 4 with 0 wins -> "Suspiciously Innocent").
    const winnerIdx = (round - 1) % 3
    const voteStage = t.stage()

    // Voting for yourself is allowed; repeat returns same reply; changing vote is refused.
    const selfReply = t.vote(winnerIdx + 1, winnerIdx)
    assert.equal(selfReply.ok, true)
    assert.deepEqual(selfReply.reply, { reply: { voted: true } })
    assert.equal(t.phone(winnerIdx + 1).panel.voted, true)
    assert.equal(t.vote(winnerIdx + 1, winnerIdx).ok, true)
    assert.equal(t.vote(winnerIdx + 1, (winnerIdx + 1) % 4).code, 'already')
    assert.equal(t.vote(4, 5).code, 'bad-choice')

    for (let p = 1; p <= 4; p++) {
      if (p === winnerIdx + 1) continue
      const pick = p === 4 ? (winnerIdx + 1) % 3 : winnerIdx
      assert.equal(t.vote(p, pick).ok, true)
    }

    // All 4 voted -> immediately transitions to tally without waiting 15 s! Title STILL hidden in tally!
    assert.equal(t.tv().panel.phase, 'tally')
    assert.equal(t.vote(1, (winnerIdx + 1) % 4, voteStage).code, 'stale-stage')
    assertPrivacyOfViews(t, 4, expectedTitle)

    t.wait(rules.TALLY_MS)
    assert.equal(t.tv().panel.phase, 'show')
    assert.equal(t.tv().panel.title, expectedTitle)
    assert.deepEqual(t.tv().panel.winners, [`p${winnerIdx + 1}`])
    assert.equal(t.tv().panel.counts.find(c => c.id === `p${winnerIdx + 1}`).count, 3)
    assertPrivacyOfViews(t, 4)

    t.wait(rules.SHOW_MS)
  }

  const endTv = t.tv()
  assert.equal(endTv.stage, 'results')
  assert.equal(endTv.standings.length, 4)
  // No ranking and no points: place is null and score is null for everyone!
  for (const s of endTv.standings) {
    assert.equal(s.place, null)
    assert.equal(s.score, null)
    assert.ok(typeof s.note === 'string' && s.note.length > 0 && [...s.note].length <= MAX_NOTE_LETTERS)
  }
  assert.equal(endTv.standings.find(s => s.id === 'p4').note, rules.FALLBACK_TITLE)
  for (const id of ['p1', 'p2', 'p3']) {
    assert.equal(rules.FALLBACK_TITLES.includes(endTv.standings.find(s => s.id === id).note), false)
  }
  assert.deepEqual(endTv.moment.ids, ['p1', 'p2', 'p3', 'p4'])
})

test('non-interference privacy proof: swapping who voted for whom produces identical wire bytes through results', () => {
  const a = playing({ players: 4, seed: 42, questions: 'q5' })
  const b = playing({ players: 4, seed: 42, questions: 'q5' })
  a.advanceToVote()
  b.advanceToVote()

  const votesA = [[1, 1], [2, 1], [3, 0], [4, 2]]
  const votesB = [[1, 2], [2, 0], [3, 1], [4, 1]]

  for (let i = 0; i < 4; i++) {
    const rA = a.vote(votesA[i][0], votesA[i][1])
    const rB = b.vote(votesB[i][0], votesB[i][1])
    assert.deepEqual(rA.reply, rB.reply)
    assert.deepEqual(rA.events, rB.events)
    assert.deepEqual(a.tv(), b.tv())
    for (let p = 1; p <= 4; p++) assert.deepEqual(a.phone(p), b.phone(p))
  }

  a.wait(rules.TALLY_MS)
  b.wait(rules.TALLY_MS)
  assert.deepEqual(a.tv(), b.tv())
  for (let p = 1; p <= 4; p++) assert.deepEqual(a.phone(p), b.phone(p))

  // Even skipping the rest of the game (1 played round only), final results are STILL byte-identical because there are no points!
  a.wait(rules.SHOW_MS)
  b.wait(rules.SHOW_MS)
  for (let r = 2; r <= 5; r++) {
    a.skip(1)
    b.skip(1)
  }
  assert.equal(a.tv().stage, 'results')
  assert.deepEqual(a.tv().standings, b.tv().standings)
})

test('single voter before timeout still leaks zero voter identity on TV or other phones', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()
  assert.ok(t.vote(3, 1).ok)
  assert.equal(t.tv().panel.votedCount, 1)
  assert.equal(t.tv().panel.voterCount, 4)
  assertPrivacyOfViews(t, 4)
  assert.equal(t.phone(1).panel.voted, false)
  assert.equal(t.phone(3).panel.voted, true)

  t.wait(rules.VOTE_MS)
  assert.equal(t.tv().panel.phase, 'tally')
  t.wait(rules.TALLY_MS)
  assert.equal(t.tv().panel.phase, 'show')
  assert.deepEqual(t.tv().panel.winners, ['p2'])
  assertPrivacyOfViews(t, 4)
})

test('solo wins beat shared tie wins, distinct titles go to tied winners, and 0-win players get distinct kind titles', () => {
  const custom = [
    { id: 'c1', text: "Who's most likely to build a fort?", title: 'Fort Boss', kids: true },
    { id: 'c2', text: "Who's most likely to spot a rainbow?", title: 'Rainbow Pro', kids: true },
    { id: 'c3', text: "Who's most likely to share a snack?", title: 'Snack Hero', kids: true },
    { id: 'c4', text: "Who's most likely to tell a joke?", title: 'Joke Champ', kids: true },
    { id: 'c5', text: "Who's most likely to sing loudly?", title: 'Song Star', kids: true },
  ]
  const t = playing({ players: 6, questions: 'q5', data: { questions: custom }, seed: 3 })

  // Q1: p1 wins SOLO with only 2 votes (share 2/6 = 0.33; others split 1,1,1,1).
  t.advanceToVote()
  const q1Title = custom.find(q => q.text === t.tv().panel.question).title
  t.vote(1, 0)
  t.vote(2, 0)
  t.vote(3, 1)
  t.vote(4, 2)
  t.vote(5, 3)
  t.vote(6, 4)
  t.finishReveal()

  // Q2: p1 and p2 TIE with 3 votes each (share 3/6 = 0.50 — higher votes, higher share, AND later round!).
  t.advanceToVote()
  const q2Title = custom.find(q => q.text === t.tv().panel.question).title
  t.vote(1, 0)
  t.vote(2, 0)
  t.vote(3, 0)
  t.vote(4, 1)
  t.vote(5, 1)
  t.vote(6, 1)
  t.finishReveal()

  // Q3..Q5: skip so p3, p4, p5, p6 all win nothing!
  for (let r = 3; r <= 5; r++) t.skip(1)

  const res = t.tv()
  assert.equal(res.stage, 'results')
  const byId = Object.fromEntries(res.standings.map(s => [s.id, s.note]))
  // Solo win (q1Title) MUST beat shared tie win (q2Title) for p1!
  assert.equal(byId.p1, q1Title)
  // p2 gets the tied title (q2Title), so p1 and p2 have different titles!
  assert.equal(byId.p2, q2Title)
  assert.notEqual(byId.p1, byId.p2)
  // The 4 players who won nothing each get a DIFFERENT kind fallback title (starting with "Suspiciously Innocent")!
  const fallbacks = [byId.p3, byId.p4, byId.p5, byId.p6]
  assert.equal(fallbacks[0], rules.FALLBACK_TITLE)
  assert.equal(new Set(fallbacks).size, 4, `expected 4 distinct fallback titles, got ${JSON.stringify(fallbacks)}`)
  assert.equal(new Set(res.standings.map(s => s.note)).size, 6)
})

test('distinct titles when one player wins multiple questions and ties with another on one of them', () => {
  const custom = [
    { id: 'd1', text: "Who's most likely to win round one?", title: 'Title One', kids: true },
    { id: 'd2', text: "Who's most likely to win round two?", title: 'Title Two', kids: true },
    { id: 'd3', text: "Who's most likely to win round three?", title: 'Title Three', kids: true },
    { id: 'd4', text: "Who's most likely to win round four?", title: 'Title Four', kids: true },
    { id: 'd5', text: "Who's most likely to win round five?", title: 'Title Five', kids: true },
  ]
  const t = playing({ players: 4, questions: 'q5', data: { questions: custom }, seed: 11 })

  // Q1: p1 and p2 tie (2 each)
  t.advanceToVote()
  const q1Title = custom.find(q => q.text === t.tv().panel.question).title
  t.vote(1, 0)
  t.vote(2, 0)
  t.vote(3, 1)
  t.vote(4, 1)
  t.finishReveal()

  // Q2: p1 and p3 tie (2 each) — both of p1's wins are shared ties, so only unique assignment separates p1 from p2!
  t.advanceToVote()
  const q2Title = custom.find(q => q.text === t.tv().panel.question).title
  t.vote(1, 0)
  t.vote(2, 0)
  t.vote(3, 2)
  t.vote(4, 2)
  t.finishReveal()

  // Q3: p1 wins Q3 also (tie with p4) -> p1 won 3 titles, p2/p3/p4 each won 1!
  t.advanceToVote()
  const q3Title = custom.find(q => q.text === t.tv().panel.question).title
  t.vote(1, 0)
  t.vote(2, 0)
  t.vote(3, 3)
  t.vote(4, 3)
  t.finishReveal()

  t.skip(1)
  t.skip(1)

  const byId = Object.fromEntries(t.tv().standings.map(s => [s.id, s.note]))
  assert.equal(byId.p2, q1Title)
  assert.equal(byId.p3, q2Title)
  assert.equal(byId.p4, q3Title)
  assert.ok([q1Title, q2Title, q3Title].includes(byId.p1))
})

test('settings support 5, 8, and 12 unique questions, and used avoids repeats across rooms/games', async () => {
  for (const [opt, expected] of [['q5', 5], ['q8', 8], ['q12', 12]]) {
    const t = playing({ players: 3, questions: opt })
    t.wait(rules.INTRO_MS)
    const seen = new Set()
    for (let r = 1; r <= expected; r++) {
      assert.equal(t.tv().panel.phase, 'prompt')
      assert.equal(t.tv().panel.total, expected)
      seen.add(t.tv().panel.question)
      t.wait(rules.PROMPT_MS)
      for (let p = 1; p <= 3; p++) t.vote(p, 0)
      t.finishReveal()
    }
    assert.equal(t.tv().stage, 'results')
    assert.equal(seen.size, expected)
  }

  // Two consecutive 8-question games in the same room via games/table.mjs: 0 repeated questions!
  const t = await startTable({ folder: new URL('.', import.meta.url), players: 3, seed: 5, options: { questions: 'q8' } })
  const collect = () => {
    const asked = new Set()
    while (t.view().stage !== 'results') {
      const p = t.tv()
      if (p.phase === 'prompt') asked.add(p.question)
      t.waitForDeadline()
    }
    return asked
  }
  const first = collect()
  assert.equal(first.size, 8)
  t.again()
  const second = collect()
  assert.equal(second.size, 8)
  for (const q of second) assert.equal(first.has(q), false, `question repeated in second game: ${q}`)
})

test('leaver is left out of the count during vote and during reveal, and never wins the crown', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()
  // p1 and p2 vote for p4; p3 votes for p2.
  t.vote(1, 3)
  t.vote(2, 3)
  t.vote(3, 1)
  // p4 leaves before voting! Votes targeting p4 are cleared and p4 is removed from the ballot.
  assert.ok(t.run({ type: 'leave', tokenHash: 't4' }).ok)
  assert.equal(t.tv().panel.phase, 'vote')
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3'])
  assert.equal(t.phone(1).panel.voted, false)
  assert.equal(t.phone(2).panel.voted, false)
  assert.equal(t.phone(3).panel.voted, true)
  // Tapping p4's old slot (3) is refused!
  assert.equal(t.vote(1, 3).code, 'bad-choice')
  // p1 and p2 pick p2 -> round finishes and p2 wins, p4 is NOT in counts!
  assert.ok(t.vote(1, 1).ok)
  assert.ok(t.vote(2, 1).ok)
  assert.equal(t.tv().panel.phase, 'tally')
  t.wait(rules.TALLY_MS)
  assert.deepEqual(t.tv().panel.winners, ['p2'])
  assert.equal(t.tv().panel.counts.some(c => c.id === 'p4'), false)
})

test('leaving or removing the round winner during show recomputes winners from remaining counts', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()
  // p4 gets 2 votes (winner), p2 gets 2 votes? Make p4 win 3-1 over p2!
  t.vote(1, 3)
  t.vote(2, 3)
  t.vote(3, 3)
  t.vote(4, 1)
  t.wait(rules.TALLY_MS)
  assert.deepEqual(t.tv().panel.winners, ['p4'])
  assert.equal(t.tv().panel.hadVotes, true)

  // Now p4 is removed mid-show -> p2 (1 vote) becomes the recomputed winner (NOT empty "No votes this round!")!
  assert.ok(t.run({ type: 'operator-remove', targetPlayerId: 'p4', stage: t.stage() }).ok)
  assert.deepEqual(t.tv().panel.winners, ['p2'])
  assert.equal(t.tv().panel.counts.some(c => c.id === 'p4'), false)

  // And if ALL votes were for the removed winner, hadVotes stays true and reveal trims to 4 s (EMPTY_SHOW_MS)!
  const u = playing({ players: 4, questions: 'q5' })
  u.advanceToVote()
  for (let p = 1; p <= 4; p++) u.vote(p, 3)
  u.wait(rules.TALLY_MS)
  assert.ok(u.run({ type: 'leave', tokenHash: 't4' }).ok)
  assert.deepEqual(u.tv().panel.winners, [])
  assert.equal(u.tv().panel.hadVotes, true)
  assert.equal(u.tv().panel.durationMs, rules.EMPTY_SHOW_MS)
  u.wait(rules.EMPTY_SHOW_MS)
  assert.equal(u.tv().panel.phase, 'prompt')
  assert.equal(u.tv().panel.round, 2)
})

test('finished() and too-few-players early ending return titles for questions played so far', () => {
  const t = playing({ players: 3, questions: 'q8' })
  // Play 3 full questions: p1 wins Q1, p2 wins Q2, p1 wins Q3; p3 wins nothing.
  for (let r = 1; r <= 3; r++) {
    t.advanceToVote()
    const pick = r === 2 ? 1 : 0
    for (let p = 1; p <= 3; p++) t.vote(p, pick)
    t.finishReveal()
  }
  const midState = t.room.getState().game.state
  assert.equal(rules.finished(midState, { seats: t.room.getState().players, early: false }), null)
  const early = rules.finished(midState, { seats: t.room.getState().players, early: true })
  assert.ok(early && early.standings.length === 3)
  const byId = Object.fromEntries(early.standings.map(s => [s.id, s]))
  assert.equal(byId.p1.place, null)
  assert.equal(byId.p2.place, null)
  assert.equal(byId.p3.place, null)
  assert.equal(rules.FALLBACK_TITLES.includes(byId.p1.note), false)
  assert.equal(rules.FALLBACK_TITLES.includes(byId.p2.note), false)
  assert.equal(byId.p3.note, rules.FALLBACK_TITLE)

  // End-to-end through the real room: p3 leaves mid-game -> too-few-players gives p1 and p2
  // their earned titles from the 3 questions played so far, with no points and no places!
  assert.ok(t.run({ type: 'leave', tokenHash: 't3' }).ok)
  const endTv = t.tv()
  assert.equal(endTv.stage, 'results')
  assert.equal(endTv.endReason, 'too-few-players')
  assert.equal(endTv.standings.length, 2)
  const endById = Object.fromEntries(endTv.standings.map(s => [s.id, s]))
  assert.equal(endById.p1.place, null)
  assert.equal(endById.p1.score, null)
  assert.equal(endById.p2.place, null)
  assert.equal(endById.p2.score, null)
  assert.equal(rules.FALLBACK_TITLES.includes(endById.p1.note), false)
  assert.equal(rules.FALLBACK_TITLES.includes(endById.p2.note), false)
  assert.notEqual(endById.p1.note, endById.p2.note)
})

test('locked/away player stays on the ballot for the next question and can vote if they return before voting closes', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()

  // p4 disconnects and becomes away during Q1 -> others finish Q1 without waiting for p4.
  t.run({ type: 'disconnect', tokenHash: 't4' })
  t.vote(1, 0)
  t.vote(2, 0)
  t.vote(3, 0)
  t.wait(AWAY_MS - 1)
  assert.equal(t.tv().panel.phase, 'vote')
  t.wait(1)
  assert.equal(t.tv().panel.phase, 'tally')
  t.finishReveal()

  // Q2 starts while p4 is STILL away -> p4 is STILL on the ballot (Grandma stays on TV)!
  assert.equal(t.tv().panel.phase, 'prompt')
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3', 'p4'])
  t.wait(rules.PROMPT_MS)
  assert.equal(t.tv().panel.phase, 'vote')
  // Others can vote for away p4 (index 3), and only 3 active voters are waited for while p4 is away.
  assert.equal(t.tv().panel.voterCount, 3)
  t.vote(1, 3)

  // p4 unlocks phone with 13 s left in voting -> sees vote screen (NOT "You're in next") and CAN vote!
  t.wait(2_000)
  t.run({ type: 'connect', tokenHash: 't4' })
  assert.equal(t.phone(4).panel?.phase, 'vote')
  assert.equal(t.tv().panel.voterCount, 4)
  assert.ok(t.vote(4, 3).ok)
  assert.ok(t.vote(2, 3).ok)
  assert.ok(t.vote(3, 3).ok)
  assert.equal(t.tv().panel.phase, 'tally')
  t.wait(rules.TALLY_MS)
  assert.deepEqual(t.tv().panel.winners, ['p4'])
})

test('latecomer joins during intro -> plays Q1; joins mid-Q1 -> waits for Q2; joins at final show -> still gets a title', () => {
  const t = playing({ players: 3, questions: 'q5' })
  assert.ok(t.join(4).ok)
  assert.equal(t.phone(4).panel.phase, 'intro')
  t.advanceToVote()
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3', 'p4'])

  // p5 joins mid-Q1 -> panel is null ("You're in next"), cannot vote in Q1.
  assert.ok(t.join(5).ok)
  assert.equal(t.phone(5).panel, null)
  assert.equal(t.vote(5, 0).code, 'not-you')

  for (let p = 1; p <= 4; p++) t.vote(p, 0)
  t.finishReveal()

  // Q2: p5 is now in!
  t.advanceToVote()
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3', 'p4', 'p5'])
  for (let p = 1; p <= 5; p++) t.vote(p, 4)
  t.finishReveal()

  for (let r = 3; r <= 5; r++) {
    t.advanceToVote()
    for (let p = 1; p <= 5; p++) t.vote(p, 0)
    if (r < 5) t.finishReveal()
  }
  t.wait(rules.TALLY_MS)
  assert.equal(t.tv().panel.phase, 'show')

  // p6 joins during final show -> never voted, still gets a kind title and moment inclusion!
  assert.ok(t.join(6).ok)
  assert.equal(t.phone(6).panel, null)
  t.wait(rules.SHOW_MS)
  assert.equal(t.tv().stage, 'results')
  const p6Standing = t.tv().standings.find(s => s.id === 'p6')
  assert.equal(p6Standing.place, null)
  assert.ok(rules.FALLBACK_TITLES.includes(p6Standing.note))
  assert.ok(t.tv().moment.ids.includes('p6'))
})

test('everyone disconnecting does not end round early, and 30 s short-of-players ends kindly', () => {
  const t = playing({ players: 3, questions: 'q5' })
  t.advanceToVote()
  t.vote(1, 0)
  t.run({ type: 'disconnect', tokenHash: 't1' })
  t.run({ type: 'disconnect', tokenHash: 't2' })
  t.run({ type: 'disconnect', tokenHash: 't3' })
  t.wait(AWAY_MS)
  assert.equal(t.tv().panel.phase, 'vote')
  t.wait(rules.VOTE_MS - AWAY_MS)
  assert.equal(t.tv().panel.phase, 'tally')
  t.wait(rules.TALLY_MS + rules.SHOW_MS)
  assert.equal(t.tv().panel.phase, 'prompt')
  assert.equal(t.tv().panel.candidates.length, 3)
  t.wait(SHORT_OF_PLAYERS_MS)
  assert.equal(t.tv().stage, 'results')
  assert.equal(t.tv().endReason, 'too-few-players')
})

test('Skip ends the round cleanly and skipping the last question finishes immediately with titles so far', () => {
  const t = playing({ players: 3, questions: 'q5' })
  assert.equal(t.phone(1).canSkip, false)
  assert.equal(t.skip(1).code, 'wrong-stage')

  t.advanceToVote()
  assert.equal(t.phone(1).canSkip, true)
  assert.equal(t.phone(2).canSkip, false)
  assert.equal(t.skip(2).code, 'not-host')
  for (let p = 1; p <= 3; p++) t.vote(p, 0)
  assert.equal(t.phone(1).canSkip, false)
  t.wait(rules.TALLY_MS)
  assert.equal(t.phone(1).canSkip, false)
  t.wait(rules.SHOW_MS)

  // Skip Q2 (prompt), Q3 (operator during vote), Q4, and Q5 (last question -> immediate results!).
  assert.ok(t.skip(1).ok)
  t.wait(rules.PROMPT_MS)
  t.vote(1, 1)
  assert.ok(t.run({ type: 'operator-skip', stage: t.stage() }).ok)
  assert.ok(t.skip(1).ok)
  assert.ok(t.skip(1).ok)
  assert.equal(t.tv().stage, 'results')
  const byId = Object.fromEntries(t.tv().standings.map(s => [s.id, s]))
  assert.equal(rules.FALLBACK_TITLES.includes(byId.p1.note), false)
  assert.notEqual(byId.p2.note, byId.p3.note)
  for (const s of t.tv().standings) assert.equal(s.score, null)
})

test('skipping every question ends cleanly with distinct innocent titles for everyone', () => {
  const t = playing({ players: 3, questions: 'q5' })
  t.wait(rules.INTRO_MS)
  for (let r = 1; r <= 5; r++) assert.ok(t.skip(1).ok)
  const res = t.tv()
  assert.equal(res.stage, 'results')
  assert.equal(res.moment.text, 'Everyone stayed off the hook!')
  assert.equal(new Set(res.standings.map(s => s.note)).size, 3)
  assert.equal(res.standings[0].note, rules.FALLBACK_TITLE)
})

test('Little player switches the pool at the start of each round and stays hidden from views', () => {
  const t = playing({ players: 3, questions: 'q12', littleIndices: [2] })
  t.wait(rules.INTRO_MS)
  for (let r = 1; r <= 12; r++) {
    const q = QUESTION_BY_TEXT.get(t.tv().panel.question)
    assert.equal(q.kids, true, `round ${r} drew non-kids question "${q.id}" while Little player was in`)
    assert.equal(JSON.stringify(t.tv().panel).includes('little'), false)
    assert.equal(JSON.stringify(t.tv().panel).includes('kids'), false)
    assert.equal(JSON.stringify(t.tv()).includes('little'), false)
    t.wait(rules.PROMPT_MS)
    for (let p = 1; p <= 3; p++) t.vote(p, 0)
    t.finishReveal()
  }
  assert.equal(t.tv().stage, 'results')

  // Start WITHOUT Little, then crown toggles Little ON mid-game -> next rounds use kids: true!
  const u = playing({ players: 4, questions: 'q5', seed: 99 })
  u.wait(rules.INTRO_MS)
  assert.ok(u.run({ type: 'set-little', tokenHash: 't1', targetPlayerId: 'p3', little: true }).ok)
  u.wait(rules.PROMPT_MS)
  for (let p = 1; p <= 4; p++) u.vote(p, 0)
  u.finishReveal()
  for (let r = 2; r <= 5; r++) {
    const q = QUESTION_BY_TEXT.get(u.tv().panel.question)
    assert.equal(q.kids, true, `round ${r} should draw kids question after set-little`)
    u.wait(rules.PROMPT_MS)
    for (let p = 1; p <= 4; p++) u.vote(p, 0)
    u.finishReveal()
  }
})

test('8 players with longest 4-byte UTF-8 questions, titles, and names stay well under 6 KiB views', () => {
  const bigQuestions = Array.from({ length: 12 }, (_, i) => ({
    id: `big-${i}`,
    text: `${i + 1}${'🌊'.repeat(78)}`,
    title: `${i + 1}${'👑'.repeat(26)}`,
    kids: true,
  }))
  const names = Array.from({ length: 8 }, (_, i) => `Ångström${i + 1}`)
  const t = playing({ players: 8, questions: 'q12', data: { questions: bigQuestions }, names })

  t.wait(rules.INTRO_MS)
  for (let r = 1; r <= 12; r++) {
    assertPrivacyOfViews(t, 8)
    t.wait(rules.PROMPT_MS)
    assertPrivacyOfViews(t, 8)
    for (let p = 1; p <= 8; p++) {
      const res = t.vote(p, p % 8)
      assert.ok(res.ok)
      assert.ok(Buffer.byteLength(JSON.stringify(res.reply), 'utf8') <= MAX_REPLY_BYTES)
    }
    assertPrivacyOfViews(t, 8)
    t.wait(rules.TALLY_MS)
    assertPrivacyOfViews(t, 8)
    t.wait(rules.SHOW_MS)
  }
  assert.equal(t.tv().stage, 'results')
  assert.equal(t.tv().standings.length, 8)
})

test('40 seeded games per player count (3 to 8) via games/table.mjs always finish cleanly with valid unranked titles', async () => {
  const folder = new URL('.', import.meta.url)
  for (let players = 3; players <= 8; players++) {
    for (let seed = 1; seed <= 40; seed++) {
      const t = await startTable({
        folder,
        players,
        seed,
        options: { questions: 'q8' },
        little: seed % 4 === 0 ? ['p2'] : [],
      })
      t.playRandomly(({ pick }) => ['vote', { pick: pick(8) }])
      const tv = t.view()
      assert.equal(tv.stage, 'results')
      for (const s of tv.standings) {
        assert.equal(s.score, null)
        assert.equal(s.place, null)
        assert.ok(typeof s.note === 'string' && s.note.length > 0 && [...s.note].length <= MAX_NOTE_LETTERS)
      }
    }
  }
})
