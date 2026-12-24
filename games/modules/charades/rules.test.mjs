import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { MAX_NOTE_LETTERS, MAX_REPLY_BYTES, MAX_VIEW_BYTES, SHORT_OF_PLAYERS_MS } from '../../module-game.mjs'
import { loadModules } from '../../modules.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { AWAY_MS, createRoom } from '../../room.mjs'
import { startTable } from '../../table.mjs'
import { makeKidsPack, mulberry32 } from '../../test-helpers.mjs'
import * as rules from './rules.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ART_DIR = join(HERE, '..', '..', 'art')
const MANIFEST = JSON.parse(readFileSync(join(HERE, 'game.json'), 'utf8'))
const WORDS_DATA = JSON.parse(readFileSync(join(HERE, 'data', 'words.json'), 'utf8'))

function makeManifest(optionOverrides = {}) {
  return {
    ...MANIFEST,
    options: MANIFEST.options.map(row => (
      Object.hasOwn(optionOverrides, row.key) ? { ...row, value: optionOverrides[row.key] } : row
    )),
  }
}

function setup({ players = 4, options = {}, data = { words: WORDS_DATA }, seed = 11, little = [] } = {}) {
  let now = 10_000
  const random = mulberry32(seed)
  const room = createRoom({
    now,
    random,
    packs: [makeKidsPack()],
    modules: [{ manifest: makeManifest(options), rules, data }],
  })
  const { code } = room.getState()
  const run = command => room.dispatch(command, now, random)
  const stage = () => room.getState().stageNumber
  const join = (n, more = {}) => run({
    type: 'join',
    code,
    tokenHash: `tok-${n}`,
    avatar: DEFAULT_AVATARS[(n - 1) % DEFAULT_AVATARS.length],
    connectionId: `conn-${n}`,
    little: little.includes(n),
    ...more,
  })
  for (let n = 1; n <= players; n++) {
    assert.ok(join(n).ok, `join player ${n}`)
  }
  const start = () => run({ type: 'start-game', tokenHash: 'tok-1', game: 'charades', stage: stage() })
  return {
    room,
    run,
    stage,
    join,
    start,
    now: () => now,
    act: (n, action, fields = {}, at = stage()) => run({ type: 'act', tokenHash: `tok-${n}`, stage: at, action, fields }),
    wait: ms => { now += ms; return run({ type: 'tick' }) },
    tv: () => room.view({ role: 'tv' }, now),
    phone: n => room.view({ role: 'player', tokenHash: `tok-${n}` }, now),
    scores: () => Object.fromEntries(room.getState().players.map(p => [p.id, p.score])),
    gameState: () => room.getState().game?.state ?? null,
    playerNum: id => Number(id.slice(1)),
  }
}

function stripPastReveal(view, secretWord) {
  if (!view || typeof view !== 'object' || !view.panel || typeof view.panel !== 'object') return view
  const { reveal, ...restPanel } = view.panel
  if (reveal) {
    assert.notEqual(reveal.word, secretWord, `reveal leaked active word "${secretWord}"`)
  }
  return { ...view, panel: restPanel }
}

function assertNoActiveSecretLeak(t, lastReply = null, lastEvents = []) {
  const gs = t.gameState()
  if (!gs || gs.done || !gs.turn) return
  const secretEntry = gs.turn.current ?? gs.turn.pendingWord
  if (!secretEntry) return
  const secretWord = secretEntry.word
  const tvBytes = JSON.stringify(stripPastReveal(t.tv(), secretWord))
  assert.equal(tvBytes.includes(secretWord), false, `TV leaked active word "${secretWord}" in phase ${gs.turn.phase}`)
  if (secretEntry.picture) {
    assert.equal(tvBytes.includes(`"picture":"${secretEntry.picture}"`), false, `TV leaked active picture "${secretEntry.picture}"`)
  }
  for (const p of t.room.getState().players) {
    if (p.id === gs.turn.actorId) continue
    const phoneView = stripPastReveal(t.room.view({ role: 'player', tokenHash: p.tokenHash }, t.now()), secretWord)
    const phoneBytes = JSON.stringify(phoneView)
    assert.equal(phoneBytes.includes(secretWord), false, `Guesser ${p.id} leaked active word "${secretWord}" in phase ${gs.turn.phase}`)
    if (secretEntry.picture) {
      assert.equal(phoneBytes.includes(`"picture":"${secretEntry.picture}"`), false, `Guesser ${p.id} leaked active picture "${secretEntry.picture}"`)
    }
  }
  if (lastReply !== null) {
    const replyBytes = JSON.stringify(lastReply)
    assert.equal(replyBytes.includes(secretWord), false, `Reply leaked active word "${secretWord}"`)
  }
  const eventBytes = JSON.stringify(lastEvents)
  assert.equal(eventBytes.includes(secretWord), false, `Events leaked active word "${secretWord}"`)
}

test('module loader accepts games/modules/charades and keeps data private', async () => {
  const { modules, rejected } = await loadModules([join(HERE, '..')])
  assert.deepEqual(rejected, [])
  const mod = modules.find(m => m.manifest.id === 'charades')
  assert.ok(mod, 'charades module should load')
  assert.equal(mod.manifest.players.min, 2)
  assert.equal(mod.manifest.players.max, 8)
  assert.equal(mod.manifest.group, 'everyone')
  assert.equal(mod.manifest.kind, 'turns')
  assert.ok(Array.isArray(mod.data.words.easy) && Array.isArray(mod.data.words.pictures))
  assert.equal(mod.files.phone.has('/games/charades/data/words.json'), false)
  assert.equal(mod.files.tv.has('/games/charades/data/words.json'), false)
  assert.equal(mod.files.phone.has('/games/charades/rules.mjs'), false)
  assert.equal(mod.files.tv.has('/games/charades/rules.mjs'), false)
  assert.equal(mod.files.phone.has('/games/charades/rules.test.mjs'), false)
  assert.ok(mod.files.phone.has('/games/charades/icon.svg'))
  assert.ok(mod.files.tv.has('/games/charades/icon.svg'))
})

test('word list has 120 unique prompts across easy/middle/hard and 17 valid kids picture keys', () => {
  const seen = new Set()
  for (const level of ['easy', 'middle', 'hard']) {
    assert.ok(Array.isArray(WORDS_DATA[level]), `missing ${level}`)
    assert.equal(WORDS_DATA[level].length, 40, `${level} should have 40 prompts`)
    for (const phrase of WORDS_DATA[level]) {
      assert.equal(typeof phrase, 'string')
      assert.ok(phrase.trim().length > 0)
      const lower = phrase.toLowerCase()
      assert.equal(seen.has(lower), false, `duplicate prompt: ${phrase}`)
      seen.add(lower)
    }
  }
  assert.equal(seen.size, 120)
  assert.equal(WORDS_DATA.pictures.length, 17)
  for (const key of WORDS_DATA.pictures) {
    assert.ok(existsSync(join(ART_DIR, `${key}.svg`)), `missing art SVG for ${key}`)
  }
})

test('turn counts follow default (2x for 2-3 players, 1x for 4-8) and explicit turns setting', () => {
  for (const [players, options, expectedTurns] of [
    [2, {}, 4],
    [3, {}, 6],
    [4, {}, 4],
    [8, {}, 8],
    [2, { turns: 'once' }, 2],
    [3, { turns: 'once' }, 3],
    [4, { turns: 'twice' }, 8],
    [8, { turns: 'twice' }, 16],
  ]) {
    const t = setup({ players, options })
    assert.ok(t.start().ok)
    assert.equal(t.tv().panel.totalTurns, expectedTurns, `players=${players} options=${JSON.stringify(options)}`)
    assert.equal(t.tv().panel.goal, 'Act it out. No talking!')
  }
})

