// Rules, secrecy, anti-gaming, contract, edge-case, and 40-seeded-game tests for Photo Reveal (`photo`).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateSvg } from '../../content.mjs'
import { MAX_VIEW_BYTES } from '../../module-game.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModule, loadModules } from '../../modules.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { createRoom } from '../../room.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import * as rules from './rules.mjs'
import {
  GUESS_STEPS,
  INTRO_MS,
  KIND_PROMPTS,
  LITTLE_POINTS,
  MAX_PHOTO_NAME_LETTERS,
  POINTS,
  REVEAL_MS,
  REVEAL_STEP,
  STEP_MS,
  checkPhotos,
  usablePhotos,
} from './rules.mjs'
import { SAMPLE_PHOTOS } from './sample-photos.test.mjs'

const DIR = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '')
const PACK = { id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }

let cachedModule = null
async function getModule() {
  if (!cachedModule) cachedModule = await loadModule(DIR, 'photo')
  return cachedModule
}

// Plays Photo Reveal through the real room + moduleGame contract, passing `photos` explicitly
// through `start({ ..., photos })` (mirroring how p7.22 passes live photos).
async function startPhoto({
  players = 4,
  seed = 1,
  options = {},
  little = [],
  photos = SAMPLE_PHOTOS,
  names = {},
} = {}) {
  const mod = await getModule()
  const manifest = {
    ...mod.manifest,
    needs: [],
    options: mod.manifest.options.map(row => ({ ...row, value: options[row.key] ?? row.value })),
  }
  const wrappedRules = {
    ...mod.rules,
    start: args => mod.rules.start({ ...args, photos }),
  }
  const random = mulberry32(seed * 104_729)
  let now = 1_000
  let joined = 0
  const room = createRoom({
    now,
    random,
    packs: [PACK],
    modules: [{ ...mod, manifest, rules: wrappedRules }],
  })
  const token = id => `token-${id}`
  const seats = () => room.getState().players
  const run = command => room.dispatch(command, now)

  function join(extra = {}) {
    const id = `p${++joined}`
    const avatar = DEFAULT_AVATARS.find(key => !seats().some(seat => seat.avatar === key))
    const res = run({
      type: 'join',
      code: room.getState().code,
      tokenHash: token(id),
      avatar,
      little: little.includes(id),
      ...extra,
    })
    if (!res.ok) throw new Error(res.code)
    if (names[id]) {
      const renamed = run({ type: 'set-name', tokenHash: token(id), name: names[id] })
      if (!renamed.ok) throw new Error(renamed.code)
    }
    return id
  }

  for (let i = 0; i < players; i++) join()
  const started = run({ type: 'start-game', tokenHash: token('p1'), game: 'photo', stage: room.getState().stageNumber })
  if (!started.ok) throw new Error(`Could not start: ${started.code}`)

  const wait = ms => { now += ms; return run({ type: 'tick' }) }
  const waitForDeadline = () => wait(Math.max(0, room.nextDeadline() - now))
  const act = (id, action, fields = {}, stage = room.getState().stageNumber) => {
    const res = run({ type: 'act', tokenHash: token(id), stage, action, fields })
    return res.ok ? { ok: true, reply: res.reply.reply, events: res.events } : { ok: false, code: res.code }
  }
  const view = id => room.view(id ? { role: 'player', tokenHash: token(id) } : { role: 'tv' }, now)
  const tv = () => view().panel
  const phone = id => view(id).panel
  const state = () => room.getState().game?.state ?? null
  const skip = (by = 'owner') => run(by === 'crown'
    ? { type: 'skip', tokenHash: token(room.getState().hostId), stage: room.getState().stageNumber }
    : { type: 'operator-skip', stage: room.getState().stageNumber })
  const leave = id => run({ type: 'leave', tokenHash: token(id) })
  const remove = id => run({ type: 'operator-remove', targetPlayerId: id, stage: room.getState().stageNumber })
  const lock = id => run({ type: 'disconnect', tokenHash: token(id) })
  const unlock = id => run({ type: 'connect', tokenHash: token(id) })
  const setLittle = (targetId, flag) => run({
    type: 'set-little',
    tokenHash: token(room.getState().hostId),
    targetPlayerId: targetId,
    little: flag,
  })
  const rightIndexOf = id => {
    const p = phone(id)
    const answer = state().roundData.name.normalize('NFC').toLowerCase()
    return p.choices.findIndex(c => c.normalize('NFC').toLowerCase() === answer)
  }

  return {
    room, run, join, act, view, tv, phone, state, wait, waitForDeadline,
    skip, leave, remove, lock, unlock, setLittle, rightIndexOf,
    now: () => now,
    players: () => seats().map(seat => seat.id),
    scores: () => Object.fromEntries(seats().map(seat => [seat.id, seat.score])),
  }
}

function makePhotoSet(countsByName, kind = 'person') {
  const list = []
  let seq = 1
  for (const [name, count] of Object.entries(countsByName)) {
    for (let i = 0; i < count; i++) {
      list.push({ id: `ph${String(seq++).padStart(4, '0')}`, kind, name, year: 2020 })
    }
  }
  return list
}

