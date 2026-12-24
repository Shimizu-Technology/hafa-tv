import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { MAX_NOTE_LETTERS, MAX_REPLY_BYTES, MAX_VIEW_BYTES, SHORT_OF_PLAYERS_MS } from '../../module-game.mjs'
import { loadModules } from '../../modules.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { AWAY_MS, createRoom } from '../../room.mjs'
import { makeKidsPack, mulberry32 } from '../../test-helpers.mjs'
import { startTable } from '../../table.mjs'
import * as rules from './rules.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const MANIFEST = JSON.parse(readFileSync(join(HERE, 'game.json'), 'utf8'))
const QUESTIONS_FILE = JSON.parse(readFileSync(join(HERE, 'data/questions.json'), 'utf8'))
const QUESTIONS = QUESTIONS_FILE.lines
const QUESTION_BY_TEXT = new Map(QUESTIONS.map(q => [q.text, q]))

function table({
  players = 4,
  seed = 7,
  questions = 'q8',
  data = { questions: QUESTIONS },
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

function assertPrivacyOfViews(t, playerCount, allowScores = false) {
  const forbiddenKeys = new Set(['votes', 'pick', 'choice', 'target', 'votedIds', 'matched', 'little', 'kids'])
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
  if (!allowScores && tv.status === 'playing') {
    for (const p of tv.players) assert.equal(p.score, 0, `score leaked mid-game for ${p.id}`)
  }
  for (let n = 1; n <= playerCount; n++) {
    const view = t.phone(n)
    if (view.status === 'playing' && view.panel !== null) {
      scan(view.panel, `phone(${n}).panel`)
      assert.ok(Buffer.byteLength(JSON.stringify(view.panel), 'utf8') <= MAX_VIEW_BYTES)
      if (!allowScores) assert.equal(view.you.score, 0, `phone score leaked mid-game for p${n}`)
    }
  }
}

test('module loader accepts games/modules/likely and keeps server data and tests private', async () => {
  const { modules, rejected } = await loadModules([dirname(HERE)])
  assert.deepEqual(rejected, [])
  const mod = modules.find(m => m.manifest.id === 'likely')
  assert.ok(mod, 'likely module should load')
  assert.equal(mod.manifest.title, "Who's Most Likely To")
  assert.equal(mod.manifest.group, 'grown')
  assert.deepEqual(mod.manifest.players, { min: 3, max: 8 })
  assert.equal(mod.manifest.kind, 'turns')
  assert.ok(Array.isArray(mod.data.questions.lines))
  assert.equal(mod.data.questions.lines.length, 100)
  assert.equal(mod.files.phone.has('/games/likely/data/questions.json'), false)
  assert.equal(mod.files.tv.has('/games/likely/data/questions.json'), false)
  assert.equal(mod.files.phone.has('/games/likely/rules.test.mjs'), false)
  assert.equal(mod.files.tv.has('/games/likely/rules.test.mjs'), false)
})

test('question pack has 100 clean, unique questions and enough kids entries for the longest setting', () => {
  const ids = new Set()
  const texts = new Set()
  const titles = new Set()
  let kidsCount = 0
  for (const q of QUESTIONS) {
    assert.ok(typeof q.id === 'string' && q.id.length > 0)
    assert.equal(ids.has(q.id), false, `duplicate id ${q.id}`)
    ids.add(q.id)
    assert.ok(typeof q.text === 'string' && [...q.text].length >= 10 && [...q.text].length <= 80, q.id)
    assert.equal(texts.has(q.text.toLowerCase()), false, `duplicate text ${q.text}`)
    texts.add(q.text.toLowerCase())
    assert.ok(typeof q.title === 'string' && [...q.title].length >= 1 && [...q.title].length <= 24, q.id)
    assert.equal(titles.has(q.title.toLowerCase()), false, `duplicate title ${q.title}`)
    titles.add(q.title.toLowerCase())
    assert.equal(typeof q.kids, 'boolean', q.id)
    if (q.kids) kidsCount++
  }
  assert.equal(QUESTIONS.length, 100)
  assert.ok(kidsCount >= 30, 'need at least 30 kids questions')
})

test('full 8-question game: phases, self-voting, crowd points, unranked titles, and privacy', () => {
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
    assert.equal(seenQuestions.has(t.tv().panel.question), false, 'questions must never repeat')
    seenQuestions.add(t.tv().panel.question)
    assert.equal(t.vote(1, 0).code, 'not-now')
    assertPrivacyOfViews(t, 4)

    t.wait(rules.PROMPT_MS)
    assert.equal(t.tv().panel.phase, 'vote')
    assert.equal(t.tv().panel.votedCount, 0)
    assert.equal(t.tv().panel.voterCount, 4)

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

    // Two other players join the winner; one dissents.
    for (let p = 1; p <= 4; p++) {
      if (p === winnerIdx + 1) continue
      const pick = p === 4 ? (winnerIdx + 1) % 3 : winnerIdx
      assert.equal(t.vote(p, pick).ok, true)
    }

    // All 4 voted -> immediately transitions to tally without waiting 15 s!
    assert.equal(t.tv().panel.phase, 'tally')
    assert.equal(t.vote(1, (winnerIdx + 1) % 4, voteStage).code, 'stale-stage')
    assertPrivacyOfViews(t, 4)

    t.wait(rules.TALLY_MS)
    assert.equal(t.tv().panel.phase, 'show')
    assert.deepEqual(t.tv().panel.winners, [`p${winnerIdx + 1}`])
    assert.equal(t.tv().panel.counts.find(c => c.id === `p${winnerIdx + 1}`).count, 3)
    assertPrivacyOfViews(t, 4)

    t.wait(rules.SHOW_MS)
  }

  const endTv = t.tv()
  assert.equal(endTv.stage, 'results')
  assert.equal(endTv.standings.length, 4)
  // No ranking of people: place is null for everyone.
  for (const s of endTv.standings) {
    assert.equal(s.place, null)
    assert.ok(typeof s.note === 'string' && s.note.length > 0 && [...s.note].length <= MAX_NOTE_LETTERS)
  }
  // p4 won 0 questions -> "Suspiciously Innocent".
  assert.equal(endTv.standings.find(s => s.id === 'p4').note, rules.FALLBACK_TITLE)
  // p1, p2, p3 each won at least one question -> real titles from what they won, none fallback.
  for (const id of ['p1', 'p2', 'p3']) {
    assert.notEqual(endTv.standings.find(s => s.id === id).note, rules.FALLBACK_TITLE)
  }
  // Crowd points: p1, p2, p3 always voted with the majority (8), p4 always dissented (0).
  assert.deepEqual(
    Object.fromEntries(endTv.standings.map(s => [s.id, s.score])),
    { p1: 8, p2: 8, p3: 8, p4: 0 },
  )
  // Nobody left out of the celebration moment.
  assert.deepEqual(endTv.moment.ids, ['p1', 'p2', 'p3', 'p4'])
})

test('non-interference privacy proof: swapping who voted for whom produces identical wire bytes', () => {
  // Game A: p1->p2, p2->p2, p3->p1, p4->p3
  // Game B: p1->p3, p2->p1, p3->p2, p4->p2
  // Same aggregate counts {p1:1, p2:2, p3:1, p4:0}, totally different voters!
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
    for (let p = 1; p <= 4; p++) {
      assert.deepEqual(a.phone(p), b.phone(p))
    }
  }

  // Advance to show and compare again: TV and all 4 phones must still be byte-identical!
  a.wait(rules.TALLY_MS)
  b.wait(rules.TALLY_MS)
  assert.deepEqual(a.tv(), b.tv())
  for (let p = 1; p <= 4; p++) {
    assert.deepEqual(a.phone(p), b.phone(p))
  }
})