test('ready lasts 5 s, actor sees word early, TV and guessers never see active word', () => {
  const t = setup({ players: 4 })
  assert.ok(t.start().ok)
  const tv = t.tv()
  assert.equal(tv.panel.phase, 'ready')
  assert.equal(tv.panel.actorId, 'p1')
  assert.equal(tv.timeLeftMs, rules.READY_MS)
  assert.equal(tv.panel.reveal, null)

  const actorPhone = t.phone(1).panel
  assert.equal(actorPhone.role, 'actor')
  assert.equal(actorPhone.phase, 'ready')
  assert.ok(typeof actorPhone.card.word === 'string' && actorPhone.card.word.length > 0)
  assert.equal(actorPhone.card.picture, null)

  const guesserPhone = t.phone(2).panel
  assert.equal(guesserPhone.role, 'guesser')
  assert.equal(guesserPhone.phase, 'ready')
  assertNoActiveSecretLeak(t)

  // Cannot act during ready.
  assert.equal(t.act(1, 'got-it').code, 'not-now')
  assert.equal(t.act(1, 'pass').code, 'not-now')
  assert.equal(t.act(2, 'got-it').code, 'not-you')

  // Advances to acting at 5 s with 45 s clock and keeps the same first word.
  const firstWord = actorPhone.card.word
  const readyStage = t.stage()
  t.wait(rules.READY_MS)
  assert.equal(t.stage(), readyStage + 1)
  assert.equal(t.tv().panel.phase, 'acting')
  assert.equal(t.tv().timeLeftMs, rules.TURN_MS_SHORT)
  assert.equal(t.phone(1).panel.card.word, firstWord)
  assertNoActiveSecretLeak(t)
})

test('60 s time option sets 60 s acting clock', () => {
  const t = setup({ players: 3, options: { time: 's60' } })
  t.start()
  t.wait(rules.READY_MS)
  assert.equal(t.tv().timeLeftMs, rules.TURN_MS_LONG)
  assert.equal(t.tv().panel.durationMs, rules.TURN_MS_LONG)
})

test('got-it -> pick guesser or Everyone awards +1/+1, pauses clock, reveals for exact 3 s, and blocks double taps', () => {
  const t = setup({ players: 4 })
  t.start()
  t.wait(rules.READY_MS)

  // Wait 5 s into acting, then tap Got it.
  t.wait(5_000)
  const word1 = t.phone(1).panel.card.word
  const stageBeforeGotIt = t.stage()
  const gotItRes = t.act(1, 'got-it')
  assert.equal(gotItRes.ok, true)
  assert.deepEqual(gotItRes.reply, { reply: { outcome: 'pick' } })
  assertNoActiveSecretLeak(t, gotItRes.reply, gotItRes.events)

  // Double tap on got-it with the old stage is refused (never skips a word).
  assert.equal(t.act(1, 'got-it', {}, stageBeforeGotIt).ok, true) // exact same action = idempotent replay
  assert.equal(t.act(1, 'pass', {}, stageBeforeGotIt).code, 'stale-stage')

  // During pick: clock is paused at 40 s, TV still hasn't revealed the word, actor sees guessers.
  assert.equal(t.tv().panel.phase, 'pick')
  assert.equal(t.tv().panel.clockLeftMs, 40_000)
  assert.equal(JSON.stringify(t.tv()).includes(word1), false)
  assert.deepEqual(t.phone(1).panel.guessers, ['p2', 'p3', 'p4'])
  assert.equal(t.phone(1).panel.doneWord, word1)

  // Actor cannot pick themselves or an unknown id; guessers cannot pick.
  assert.equal(t.act(1, 'pick', { guesser: 'p1' }).code, 'bad-choice')
  assert.equal(t.act(1, 'pick', { guesser: 'p9' }).code, 'bad-choice')
  assert.equal(t.act(2, 'pick', { guesser: 'p2' }).code, 'not-you')

  // Spend 2 s picking p3; clock stays paused at 40 s.
  t.wait(2_000)
  const pickStage = t.stage()
  const pickRes = t.act(1, 'pick', { guesser: 'p3' })
  assert.equal(pickRes.ok, true)
  assert.deepEqual(t.scores(), { p1: 1, p2: 0, p3: 1, p4: 0 })
  assert.equal(t.tv().panel.familyTotal, 1)
  assert.equal(t.tv().panel.phase, 'acting')
  assert.equal(t.tv().timeLeftMs, 40_000)
  assert.equal(t.stage(), pickStage + 1)

  // Fresh word dealt, different from word1, and NEVER leaked on TV or guessers!
  const word2 = t.phone(1).panel.card.word
  assert.notEqual(word2, word1)
  assertNoActiveSecretLeak(t, pickRes.reply, pickRes.events)

  // TV shows word1 for exact 3 s (2_999 ms visible, 3_000 ms gone).
  assert.equal(t.tv().panel.reveal.word, word1)
  assert.equal(t.tv().panel.reveal.outcome, 'got-it')
  assert.equal(t.tv().panel.reveal.guesserId, 'p3')
  assert.equal(t.tv().panel.reveal.showMs, 3_000)
  t.wait(2_999)
  assert.equal(t.tv().panel.reveal.word, word1)
  assert.equal(t.tv().panel.reveal.showMs, 1)
  t.wait(1)
  assert.equal(t.tv().panel.reveal, null)

  // Test "Everyone": actor +1 and all active guessers +1, familyTotal +1.
  t.act(1, 'got-it')
  const everyoneRes = t.act(1, 'pick', { guesser: 'everyone' })
  assert.equal(everyoneRes.ok, true)
  assert.deepEqual(t.scores(), { p1: 2, p2: 1, p3: 2, p4: 1 })
  assert.equal(t.tv().panel.familyTotal, 2)
  assert.equal(t.tv().panel.reveal.word, word2)
  assert.equal(t.tv().panel.reveal.guesserId, 'everyone')
  assertNoActiveSecretLeak(t)
})

test('2-player game skips unnecessary pick screen on got-it and still raises stage window', () => {
  const t = setup({ players: 2 })
  t.start()
  t.wait(rules.READY_MS)
  const word1 = t.phone(1).panel.card.word
  const st1 = t.stage()
  const res = t.act(1, 'got-it')
  assert.equal(res.ok, true)
  assert.deepEqual(res.reply, { reply: { outcome: 'got-it', guesserId: 'p2' } })
  assert.equal(t.tv().panel.phase, 'acting')
  assert.equal(t.stage(), st1 + 1)
  assert.equal(t.tv().panel.turnScore, 1)
  assert.equal(t.tv().panel.reveal.word, word1)
  assert.equal(t.tv().panel.reveal.guesserId, 'p2')
  const word2 = t.phone(1).panel.card.word
  assert.notEqual(word2, word1)
  assertNoActiveSecretLeak(t)

  // Stale tap from previous word is rejected (pass with old stage).
  assert.equal(t.act(1, 'pass', {}, st1).code, 'stale-stage')
  assert.equal(t.phone(1).panel.card.word, word2)

  // After the 3 s undo window, points commit cleanly to room scores.
  t.wait(rules.WORD_REVEAL_MS)
  assert.deepEqual(t.scores(), { p1: 1, p2: 1 })
})

test('pass is allowed twice per turn, starts fresh window, reveals passed word for 3 s, refuses third pass', () => {
  const t = setup({ players: 3 })
  t.start()
  t.wait(rules.READY_MS)

  const w1 = t.phone(1).panel.card.word
  const st1 = t.stage()
  const p1 = t.act(1, 'pass')
  assert.equal(p1.ok, true)
  assert.equal(t.stage(), st1 + 1)
  assert.equal(t.phone(1).panel.passesLeft, 1)
  assert.equal(t.tv().panel.reveal.word, w1)
  assert.equal(t.tv().panel.reveal.outcome, 'pass')
  const w2 = t.phone(1).panel.card.word
  assert.notEqual(w2, w1)
  assertNoActiveSecretLeak(t)

  // Stale double-tap with old stage cannot skip w2.
  assert.equal(t.act(1, 'got-it', {}, st1).code, 'stale-stage')

  const p2 = t.act(1, 'pass')
  assert.equal(p2.ok, true)
  assert.equal(t.phone(1).panel.passesLeft, 0)
  assert.equal(t.tv().panel.reveal.word, w2)

  // Third pass refused; word stays w3.
  const w3 = t.phone(1).panel.card.word
  assert.equal(t.act(1, 'pass').code, 'not-now')
  assert.equal(t.phone(1).panel.card.word, w3)
  assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0 })
})