test('module manifest, SVGs, asset boundaries, checkPhotos, and kindly refusing when no list is passed', async () => {
  const mod = await getModule()
  const { modules, rejected } = await loadModules([MODULES_DIR, SAMPLES_DIR])
  assert.deepEqual(rejected, [])
  assert.ok(modules.some(m => m.manifest.id === 'photo'))
  assert.equal(mod.manifest.id, 'photo')
  assert.deepEqual(mod.manifest.needs, ['photos'])
  assert.deepEqual(mod.manifest.players, { min: 1, max: 8 })
  assert.deepEqual(mod.manifest.server, [])

  // Drawn test photos are served ONLY to the TV, never to phones.
  for (const route of mod.files.phone.keys()) {
    assert.equal(route.includes('/cards/'), false, `phone must not serve ${route}`)
  }
  for (const photo of SAMPLE_PHOTOS) {
    assert.ok(mod.files.tv.has(`/games/photo/cards/${photo.id}.svg`), `missing drawn card for ${photo.id}`)
    assert.equal(photo.id.toLowerCase().includes(photo.name.split(' ')[0].toLowerCase()), false, 'id must be opaque')
    assert.equal(photo.id.toLowerCase().includes(photo.kind), false, 'id must not reveal kind')
  }

  // Every SVG passes the strict content validator.
  for (const file of ['icon.svg', ...SAMPLE_PHOTOS.map(p => `cards/${p.id}.svg`)]) {
    const check = validateSvg(readFileSync(join(DIR, file)))
    assert.equal(check.ok, true, `${file}: ${check.reason}`)
  }

  // checkPhotos(list, now) contract shared with Guess the Year.
  assert.deepEqual(checkPhotos(null, 1_000), { ok: false, reason: 'no-photos' })
  assert.deepEqual(checkPhotos([], 1_000), { ok: false, reason: 'no-photos' })
  assert.deepEqual(checkPhotos(SAMPLE_PHOTOS.slice(0, 3), 1_000), { ok: false, reason: 'too-few-answers' })
  assert.deepEqual(checkPhotos(SAMPLE_PHOTOS, 1_000), { ok: true, reason: null })

  // With no `photos` list (null or omitted), start refuses kindly without throwing!
  const noList = await startPhoto({ players: 2, photos: null })
  assert.equal(noList.view().stage, 'results')
  assert.equal(noList.view().moment.text, 'Not enough photos to play yet')

  const seats = [{ id: 'p1', connected: true, away: false, little: false, crown: true }]
  const omitted = rules.start({ seats, options: {}, now: 1_000, random: mulberry32(1) })
  assert.equal(omitted.state.phase, 'over')
  assert.equal(rules.finished(omitted.state).moment.text, 'Not enough photos to play yet')

  const tooFew = await startPhoto({ players: 2, photos: SAMPLE_PHOTOS.slice(0, 3) })
  assert.equal(tooFew.view().stage, 'results')
  assert.equal(tooFew.view().moment.text, 'Not enough photos to play yet')

  // Passing photos ONLY via `data.photos` (ignoring `photos`) also refuses kindly.
  const ignoredData = rules.start({ seats, options: {}, data: { photos: SAMPLE_PHOTOS }, now: 1_000, random: mulberry32(1) })
  assert.equal(ignoredData.state.phase, 'over')
  assert.ok(rules.finished(ignoredData.state).moment.text.length > 0)

  // Real room currently blocks starting until p7.22 provides live photos.
  const room = createRoom({ now: 1_000, random: mulberry32(1), packs: [PACK], modules: [mod] })
  room.dispatch({ type: 'join', code: room.getState().code, tokenHash: 't1', avatar: DEFAULT_AVATARS[0] }, 1_000)
  const res = room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'photo', stage: room.getState().stageNumber }, 1_000)
  assert.equal(res.ok, false)
  assert.equal(res.code, 'needs-photos')
})

test('same-kind distractors, kind-specific wording, case/NFC deduplication, and 80-letter name cap', async () => {
  // Removal #1 regression: names differing only by capitals or Unicode NFC/NFD must count as ONE answer!
  const dupCases = [
    { id: 'd1', kind: 'person', name: 'Captain Koa', year: 2020 },
    { id: 'd2', kind: 'person', name: 'captain koa', year: 2021 },
    { id: 'd3', kind: 'person', name: 'CAPTAIN KOA', year: 2022 },
    { id: 'd4', kind: 'person', name: 'Jos\u00e9', year: 2020 }, // NFC
    { id: 'd5', kind: 'person', name: 'Jose\u0301', year: 2021 }, // NFD
    { id: 'd6', kind: 'person', name: 'Auntie Tala', year: 2022 },
  ]
  assert.deepEqual(checkPhotos(dupCases, 1_000), { ok: false, reason: 'too-few-answers' })
  assert.equal(usablePhotos(dupCases).length, 0)

  // Adding a 4th distinct person makes the kind usable, and no choice list ever contains duplicate names.
  const fourDistinct = [...dupCases, { id: 'd7', kind: 'person', name: 'Uncle Bo', year: 2023 }]
  assert.deepEqual(checkPhotos(fourDistinct, 1_000), { ok: true, reason: null })
  const tDup = await startPhoto({ players: 2, photos: fourDistinct, options: { photos: 'p5' } })
  tDup.wait(INTRO_MS)
  const normalizedChoices = tDup.phone('p1').choices.map(c => c.normalize('NFC').toLowerCase())
  assert.equal(new Set(normalizedChoices).size, 4)

  // Kind-specific wording ("Who is it?", "Where is it?", "What's the event?") across all three kinds.
  for (const [kind, expectedPrompt] of Object.entries(KIND_PROMPTS)) {
    const subset = SAMPLE_PHOTOS.filter(p => p.kind === kind)
    const tk = await startPhoto({ players: 1, photos: subset, options: { photos: 'p5' } })
    tk.wait(INTRO_MS)
    assert.equal(tk.tv().prompt, expectedPrompt)
    assert.equal(tk.phone('p1').prompt, expectedPrompt)
    const allowed = new Set(subset.map(p => p.name))
    for (const c of tk.phone('p1').choices) assert.ok(allowed.has(c))
  }

  // Long 1,500-letter photo names are safely cut to 80 letters so views never exceed 6 KiB.
  const hugeNames = Array.from({ length: 6 }, (_, i) => ({
    id: `huge${i}`,
    kind: 'place',
    name: `Spot ${i + 1} ${'A'.repeat(1_500)}`,
    year: 2020,
  }))
  const tHuge = await startPhoto({ players: 4, photos: hugeNames, options: { photos: 'p5' } })
  tHuge.wait(INTRO_MS)
  for (const choice of tHuge.phone('p1').choices) {
    assert.ok([...choice].length <= MAX_PHOTO_NAME_LETTERS)
  }
  assert.ok(Buffer.byteLength(JSON.stringify(tHuge.phone('p1')), 'utf8') < MAX_VIEW_BYTES)
})