test('single voter before timeout still leaks zero voter identity on TV or other phones', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()
  assert.ok(t.vote(3, 1).ok)
  // TV only knows 1 of 4 voted — never that it was p3.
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

test('ties share the crown, award +1 to everyone in a tied biggest group, and assign distinct titles when possible', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()
  // Q1: 2-way tie between p1 (2 votes) and p2 (2 votes).
  const q1Title = QUESTION_BY_TEXT.get(t.tv().panel.question).title
  t.vote(1, 0)
  t.vote(2, 0)
  t.vote(3, 1)
  t.vote(4, 1)
  t.wait(rules.TALLY_MS)
  assert.deepEqual(t.tv().panel.winners, ['p1', 'p2'])
  t.wait(rules.SHOW_MS)

  // Q2: p1 wins solo (3 votes), p3 gets 1 vote.
  t.advanceToVote()
  const q2Title = QUESTION_BY_TEXT.get(t.tv().panel.question).title
  t.vote(1, 0)
  t.vote(2, 0)
  t.vote(3, 0)
  t.vote(4, 2)
  t.finishReveal()

  // Q3: 4-way tie (1 each).
  t.advanceToVote()
  t.vote(1, 0)
  t.vote(2, 1)
  t.vote(3, 2)
  t.vote(4, 3)
  t.wait(rules.TALLY_MS)
  assert.deepEqual(t.tv().panel.winners, ['p1', 'p2', 'p3', 'p4'])
  t.wait(rules.SHOW_MS)

  // Q4: 0 votes -> skips tally and goes straight to short show!
  t.advanceToVote()
  t.wait(rules.VOTE_MS)
  assert.equal(t.tv().panel.phase, 'show')
  assert.equal(t.tv().panel.durationMs, rules.EMPTY_SHOW_MS)
  assert.deepEqual(t.tv().panel.winners, [])
  t.wait(rules.EMPTY_SHOW_MS)

  // Q5: p3 wins solo (4 votes).
  t.advanceToVote()
  const q5Title = QUESTION_BY_TEXT.get(t.tv().panel.question).title
  for (let p = 1; p <= 4; p++) t.vote(p, 2)
  t.finishReveal()

  const res = t.tv()
  assert.equal(res.stage, 'results')
  const byId = Object.fromEntries(res.standings.map(s => [s.id, s]))
  // p1 won Q2 solo, p2 won Q1 (tied), p3 won Q5 solo, p4 won Q3 (tied) -> all 4 get distinct titles!
  assert.equal(byId.p1.note, q2Title)
  assert.equal(byId.p3.note, q5Title)
  const titlesOnly = res.standings.map(s => s.note)
  assert.equal(new Set(titlesOnly).size, 4, `expected 4 distinct titles, got ${JSON.stringify(titlesOnly)}`)
  assert.ok([q1Title].includes(titlesOnly[1]) || titlesOnly[1] !== q2Title)
  // Scores:
  // Q1 (tie p1,p2): all 4 voted for p1 or p2 -> +1 each
  // Q2 (p1): p1,p2,p3 -> +1; p4 -> 0
  // Q3 (4-way tie): all 4 -> +1
  // Q4 (0 votes): 0
  // Q5 (p3): all 4 -> +1
  assert.deepEqual(
    { p1: byId.p1.score, p2: byId.p2.score, p3: byId.p3.score, p4: byId.p4.score },
    { p1: 4, p2: 4, p3: 4, p4: 3 },
  )
})