test('pick timeout auto-resolves as Everyone after 8 s and never gets stuck', () => {
  const t = setup({ players: 3 })
  t.start()
  t.wait(rules.READY_MS)
  t.wait(10_000)
  const w1 = t.phone(1).panel.card.word
  t.act(1, 'got-it')
  assert.equal(t.tv().panel.phase, 'pick')

  t.wait(rules.PICK_TIMEOUT_MS)
  assert.equal(t.tv().panel.phase, 'acting')
  assert.deepEqual(t.scores(), { p1: 1, p2: 1, p3: 1 })
  assert.equal(t.tv().panel.reveal.word, w1)
  assert.equal(t.tv().panel.reveal.guesserId, 'everyone')
  assertNoActiveSecretLeak(t)
})

test('time up shows final word on TV for 3 s, then moves to next actor', () => {
  const t = setup({ players: 4 })
  t.start()
  t.wait(rules.READY_MS)
  const lastWord = t.phone(1).panel.card.word
  t.wait(rules.TURN_MS_SHORT)

  assert.equal(t.tv().panel.phase, 'turn-reveal')
  assert.equal(t.tv().timeLeftMs, rules.WORD_REVEAL_MS)
  assert.equal(t.tv().panel.reveal.word, lastWord)
  assert.equal(t.tv().panel.reveal.outcome, 'time-up')

  t.wait(rules.WORD_REVEAL_MS)
  assert.equal(t.tv().panel.phase, 'ready')
  assert.equal(t.tv().panel.actorId, 'p2')
  assert.equal(t.tv().panel.turnNumber, 2)
  assertNoActiveSecretLeak(t)
})

test('actor going away for 10 s or leaving advances to next actor and keeps already-earned points', () => {
  // Actor goes away after 10 s.
  const t = setup({ players: 4 })
  t.start()
  t.wait(rules.READY_MS)
  t.act(1, 'got-it')
  t.act(1, 'pick', { guesser: 'p2' })
  assert.deepEqual(t.scores(), { p1: 1, p2: 1, p3: 0, p4: 0 })

  t.run({ type: 'disconnect', tokenHash: 'tok-1' })
  t.wait(AWAY_MS - 1)
  assert.equal(t.tv().panel.actorId, 'p1') // still their turn before 10 s
  t.wait(1)
  assert.equal(t.tv().panel.phase, 'ready')
  assert.equal(t.tv().panel.actorId, 'p2')
  assert.deepEqual(t.scores(), { p1: 1, p2: 1, p3: 0, p4: 0 })

  // Actor comes back mid-turn and rejoins as a guesser on p2's turn!
  t.run({ type: 'connect', tokenHash: 'tok-1' })
  assert.equal(t.phone(1).panel.role, 'guesser')
  t.wait(rules.READY_MS)
  t.act(2, 'got-it')
  assert.ok(t.phone(2).panel.guessers.includes('p1'))

  // Actor leaves mid-turn -> immediately next actor, points stay!
  t.act(2, 'pick', { guesser: 'p3' })
  t.run({ type: 'leave', tokenHash: 'tok-2' })
  assert.equal(t.tv().panel.phase, 'ready')
  assert.equal(t.tv().panel.actorId, 'p3')
  assert.deepEqual(t.scores(), { p1: 1, p3: 1, p4: 0 })
})

test('latecomer waits for next turn and gets scheduled to act', () => {
  const t = setup({ players: 4 })
  t.start()
  t.wait(rules.READY_MS)

  assert.ok(t.join(5).ok)
  assert.equal(t.phone(5).panel, null) // "You're in next"
  assert.equal(t.act(5, 'got-it').code, 'not-you')
  assert.equal(t.tv().panel.totalTurns, 5) // scheduled into queue!

  // Latecomer cannot be picked during current turn.
  t.act(1, 'got-it')
  assert.equal(t.phone(1).panel.guessers.includes('p5'), false)
  assert.equal(t.act(1, 'pick', { guesser: 'p5' }).code, 'bad-choice')
  t.act(1, 'pick', { guesser: 'p2' })

  // Finish turn 1 -> p5 participates in turn 2 and eventually acts on turn 5.
  t.wait(rules.TURN_MS_SHORT + rules.WORD_REVEAL_MS)
  assert.equal(t.phone(5).panel.role, 'guesser')

  const actors = [t.tv().panel.actorId]
  while (t.tv().stage === 'playing') {
    const due = t.room.nextDeadline()
    t.wait(due - t.now())
    if (t.tv().stage === 'playing' && t.tv().panel.phase === 'ready') {
      actors.push(t.tv().panel.actorId)
    }
  }
  assert.ok(actors.includes('p5'), `latecomer p5 should get a turn to act, saw ${actors.join(',')}`)
})

test('Skip ends current turn with no new points, raises stage, and belongs to crown and owner', () => {
  const t = setup({ players: 3 })
  t.start()
  t.wait(rules.READY_MS)
  t.act(1, 'got-it')
  t.act(1, 'pick', { guesser: 'p2' })
  assert.deepEqual(t.scores(), { p1: 1, p2: 1, p3: 0 })

  const drawn = t.stage()
  assert.equal(t.run({ type: 'skip', tokenHash: 'tok-2', stage: drawn }).code, 'not-host')
  assert.equal(t.phone(1).canSkip, true)
  assert.equal(t.phone(2).canSkip, false)

  assert.ok(t.run({ type: 'skip', tokenHash: 'tok-1', stage: drawn }).ok)
  assert.equal(t.stage(), drawn + 1)
  assert.equal(t.tv().panel.phase, 'ready')
  assert.equal(t.tv().panel.actorId, 'p2')
  assert.deepEqual(t.scores(), { p1: 1, p2: 1, p3: 0 })

  // Owner skip also works.
  assert.ok(t.run({ type: 'operator-skip', stage: t.stage() }).ok)
  assert.equal(t.tv().panel.actorId, 'p3')
})

test('Little player always gets a picture even on Hard, read at turn start, and never leaks', () => {
  const t = setup({ players: 3, options: { words: 'hard' }, little: [1] })
  t.start()

  // Turn 1: p1 is Little -> gets pictured word even on Hard!
  const p1Card = t.phone(1).panel.card
  assert.equal(t.phone(1).panel.little, true)
  assert.ok(typeof p1Card.picture === 'string' && p1Card.picture.length > 0)
  assertNoActiveSecretLeak(t)

  // Crown toggles p1 little OFF mid-turn -> current turn keeps picture (read at start of round).
  assert.ok(t.run({ type: 'set-little', tokenHash: 'tok-1', targetPlayerId: 'p1', little: false }).ok)
  t.wait(rules.READY_MS)
  t.act(1, 'pass')
  assert.ok(typeof t.phone(1).panel.card.picture === 'string' && t.phone(1).panel.card.picture.length > 0)

  // Crown toggles p2 little ON before p2's turn -> p2 gets pictured words!
  assert.ok(t.run({ type: 'set-little', tokenHash: 'tok-1', targetPlayerId: 'p2', little: true }).ok)
  t.run({ type: 'skip', tokenHash: 'tok-1', stage: t.stage() })
  assert.equal(t.tv().panel.actorId, 'p2')
  assert.equal(t.phone(2).panel.little, true)
  assert.ok(typeof t.phone(2).panel.card.picture === 'string' && t.phone(2).panel.card.picture.length > 0)

  // Turn 3: p3 is NOT little -> gets Hard word with picture === null.
  t.run({ type: 'skip', tokenHash: 'tok-1', stage: t.stage() })
  assert.equal(t.tv().panel.actorId, 'p3')
  assert.equal(t.phone(3).panel.little, false)
  assert.equal(t.phone(3).panel.card.picture, null)
})

