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
import phonePanel from './phone.js'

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

  const seats = [{ id: 'p1', colorSlot: 0, connected: true, away: false, little: false, crown: true }]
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
  const normalizedChoices = tDup.phone('p1').choices.map(c => c.normalize('NFC').toLowerCase())
  assert.equal(new Set(normalizedChoices).size, 4)

  // Kind-specific wording ("Who is it?", "Where is it?", "What’s the event?") across all three kinds.
  for (const [kind, expectedPrompt] of Object.entries(KIND_PROMPTS)) {
    const subset = SAMPLE_PHOTOS.filter(p => p.kind === kind)
    const tk = await startPhoto({ players: 1, photos: subset, options: { photos: 'p5' } })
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
  for (const choice of tHuge.phone('p1').choices) {
    assert.ok([...choice].length <= MAX_PHOTO_NAME_LETTERS)
  }
  assert.ok(Buffer.byteLength(JSON.stringify(tHuge.phone('p1')), 'utf8') < MAX_VIEW_BYTES)

  // Wrong-name selection order: when 4+ active names AND exhausted names exist, wrong choices come
  // from the active group first and NEVER pick an exhausted name.
  const seats = [{ id: 'p1', colorSlot: 0, connected: true, away: false, little: false, crown: true }]
  const pool = makePhotoSet({ Active1: 2, Active2: 2, Active3: 2, Active4: 2, Exhausted: 1 })
  const exhaustedId = pool.find(p => p.name === 'Exhausted').id
  for (let seed = 1; seed <= 30; seed++) {
    const rng = mulberry32(seed * 919)
    const s = rules.start({ seats, options: { photos: 'p5' }, photos: pool, now: 1_000, random: rng }).state
    // Pretend Exhausted's only photo was already used in round 1.
    const next = rules.advance(
      { ...s, phase: 'reveal', usedIds: [exhaustedId], doneRounds: 1 },
      { seats, now: 8_000, random: rng },
    ).state
    assert.equal(next.roundData.choices.includes('Exhausted'), false, 'active wrong names must be chosen before exhausted names')
  }
})

test('starts directly on Photo 1 (no duplicate intro), 4 guessing steps (0..3), sharp step 4 ONLY at reveal', async () => {
  const t = await startPhoto({ players: 3, options: { photos: 'p5' } })
  assert.equal(t.tv().phase, 'blur', 'room how-to replaces in-game intro')
  assert.equal(t.tv().round, 1)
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

  // Round 2: scoring across steps + no change of mind + early reveal + no per-round point badges on TV.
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
  assert.deepEqual(t.tv().winners, [{ id: 'p1', step: 0 }, { id: 'p2', step: 2 }])
  assert.equal(Object.hasOwn(t.tv(), 'points'), false, 'TV reveal must not expose per-round points that single out Little')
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
    normalHits[u.rightIndexOf('p1')]++
    littleHits[u.rightIndexOf('p2')]++
  }
  for (const count of normalHits) assert.ok(count >= 30 && count <= 70, `biased 4-choice order: ${normalHits}`)
  for (const count of littleHits) assert.ok(count >= 75 && count <= 125, `biased 2-choice order: ${littleHits}`)
})