test('settings support 5, 8, and 12 unique questions', () => {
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
})

test('leaver stays on current question ballot, is no longer waited for, and is gone from the next question', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3', 'p4'])
  t.vote(1, 3) // votes for p4 before p4 leaves
  t.vote(2, 3)
  t.vote(3, 3)
  // p4 leaves while still awaited -> round ends immediately!
  assert.ok(t.run({ type: 'leave', tokenHash: 't4' }).ok)
  assert.equal(t.tv().panel.phase, 'tally')
  t.wait(rules.TALLY_MS)
  assert.equal(t.tv().panel.phase, 'show')
  assert.deepEqual(t.tv().panel.winners, ['p4'])
  t.wait(rules.SHOW_MS)

  // Next question: p4 is gone from candidates!
  assert.equal(t.tv().panel.phase, 'prompt')
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3'])
})

test('leaving below 3 players ends the game kindly', () => {
  const t = playing({ players: 3, questions: 'q5' })
  t.advanceToVote()
  t.vote(1, 0)
  assert.ok(t.run({ type: 'leave', tokenHash: 't3' }).ok)
  assert.equal(t.tv().stage, 'results')
  assert.equal(t.tv().endReason, 'too-few-players')
  assert.equal(t.tv().endMessage, "Who's Most Likely To needs 3 players.")
})