test('4 guessing steps (0..3), sharp step 4 ONLY at reveal, points scale, early reveal, no change of mind', async () => {
  const t = await startPhoto({ players: 3, options: { photos: 'p5' } })
  assert.equal(t.tv().phase, 'intro')
  t.wait(INTRO_MS)
  assert.equal(t.tv().phase, 'blur')
  assert.equal(t.tv().photoStep, 0)
  assert.equal(t.tv().stepCount, GUESS_STEPS)
  assert.equal(t.tv().pointsNow, POINTS[0])

  // Step through all 4 guessing steps without answering -> photoStep must NEVER reach 4 during blur!
  const seenBlurSteps = [t.tv().photoStep]
  const roundStage = t.room.getState().stageNumber
  for (let i = 1; i < GUESS_STEPS; i++) {
    t.wait(STEP_MS)
    assert.equal(t.tv().phase, 'blur')
    assert.equal(t.room.getState().stageNumber, roundStage, 'clarity ticks keep stageNumber stable')
    seenBlurSteps.push(t.tv().photoStep)
  }
  assert.deepEqual(seenBlurSteps, [0, 1, 2, 3])
  assert.equal(seenBlurSteps.includes(REVEAL_STEP), false, 'sharp step 4 must never leave server during blur')

  // One more step tick enters reveal with photoStep === 4.
  t.wait(STEP_MS)
  assert.equal(t.tv().phase, 'reveal')
  assert.equal(t.tv().photoStep, REVEAL_STEP)

  // Round 2: test scoring across steps + no change of mind + early reveal when all answered.
  t.wait(REVEAL_MS)
  assert.equal(t.tv().phase, 'blur')
  assert.equal(t.tv().round, 2)

  const p1Right = t.rightIndexOf('p1')
  const firstReply = t.act('p1', 'pick', { choice: p1Right })
  assert.equal(firstReply.ok, true)
  assert.deepEqual(firstReply.reply, { choice: p1Right, step: 0 })
  assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0 }, 'points stay hidden until reveal')
  assert.equal(t.act('p1', 'pick', { choice: (p1Right + 1) % 4 }).code, 'already')

  t.wait(STEP_MS * 2) // step 2
  assert.equal(t.tv().photoStep, 2)
  assert.equal(t.act('p2', 'pick', { choice: t.rightIndexOf('p2') }).ok, true)

  t.wait(STEP_MS) // step 3
  assert.equal(t.tv().photoStep, 3)
  assert.equal(t.act('p3', 'pick', { choice: (t.rightIndexOf('p3') + 1) % 4 }).ok, true)

  // Everyone answered -> jumps straight to reveal!
  assert.equal(t.tv().phase, 'reveal')
  assert.equal(t.tv().photoStep, REVEAL_STEP)
  assert.deepEqual(t.scores(), { p1: POINTS[0], p2: POINTS[2], p3: 0 })
  assert.deepEqual(t.tv().winners, [
    { id: 'p1', step: 0, points: POINTS[0] },
    { id: 'p2', step: 2, points: POINTS[2] },
  ])
  assert.equal(t.act('p1', 'pick', { choice: 0 }).code, 'not-now')
})