test('too few players ends kindly: at once on leave, after 30 s when away', () => {
  const t = setup({ players: 2 })
  t.start()
  t.wait(rules.READY_MS)
  t.act(1, 'got-it')
  t.wait(rules.WORD_REVEAL_MS) // commit 2-player point past 3 s undo window
  t.run({ type: 'leave', tokenHash: 'tok-2' })
  assert.equal(t.tv().stage, 'results')
  assert.equal(t.tv().endReason, 'too-few-players')
  assert.equal(t.tv().endMessage, 'Charades needs 2 players.')
  assert.equal(t.tv().standings[0].score, 1)

  const u = setup({ players: 2 })
  u.start()
  u.wait(rules.READY_MS)
  u.run({ type: 'disconnect', tokenHash: 'tok-2' })
  u.wait(AWAY_MS + SHORT_OF_PLAYERS_MS - 1)
  assert.equal(u.tv().stage, 'playing')
  u.wait(1)
  assert.equal(u.tv().stage, 'results')
  assert.equal(u.tv().endReason, 'too-few-players')
})

test('end screen shows family total first, best actor and best guesser, and shares ties cleanly', () => {
  const t = setup({ players: 3, options: { turns: 'once' } })
  t.start()

  // Turn 1 (p1 acts): p2 guesses twice -> p1 acted 2, p2 guessed 2.
  t.wait(rules.READY_MS)
  t.act(1, 'got-it'); t.act(1, 'pick', { guesser: 'p2' })
  t.act(1, 'got-it'); t.act(1, 'pick', { guesser: 'p2' })
  t.wait(rules.TURN_MS_SHORT + rules.WORD_REVEAL_MS)

  // Turn 2 (p2 acts): p3 guesses twice -> p2 acted 2 (ties p1 for best actor!), p3 guessed 2 (ties p2 for best guesser!).
  t.wait(rules.READY_MS)
  t.act(2, 'got-it'); t.act(2, 'pick', { guesser: 'p3' })
  t.act(2, 'got-it'); t.act(2, 'pick', { guesser: 'p3' })
  t.wait(rules.TURN_MS_SHORT + rules.WORD_REVEAL_MS)

  // Turn 3 (p3 acts): 0 words.
  t.wait(rules.READY_MS + rules.TURN_MS_SHORT + rules.WORD_REVEAL_MS)

  const tv = t.tv()
  assert.equal(tv.stage, 'results')
  assert.equal(tv.moment.text, '4 words guessed together!')
  assert.deepEqual(tv.moment.ids, ['p2'])
  assert.deepEqual(
    tv.standings.map(s => [s.id, s.place, s.score, s.note]),
    [
      ['p2', 1, 4, 'Best actor (2) & guesser (2)'],
      ['p1', 2, 2, 'Best actor (2)'],
      ['p3', 2, 2, 'Best guesser (2)'],
    ],
  )
  for (const s of tv.standings) {
    if (s.note) assert.ok([...s.note].length <= MAX_NOTE_LETTERS)
  }
})

test('zero-word game ends cleanly with kind family message and tied standings', () => {
  // Mixed played with 0 guesses -> suggests Easy.
  const t = setup({ players: 2, options: { turns: 'once' } })
  t.start()
  while (t.tv().stage === 'playing') {
    const due = t.room.nextDeadline()
    t.wait(due - t.now())
  }
  const tv = t.tv()
  assert.equal(tv.stage, 'results')
  assert.equal(tv.moment.text, '0 words this time — try Easy!')
  assert.deepEqual(tv.moment.ids, [])
  assert.deepEqual(tv.standings.map(s => [s.id, s.score]), [['p1', 0], ['p2', 0]])

  // Already on Easy with 0 guesses -> does NOT tell them to try Easy!
  const easy = setup({ players: 2, options: { words: 'easy', turns: 'once' } })
  easy.start()
  while (easy.tv().stage === 'playing') {
    const due = easy.room.nextDeadline()
    easy.wait(due - easy.now())
  }
  assert.equal(easy.tv().moment.text, '0 words this time — great warm-up!')

  // Every turn skipped before acting -> does NOT tell them to try Easy!
  const skipped = setup({ players: 2, options: { turns: 'once' } })
  skipped.start()
  skipped.run({ type: 'skip', tokenHash: 'tok-1', stage: skipped.stage() })
  skipped.run({ type: 'skip', tokenHash: 'tok-1', stage: skipped.stage() })
  assert.equal(skipped.tv().stage, 'results')
  assert.equal(skipped.tv().moment.text, 'No words played this round.')
})

test('8 players with longest 4-byte UTF-8 words stay well within view, reply and note byte limits', () => {
  const longWord = '🌊'.repeat(15) + 'A'.repeat(15) // 30 letters, 75 UTF-8 bytes
  const customData = {
    words: {
      pictures: ['dog'],
      easy: Array.from({ length: 10 }, (_, i) => `${longWord.slice(0, 28)}${i}`),
      middle: [],
      hard: [],
    },
  }
  const t = setup({ players: 8, data: customData, little: [1, 2, 3, 4, 5, 6, 7, 8] })
  t.start()
  t.wait(rules.READY_MS)
  const res1 = t.act(1, 'got-it')
  const res2 = t.act(1, 'pick', { guesser: 'p8' })

  const tvBytes = Buffer.byteLength(JSON.stringify(t.tv().panel), 'utf8')
  assert.ok(tvBytes <= MAX_VIEW_BYTES, `tv panel ${tvBytes} > ${MAX_VIEW_BYTES}`)
  for (let n = 1; n <= 8; n++) {
    const phoneBytes = Buffer.byteLength(JSON.stringify(t.phone(n).panel), 'utf8')
    assert.ok(phoneBytes <= MAX_VIEW_BYTES, `phone ${n} panel ${phoneBytes} > ${MAX_VIEW_BYTES}`)
  }
  assert.ok(Buffer.byteLength(JSON.stringify(res1.reply), 'utf8') <= MAX_REPLY_BYTES)
  assert.ok(Buffer.byteLength(JSON.stringify(res2.reply), 'utf8') <= MAX_REPLY_BYTES)
})

test('review #2 & #7: Oops not yet on pick restores exact word & clock; guessers never see word during pick', () => {
  const t = setup({ players: 4 })
  t.start()
  t.wait(rules.READY_MS)
  t.wait(10_000) // 35_000 ms left
  const word1 = t.phone(1).panel.card.word
  assert.ok(t.act(1, 'got-it').ok)
  assert.equal(t.tv().panel.phase, 'pick')
  assert.equal(t.tv().panel.clockLeftMs, 35_000)

  // Mutation check (#7): no guesser phone ever receives pendingWord during pick.
  for (const n of [2, 3, 4]) {
    assert.equal(JSON.stringify(t.phone(n)).includes(word1), false, `guesser p${n} saw word during pick`)
  }
  assert.equal(JSON.stringify(t.tv()).includes(word1), false, 'TV saw word during pick')

  // Wait 3 s in pick, then tap "Oops, not yet" (undo) -> exact same word, exact same 35 s clock!
  t.wait(3_000)
  const undoRes = t.act(1, 'undo')
  assert.equal(undoRes.ok, true)
  assert.equal(t.tv().panel.phase, 'acting')
  assert.equal(t.tv().panel.clockLeftMs, 35_000)
  assert.equal(t.phone(1).panel.card.word, word1)
  assert.equal(t.tv().panel.familyTotal, 0)
  assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0, p4: 0 })
})

test('review #2: 2-player 3 s Undo cancels mistaken Got it with zero points; after 3 s commits points', () => {
  // Case A: Undo within 3 s cancels points and familyTotal cleanly.
  const t = setup({ players: 2 })
  t.start()
  t.wait(rules.READY_MS)
  t.wait(5_000)
  const word1 = t.phone(1).panel.card.word
  assert.ok(t.act(1, 'got-it').ok)
  assert.ok(t.phone(1).panel.undo && t.phone(1).panel.undo.word === word1)
  assert.equal(t.tv().panel.turnScore, 1)
  t.wait(1_500)
  assert.ok(t.act(1, 'undo').ok)
  assert.equal(t.phone(1).panel.undo, null)
  assert.equal(t.tv().panel.turnScore, 0)
  assert.equal(t.tv().panel.familyTotal, 0)
  assert.equal(t.tv().panel.reveal, null)
  assert.deepEqual(t.scores(), { p1: 0, p2: 0 })

  // Case B: No undo -> after 3 s, points commit to room scores and undo is refused.
  assert.ok(t.act(1, 'got-it').ok)
  t.wait(rules.WORD_REVEAL_MS)
  assert.equal(t.phone(1).panel.undo, null)
  assert.deepEqual(t.scores(), { p1: 1, p2: 1 })
  assert.equal(t.act(1, 'undo').code, 'not-now')
})