test('removing a player strips them immediately without shifting indices and lets their voters re-vote', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()
  // p1 votes for p2 (index 1); p3 votes for p4 (index 3).
  assert.ok(t.vote(1, 1).ok)
  assert.ok(t.vote(3, 3).ok)

  // Crown removes p2 (index 1).
  assert.ok(t.run({ type: 'remove-player', tokenHash: 't1', targetPlayerId: 'p2', stage: t.stage() }).ok)
  // p2 is gone from TV candidates; phone candidates keep index alignment with null at index 1.
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p3', 'p4'])
  assert.deepEqual(t.phone(1).panel.candidates, ['p1', null, 'p3', 'p4'])
  // p1's vote for removed p2 was cleared so p1 can vote again; tapping removed index 1 is refused.
  assert.equal(t.phone(1).panel.voted, false)
  assert.equal(t.vote(1, 1).code, 'bad-choice')
  // p3's vote for p4 is still locked in; p4 still sits at index 3!
  assert.equal(t.phone(3).panel.voted, true)
  assert.ok(t.vote(1, 3).ok)
  assert.ok(t.vote(4, 3).ok)
  assert.equal(t.tv().panel.phase, 'tally')
  t.wait(rules.TALLY_MS)
  assert.deepEqual(t.tv().panel.winners, ['p4'])
})

test('removing the round winner during show strips them immediately from TV counts and winners', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()
  for (let p = 1; p <= 4; p++) t.vote(p, 3) // everyone votes for p4
  t.wait(rules.TALLY_MS)
  assert.deepEqual(t.tv().panel.winners, ['p4'])
  assert.ok(t.run({ type: 'operator-remove', targetPlayerId: 'p4', stage: t.stage() }).ok)
  assert.deepEqual(t.tv().panel.winners, [])
  assert.equal(t.tv().panel.counts.some(c => c.id === 'p4'), false)
})

test('latecomer joins during intro -> plays Q1; joins mid-Q1 -> waits for Q2; joins at final show -> still gets a title', () => {
  const t = playing({ players: 3, questions: 'q5' })
  // p4 joins during intro -> plays from Q1!
  assert.ok(t.join(4).ok)
  assert.equal(t.phone(4).panel.phase, 'intro')
  t.advanceToVote()
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3', 'p4'])
  assert.equal(t.phone(4).panel.phase, 'vote')

  // p5 joins mid-Q1 -> panel is null ("You're in next"), cannot vote in Q1.
  assert.ok(t.join(5).ok)
  assert.equal(t.phone(5).panel, null)
  assert.equal(t.vote(5, 0).code, 'not-you')

  for (let p = 1; p <= 4; p++) t.vote(p, 0)
  t.finishReveal()

  // Q2: p5 is now in!
  t.advanceToVote()
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3', 'p4', 'p5'])
  assert.ok(t.vote(5, 4).ok)
  for (let p = 1; p <= 4; p++) t.vote(p, 4)
  t.finishReveal()

  // Finish Q3, Q4, and reach Q5 show.
  for (let r = 3; r <= 5; r++) {
    t.advanceToVote()
    for (let p = 1; p <= 5; p++) t.vote(p, 0)
    if (r < 5) t.finishReveal()
  }
  t.wait(rules.TALLY_MS)
  assert.equal(t.tv().panel.phase, 'show')

  // p6 joins during final show -> never voted, still gets "Suspiciously Innocent" and moment inclusion!
  assert.ok(t.join(6).ok)
  assert.equal(t.phone(6).panel, null)
  t.wait(rules.SHOW_MS)
  assert.equal(t.tv().stage, 'results')
  const p6Standing = t.tv().standings.find(s => s.id === 'p6')
  assert.equal(p6Standing.place, null)
  assert.equal(p6Standing.note, rules.FALLBACK_TITLE)
  assert.ok(t.tv().moment.ids.includes('p6'))
})