test('zero secret leakage in any byte sent to TV, phones, replies, or events before reveal', async () => {
  const t = await startPhoto({ players: 4, little: ['p4'], options: { photos: 'p5' } })
  const forbiddenFields = /"(?:rightIndex|right|correct|year|winners|roundPoints|kind)"\s*:/

  const assertNoLeaks = (label) => {
    const tvBytes = JSON.stringify(t.view())
    const round = t.state().roundData
    assert.equal(forbiddenFields.test(tvBytes), false, `${label}: forbidden field on TV`)
    if (round) {
      assert.ok(t.tv().photoStep < REVEAL_STEP, `${label}: sharp photo leaked on TV`)
      assert.equal(tvBytes.includes(round.name), false, `${label}: TV leaked answer name`)
      for (const c of round.choices) {
        assert.equal(tvBytes.includes(c), false, `${label}: TV leaked choice text ${c}`)
      }
    }
    for (const id of t.players()) {
      const pView = t.view(id)
      const pBytes = JSON.stringify(pView)
      assert.equal(forbiddenFields.test(pBytes), false, `${label}: forbidden field on ${id}`)
      assert.equal(pBytes.includes('"photoId"'), false, `${label}: phone ${id} saw photoId`)
      if (round && pView.panel) {
        const panelWithoutChoices = JSON.stringify({ ...pView.panel, choices: [] })
        assert.equal(panelWithoutChoices.includes(round.name), false, `${label}: ${id} panel leaked answer outside choices`)
        assert.equal(pBytes.includes(round.photoId), false, `${label}: ${id} leaked opaque photoId`)
      }
    }
  }

  assertNoLeaks('intro')
  t.wait(INTRO_MS)
  for (let step = 0; step < GUESS_STEPS; step++) {
    assertNoLeaks(`blur step ${step}`)
    if (step === 1) {
      const res = t.act('p1', 'pick', { choice: t.rightIndexOf('p1') })
      assert.equal(forbiddenFields.test(JSON.stringify(res.reply)), false)
      assert.equal(JSON.stringify(res.reply).includes(t.state().roundData.name), false)
      assert.equal(forbiddenFields.test(JSON.stringify(res.events)), false)
      assertNoLeaks('after p1 pick')
    }
    if (step < GUESS_STEPS - 1) t.wait(STEP_MS)
  }

  // Statistical uniformity: right choice index is unbiased across 0..3 (normal) and 0..1 (Little).
  const normalHits = [0, 0, 0, 0]
  const littleHits = [0, 0]
  for (let seed = 1; seed <= 200; seed++) {
    const u = await startPhoto({ players: 2, little: ['p2'], seed, options: { photos: 'p5' } })
    u.wait(INTRO_MS)
    normalHits[u.rightIndexOf('p1')]++
    littleHits[u.rightIndexOf('p2')]++
  }
  for (const count of normalHits) assert.ok(count >= 30 && count <= 70, `biased 4-choice order: ${normalHits}`)
  for (const count of littleHits) assert.ok(count >= 75 && count <= 125, `biased 2-choice order: ${littleHits}`)
})

test('Little player: 2 choices from the same 4, at most 3 pts, read per round, never marked on TV', async () => {
  const t = await startPhoto({ players: 2, little: ['p2'], options: { photos: 'p8' } })
  t.wait(INTRO_MS)

  // TV view never contains any little flag.
  assert.equal(JSON.stringify(t.view()).includes('little'), false)
  assert.equal(t.phone('p1').choices.length, 4)
  assert.equal(t.phone('p2').choices.length, 2)
  assert.equal(t.act('p2', 'pick', { choice: 2 }).code, 'bad-choice')
  assert.equal(t.act('p2', 'pick', { choice: 3 }).code, 'bad-choice')

  // Removal #7 regression: Little player's wrong choice ALWAYS comes from the round's 4 choices!
  for (let seed = 1; seed <= 60; seed++) {
    const u = await startPhoto({ players: 2, little: ['p2'], seed, options: { photos: 'p5' } })
    u.wait(INTRO_MS)
    const four = new Set(u.phone('p1').choices)
    for (const c of u.phone('p2').choices) {
      assert.ok(four.has(c), `Little choice "${c}" was outside the 4 choices`)
    }
  }

  // Turning off Little mid-round does not change round 1; takes effect on round 2.
  assert.equal(t.setLittle('p2', false).ok, true)
  assert.equal(t.phone('p2').choices.length, 2)
  t.act('p1', 'pick', { choice: t.rightIndexOf('p1') })
  t.act('p2', 'pick', { choice: t.rightIndexOf('p2') })
  assert.deepEqual(t.scores(), { p1: POINTS[0], p2: LITTLE_POINTS[0] })
  assert.ok(LITTLE_POINTS[0] <= 3)

  t.wait(REVEAL_MS)
  assert.equal(t.phone('p2').choices.length, 4)
})