test('review #4 & #7: away player is deferred to end of queue once, acts if back, dropped if still away', () => {
  // Returns before deferred turn -> gets to act!
  const t = setup({ players: 3, options: { turns: 'once' } })
  t.start()
  t.run({ type: 'disconnect', tokenHash: 'tok-2' })
  t.wait(AWAY_MS) // p2 is now away during p1's turn!
  assert.equal(t.room.getState().players.find(p => p.id === 'p2').away, true)

  // End p1's turn -> p2 is away, so p2 is deferred and p3 acts on Turn 2!
  t.wait(rules.READY_MS + rules.TURN_MS_SHORT - AWAY_MS + rules.WORD_REVEAL_MS)
  assert.equal(t.tv().panel.phase, 'ready')
  assert.equal(t.tv().panel.actorId, 'p3')

  // p2 comes back during p3's turn -> p2 gets their deferred turn on Turn 3!
  t.run({ type: 'connect', tokenHash: 'tok-2' })
  t.wait(rules.READY_MS + rules.TURN_MS_SHORT + rules.WORD_REVEAL_MS)
  assert.equal(t.tv().panel.phase, 'ready')
  assert.equal(t.tv().panel.actorId, 'p2')

  // Stays away through end of queue -> dropped cleanly, never given turn while away!
  const u = setup({ players: 3, options: { turns: 'once' } })
  u.start()
  u.run({ type: 'disconnect', tokenHash: 'tok-2' })
  u.wait(AWAY_MS)
  u.wait(rules.READY_MS + rules.TURN_MS_SHORT - AWAY_MS + rules.WORD_REVEAL_MS)
  assert.equal(u.tv().panel.actorId, 'p3')
  u.wait(rules.READY_MS + rules.TURN_MS_SHORT + rules.WORD_REVEAL_MS)
  assert.equal(u.tv().stage, 'results')
})

test('review #6: PAUSED is always true (clock returns exact value even after > 18 s total pick pauses)', () => {
  const t = setup({ players: 3 })
  t.start()
  t.wait(rules.READY_MS)
  t.wait(5_000) // 40_000 ms left
  // Do 4 picks of 6 s each = 24 s paused (> 18 s)
  for (let i = 0; i < 4; i++) {
    assert.ok(t.act(1, 'got-it').ok)
    assert.equal(t.tv().panel.clockLeftMs, 40_000)
    t.wait(6_000)
    assert.ok(t.act(1, 'pick', { guesser: 'p2' }).ok)
    assert.equal(t.tv().panel.clockLeftMs, 40_000, `clock should return exact 40_000 ms after pause ${i + 1}`)
  }
})

test('review #6: ends turn cleanly when under 2 s left after Got it instead of dealing an unplayable word', () => {
  // 3 players (via pick)
  const t = setup({ players: 3 })
  t.start()
  t.wait(rules.READY_MS)
  t.wait(rules.TURN_MS_SHORT - 1_500) // 1.5 s left
  const word1 = t.phone(1).panel.card.word
  assert.ok(t.act(1, 'got-it').ok)
  assert.ok(t.act(1, 'pick', { guesser: 'p2' }).ok)
  assert.equal(t.tv().panel.phase, 'turn-reveal')
  assert.equal(t.tv().panel.reveal.word, word1)
  assert.equal(t.tv().panel.reveal.outcome, 'got-it')

  // 2 players (direct got-it)
  const u = setup({ players: 2 })
  u.start()
  u.wait(rules.READY_MS)
  u.wait(rules.TURN_MS_SHORT - 1_500)
  const w = u.phone(1).panel.card.word
  assert.ok(u.act(1, 'got-it').ok)
  assert.equal(u.tv().panel.phase, 'turn-reveal')
  assert.equal(u.tv().panel.reveal.word, w)
  assert.deepEqual(u.scores(), { p1: 1, p2: 1 })
})

test('review #6: Little player deck puts animals first before static objects, and turn-reveal exposes nextActorId', () => {
  const ANIMALS = new Set(['dog', 'cat', 'fish', 'turtle', 'crab', 'chicken', 'pig', 'butterfly'])
  for (let seed = 1; seed <= 10; seed++) {
    const t = setup({ players: 2, little: [1], seed })
    t.start()
    t.wait(rules.READY_MS)
    const first8 = []
    for (let i = 0; i < 8; i++) {
      first8.push(t.phone(1).panel.card.picture)
      if (i < 7) {
        t.act(1, 'got-it')
        t.wait(rules.WORD_REVEAL_MS)
      }
    }
    for (const pic of first8) {
      assert.ok(ANIMALS.has(pic), `expected animal in first 8 Little pictures, got "${pic}" (seed=${seed})`)
    }
  }

  // turn-reveal exposes nextActorId on non-final turn, and null on final turn
  const t = setup({ players: 2, options: { turns: 'once' } })
  t.start()
  t.wait(rules.READY_MS + rules.TURN_MS_SHORT)
  assert.equal(t.tv().panel.phase, 'turn-reveal')
  assert.equal(t.tv().panel.nextActorId, 'p2')
  t.wait(rules.WORD_REVEAL_MS + rules.READY_MS + rules.TURN_MS_SHORT)
  assert.equal(t.tv().panel.phase, 'turn-reveal')
  assert.equal(t.tv().panel.nextActorId, null)
})

test('all guessers going away during pick auto-resolves without getting stuck', () => {
  const t = setup({ players: 3 })
  t.start()
  t.wait(rules.READY_MS)
  t.act(1, 'got-it')
  assert.equal(t.tv().panel.phase, 'pick')
  assert.deepEqual(t.phone(1).panel.guessers, ['p2', 'p3'])

  t.run({ type: 'disconnect', tokenHash: 'tok-2' })
  t.run({ type: 'disconnect', tokenHash: 'tok-3' })
  // After 8 s pick timeout or 10 s away, game moves cleanly forward without hanging.
  t.wait(AWAY_MS)
  assert.equal(t.tv().panel.phase, 'acting')
  assert.equal(t.scores().p1, 1)

  // Also verify leaving mid-pick when another guesser goes away first.
  const u = setup({ players: 3 })
  u.start()
  u.wait(rules.READY_MS)
  u.act(1, 'got-it')
  u.run({ type: 'leave', tokenHash: 'tok-3' })
  assert.equal(u.tv().panel.phase, 'pick')
  assert.deepEqual(u.phone(1).panel.guessers, ['p2'])
  assert.ok(u.act(1, 'pick', { guesser: 'p2' }).ok)
  assert.deepEqual(u.scores(), { p1: 1, p2: 1 })
})

test('removed player is never left in standings or moment ids, and leaving on last turn ends cleanly', () => {
  const t = setup({ players: 3, options: { turns: 'once' } })
  t.start()
  t.wait(rules.READY_MS)
  t.act(1, 'got-it'); t.act(1, 'pick', { guesser: 'p2' })
  t.run({ type: 'skip', tokenHash: 'tok-1', stage: t.stage() }) // p2
  t.run({ type: 'skip', tokenHash: 'tok-1', stage: t.stage() }) // p3 (last turn)
  assert.equal(t.tv().panel.actorId, 'p3')

  // Remove p2 (who scored!) and have p3 leave on the last turn -> only p1 left -> too-few-players, p2 absent.
  assert.ok(t.run({ type: 'operator-remove', targetPlayerId: 'p2', stage: t.stage() }).ok)
  assert.equal(t.tv().stage, 'playing')
  t.run({ type: 'leave', tokenHash: 'tok-3' })
  assert.equal(t.tv().stage, 'results')
  assert.equal(t.tv().standings.some(s => s.id === 'p2'), false)

  // 4 players, last turn actor leaves -> 3 remain -> game finishes normally with results!
  const u = setup({ players: 4, options: { turns: 'once' } })
  u.start()
  u.run({ type: 'skip', tokenHash: 'tok-1', stage: u.stage() }) // p2
  u.run({ type: 'skip', tokenHash: 'tok-1', stage: u.stage() }) // p3
  u.run({ type: 'skip', tokenHash: 'tok-1', stage: u.stage() }) // p4 (last turn)
  assert.equal(u.tv().panel.actorId, 'p4')
  u.run({ type: 'leave', tokenHash: 'tok-4' })
  assert.equal(u.tv().stage, 'results')
  assert.equal(u.tv().endReason, 'completed')
  assert.equal(u.tv().standings.some(s => s.id === 'p4'), false)
})