test('away and back: away stops waiting, returning mid-round restores seat, returning next round re-enters', () => {
  const t = playing({ players: 4, questions: 'q5' })
  t.advanceToVote()

  // p4 disconnects, p1..p3 vote, then after 10 s p4 becomes away -> immediately ends vote!
  t.run({ type: 'disconnect', tokenHash: 't4' })
  t.vote(1, 0)
  t.vote(2, 0)
  t.vote(3, 0)
  t.wait(AWAY_MS - 1)
  assert.equal(t.tv().panel.phase, 'vote')
  t.wait(1)
  assert.equal(t.tv().panel.phase, 'tally')
  t.finishReveal()

  // Q2 starts while p4 is still away -> p4 is not in Q2.
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3'])
  t.wait(rules.PROMPT_MS)
  // p4 comes back mid-Q2 -> waits for Q3.
  t.run({ type: 'connect', tokenHash: 't4' })
  assert.equal(t.phone(4).panel, null)

  // p3 disconnects briefly and comes back during Q2 -> still has Q2 and can vote!
  t.run({ type: 'disconnect', tokenHash: 't3' })
  t.wait(3_000)
  t.run({ type: 'connect', tokenHash: 't3' })
  assert.equal(t.phone(3).panel.phase, 'vote')
  assert.ok(t.vote(3, 1).ok)
  assert.ok(t.vote(1, 1).ok)
  assert.ok(t.vote(2, 1).ok)
  t.finishReveal()

  // Q3: p4 is back in!
  assert.deepEqual(t.tv().panel.candidates, ['p1', 'p2', 'p3', 'p4'])
})

test('everyone disconnecting does not end round early, and 30 s short-of-players ends kindly', () => {
  const t = playing({ players: 3, questions: 'q5' })
  t.advanceToVote()
  t.vote(1, 0)
  t.run({ type: 'disconnect', tokenHash: 't1' })
  t.run({ type: 'disconnect', tokenHash: 't2' })
  t.run({ type: 'disconnect', tokenHash: 't3' })
  // At 10 s all 3 go away -> allDone is false because nobody is connected, so vote clock runs to 15 s.
  t.wait(AWAY_MS)
  assert.equal(t.tv().panel.phase, 'vote')
  // Wait through vote -> tally -> show -> Q2 prompt while all away (tests fallback candidates when everyone away!).
  t.wait(rules.VOTE_MS - AWAY_MS)
  assert.equal(t.tv().panel.phase, 'tally')
  t.wait(rules.TALLY_MS + rules.SHOW_MS)
  assert.equal(t.tv().panel.phase, 'prompt')
  assert.equal(t.tv().panel.candidates.length, 3)
  // 30 s after becoming away -> ends kindly.
  t.wait(SHORT_OF_PLAYERS_MS)
  assert.equal(t.tv().stage, 'results')
  assert.equal(t.tv().endReason, 'too-few-players')
})

test('Skip ends the round with no points, belongs to crown and owner, and preserves prior points on last question', () => {
  const t = playing({ players: 3, questions: 'q5' })
  // Cannot skip during intro.
  assert.equal(t.phone(1).canSkip, false)
  assert.equal(t.skip(1).code, 'wrong-stage')

  // Q1: crown votes then everyone finishes -> earns 1 point each.
  t.advanceToVote()
  assert.equal(t.phone(1).canSkip, true)
  assert.equal(t.phone(2).canSkip, false)
  assert.equal(t.skip(2).code, 'not-host')
  for (let p = 1; p <= 3; p++) t.vote(p, 0)
  assert.equal(t.phone(1).canSkip, false) // tally
  t.wait(rules.TALLY_MS)
  assert.equal(t.phone(1).canSkip, false) // show
  t.wait(rules.SHOW_MS)

  // Q2: crown skips during prompt -> no points, jumps to Q3.
  assert.equal(t.tv().panel.phase, 'prompt')
  assert.equal(t.tv().panel.round, 2)
  assert.ok(t.skip(1).ok)
  assert.equal(t.tv().panel.round, 3)

  // Q3: operator skips during vote after partial votes -> discards votes, jumps to Q4.
  t.wait(rules.PROMPT_MS)
  t.vote(1, 1)
  t.vote(2, 1)
  assert.ok(t.run({ type: 'operator-skip', stage: t.stage() }).ok)
  assert.equal(t.tv().panel.round, 4)

  // Q4: crown skips -> jumps to Q5.
  assert.ok(t.skip(1).ok)
  assert.equal(t.tv().panel.round, 5)

  // Q5 (last question): skip goes to wrap -> results, preserving Q1's crowd points!
  t.wait(rules.PROMPT_MS)
  t.vote(1, 2)
  assert.ok(t.skip(1).ok)
  assert.equal(t.tv().panel.phase, 'wrap')
  assert.equal(t.phone(1).canSkip, false)
  t.wait(rules.WRAP_MS)
  assert.equal(t.tv().stage, 'results')
  // Only Q1 counted (all 3 voted for p1 -> 1 point each; Q3 and Q5 partial votes discarded).
  assert.deepEqual(
    Object.fromEntries(t.tv().standings.map(s => [s.id, s.score])),
    { p1: 1, p2: 1, p3: 1 },
  )
})