test('regressions for all 8 untested removals: leavers in winners/ending, skip, away, all-away, total cap', async () => {
  // Removal #2: a leaver does NOT stay in "Who got it when" (`winners`), neither if leaving before
  // reveal nor if leaving during reveal.
  const tLeave = await startPhoto({ players: 3, options: { photos: 'p5' } })
  tLeave.wait(INTRO_MS)
  tLeave.act('p1', 'pick', { choice: tLeave.rightIndexOf('p1') })
  tLeave.act('p2', 'pick', { choice: tLeave.rightIndexOf('p2') })
  tLeave.leave('p1') // p1 answered right, then left before reveal!
  tLeave.act('p3', 'pick', { choice: (tLeave.rightIndexOf('p3') + 1) % 4 })
  assert.equal(tLeave.tv().phase, 'reveal')
  assert.deepEqual(tLeave.tv().winners.map(w => w.id), ['p2'], 'leaver must not appear in winners')
  assert.deepEqual(tLeave.phone('p2').winners.map(w => w.id), ['p2'])
  tLeave.leave('p2') // p2 leaves during reveal -> immediately gone from visible winners too!
  assert.deepEqual(tLeave.tv().winners, [])

  // Removal #3: a leaver's points (even leaving right before the last round finishes) NEVER shape the ending!
  const tEnd = await startPhoto({ players: 3, options: { photos: 'p5' } })
  tEnd.wait(INTRO_MS)
  for (let r = 1; r <= 5; r++) {
    tEnd.act('p1', 'pick', { choice: tEnd.rightIndexOf('p1') })
    if (r === 5) {
      // p1 got all 5 rounds right (and early!), then leaves before round 5 reveals while p2 & p3 have 0!
      tEnd.leave('p1')
      tEnd.act('p2', 'pick', { choice: (tEnd.rightIndexOf('p2') + 1) % 4 })
      tEnd.act('p3', 'pick', { choice: (tEnd.rightIndexOf('p3') + 1) % 4 })
    } else {
      tEnd.act('p2', 'pick', { choice: (tEnd.rightIndexOf('p2') + 1) % 4 })
      tEnd.act('p3', 'pick', { choice: (tEnd.rightIndexOf('p3') + 1) % 4 })
    }
    tEnd.wait(REVEAL_MS)
  }
  assert.equal(tEnd.view().stage, 'results')
  assert.equal(tEnd.view().moment.text, 'Tough photos this round!', 'leaver must not decide closing line')

  // Removal #4: Skip gives 0 points AND names NO ONE as right on TV or phone.
  const tSkip = await startPhoto({ players: 2, options: { photos: 'p5' } })
  tSkip.wait(INTRO_MS)
  tSkip.act('p1', 'pick', { choice: tSkip.rightIndexOf('p1') })
  assert.equal(tSkip.skip('crown').ok, true)
  assert.equal(tSkip.tv().phase, 'reveal')
  assert.equal(tSkip.tv().skipped, true)
  assert.deepEqual(tSkip.tv().winners, [])
  assert.deepEqual(tSkip.tv().points, {})
  assert.equal(tSkip.phone('p1').gotRight, false)
  assert.equal(tSkip.phone('p1').earned, 0)
  assert.deepEqual(tSkip.phone('p1').winners, [])
  assert.equal(tSkip.scores().p1, 0)

  // Removal #5: Away people are NOT put in a new round when it starts.
  const tAway = await startPhoto({ players: 2, options: { photos: 'p5' } })
  tAway.wait(INTRO_MS)
  tAway.lock('p2')
  tAway.wait(10_000) // p2 becomes away during round 1
  tAway.act('p1', 'pick', { choice: tAway.rightIndexOf('p1') }) // immediately reveals round 1
  assert.equal(tAway.tv().phase, 'reveal')
  tAway.wait(REVEAL_MS) // round 2 starts while p2 is still away!
  assert.equal(tAway.tv().phase, 'blur')
  assert.equal(tAway.tv().round, 2)
  assert.deepEqual(tAway.state().roundData.who, ['p1'], 'away player must not be placed in round 2')
  assert.equal(tAway.phone('p2'), null)
  tAway.act('p1', 'pick', { choice: tAway.rightIndexOf('p1') })
  assert.equal(tAway.tv().phase, 'reveal', 'p1 alone finishes round 2 without waiting for away p2')

  // Removal #6: When ALL players are away as a round starts (e.g. solo player locks during reveal),
  // the round falls back to all seats so they can play as soon as they reconnect instead of running for nobody!
  const tSoloAway = await startPhoto({ players: 1, options: { photos: 'p5' } })
  tSoloAway.wait(INTRO_MS)
  tSoloAway.lock('p1')
  tSoloAway.wait(10_000) // p1 is now away (still inside 30 s grace window before too-few-players)
  for (let i = 0; i < 6 && tSoloAway.tv().round < 2; i++) tSoloAway.waitForDeadline()
  assert.equal(tSoloAway.view().stage, 'playing')
  assert.equal(tSoloAway.tv().round, 2)
  assert.deepEqual(tSoloAway.state().roundData.who, ['p1'], 'round must not start for nobody when all are away')
  tSoloAway.unlock('p1')
  assert.notEqual(tSoloAway.phone('p1'), null, 'reconnecting solo player plays round 2 immediately')
  assert.equal(tSoloAway.act('p1', 'pick', { choice: tSoloAway.rightIndexOf('p1') }).ok, true)
})

test('live photo removal: active photo, distractor-only name, reveal photo, and total lowered (Removal #8)', () => {
  const seats = [
    { id: 'p1', connected: true, away: false, little: false, crown: true },
    { id: 'p2', connected: true, away: false, little: false, crown: false },
  ]
  const random = mulberry32(42)
  let now = 1_000
  let state = rules.start({ seats, options: { photos: 'p8' }, photos: SAMPLE_PHOTOS, now, random }).state
  assert.equal(state.total, 8)

  // Enter round 1.
  now += INTRO_MS
  state = rules.advance(state, { seats, now, random }).state
  const firstId = state.roundData.photoId

  // 1) Active photo removed during blur -> dropped without points and replaced at same round number.
  const rightIdx = state.roundData.choices.findIndex(c => c === state.roundData.name)
  state = rules.act(state, { seats, player: seats[0], action: { type: 'pick', choice: rightIdx }, now }).state
  const withoutFirst = SAMPLE_PHOTOS.filter(p => p.id !== firstId)
  const replaced = rules.photos(state, { photos: withoutFirst, seats, now: now + 500, random })
  assert.equal(replaced.points, undefined, 'dropped round awards no points')
  assert.equal(replaced.window, true)
  assert.equal(replaced.state.phase, 'blur')
  assert.equal(replaced.state.round, 1)
  assert.notEqual(replaced.state.roundData.photoId, firstId)
  assert.deepEqual(replaced.state.roundData.answers, {})

  // 2) Hidden distractor-only photo whose name is currently a button -> round is ALSO replaced immediately!
  const shownWrongName = replaced.state.roundData.choices.find(c => c !== replaced.state.roundData.name)
  const withoutShownWrong = withoutFirst.filter(p => p.name !== shownWrongName)
  const replacedForWrong = rules.photos(replaced.state, { photos: withoutShownWrong, seats, now: now + 800, random })
  assert.equal(replacedForWrong.window, true, 'hiding a shown wrong-choice name replaces the round')
  assert.equal(replacedForWrong.state.phase, 'blur')
  assert.equal(replacedForWrong.state.round, 1)
  assert.equal(replacedForWrong.state.roundData.choices.includes(shownWrongName), false)

  // 3) Removal #8 regression: removing unused photos lowers `total` immediately!
  const keptKind = replacedForWrong.state.roundData.kind
  const slimPool = withoutShownWrong.filter(p => p.kind === keptKind)
  const lowered = rules.photos(replacedForWrong.state, { photos: slimPool, seats, now: now + 1_000, random })
  assert.ok(lowered.state.total < 8, `expected total < 8 after removing other kinds, got ${lowered.state.total}`)
  assert.equal(rules.tv(lowered.state, { seats }).pill, `Photo 1 of ${lowered.state.total}`)

  // 4) Active photo removed during reveal -> advances immediately off the hidden photo!
  const secondId = lowered.state.roundData.photoId
  const r2Idx = lowered.state.roundData.choices.findIndex(c => c === lowered.state.roundData.name)
  const s1 = rules.act(lowered.state, { seats, player: seats[0], action: { type: 'pick', choice: r2Idx }, now: now + 1_200 }).state
  const rev = rules.act(s1, { seats, player: seats[1], action: { type: 'pick', choice: r2Idx }, now: now + 1_300 })
  assert.equal(rev.state.phase, 'reveal')
  const afterRevealRemove = rules.photos(rev.state, {
    photos: slimPool.filter(p => p.id !== secondId),
    seats,
    now: now + 1_500,
    random,
  })
  assert.notEqual(afterRevealRemove.state.roundData?.photoId, secondId)

  // 5) Deleting ALL remaining photos ends the game kindly.
  const emptyEnd = rules.photos(rev.state, { photos: [], seats, now: now + 2_000, random })
  assert.equal(emptyEnd.state.phase, 'over')
  assert.ok(rules.finished(emptyEnd.state).moment.text.length > 0)
})