test('early end (too-few-players) reports the game so far for remaining seats only, or null when nothing scored', () => {
  // 1) Leave after scoring: leaver is omitted, remaining seat gets place 1 and its note.
  const left = setup({ players: 3, options: { turns: 'once' } })
  left.start()
  left.wait(rules.READY_MS)
  assert.ok(left.act(1, 'got-it').ok)
  assert.ok(left.act(1, 'pick', { guesser: 'p2' }).ok)
  assert.ok(left.act(1, 'got-it').ok)
  assert.ok(left.act(1, 'pick', { guesser: 'p2' }).ok)
  // p3 leaves (still 2 players), then p1 (the actor) leaves -> only p2 remains -> too-few-players!
  assert.ok(left.run({ type: 'leave', tokenHash: 'tok-3' }).ok)
  assert.ok(left.run({ type: 'leave', tokenHash: 'tok-1' }).ok)
  const leftTv = left.tv()
  assert.equal(leftTv.stage, 'results')
  assert.equal(leftTv.endReason, 'too-few-players')
  assert.equal(leftTv.moment.text, '2 words guessed so far!')
  assert.deepEqual(leftTv.moment.ids, ['p2'])
  assert.equal(leftTv.standings.length, 1)
  assert.equal(leftTv.standings[0].id, 'p2')
  assert.equal(leftTv.standings[0].place, 1)
  assert.equal(leftTv.standings[0].score, 2)
  assert.equal(leftTv.standings[0].note, 'Best guesser (2)')

  // 2) 30 s away after scoring: both seats remain, both get places & notes.
  const away = setup({ players: 2, options: { turns: 'once' } })
  away.start()
  away.wait(rules.READY_MS)
  assert.ok(away.act(1, 'got-it').ok)
  away.wait(rules.WORD_REVEAL_MS) // commits 2-player point
  assert.ok(away.run({ type: 'disconnect', tokenHash: 'tok-2' }).ok)
  away.wait(AWAY_MS)
  away.wait(SHORT_OF_PLAYERS_MS)
  const awayTv = away.tv()
  assert.equal(awayTv.stage, 'results')
  assert.equal(awayTv.endReason, 'too-few-players')
  assert.equal(awayTv.moment.text, '1 word guessed so far!')
  assert.deepEqual(awayTv.moment.ids, ['p1', 'p2'])
  assert.deepEqual(
    awayTv.standings.map(s => [s.id, s.place, s.score, s.note]),
    [
      ['p1', 1, 1, 'Best actor (1)'],
      ['p2', 1, 1, 'Best guesser (1)'],
    ],
  )

  // 3) Leave with 0 committed points (including inside uncommitted 2-player undo window) -> moment is null.
  const none = setup({ players: 2 })
  none.start()
  none.wait(rules.READY_MS)
  assert.ok(none.act(1, 'got-it').ok) // uncommitted pendingUndo
  assert.ok(none.run({ type: 'leave', tokenHash: 'tok-2' }).ok)
  assert.equal(none.tv().stage, 'results')
  assert.equal(none.tv().endReason, 'too-few-players')
  assert.equal(none.tv().moment, null)
  assert.deepEqual(none.tv().standings.map(s => [s.id, s.score]), [['p1', 0]])
})

test('used list prevents repeats all evening, records only shown words, and recycles oldest first', async () => {
  // 1) Normal words across consecutive games via t.again(), verifying only shown words are recorded.
  const t = await startTable({
    folder: new URL('.', import.meta.url),
    players: 3,
    seed: 17,
    options: { words: 'easy', turns: 'once' },
  })
  const shownGame1 = new Set()
  const record = () => {
    const tv = t.tv()
    if (tv.phase === 'ready' || tv.phase === 'acting') {
      const card = t.phone(tv.actorId)?.card
      if (card) shownGame1.add(card.word)
    }
  }
  record() // Turn 1 word 1
  // Enter acting, tap got-it, then undo on pick: must not add extra used ids!
  t.waitForDeadline()
  assert.ok(t.act('p1', 'got-it').ok)
  assert.equal(t.room.getState().used.charades.ids.length, 1)
  assert.ok(t.act('p1', 'undo').ok)
  assert.equal(t.room.getState().used.charades.ids.length, 1)
  // Pass once -> draws word 2
  assert.ok(t.act('p1', 'pass').ok)
  record()
  assert.equal(t.room.getState().used.charades.ids.length, 2)
  // End Game 1 early by skipping remaining turns -> only 4 words shown total (2 for p1, 1 for p2, 1 for p3)
  t.skip(); record()
  t.skip(); record()
  t.skip()
  assert.equal(t.view().stage, 'results')
  assert.equal(t.room.getState().used.charades.ids.length, shownGame1.size)

  // Play through all 40 Easy words -> next 40 must come from unused Middle words (neighbouring level!), never repeating Easy!
  const easySet = new Set(WORDS_DATA.easy)
  const middleSet = new Set(WORDS_DATA.middle)
  const allShownWords = new Set(shownGame1)
  while (allShownWords.size < WORDS_DATA.easy.length) {
    t.again()
    while (t.view().stage === 'playing') {
      const card = t.phone(t.tv().actorId)?.card
      if (card) {
        assert.equal(allShownWords.has(card.word), false, `Easy word "${card.word}" repeated before all 40 Easy words were used`)
        assert.ok(easySet.has(card.word), `expected Easy word before Easy ran out, got "${card.word}"`)
        allShownWords.add(card.word)
      }
      t.skip()
    }
  }
  // Now Easy is exhausted: next words MUST come from unused Middle words (not repeats!)
  t.again()
  let middleCount = 0
  while (t.view().stage === 'playing') {
    const card = t.phone(t.tv().actorId)?.card
    if (card) {
      assert.equal(allShownWords.has(card.word), false, `word "${card.word}" repeated instead of drawing unused neighbouring level`)
      assert.ok(middleSet.has(card.word), `expected unused Middle word after Easy ran out, got "${card.word}"`)
      allShownWords.add(card.word)
      middleCount++
    }
    t.skip()
  }
  assert.equal(middleCount, 3)

  // Verify Hard also falls back to unused Middle words before repeating, and recycling uses oldest-first once ALL levels run out.
  const smallData = {
    words: {
      pictures: ['dog', 'cat'],
      easy: ['Easy A', 'Easy B'],
      middle: ['Mid A', 'Mid B'],
      hard: ['Hard A', 'Hard B'],
    },
  }
  const hardT = setup({ players: 2, options: { words: 'hard', turns: 'once' }, data: smallData, seed: 31 })
  assert.ok(hardT.start().ok)
  hardT.wait(rules.READY_MS)
  const drawn = [hardT.phone(1).panel.card.word]
  for (let i = 0; i < 6; i++) {
    assert.ok(hardT.act(1, 'got-it').ok)
    drawn.push(hardT.phone(1).panel.card.word)
  }
  // Words 0..1 are Hard, words 2..3 are Middle (neighbouring!), words 4..5 are Easy, word 6 recycles oldest Hard!
  assert.equal(smallData.words.hard.includes(drawn[0]), true)
  assert.equal(smallData.words.hard.includes(drawn[1]), true)
  assert.equal(smallData.words.middle.includes(drawn[2]), true)
  assert.equal(smallData.words.middle.includes(drawn[3]), true)
  assert.equal(smallData.words.easy.includes(drawn[4]), true)
  assert.equal(smallData.words.easy.includes(drawn[5]), true)
  assert.equal(new Set(drawn.slice(0, 6)).size, 6, 'all 6 words across levels must appear before any repeat')
  assert.equal(drawn[6], drawn[0], 'recycling after all levels are used must start from the oldest word')

  // 2) Little pictures also honor evening used list across t.again()!
  const littleTable = await startTable({
    folder: new URL('.', import.meta.url),
    players: 2,
    seed: 23,
    options: { turns: 'once' },
    little: ['p1', 'p2'],
  })
  const firstGamePics = new Set()
  while (littleTable.view().stage === 'playing') {
    const tv = littleTable.tv()
    const card = littleTable.phone(tv.actorId)?.card
    if (card?.picture) firstGamePics.add(card.picture)
    littleTable.skip()
  }
  assert.equal(firstGamePics.size, 2)
  littleTable.again()
  const secondGamePics = new Set()
  while (littleTable.view().stage === 'playing') {
    const tv = littleTable.tv()
    const card = littleTable.phone(tv.actorId)?.card
    if (card?.picture) secondGamePics.add(card.picture)
    littleTable.skip()
  }
  assert.equal(secondGamePics.size, 2)
  for (const pic of secondGamePics) {
    assert.equal(firstGamePics.has(pic), false, `Little picture "${pic}" repeated across consecutive games`)
  }
})