test('Little player: 2 choices from the same 4, at most 3 pts, read per round, never marked on TV even on same-step reveal', async () => {
  const t = await startPhoto({ players: 2, little: ['p2'], options: { photos: 'p8' } })

  // TV view never contains any little flag.
  assert.equal(JSON.stringify(t.view()).includes('little'), false)
  assert.equal(t.phone('p1').choices.length, 4)
  assert.equal(t.phone('p2').choices.length, 2)
  assert.equal(t.act('p2', 'pick', { choice: 2 }).code, 'bad-choice')
  assert.equal(t.act('p2', 'pick', { choice: 3 }).code, 'bad-choice')

  // Removal #7 regression: Little player's wrong choice ALWAYS comes from the round's 4 choices!
  for (let seed = 1; seed <= 60; seed++) {
    const u = await startPhoto({ players: 2, little: ['p2'], seed, options: { photos: 'p5' } })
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
  // TV reveal shows identical { id, step } entries for both players, with no point number singling out Little.
  assert.deepEqual(t.tv().winners, [{ id: 'p1', step: 0 }, { id: 'p2', step: 0 }])
  assert.equal(Object.hasOwn(t.tv(), 'points'), false)
  // Each player still sees their own earned points privately on their own phone.
  assert.equal(t.phone('p1').earned, POINTS[0])
  assert.equal(t.phone('p2').earned, LITTLE_POINTS[0])

  t.wait(REVEAL_MS)
  assert.equal(t.phone('p2').choices.length, 4)
})

test('regressions for all 8 untested removals: leavers in winners/ending, skip, away, all-away', async () => {
  // Removal #2: a leaver does NOT stay in "Who got it when" (`winners`).
  const tLeave = await startPhoto({ players: 3, options: { photos: 'p5' } })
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
  for (let r = 1; r <= 5; r++) {
    tEnd.act('p1', 'pick', { choice: tEnd.rightIndexOf('p1') })
    if (r === 5) {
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
  tSkip.act('p1', 'pick', { choice: tSkip.rightIndexOf('p1') })
  assert.equal(tSkip.skip('crown').ok, true)
  assert.equal(tSkip.tv().phase, 'reveal')
  assert.equal(tSkip.tv().skipped, true)
  assert.deepEqual(tSkip.tv().winners, [])
  assert.equal(tSkip.phone('p1').gotRight, false)
  assert.equal(tSkip.phone('p1').earned, 0)
  assert.deepEqual(tSkip.phone('p1').winners, [])
  assert.equal(tSkip.scores().p1, 0)

  // Removal #5: Away people are NOT put in a new round when it starts.
  const tAway = await startPhoto({ players: 2, options: { photos: 'p5' } })
  tAway.lock('p2')
  tAway.wait(10_000) // p2 becomes away during round 1
  tAway.act('p1', 'pick', { choice: tAway.rightIndexOf('p1') })
  assert.equal(tAway.tv().phase, 'reveal')
  tAway.wait(REVEAL_MS) // round 2 starts while p2 is still away!
  assert.equal(tAway.tv().phase, 'blur')
  assert.equal(tAway.tv().round, 2)
  assert.deepEqual(tAway.state().roundData.who, ['p1'], 'away player must not be placed in round 2')
  assert.equal(tAway.phone('p2'), null)
  tAway.act('p1', 'pick', { choice: tAway.rightIndexOf('p1') })
  assert.equal(tAway.tv().phase, 'reveal', 'p1 alone finishes round 2 without waiting for away p2')

  // Removal #6: When ALL players are away as a round starts, the round falls back to all seats.
  const tSoloAway = await startPhoto({ players: 1, options: { photos: 'p5' } })
  tSoloAway.lock('p1')
  tSoloAway.wait(10_000) // p1 is away (inside 30 s grace window before too-few-players)
  for (let i = 0; i < 6 && tSoloAway.tv().round < 2; i++) tSoloAway.waitForDeadline()
  assert.equal(tSoloAway.view().stage, 'playing')
  assert.equal(tSoloAway.tv().round, 2)
  assert.deepEqual(tSoloAway.state().roundData.who, ['p1'], 'round must not start for nobody when all are away')
  tSoloAway.unlock('p1')
  assert.notEqual(tSoloAway.phone('p1'), null, 'reconnecting solo player plays round 2 immediately')
  assert.equal(tSoloAway.act('p1', 'pick', { choice: tSoloAway.rightIndexOf('p1') }).ok, true)
})

test('live photo removal: active photo, distractor-only name, reveal photo, lowered total (same-kind & cross-kind), and ran-out ending', () => {
  const seats = [
    { id: 'p1', colorSlot: 0, connected: true, away: false, little: false, crown: true },
    { id: 'p2', colorSlot: 1, connected: true, away: false, little: false, crown: false },
  ]
  const random = mulberry32(42)
  let now = 1_000
  let state = rules.start({ seats, options: { photos: 'p8' }, photos: SAMPLE_PHOTOS, now, random }).state
  assert.equal(state.phase, 'blur')
  assert.equal(state.total, 8)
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

  // 3) Removal #8 regression (both cross-kind AND same-kind unused photo removal lower `total` immediately!).
  const keptKind = replacedForWrong.state.roundData.kind
  const slimPool = withoutShownWrong.filter(p => p.kind === keptKind)
  const lowered = rules.photos(replacedForWrong.state, { photos: slimPool, seats, now: now + 1_000, random })
  assert.ok(lowered.state.total < 8, `expected total < 8 after removing other kinds, got ${lowered.state.total}`)
  assert.equal(rules.tv(lowered.state, { seats }).pill, `Photo 1 of ${lowered.state.total}`)

  // Also test removing an unused same-kind photo via advance(..., { photos }) lowers `total`!
  const sameKindPool = makePhotoSet({ A: 2, B: 2, C: 2, D: 2 }) // playable = 6
  const sSame = rules.start({ seats, options: { photos: 'p8' }, photos: sameKindPool, now: 1_000, random: mulberry32(7) }).state
  assert.equal(sSame.total, 6)
  const shownName = sSame.roundData.name
  // Removing one photo from another name (still 4 active names, 6 unused left) lowers total 6 -> 5.
  const otherUnused = sameKindPool.find(p => p.name !== shownName)
  const trimmedSame = sameKindPool.filter(p => p.id !== otherUnused.id)
  const afterTrim = rules.advance(sSame, { seats, now: 1_000 + STEP_MS, random: mulberry32(7), photos: trimmedSame })
  assert.equal(afterTrim.state.total, 5, 'removing an unused same-kind photo must lower total from 6 to 5')
  // Removing the last unused photo of shownName drops active names to 3 -> capped to 1 grace round (total 2).
  const lastOfShown = sameKindPool.find(p => p.id !== sSame.roundData.photoId && p.name === shownName)
  const trimmedCap = sameKindPool.filter(p => p.id !== lastOfShown.id)
  const afterCap = rules.advance(sSame, { seats, now: 1_000 + STEP_MS, random: mulberry32(7), photos: trimmedCap })
  assert.equal(afterCap.state.total, 2, 'dropping active names to 3 caps total to current + 1 grace round')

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

  // 5) Hiding every photo mid-game ends with "The photos ran out!" (never "Tough photos this round!").
  const midBlurEmpty = rules.photos(state, { photos: [], seats, now: now + 2_000, random })
  assert.equal(midBlurEmpty.state.phase, 'over')
  assert.equal(rules.finished(midBlurEmpty.state).moment.text, 'The photos ran out!')

  const midRevealEmpty = rules.photos(rev.state, { photos: [], seats, now: now + 2_000, random })
  assert.equal(midRevealEmpty.state.phase, 'over')
  assert.equal(rules.finished(midRevealEmpty.state).moment.text, 'The photos ran out!')
})

test('latecomer, away & back, ties, 1p/8p, and longest 4-byte UTF-8 names under 6 KiB', async () => {
  const t = await startPhoto({ players: 2, options: { photos: 'p5' } })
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

      while (t.view().stage === 'playing') {
        roundsPlayed++
        const choices = t.phone('p1').choices
        const littleChoices = t.phone('p5').choices

        const unseenIdx = choices
          .map((name, i) => ({ i, unseen: !seenAnswers.has(name) }))
          .filter(x => x.unseen)
        const p1Pick = unseenIdx.length > 0
          ? unseenIdx[Math.floor(rng() * unseenIdx.length)].i
          : Math.floor(rng() * choices.length)
        t.act('p1', 'pick', { choice: p1Pick })

        let bestFreq = -1
        let bestCommon = []
        choices.forEach((name, i) => {
          const f = freq.get(name) ?? 0
          if (f > bestFreq) { bestFreq = f; bestCommon = [i] }
          else if (f === bestFreq) bestCommon.push(i)
        })
        t.act('p2', 'pick', { choice: bestCommon[Math.floor(rng() * bestCommon.length)] })

        const pool3 = unseenIdx.length > 0 ? unseenIdx.map(x => x.i) : choices.map((_, i) => i)
        let bestComboFreq = -1
        let bestCombo = []
        for (const i of pool3) {
          const f = freq.get(choices[i]) ?? 0
          if (f > bestComboFreq) { bestComboFreq = f; bestCombo = [i] }
          else if (f === bestComboFreq) bestCombo.push(i)
        }
        t.act('p3', 'pick', { choice: bestCombo[Math.floor(rng() * bestCombo.length)] })

        const lUnseen = littleChoices.map((name, i) => ({ i, unseen: !seenAnswers.has(name) })).filter(x => x.unseen)
        const p5Pick = lUnseen.length > 0
          ? lUnseen[Math.floor(rng() * lUnseen.length)].i
          : Math.floor(rng() * littleChoices.length)
        t.act('p5', 'pick', { choice: p5Pick })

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

test('contract edcf566: finished({ early: true }) summarizes scores so far, and evening `used` avoids repeats', async () => {
  const seats = [
    { id: 'p1', colorSlot: 0, connected: true, away: false, little: false, crown: true },
    { id: 'p2', colorSlot: 1, connected: true, away: false, little: false, crown: false },
  ]
  const rng = mulberry32(99)
  const r1 = rules.start({ seats, options: { photos: 'p5' }, photos: SAMPLE_PHOTOS, used: [], now: 1_000, random: rng })
  assert.ok(Array.isArray(r1.used) && r1.used.length === 1, 'round 1 remembers shown photo id')
  // Early end before anyone scored returns null (shows just the scores so far).
  assert.equal(rules.finished(r1.state, { seats, early: true }), null)

  // Play round 1 so p1 scores, then ask finished({ early: true }).
  const rightIdx = r1.state.roundData.choices.findIndex(c => c === r1.state.roundData.name)
  const a1 = rules.act(r1.state, { seats, player: seats[0], action: { type: 'pick', choice: rightIdx }, now: 2_000 })
  const a2 = rules.act(a1.state, { seats, player: seats[1], action: { type: 'pick', choice: (rightIdx + 1) % 4 }, now: 2_100 })
  assert.equal(a2.state.phase, 'reveal')
  assert.equal(rules.finished(a2.state, { seats, early: false }), null)
  assert.deepEqual(rules.finished(a2.state, { seats, early: true }), { moment: { text: 'Sharpest eyes so far!' } })
  // If p1 left before early end, p1 is excluded from early moment.
  assert.equal(rules.finished(a2.state, { seats: [seats[1]], early: true }), null)

  // Evening `used`: passing previously shown ids into a second game draws fresh photos first.
  const usedIds = SAMPLE_PHOTOS.filter(p => p.kind === 'person').slice(0, 2).map(p => p.id)
  const g2 = rules.start({ seats, options: { photos: 'p5' }, photos: SAMPLE_PHOTOS, used: usedIds, now: 20_000, random: rng })
  assert.equal(usedIds.includes(g2.state.roundData.photoId), false, 'fresh photos drawn before repeating evening used')
})

test('panel files satisfy phone module, ES5 TV, textContent-only, full-frame contain, retry, and scoped CSS rules', async () => {
  const mod = await getModule()
  const text = asset => asset.bytes.toString('utf8')
  const all = [...mod.files.phone, ...mod.files.tv]
  for (const [path, asset] of all.filter(([name]) => name.endsWith('.js'))) {
    assert.doesNotMatch(text(asset), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/, `${path}: textContent only`)
  }
  for (const [path, asset] of [...mod.files.phone].filter(([name]) => name.endsWith('.js'))) {
    const code = text(asset)
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--input-type=module', '--check', '-'], { input: code, stdio: 'pipe' }), path)
    assert.match(code, /Hear the names/, 'Little players have Hear the names button')
    assert.match(code, /speechSynthesis/, 'Hear the names checks speech synthesis support')
  }
  for (const [path, asset] of [...mod.files.tv].filter(([name]) => name.endsWith('.js'))) {
    const raw = text(asset)
    const code = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")
    assert.doesNotMatch(code, /\b(?:const|let|class|async|await)\b|=>|`/, `${path}: the TV browser is old`)
    assert.match(raw, /onerror/, 'TV photo loader retries on image error')
    assert.match(raw, /colorSlot/, 'TV reveal uses player colorSlot')
  }
  for (const [path, asset] of all.filter(([name]) => name.endsWith('.css'))) {
    const css = text(asset).replace(/\/\*[\s\S]*?\*\//g, '')
    const selectors = css.replace(/@[^{]+\{/g, '').match(/[^{}]+(?=\{)/g) ?? []
    for (const selector of selectors.flatMap(list => list.split(',')).map(part => part.trim())) {
      assert.ok(selector.startsWith('.game-photo') || /^(from|to|\d+%)$/.test(selector), `${path}: "${selector}" must start with .game-photo`)
    }
    if (path.endsWith('/screen.css')) {
      assert.doesNotMatch(css, /(?:^|[;{\s])(?:(?:row-|column-)?gap|inset)\s*:|position\s*:\s*fixed|display\s*:\s*grid|clamp\(|dvh/, path)
      assert.match(css, /\.photo-tv-img\s*\{[^}]*width\s*:\s*100%[^}]*height\s*:\s*100%[^}]*object-fit\s*:\s*contain/s,
        'TV photo img must fill frame at 100% with object-fit: contain (never tiny stamp)')
      assert.doesNotMatch(css, /object-fit\s*:\s*cover/, 'TV photo frame must not use cover')
      assert.doesNotMatch(css, /\.photo-tv-(?:polaroid|frame|side)[^{]*\{[^}]*(?:^|[;{\s])(?:max-)?width\s*:\s*[\d.]+vw/s,
        'TV columns must size by % of their own box, never vw')
    }
  }
})

test('phone panel: reveal drawn before sendPick resolves does not throw (ok and not-ok paths)', async t => {
  function makeMockNode(tag, className = '', text = '') {
    const classes = new Set(className ? className.split(/\s+/).filter(Boolean) : [])
    const listeners = new Map()
    return {
      tag,
      className,
      textContent: text,
      disabled: false,
      children: [],
      attrs: {},
      classList: {
        add(c) { classes.add(c) },
        remove(c) { classes.delete(c) },
        toggle(c, force) {
          if (force === undefined) classes.has(c) ? classes.delete(c) : classes.add(c)
          else if (force) classes.add(c)
          else classes.delete(c)
        },
        contains(c) { return classes.has(c) },
      },
      setAttribute(k, v) { this.attrs[k] = String(v) },
      append(...kids) { this.children.push(...kids) },
      replaceChildren(...kids) { this.children = [...kids] },
      addEventListener(type, fn) { listeners.set(type, fn) },
      click() { return listeners.get('click')?.() },
    }
  }

  function findByClass(node, cls, out = []) {
    if (node.classList?.contains(cls)) out.push(node)
    for (const child of node.children || []) findByClass(child, cls, out)
    return out
  }

  for (const outcome of [
    { label: 'ok path', reply: { ok: true, reply: { step: 2 } } },
    { label: 'not-ok path', reply: { ok: false, code: 'late' } },
  ]) {
    await t.test(outcome.label, async () => {
      let resolvePick = null
      const root = makeMockNode('div', 'game-photo')
      const ctx = {
        el: (tag, cls, text) => makeMockNode(tag, cls, text ?? ''),
        buzz() {},
        act: () => () => new Promise(resolve => { resolvePick = resolve }),
      }

      phonePanel.mount(root, ctx)
      try {
        phonePanel.update({
          stageNumber: 1,
          phase: 'blur',
          kind: 'person',
          prompt: 'Who is it?',
          photoStep: 2,
          stepCount: 4,
          pointsNow: 3,
          pointsLadder: [5, 4, 3, 2],
          choices: ['Ada', 'Ben', 'Cam', 'Dee'],
          picked: null,
          pickedStep: null,
          answeredCount: 1,
          playerCount: 2,
        })

        const buttons = findByClass(root, 'photo-choice')
        assert.equal(buttons.length, 4)

        // Last player taps; before sendPick resolves, the reveal stage arrives and redraws.
        const clickPromise = buttons[0].click()
        assert.equal(typeof resolvePick, 'function', `${outcome.label}: tap must invoke sendPick`)

        phonePanel.update({
          stageNumber: 2,
          phase: 'reveal',
          kind: 'person',
          name: 'Ada',
          choices: ['Ada', 'Ben', 'Cam', 'Dee'],
          rightIndex: 0,
          picked: 0,
          pickedStep: 2,
          gotRight: true,
          earned: 3,
          skipped: false,
        })

        resolvePick(outcome.reply)
        await assert.doesNotReject(clickPromise, `${outcome.label}: late sendPick reply must not throw after reveal`)

        // Reveal screen remains intact (not overwritten by stale blur handler).
        assert.equal(findByClass(root, 'photo-reveal').length, 1, `${outcome.label}: reveal remains mounted`)
      } finally {
        phonePanel.unmount()
      }
    })
  }
})

test('a name that is written differently on two photos has one spelling in the game, so how it looks says nothing', () => {
  const others = ['Captain Koa', 'Chef Nani', 'Auntie Tala', 'Scout Pip', 'Coach Mako']
  const seats = [{ id: 'p1', colorSlot: 0, connected: true, away: false, little: false }, { id: 'p2', colorSlot: 1, connected: true, away: false, little: true }]
  for (const [one, two] of [
    ['Uncle Bo', 'uncle bo'], ['Uncle Bo', 'Uncle  Bo'], ['Uncle Bo', 'Uncle\u00a0Bo'], ['Uncle Bo', 'UncleBo'], ['Uncle Bo', 'Uncle Bo.'],
    ['Uncle Bo', 'Uncle-Bo…'], ['Uncle Jos\u00e9', 'Uncle Jose\u0301'], ["Bo's Beach", 'Bo\u2019s beach'], ['Onkel Stra\u00dfe', 'ONKEL STRASSE'],
    ['Bo \u2764', 'Bo \u2764\ufe0f'],
  ]) {
    const photos = [one, two, ...others].map((name, i) => ({ id: `${i}`.repeat(32), kind: 'person', name, year: null }))
    const seen = new Set()
    const answers = new Set()
    for (let seed = 1; seed <= 40; seed++) {
      const random = mulberry32(seed)
      let { state } = rules.start({ seats, options: { photos: 'p12' }, photos, now: 0, random })
      while (state.phase !== 'over') {
        const { choices } = rules.phone(state, { seats, player: seats[0], now: 0 })
        assert.equal(new Set(choices).size, 4)
        for (const player of seats) for (const choice of rules.phone(state, { seats, player, now: 0 }).choices) if (!others.includes(choice)) seen.add(choice)
        state = rules.skip ? rules.skip(state, { seats, now: 0, random }).state : state
        if (state.phase !== 'reveal') break
        const { name } = rules.tv(state, { seats, now: 0 })
        assert.ok(choices.includes(name), `${name} is written as one of the choices`)
        if (!others.includes(name)) answers.add(state.roundData.photoId)
        state = rules.advance(state, { seats, photos, now: 1e9, random }).state
      }
    }
    assert.deepEqual([...seen], [one], `${one} and ${two}`)
    assert.equal(answers.size, 2, 'both photos were the answer')
  }
})

test('names that are not the same stay two, and a name of only punctuation is one too', () => {
  const needed = names => rules.photosNeeded(names.map((name, i) => ({ id: `${i}`.repeat(32), kind: 'person', name }))).more
  assert.equal(needed(['Jose', 'Jos\u00e9']), 2)
  assert.equal(needed(['Party 1/23', 'Party 12/3']), 2)
  assert.equal(needed(['Uncle Bo', 'Uncle Bob', '???']), 1)
  assert.equal(needed(['???', '!!!']), 2)
  assert.equal(needed(['Uncle Bo', 'uncle bo', 'UNCLE BO.']), 3)
})