test('latecomer, away & back, ties, 1p/8p, and longest 4-byte UTF-8 names under 6 KiB', async () => {
  // Latecomer waits for next round; disconnect/reconnect keeps pick; ties share 1st place.
  const t = await startPhoto({ players: 2, options: { photos: 'p5' } })
  assert.equal(t.skip('crown').ok, true)
  const p3 = t.join()
  assert.equal(t.phone(p3), null)
  assert.equal(t.act(p3, 'pick', { choice: 0 }).code, 'not-you')

  const pick1 = t.rightIndexOf('p1')
  t.act('p1', 'pick', { choice: pick1 })
  t.lock('p1')
  t.wait(2_000)
  t.unlock('p1')
  assert.equal(t.phone('p1').picked, pick1)
  t.act('p2', 'pick', { choice: t.rightIndexOf('p2') })
  assert.equal(t.tv().phase, 'reveal')
  assert.equal(t.view('p1').canSkip, false)
  assert.equal(t.skip('owner').ok, false)

  t.wait(REVEAL_MS)
  assert.notEqual(t.phone(p3), null, 'latecomer plays from round 2')
  for (let i = 0; i < 40 && t.view().stage === 'playing'; i++) t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
  assert.equal(t.view().standings[0].place, 1)
  assert.equal(t.view().standings[1].place, 1)
  assert.equal(t.view().standings[2].place, 3)

  // 1-player solo game works start to finish.
  const solo = await startPhoto({ players: 1, options: { photos: 'p5' } })
  solo.wait(INTRO_MS)
  for (let r = 1; r <= 5; r++) {
    solo.act('p1', 'pick', { choice: solo.rightIndexOf('p1') })
    solo.wait(REVEAL_MS)
  }
  assert.equal(solo.view().stage, 'results')
  assert.equal(solo.scores().p1, 5 * POINTS[0])

  // 8 players with max 4-byte UTF-8 names and 80-letter 4-byte photo names stay under 6 KiB.
  const u4 = '\u{20000}'
  const names = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i + 1}`, `${u4.repeat(11)}${i + 1}`]))
  const longPhotos = Array.from({ length: 16 }, (_, i) => ({
    id: `lp${String(i).padStart(4, '0')}`,
    kind: 'place',
    name: `${u4.repeat(70)} P${i + 1}`,
    year: 2015 + (i % 8),
  }))
  const eight = await startPhoto({ players: 8, options: { photos: 'p12' }, photos: longPhotos, names })
  eight.wait(INTRO_MS)
  for (const id of eight.players()) {
    assert.ok(Buffer.byteLength(JSON.stringify(eight.tv()), 'utf8') < MAX_VIEW_BYTES)
    assert.ok(Buffer.byteLength(JSON.stringify(eight.phone(id)), 'utf8') < MAX_VIEW_BYTES)
    eight.act(id, 'pick', { choice: eight.rightIndexOf(id) })
  }
  assert.equal(eight.tv().phase, 'reveal')
  assert.ok(Buffer.byteLength(JSON.stringify(eight.tv()), 'utf8') < MAX_VIEW_BYTES)
  assert.ok(Buffer.byteLength(JSON.stringify(eight.phone('p1')), 'utf8') < MAX_VIEW_BYTES)
})

test('anti-gaming: reviewer trick players (unseen-first & most-common) lose to waiting until sure across every photo set', async () => {
  // Exact photo sets from the review table, plus the 4-people-1-photo-each edge case.
  const photoSets = [
    ['4 people, 3 photos each', makePhotoSet({ A: 3, B: 3, C: 3, D: 3 })],
    ['6 people, 5 photos each', makePhotoSet({ A: 5, B: 5, C: 5, D: 5, E: 5, F: 5 })],
    ['8 people, 3 photos each', makePhotoSet({ A: 3, B: 3, C: 3, D: 3, E: 3, F: 3, G: 3, H: 3 })],
    ['5 people 12/6/4/2/1', makePhotoSet({ A: 12, B: 6, C: 4, D: 2, E: 1 })],
    ['4 people, 1 photo each', makePhotoSet({ A: 1, B: 1, C: 1, D: 1 })],
  ]

  const GAMES = 300
  for (const [label, photos] of photoSets) {
    const freq = new Map()
    for (const p of photos) freq.set(p.name, (freq.get(p.name) ?? 0) + 1)

    let unseenPts = 0
    let commonPts = 0
    let comboPts = 0
    let patientPts = 0
    let littleUnseenPts = 0
    let littlePatientPts = 0
    let roundsPlayed = 0

    for (let seed = 1; seed <= GAMES; seed++) {
      const rng = mulberry32(seed * 7919)
      const t = await startPhoto({
        players: 6,
        little: ['p5', 'p6'],
        seed,
        photos,
        options: { photos: 'p8' },
      })
      const seenAnswers = new Set()
      t.wait(INTRO_MS)

      while (t.view().stage === 'playing') {
        roundsPlayed++
        const choices = t.phone('p1').choices
        const littleChoices = t.phone('p5').choices

        // Trick 1 (p1): tap a name that hasn't been an answer yet at step 0.
        const unseenIdx = choices
          .map((name, i) => ({ i, unseen: !seenAnswers.has(name) }))
          .filter(x => x.unseen)
        const p1Pick = unseenIdx.length > 0
          ? unseenIdx[Math.floor(rng() * unseenIdx.length)].i
          : Math.floor(rng() * choices.length)
        t.act('p1', 'pick', { choice: p1Pick })

        // Trick 2 (p2): always tap the most common name in the photo set at step 0.
        let bestFreq = -1
        let bestCommon = []
        choices.forEach((name, i) => {
          const f = freq.get(name) ?? 0
          if (f > bestFreq) { bestFreq = f; bestCommon = [i] }
          else if (f === bestFreq) bestCommon.push(i)
        })
        t.act('p2', 'pick', { choice: bestCommon[Math.floor(rng() * bestCommon.length)] })

        // Trick 3 (p3): combine both — most common among unseen answers at step 0.
        const pool3 = unseenIdx.length > 0 ? unseenIdx.map(x => x.i) : choices.map((_, i) => i)
        let bestComboFreq = -1
        let bestCombo = []
        for (const i of pool3) {
          const f = freq.get(choices[i]) ?? 0
          if (f > bestComboFreq) { bestComboFreq = f; bestCombo = [i] }
          else if (f === bestComboFreq) bestCombo.push(i)
        }
        t.act('p3', 'pick', { choice: bestCombo[Math.floor(rng() * bestCombo.length)] })

        // Trick 4 (p5, Little): unseen-first at step 0 with 2 choices.
        const lUnseen = littleChoices.map((name, i) => ({ i, unseen: !seenAnswers.has(name) })).filter(x => x.unseen)
        const p5Pick = lUnseen.length > 0
          ? lUnseen[Math.floor(rng() * lUnseen.length)].i
          : Math.floor(rng() * littleChoices.length)
        t.act('p5', 'pick', { choice: p5Pick })

        // Patient players (p4 regular, p6 Little): wait until step 3 (sure) and pick right.
        t.wait(STEP_MS * (GUESS_STEPS - 1))
        t.act('p4', 'pick', { choice: t.rightIndexOf('p4') })
        t.act('p6', 'pick', { choice: t.rightIndexOf('p6') })

        seenAnswers.add(t.tv().name)
        t.wait(REVEAL_MS)
      }

      const s = t.scores()
      unseenPts += s.p1
      commonPts += s.p2
      comboPts += s.p3
      patientPts += s.p4
      littleUnseenPts += s.p5
      littlePatientPts += s.p6
    }

    const avg = n => n / roundsPlayed
    assert.ok(avg(unseenPts) < avg(patientPts) - 0.35,
      `${label}: unseen-first (${avg(unseenPts).toFixed(2)}) too close to patient (${avg(patientPts).toFixed(2)})`)
    assert.ok(avg(commonPts) < avg(patientPts) - 0.35,
      `${label}: most-common (${avg(commonPts).toFixed(2)}) too close to patient (${avg(patientPts).toFixed(2)})`)
    assert.ok(avg(comboPts) < avg(patientPts) - 0.35,
      `${label}: combo trick (${avg(comboPts).toFixed(2)}) too close to patient (${avg(patientPts).toFixed(2)})`)
    assert.ok(avg(littleUnseenPts) < avg(littlePatientPts) - 0.3,
      `${label}: little unseen (${avg(littleUnseenPts).toFixed(2)}) too close to little patient (${avg(littlePatientPts).toFixed(2)})`)
  }
})

test('40 seeded games for every player count (1 to 8) always end with valid points and no leaks', async () => {
  const optionsCycle = ['p5', 'p8', 'p12']
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= 40; seed++) {
      const rng = mulberry32((players * 1000 + seed) * 31_337)
      const little = players >= 3 && seed % 3 === 0 ? ['p2'] : []
      const t = await startPhoto({
        players,
        seed,
        little,
        options: { photos: optionsCycle[seed % optionsCycle.length] },
      })
      for (let step = 0; t.room.getState().status === 'playing'; step++) {
        assert.ok(step < 2_500, `stuck game: players=${players} seed=${seed}`)
        const list = t.players()
        const id = list[Math.floor(rng() * list.length)]
        if (rng() < 0.2) t.waitForDeadline()
        else t.wait(Math.floor(rng() * 3_500))
        if (t.room.getState().status !== 'playing') break

        if (t.tv().phase === 'blur') {
          assert.ok(t.tv().photoStep < REVEAL_STEP)
          assert.equal(JSON.stringify(t.tv()).includes(t.state().roundData.name), false)
        }
        const roll = rng()
        if (roll < 0.02) {
          const seat = t.room.getState().players.find(p => p.id === id)
          if (seat) (seat.connected ? t.lock : t.unlock)(id)
        } else if (roll < 0.026 && list.length > 1) {
          t.leave(id)
        } else if (roll < 0.036 && list.length < 8) {
          t.join()
        } else if (roll < 0.048) {
          t.skip()
        } else {
          t.act(id, 'pick', { choice: Math.floor(rng() * 4) })
        }
      }
      assert.equal(t.view().stage, 'results')
    }
  }
})

test('contract b5f4ef2: finished({ early: true }) summarizes scores so far, and evening `used` avoids repeats', async () => {
  const seats = [
    { id: 'p1', connected: true, away: false, little: false, crown: true },
    { id: 'p2', connected: true, away: false, little: false, crown: false },
  ]
  const rng = mulberry32(99)
  let s = rules.start({ seats, options: { photos: 'p5' }, photos: SAMPLE_PHOTOS, used: [], now: 1_000, random: rng }).state
  // Early end before anyone scored returns null (shows just the scores so far).
  assert.equal(rules.finished(s, { seats, early: true }), null)

  // Play 1 round so p1 scores, then ask finished({ early: true }).
  const r1 = rules.advance(s, { seats, now: 1_000 + INTRO_MS, random: rng })
  assert.ok(Array.isArray(r1.used) && r1.used.length === 1, 'round start remembers shown photo id')
  const shownId = r1.used[0]
  const rightIdx = r1.state.roundData.choices.findIndex(c => c === r1.state.roundData.name)
  const a1 = rules.act(r1.state, { seats, player: seats[0], action: { type: 'pick', choice: rightIdx }, now: 7_000 })
  const a2 = rules.act(a1.state, { seats, player: seats[1], action: { type: 'pick', choice: (rightIdx + 1) % 4 }, now: 7_100 })
  assert.equal(a2.state.phase, 'reveal')
  assert.equal(rules.finished(a2.state, { seats, early: false }), null)
  assert.deepEqual(rules.finished(a2.state, { seats, early: true }), { moment: { text: 'Sharpest eyes so far!' } })
  // If p1 left before early end, p1 is excluded from early moment.
  assert.equal(rules.finished(a2.state, { seats: [seats[1]], early: true }), null)

  // Evening `used`: passing 8 previously shown ids into a second game draws fresh photos first.
  const usedIds = SAMPLE_PHOTOS.filter(p => p.kind === 'person').slice(0, 2).map(p => p.id)
  const g2 = rules.start({ seats, options: { photos: 'p5' }, photos: SAMPLE_PHOTOS, used: usedIds, now: 20_000, random: rng }).state
  const g2r1 = rules.advance(g2, { seats, now: 20_000 + INTRO_MS, random: rng })
  assert.equal(usedIds.includes(g2r1.state.roundData.photoId), false, 'fresh photos drawn before repeating evening used')
})

test('panel files satisfy phone module, ES5 TV, textContent-only, contain framing, and scoped CSS rules', async () => {
  const mod = await getModule()
  const text = asset => asset.bytes.toString('utf8')
  const all = [...mod.files.phone, ...mod.files.tv]
  for (const [path, asset] of all.filter(([name]) => name.endsWith('.js'))) {
    assert.doesNotMatch(text(asset), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/, `${path}: textContent only`)
  }
  for (const [path, asset] of [...mod.files.phone].filter(([name]) => name.endsWith('.js'))) {
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--input-type=module', '--check', '-'], { input: text(asset), stdio: 'pipe' }), path)
  }
  for (const [path, asset] of [...mod.files.tv].filter(([name]) => name.endsWith('.js'))) {
    const code = text(asset).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")
    assert.doesNotMatch(code, /\b(?:const|let|class|async|await)\b|=>|`/, `${path}: the TV browser is old`)
  }
  for (const [path, asset] of all.filter(([name]) => name.endsWith('.css'))) {
    const css = text(asset).replace(/\/\*[\s\S]*?\*\//g, '')
    const selectors = css.replace(/@[^{]+\{/g, '').match(/[^{}]+(?=\{)/g) ?? []
    for (const selector of selectors.flatMap(list => list.split(',')).map(part => part.trim())) {
      assert.ok(selector.startsWith('.game-photo') || /^(from|to|\d+%)$/.test(selector), `${path}: "${selector}" must start with .game-photo`)
    }
    if (path.endsWith('/screen.css')) {
      assert.doesNotMatch(css, /(?:^|[;{\s])(?:(?:row-|column-)?gap|inset)\s*:|position\s*:\s*fixed|display\s*:\s*grid|clamp\(|dvh/, path)
      assert.match(css, /object-fit\s*:\s*contain/, 'TV photo frame must never crop photos')
      assert.doesNotMatch(css, /object-fit\s*:\s*cover/, 'TV photo frame must not use cover')
    }
  }
})