test('long 60-letter prompts and frozen loadWords()-shaped data (under data.words or data.charades) work cleanly', () => {
  const longPrompts = Array.from({ length: 16 }, (_, i) =>
    `Acting out a very long living room charade prompt number ${String(i + 1).padStart(2, '0')}`,
  )
  // Every prompt exceeds 40 chars (up to 60), exercising the short-id hash fallback.
  assert.ok(longPrompts.every(p => p.length > 40 && p.length <= 60))
  const frozenWords = Object.freeze({
    pictures: Object.freeze(['dog', 'cat']),
    easy: Object.freeze(longPrompts),
    middle: Object.freeze(longPrompts.map(p => `${p}!`.slice(0, 60))),
    hard: Object.freeze(longPrompts.map(p => `${p}?`.slice(0, 60))),
  })

  for (const data of [{ words: frozenWords }, { charades: frozenWords }]) {
    const t = setup({ players: 2, options: { words: 'easy', turns: 'once' }, data })
    assert.ok(t.start().ok)
    const usedIds = t.room.getState().used.charades.ids
    assert.equal(usedIds.length, 1)
    assert.ok(usedIds[0].length >= 1 && usedIds[0].length <= 40)
  }
})

test('re-check #2: skipping a pending 2-player word removes it from familyTotal and results', () => {
  // Normal completion after skipping a pending word: familyTotal stays 0.
  const t = setup({ players: 2, options: { turns: 'once' } })
  t.start()
  t.wait(rules.READY_MS)
  assert.ok(t.act(1, 'got-it').ok)
  assert.equal(t.tv().panel.familyTotal, 1)
  // Skip within 3 s undo window -> pending word was never committed, so familyTotal drops back to 0!
  assert.ok(t.run({ type: 'skip', tokenHash: 'tok-1', stage: t.stage() }).ok)
  assert.equal(t.tv().panel.familyTotal, 0)
  assert.deepEqual(t.scores(), { p1: 0, p2: 0 })
  // Finish remaining turn with 0 guesses -> results must NOT claim "1 word guessed together!"
  t.run({ type: 'skip', tokenHash: 'tok-1', stage: t.stage() })
  assert.equal(t.tv().stage, 'results')
  assert.equal(t.tv().moment.text, '0 words this time — try Easy!')

  // Early leave right after skipping a pending word -> moment must be null, NOT "1 word guessed so far!"
  const early = setup({ players: 2, options: { turns: 'once' } })
  early.start()
  early.wait(rules.READY_MS)
  assert.ok(early.act(1, 'got-it').ok)
  assert.ok(early.run({ type: 'skip', tokenHash: 'tok-1', stage: early.stage() }).ok)
  assert.ok(early.run({ type: 'leave', tokenHash: 'tok-2' }).ok)
  assert.equal(early.tv().stage, 'results')
  assert.equal(early.tv().endReason, 'too-few-players')
  assert.equal(early.tv().moment, null)
})

test('re-check #5 & smaller: normal guesses record used (2p & 3+p), Little keeps pictures after 3+p guess, 3p+1 away still shows picker', async () => {
  // 1) 3-player normal guess (got-it -> pick) records the newly dealt word in `used` and never repeats it next game.
  const t3 = await startTable({ folder: new URL('.', import.meta.url), players: 3, seed: 51, options: { turns: 'once' } })
  t3.waitForDeadline() // ready -> acting
  assert.equal(t3.room.getState().used.charades.ids.length, 1)
  assert.ok(t3.act('p1', 'got-it').ok)
  assert.equal(t3.room.getState().used.charades.ids.length, 1)
  assert.ok(t3.act('p1', 'pick', { guesser: 'p2' }).ok)
  assert.equal(t3.room.getState().used.charades.ids.length, 2, '3+ player pick must mark newly dealt word as used')
  const dealtAfterPick = t3.phone('p1').card.word
  assert.ok(t3.room.getState().used.charades.ids[1].includes(dealtAfterPick.toLowerCase().slice(0, 12)))

  // 2) 2-player normal guess (got-it) records the newly dealt word in `used`.
  const t2 = await startTable({ folder: new URL('.', import.meta.url), players: 2, seed: 53, options: { turns: 'once' } })
  t2.waitForDeadline()
  assert.equal(t2.room.getState().used.charades.ids.length, 1)
  assert.ok(t2.act('p1', 'got-it').ok)
  assert.equal(t2.room.getState().used.charades.ids.length, 2, '2-player got-it must mark newly dealt word as used')
  const dealt2p = t2.phone('p1').card.word
  assert.ok(t2.room.getState().used.charades.ids[1].includes(dealt2p.toLowerCase().slice(0, 12)))

  // 3) Little player STILL gets a picture after a guess with 3+ players (got-it -> pick)!
  const little3 = setup({ players: 3, options: { words: 'hard', turns: 'once' }, little: [1], seed: 55 })
  little3.start()
  little3.wait(rules.READY_MS)
  const pic1 = little3.phone(1).panel.card.picture
  assert.ok(pic1 !== null)
  assert.ok(little3.act(1, 'got-it').ok)
  assert.equal(little3.tv().panel.phase, 'pick')
  assert.ok(little3.act(1, 'pick', { guesser: 'p2' }).ok)
  assert.equal(little3.phone(1).panel.little, true)
  assert.ok(little3.phone(1).panel.card.picture !== null, 'Little player must still get a picture after 3+ player pick')
  assert.notEqual(little3.phone(1).panel.card.picture, pic1)
  assert.equal(little3.tv().panel.reveal.picture, pic1)

  // 4) 3 players with 1 away: tapping Got it MUST still show the picker (both guessers selectable)!
  const away3 = setup({ players: 3, options: { turns: 'once' }, seed: 57 })
  away3.start()
  away3.run({ type: 'disconnect', tokenHash: 'tok-3' })
  away3.wait(AWAY_MS) // p3 is now away while acting!
  assert.equal(away3.room.getState().players.find(p => p.id === 'p3').away, true)
  assert.ok(away3.act(1, 'got-it').ok)
  assert.equal(away3.tv().panel.phase, 'pick', '3 players with 1 away must still show the picker')
  assert.deepEqual(away3.phone(1).panel.guessers, ['p2', 'p3'])
  assert.ok(away3.act(1, 'pick', { guesser: 'p3' }).ok)
  assert.deepEqual(away3.scores(), { p1: 1, p2: 0, p3: 1 })
})