test('skipping every question ends cleanly with Suspiciously Innocent for everyone', () => {
  const t = playing({ players: 3, questions: 'q5' })
  t.wait(rules.INTRO_MS)
  for (let r = 1; r <= 5; r++) assert.ok(t.skip(1).ok)
  t.wait(rules.WRAP_MS)
  const res = t.tv()
  assert.equal(res.stage, 'results')
  assert.equal(res.moment.text, 'Everyone stayed suspiciously innocent!')
  for (const s of res.standings) {
    assert.equal(s.place, null)
    assert.equal(s.note, rules.FALLBACK_TITLE)
    assert.equal(s.score, 0)
  }
})

test('Little player switches the pool at the start of each round and stays hidden from views', () => {
  // Start with a Little player: every single one of 12 questions must be kids: true!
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

  // Start WITHOUT Little, then crown toggles Little ON mid-game -> next round uses kids: true!
  const u = playing({ players: 4, questions: 'q5', seed: 99 })
  u.wait(rules.INTRO_MS)
  assert.ok(u.run({ type: 'set-little', tokenHash: 't1', targetPlayerId: 'p3', little: true }).ok)
  // Finish Q1, then Q2..Q5 must all be kids: true!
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
  const longText = '🌊'.repeat(80)
  const longTitle = '👑'.repeat(30)
  const bigQuestions = Array.from({ length: 12 }, (_, i) => ({
    id: `big-${i}`,
    text: `${i + 1}${'🌊'.repeat(78)}`,
    title: `${i + 1}${'👑'.repeat(26)}`,
    kids: true,
  }))
  assert.equal([...longText].length, 80)
  assert.equal([...longTitle].length, 30)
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

// Seeded simulation runner: reused for 40 games/count in CI and 2,000 games/count in soak runs.
export function runSeededGames({ gamesPerCount = 40, chaos = true } = {}) {
  const lengths = []
  let totalGames = 0

  for (let count = 3; count <= 8; count++) {
    for (let i = 0; i < gamesPerCount; i++) {
      const seed = count * 100_000 + i + 1
      const rng = mulberry32(seed)
      const littleIndices = rng() < 0.3 ? [1 + Math.floor(rng() * count)] : []
      const t = playing({ players: count, seed, questions: 'q8', littleIndices })
      const startNow = t.now()
      const cleanGame = !chaos || i % 2 === 0
      const activeTokens = new Set(Array.from({ length: count }, (_, idx) => idx + 1))
      let nextJoinId = count + 1
      let guard = 0
      const seenQuestions = new Set()

      while (t.tv().stage !== 'results') {
        assert.ok(++guard < 400, `stuck game count=${count} seed=${seed}`)
        const tv = t.tv()
        const phase = tv.panel.phase

        // Verify privacy at every transition.
        for (const p of tv.players) assert.equal(p.score, 0)
        assert.equal(Object.hasOwn(tv.panel, 'votes'), false)
        assert.equal(Object.hasOwn(tv.panel, 'votedIds'), false)

        if (phase === 'intro' || phase === 'prompt' || phase === 'tally' || phase === 'show' || phase === 'wrap') {
          if (phase === 'prompt') {
            assert.equal(seenQuestions.has(tv.panel.question), false)
            seenQuestions.add(tv.panel.question)
            if (t.room.getState().players.some(p => p.little)) {
              assert.equal(QUESTION_BY_TEXT.get(tv.panel.question).kids, true)
            }
          }
          // Occasional mid-game chaos in non-clean games (latecomer, leaver, skip).
          if (!cleanGame && phase === 'prompt' && rng() < 0.08 && activeTokens.size < 8 && nextJoinId <= 12) {
            const id = nextJoinId++
            if (t.join(id, { little: rng() < 0.2 }).ok) activeTokens.add(id)
          }
          if (!cleanGame && phase === 'prompt' && rng() < 0.05) {
            const host = t.room.getState().players.find(p => p.id === t.room.getState().hostId)
            if (host) t.run({ type: 'skip', tokenHash: host.tokenHash, stage: t.stage() })
            continue
          }
          const due = t.room.nextDeadline()
          assert.ok(due !== null && due >= t.now(), `missing deadline count=${count} seed=${seed}`)
          t.wait(due - t.now())
          continue
        }

        if (phase === 'vote') {
          // Simulate realistic human voting times: 3.5 s to 14.5 s (or wandering off occasionally).
          const schedule = []
          for (const n of activeTokens) {
            const view = t.phone(n)
            if (view.status !== 'playing' || !view.panel || view.panel.phase !== 'vote' || view.panel.voted) continue
            if (!cleanGame && rng() < 0.06) continue // forgets to vote this round
            const delay = Math.floor(3_500 + rng() * 10_500)
            const validIndices = view.panel.candidates
              .map((id, idx) => (id !== null ? idx : -1))
              .filter(idx => idx >= 0)
            const pick = validIndices[Math.floor(rng() * validIndices.length)]
            schedule.push({ n, delay, pick })
          }
          schedule.sort((a, b) => a.delay - b.delay)

          // Occasional leaver in chaos games (only while >= 4 players so we test continuation too, and sometimes drop to 2).
          if (!cleanGame && rng() < 0.03 && activeTokens.size > 3) {
            const arr = [...activeTokens]
            const leaver = arr[Math.floor(rng() * arr.length)]
            t.run({ type: 'leave', tokenHash: `t${leaver}` })
            activeTokens.delete(leaver)
          }

          let elapsed = 0
          for (const item of schedule) {
            if (t.tv().stage === 'results' || t.tv().panel?.phase !== 'vote') break
            const delta = Math.max(0, item.delay - elapsed)
            const due = t.room.nextDeadline()
            if (due !== null && t.now() + delta >= due) {
              t.wait(due - t.now())
              break
            }
            if (delta > 0) {
              t.wait(delta)
              elapsed += delta
            }
            if (t.tv().stage === 'results' || t.tv().panel?.phase !== 'vote') break
            if (!activeTokens.has(item.n)) continue
            t.vote(item.n, item.pick)
          }

          if (t.tv().stage !== 'results' && t.tv().panel?.phase === 'vote') {
            const due = t.room.nextDeadline()
            t.wait(Math.max(0, due - t.now()))
          }
        }
      }

      const endTv = t.tv()
      assert.equal(endTv.stage, 'results')
      if (endTv.endReason === 'completed') {
        assert.ok(endTv.moment && endTv.moment.ids.length === endTv.standings.length)
        for (const s of endTv.standings) {
          assert.equal(s.place, null)
          assert.ok(typeof s.note === 'string' && s.note.length > 0 && [...s.note].length <= MAX_NOTE_LETTERS)
          assert.ok(Number.isInteger(s.score) && s.score >= 0 && s.score <= 8)
        }
        if (cleanGame) lengths.push(t.now() - startNow)
      }
      totalGames++
    }
  }

  return { totalGames, lengths }
}

test('40 seeded games for each player count (3 to 8) always finish cleanly and land in the 3:00 to 5:00 band', () => {
  const { totalGames, lengths } = runSeededGames({ gamesPerCount: 40, chaos: true })
  assert.equal(totalGames, 240)
  const inBand = lengths.filter(ms => ms >= 180_000 && ms <= 300_000).length
  const ratio = inBand / lengths.length
  assert.ok(ratio >= 0.95, `expected >= 95% in 3:00..5:00 band, got ${(ratio * 100).toFixed(1)}% (${inBand}/${lengths.length})`)
})

test('games/table.mjs playRandomly finishes cleanly across 3 to 8 players with locks, leaves, joins, and skips', async () => {
  const folder = new URL('.', import.meta.url)
  for (let players = 3; players <= 8; players++) {
    for (let seed = 1; seed <= 10; seed++) {
      const t = await startTable({ folder, players, seed, options: { questions: 'q5' }, little: seed % 3 === 0 ? ['p2'] : [] })
      t.playRandomly(({ pick }) => ['vote', { pick: pick(8) }])
      const tv = t.view()
      assert.equal(tv.stage, 'results')
      if (tv.endReason === 'completed') {
        for (const s of tv.standings) {
          assert.equal(s.place, null)
          assert.ok(typeof s.note === 'string' && s.note.length > 0 && [...s.note].length <= MAX_NOTE_LETTERS)
        }
      }
    }
  }
})