test('PR #123 55-picture words shape loads cleanly as-is with active pictures before static objects', () => {
  const pics55 = [
    'dog', 'cat', 'fish', 'turtle', 'crab', 'chicken', 'pig', 'butterfly',
    'elephant', 'lion', 'monkey', 'frog', 'penguin', 'dinosaur', 'duck', 'bunny',
    'gecko', 'deer', 'shark', 'octopus', 'jellyfish', 'bee', 'spider', 'ladybug', 'caterpillar',
    'robot', 'ghost', 'dragon', 'pirate', 'princess', 'mermaid',
    'jump-rope', 'surfing', 'basketball', 'soccer', 'bowling',
    'guitar', 'drums', 'piano', 'trumpet',
    'airplane', 'helicopter', 'bicycle', 'skateboard', 'pinata', 'kite',
    'banana', 'coconut', 'house', 'tree', 'boat', 'car', 'ball', 'shoe', 'umbrella',
  ]
  const staticSet = new Set(['banana', 'coconut', 'house', 'tree', 'boat', 'car', 'ball', 'shoe', 'umbrella'])
  const t = setup({
    players: 2,
    little: [1],
    seed: 61,
    data: { words: { ...WORDS_DATA, pictures: pics55 } },
  })
  assert.ok(t.start().ok)
  t.wait(rules.READY_MS)
  const seen = [t.phone(1).panel.card.picture]
  for (let i = 0; i < 54; i++) {
    assert.ok(t.act(1, 'got-it').ok)
    seen.push(t.phone(1).panel.card.picture)
  }
  assert.equal(new Set(seen).size, 55, 'all 55 pictures must be dealt without repeat')
  // First 46 must all be active animals/characters/actions/instruments, last 9 static objects!
  assert.equal(seen.slice(0, 46).some(k => staticSet.has(k)), false)
  assert.equal(seen.slice(46).every(k => staticSet.has(k)), true)
  const usedIds = t.room.getState().used.charades.ids
  assert.equal(usedIds.length, 55)
  assert.ok(usedIds.every(id => id.length >= 1 && id.length <= 40))
})

test('exhausting the 17-word Little picture pool reshuffles cleanly with no immediate back-to-back repeat', () => {
  const t = setup({ players: 2, little: [1, 2] })
  t.start()
  t.wait(rules.READY_MS)
  let prev = t.phone(1).panel.card.word
  const seen = new Set([prev])
  for (let i = 0; i < 30; i++) {
    assert.ok(t.act(1, 'got-it').ok)
    const next = t.phone(1).panel.card.word
    assert.ok(t.phone(1).panel.card.picture !== null)
    assert.notEqual(next, prev, `word "${next}" repeated back-to-back on step ${i}`)
    seen.add(next)
    prev = next
  }
  assert.equal(seen.size, 17, 'all 17 pictured words should appear before reshuffling')
})

// Reusable seeded simulator for both the repo's 40-game check and the 2,000-game proof.
export function simulateSeededGame({ players, seed, options = {}, littleMask = 0, withTrouble = false }) {
  const random = mulberry32(seed)
  const little = []
  for (let n = 1; n <= players; n++) {
    if ((littleMask >> (n - 1)) & 1) little.push(n)
  }
  const t = setup({ players, options, seed, little })
  assert.ok(t.start().ok)

  const turnLengths = []
  let currentTurnStart = t.now()
  let currentTurnSkippedOrAborted = false
  let lastTurnNumber = 1
  let steps = 0

  while (t.tv().stage === 'playing') {
    steps++
    assert.ok(steps < 5000, `game stuck (players=${players}, seed=${seed})`)
    assertNoActiveSecretLeak(t)

    const tv = t.tv().panel
    if (tv.turnNumber !== lastTurnNumber) {
      if (!currentTurnSkippedOrAborted) turnLengths.push(t.now() - currentTurnStart)
      currentTurnStart = t.now()
      currentTurnSkippedOrAborted = false
      lastTurnNumber = tv.turnNumber
    }

    const actorNum = t.playerNum(tv.actorId)
    if (tv.phase === 'ready') {
      // Occasional latecomer in trouble mode.
      if (withTrouble && players < 8 && tv.turnNumber === 1 && random() < 0.15 && t.room.getState().players.length === players) {
        t.join(players + 1)
      }
      t.wait(t.room.nextDeadline() - t.now())
      continue
    }

    if (tv.phase === 'acting') {
      const timeLeft = t.room.nextDeadline() - t.now()
      // Realistic acting time per word: 5 s to 16 s.
      const thinkMs = Math.floor(5_000 + random() * 11_000)
      if (thinkMs >= timeLeft) {
        t.wait(timeLeft)
      } else {
        t.wait(thinkMs)
        if (t.tv().stage !== 'playing' || t.tv().panel.phase !== 'acting') continue
        const roll = random()
        if (withTrouble && roll < 0.03 && t.room.getState().players.length > 2) {
          currentTurnSkippedOrAborted = true
          t.run({ type: 'disconnect', tokenHash: `tok-${actorNum}` })
          t.wait(AWAY_MS)
          t.run({ type: 'connect', tokenHash: `tok-${actorNum}` })
        } else if (roll < 0.22 && t.phone(actorNum).panel.passesLeft > 0) {
          const res = t.act(actorNum, 'pass')
          assert.equal(res.ok, true)
          assertNoActiveSecretLeak(t, res.reply, res.events)
        } else {
          const res = t.act(actorNum, 'got-it')
          assert.equal(res.ok, true)
          assertNoActiveSecretLeak(t, res.reply, res.events)
        }
      }
      continue
    }

    if (tv.phase === 'pick') {
      const pickMs = Math.floor(800 + random() * 2_200)
      const timeLeft = t.room.nextDeadline() - t.now()
      if (pickMs >= timeLeft) {
        t.wait(timeLeft)
      } else {
        t.wait(pickMs)
        if (t.tv().stage !== 'playing' || t.tv().panel.phase !== 'pick') continue
        const guessers = t.phone(actorNum).panel.guessers
        const choice = random() < 0.15 || guessers.length === 0
          ? 'everyone'
          : guessers[Math.floor(random() * guessers.length)]
        const res = t.act(actorNum, 'pick', { guesser: choice })
        assert.equal(res.ok, true)
        assertNoActiveSecretLeak(t, res.reply, res.events)
      }
      continue
    }

    // turn-reveal
    t.wait(t.room.nextDeadline() - t.now())
  }

  if (!currentTurnSkippedOrAborted) turnLengths.push(t.now() - currentTurnStart)
  const finalTv = t.tv()
  assert.equal(finalTv.stage, 'results')
  assert.ok(finalTv.moment && finalTv.moment.text.length > 0 && [...finalTv.moment.text].length <= MAX_NOTE_LETTERS)
  // Verify room scores match standings exactly.
  const scoreMap = t.scores()
  for (const entry of finalTv.standings) {
    assert.equal(entry.score, scoreMap[entry.id])
  }
  return { turnLengths, finalTv }
}

test('40 seeded games for every player count (2 to 8): always finishes, zero leaks, 95%+ turns in 45-75 s', () => {
  const wordsModes = ['easy', 'mixed', 'hard']
  for (let players = 2; players <= 8; players++) {
    let totalTurns = 0
    let inBand = 0
    for (let i = 0; i < 40; i++) {
      const words = wordsModes[i % wordsModes.length]
      const littleMask = i % 5 === 0 ? 1 : (i % 7 === 0 ? (1 << players) - 1 : 0)
      const withTrouble = i % 8 === 0
      const { turnLengths } = simulateSeededGame({
        players,
        seed: players * 10_000 + i + 1,
        options: { words },
        littleMask,
        withTrouble,
      })
      for (const ms of turnLengths) {
        totalTurns++
        if (ms >= 45_000 && ms <= 75_000) inBand++
      }
    }
    const pct = totalTurns > 0 ? inBand / totalTurns : 1
    assert.ok(pct >= 0.95, `players=${players}: only ${(pct * 100).toFixed(1)}% of turns in 45-75 s`)
  }
})

test('games/table.mjs chaos fuzz across 2 to 8 players: random locks, leaves, joins, skips, and taps always finish cleanly', async () => {
  const folder = new URL('.', import.meta.url)
  for (let players = 2; players <= 8; players++) {
    for (let seed = 1; seed <= 10; seed++) {
      const t = await startTable({
        folder,
        players,
        seed: players * 100 + seed,
        little: seed % 2 === 0 ? ['p1'] : [],
      })
      t.playRandomly(({ id, pick, chance }) => {
        const panel = t.phone(id)
        if (panel && panel.role === 'actor' && panel.phase === 'pick') {
          const list = panel.guessers || []
          const guesser = chance(0.25) || list.length === 0 ? 'everyone' : list[pick(list.length)]
          return ['pick', { guesser }]
        }
        return chance(0.3) ? ['pass', {}] : ['got-it', {}]
      })
      const finalTv = t.view()
      assert.equal(finalTv.stage, 'results')
    }
  }
})
