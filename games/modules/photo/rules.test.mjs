// Rules, secrecy, edge-case, fairness, and 40-seeded-game tests for Photo Reveal (`photo`).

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
import {
  INTRO_MS,
  LITTLE_POINTS,
  POINTS,
  REVEAL_MS,
  STEP_COUNT,
  STEP_MS,
  advance as rawAdvance,
  photos as onPhotos,
  usablePhotos,
} from './rules.mjs'

const DIR = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '')
const PACK = { id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }

let cachedModule = null
async function getModule() {
  if (!cachedModule) cachedModule = await loadModule(DIR, 'photo')
  return cachedModule
}

// Plays Photo Reveal through the real room + moduleGame contract, allowing custom photo lists
// while `room.mjs` still gates `needs: ['photos']` until p7.22 wires live photos.
async function startPhoto({ players = 4, seed = 1, options = {}, little = [], photos = null, names = {} } = {}) {
  const mod = await getModule()
  const manifest = {
    ...mod.manifest,
    needs: [],
    options: mod.manifest.options.map(row => ({ ...row, value: options[row.key] ?? row.value })),
  }
  const data = photos === null ? mod.data : { ...mod.data, photos }
  const random = mulberry32(seed * 104_729)
  let now = 1_000
  let joined = 0
  const room = createRoom({ now, random, packs: [PACK], modules: [{ ...mod, manifest, data }] })
  const token = id => `token-${id}`
  const seats = () => room.getState().players
  const run = command => room.dispatch(command, now)

  function join(extra = {}) {
    const id = `p${++joined}`
    const avatar = DEFAULT_AVATARS.find(key => !seats().some(seat => seat.avatar === key))
    const res = run({ type: 'join', code: room.getState().code, tokenHash: token(id), avatar, little: little.includes(id), ...extra })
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
  const state = () => room.getState().game.state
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
    const answer = state().roundData.name.toLowerCase()
    return p.choices.findIndex(c => c.toLowerCase() === answer)
  }

  return {
    room, run, join, act, view, tv, phone, state, wait, waitForDeadline,
    skip, leave, remove, lock, unlock, setLittle, rightIndexOf,
    now: () => now,
    players: () => seats().map(seat => seat.id),
    scores: () => Object.fromEntries(seats().map(seat => [seat.id, seat.score])),
  }
}

test('module manifest, SVGs, asset boundaries, and needs-photos gate', async () => {
  const mod = await getModule()
  const { modules, rejected } = await loadModules([MODULES_DIR, SAMPLES_DIR])
  assert.deepEqual(rejected, [])
  assert.ok(modules.some(m => m.manifest.id === 'photo'))
  assert.equal(mod.manifest.id, 'photo')
  assert.deepEqual(mod.manifest.needs, ['photos'])
  assert.deepEqual(mod.manifest.players, { min: 1, max: 8 })

  // Drawn test photos are served ONLY to the TV, never to phones; data/photos.json is served to neither.
  for (const route of mod.files.phone.keys()) {
    assert.equal(route.includes('/cards/'), false, `phone must not serve ${route}`)
    assert.equal(route.includes('/data/'), false, `phone must not serve ${route}`)
  }
  for (const route of mod.files.tv.keys()) {
    assert.equal(route.includes('/data/'), false, `tv must not serve ${route}`)
  }
  for (const photo of mod.data.photos) {
    assert.ok(mod.files.tv.has(`/games/photo/cards/${photo.id}.svg`), `missing drawn card for ${photo.id}`)
    assert.equal(photo.id.toLowerCase().includes(photo.name.split(' ')[0].toLowerCase()), false, 'id must be opaque')
    assert.equal(photo.id.toLowerCase().includes(photo.kind), false, 'id must not reveal kind')
  }

  // Every SVG passes the strict content validator.
  for (const file of ['icon.svg', ...mod.data.photos.map(p => `cards/${p.id}.svg`)]) {
    const check = validateSvg(readFileSync(join(DIR, file)))
    assert.equal(check.ok, true, `${file}: ${check.reason}`)
  }

  // Real room currently blocks starting until p7.22 provides live photos.
  const room = createRoom({ now: 1_000, random: mulberry32(1), packs: [PACK], modules: [mod] })
  room.dispatch({ type: 'join', code: room.getState().code, tokenHash: 't1', avatar: DEFAULT_AVATARS[0] }, 1_000)
  const res = room.dispatch({ type: 'start-game', tokenHash: 't1', game: 'photo', stage: room.getState().stageNumber }, 1_000)
  assert.equal(res.ok, false)
  assert.equal(res.code, 'needs-photos')
})

test('same-kind distractors and filtering out kinds with fewer than 4 distinct answers', async () => {
  const mixed = [
    // Only 3 distinct people (one duplicated name) -> none of these should be used!
    { id: 'aa11', kind: 'person', name: 'Capt One', year: 2020 },
    { id: 'aa12', kind: 'person', name: 'Capt One', year: 2021 },
    { id: 'aa13', kind: 'person', name: 'Capt Two', year: 2021 },
    { id: 'aa14', kind: 'person', name: 'Capt Three', year: 2022 },
    // 4 distinct places -> all usable, only place names as distractors!
    { id: 'bb21', kind: 'place', name: 'Sunny Dock', year: 2019 },
    { id: 'bb22', kind: 'place', name: 'Breezy Hill', year: 2020 },
    { id: 'bb23', kind: 'place', name: 'Turtle Reef', year: 2021 },
    { id: 'bb24', kind: 'place', name: 'Palm Bend', year: null },
    // Only 2 events -> unusable!
    { id: 'cc31', kind: 'event', name: 'Kite Day', year: 2022 },
    { id: 'cc32', kind: 'event', name: 'Tea Party', year: 2023 },
  ]
  assert.deepEqual(usablePhotos(mixed).map(p => p.id), ['bb21', 'bb22', 'bb23', 'bb24'])

  const placeNames = new Set(['Sunny Dock', 'Breezy Hill', 'Turtle Reef', 'Palm Bend'])
  const t = await startPhoto({ players: 2, options: { photos: 'p8' }, photos: mixed })
  assert.equal(t.tv().total, 4) // Capped to usable count.
  t.wait(INTRO_MS)
  for (let r = 1; r <= 4; r++) {
    const p1 = t.phone('p1')
    assert.equal(p1.choices.length, 4)
    assert.equal(new Set(p1.choices).size, 4)
    for (const c of p1.choices) assert.ok(placeNames.has(c), `non-place distractor leaked: ${c}`)
    t.act('p1', 'pick', { choice: t.rightIndexOf('p1') })
    t.act('p2', 'pick', { choice: t.rightIndexOf('p2') })
    assert.equal(t.tv().phase, 'reveal')
    t.wait(REVEAL_MS)
  }
  assert.equal(t.view().stage, 'results')
})

test('5 clearing steps, points scale, early reveal when all done, no change of mind', async () => {
  const t = await startPhoto({ players: 3, options: { photos: 'p5' } })
  assert.equal(t.tv().phase, 'intro')
  t.wait(INTRO_MS)
  assert.equal(t.tv().phase, 'blur')
  assert.equal(t.tv().photoStep, 0)
  assert.equal(t.tv().pointsNow, POINTS[0])

  // p1 answers right at step 0; scores stay 0 until reveal and changing mind is refused.
  const p1Right = t.rightIndexOf('p1')
  const firstReply = t.act('p1', 'pick', { choice: p1Right })
  assert.equal(firstReply.ok, true)
  assert.deepEqual(firstReply.reply, { choice: p1Right, step: 0 })
  assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0 })
  assert.equal(t.act('p1', 'pick', { choice: (p1Right + 1) % 4 }).code, 'already')

  // Advancing clarity steps does NOT bump stageNumber, so an earlier stage stays valid.
  const roundStage = t.room.getState().stageNumber
  t.wait(STEP_MS)
  assert.equal(t.tv().photoStep, 1)
  assert.equal(t.room.getState().stageNumber, roundStage)
  assert.equal(t.tv().pointsNow, POINTS[1])

  // p2 answers right at step 2.
  t.wait(STEP_MS)
  assert.equal(t.tv().photoStep, 2)
  assert.equal(t.act('p2', 'pick', { choice: t.rightIndexOf('p2') }, roundStage).ok, true)

  // p3 answers wrong at step 3 -> everyone has answered, jumps straight to reveal!
  t.wait(STEP_MS)
  assert.equal(t.tv().photoStep, 3)
  const p3Wrong = (t.rightIndexOf('p3') + 1) % 4
  assert.equal(t.act('p3', 'pick', { choice: p3Wrong }).ok, true)

  assert.equal(t.tv().phase, 'reveal')
  assert.equal(t.tv().photoStep, STEP_COUNT - 1)
  assert.deepEqual(t.scores(), { p1: POINTS[0], p2: POINTS[2], p3: 0 })
  assert.deepEqual(t.tv().winners, [
    { id: 'p1', step: 0, points: POINTS[0] },
    { id: 'p2', step: 2, points: POINTS[2] },
  ])
  assert.equal(t.phone('p1').gotRight, true)
  assert.equal(t.phone('p1').earned, POINTS[0])
  assert.equal(t.phone('p3').gotRight, false)
  assert.equal(t.phone('p3').earned, 0)

  // Late tap during reveal is refused; reveal lasts 5 s then round 2 starts.
  assert.equal(t.act('p1', 'pick', { choice: 0 }).code, 'not-now')
  t.wait(REVEAL_MS)
  assert.equal(t.tv().phase, 'blur')
  assert.equal(t.tv().round, 2)
  assert.equal(t.tv().photoStep, 0)
})

test('zero secret leakage in any byte sent to TV, phones, replies, or events before reveal', async () => {
  const t = await startPhoto({ players: 4, little: ['p4'], options: { photos: 'p5' } })
  const forbiddenFields = /"(?:rightIndex|right|correct|year|winners|roundPoints|kind)"\s*:/

  const assertNoLeaks = (label) => {
    const tvBytes = JSON.stringify(t.view())
    const round = t.state().roundData
    assert.equal(forbiddenFields.test(tvBytes), false, `${label}: forbidden field on TV`)
    if (round) {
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
      assert.equal(pBytes.includes('"name":'), true, 'player seat name is fine')
      if (round && pView.panel) {
        // Answer name appears ONLY once in panel.choices, never anywhere else in panel.
        const panelWithoutChoices = JSON.stringify({ ...pView.panel, choices: [] })
        assert.equal(panelWithoutChoices.includes(round.name), false, `${label}: ${id} panel leaked answer outside choices`)
        assert.equal(pBytes.includes(round.photoId), false, `${label}: ${id} leaked opaque photoId`)
      }
    }
  }

  assertNoLeaks('intro')
  t.wait(INTRO_MS)
  for (let step = 0; step < STEP_COUNT; step++) {
    assertNoLeaks(`blur step ${step}`)
    if (step === 1) {
      const res = t.act('p1', 'pick', { choice: t.rightIndexOf('p1') })
      assert.equal(forbiddenFields.test(JSON.stringify(res.reply)), false)
      assert.equal(JSON.stringify(res.reply).includes(t.state().roundData.name), false)
      assert.equal(forbiddenFields.test(JSON.stringify(res.events)), false)
      assertNoLeaks('after p1 pick')
    }
    if (step < STEP_COUNT - 1) t.wait(STEP_MS)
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

test('Little player gets 2 choices, at most 3 points, is read per round, and never marked on TV', async () => {
  const t = await startPhoto({ players: 2, little: ['p2'], options: { photos: 'p5' } })
  t.wait(INTRO_MS)

  // TV view never contains any little flag.
  assert.equal(JSON.stringify(t.view()).includes('little'), false)
  assert.equal(t.phone('p1').choices.length, 4)
  assert.equal(t.phone('p2').choices.length, 2)
  assert.equal(t.act('p2', 'pick', { choice: 2 }).code, 'bad-choice')
  assert.equal(t.act('p2', 'pick', { choice: 3 }).code, 'bad-choice')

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

test('leavers, latecomers, away & back, ties, and Skip', async () => {
  const t = await startPhoto({ players: 3, options: { photos: 'p5' } })
  // Skip intro jumps straight into round 1.
  assert.equal(t.skip('crown').ok, true)
  assert.equal(t.tv().phase, 'blur')
  assert.equal(t.tv().round, 1)

  // Latecomer joins mid-round -> waits for next round (phone panel is null).
  const p4 = t.join()
  assert.equal(t.phone(p4), null)
  assert.equal(t.act(p4, 'pick', { choice: 0 }).code, 'not-you')

  // p1 answers, disconnects, reconnects -> keeps seat and pick.
  const pick1 = t.rightIndexOf('p1')
  t.act('p1', 'pick', { choice: pick1 })
  t.lock('p1')
  t.wait(2_000)
  t.unlock('p1')
  assert.equal(t.phone('p1').picked, pick1)

  // p2 answers right, p3 leaves -> no longer waited for -> jumps straight to reveal!
  t.act('p2', 'pick', { choice: t.rightIndexOf('p2') })
  assert.equal(t.tv().phase, 'blur')
  t.leave('p3')
  assert.equal(t.tv().phase, 'reveal')
  assert.deepEqual(t.scores(), { p1: POINTS[0], p2: POINTS[0], p4: 0 })

  // Skip during reveal is refused.
  assert.equal(t.view('p1').canSkip, false)
  assert.equal(t.skip('owner').ok, false)

  // Round 2: latecomer p4 is now in! Skip during blur gives 0 points.
  t.wait(REVEAL_MS)
  assert.ok(t.phone(p4) !== null)
  t.act('p4', 'pick', { choice: t.rightIndexOf(p4) })
  assert.equal(t.skip('crown').ok, true)
  assert.equal(t.tv().phase, 'reveal')
  assert.equal(t.tv().skipped, true)
  assert.deepEqual(t.scores(), { p1: POINTS[0], p2: POINTS[0], p4: 0 })

  // Round 3: p4 disconnects and goes away (10 s) while p1 & p2 answer -> jumps straight to reveal.
  t.wait(REVEAL_MS)
  t.lock(p4)
  t.act('p1', 'pick', { choice: t.rightIndexOf('p1') })
  t.act('p2', 'pick', { choice: t.rightIndexOf('p2') })
  assert.equal(t.tv().phase, 'blur')
  t.wait(10_000)
  assert.equal(t.tv().phase, 'reveal')

  // Finish remaining rounds with p1 and p2 tied -> shared 1st place.
  for (let i = 0; i < 40 && t.view().stage === 'playing'; i++) t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
  const standings = t.view().standings
  assert.equal(standings[0].place, 1)
  assert.equal(standings[1].place, 1)
  assert.equal(standings[2].place, 3)
  assert.equal(t.view().moment.text, 'Neck and neck to the last photo!')
})

test('photo taken away mid-round drops round without points and replaces it; removal on reveal advances immediately', async () => {
  const mod = await getModule()
  const seats = [
    { id: 'p1', connected: true, away: false, little: false, crown: true },
    { id: 'p2', connected: true, away: false, little: false, crown: false },
  ]
  const random = mulberry32(42)
  let now = 1_000
  const allPhotos = mod.data.photos
  let state = (await import('./rules.mjs')).start({ seats, options: { photos: 'p5' }, photos: allPhotos, now, random }).state
  // Enter round 1.
  now += INTRO_MS
  state = rawAdvance(state, { seats, now, random }).state
  const firstId = state.roundData.photoId
  assert.equal(state.round, 1)

  // p1 answers right on round 1, then the photo is deleted from the list!
  const rulesMod = await import('./rules.mjs')
  const rightIdx = state.roundData.choices.findIndex(c => c === state.roundData.name)
  state = rulesMod.act(state, { seats, player: seats[0], action: { type: 'pick', choice: rightIdx }, now }).state
  const withoutFirst = allPhotos.filter(p => p.id !== firstId)
  const replaced = onPhotos(state, { photos: withoutFirst, seats, now: now + 500, random })
  assert.equal(replaced.points, undefined, 'dropped round must award no points')
  assert.equal(replaced.window, true, 'replacement round starts a fresh stage')
  assert.equal(replaced.state.phase, 'blur')
  assert.equal(replaced.state.round, 1, 'same round number replaced')
  assert.notEqual(replaced.state.roundData.photoId, firstId)
  assert.deepEqual(replaced.state.roundData.answers, {})
  assert.equal(replaced.state.roundData.replaced, true)

  // Complete replacement round 1 -> enter reveal, then delete THAT photo during reveal!
  const secondId = replaced.state.roundData.photoId
  const r2Idx = replaced.state.roundData.choices.findIndex(c => c === replaced.state.roundData.name)
  let s = rulesMod.act(replaced.state, { seats, player: seats[0], action: { type: 'pick', choice: r2Idx }, now: now + 1_000 }).state
  const rev = rulesMod.act(s, { seats, player: seats[1], action: { type: 'pick', choice: r2Idx }, now: now + 1_200 })
  assert.equal(rev.state.phase, 'reveal')
  assert.equal(rev.state.roundData.photoId, secondId)

  const withoutSecond = withoutFirst.filter(p => p.id !== secondId)
  const afterRevealRemove = onPhotos(rev.state, { photos: withoutSecond, seats, now: now + 1_500, random })
  assert.equal(afterRevealRemove.window, true)
  assert.equal(afterRevealRemove.state.phase, 'blur')
  assert.equal(afterRevealRemove.state.round, 2)
  assert.notEqual(afterRevealRemove.state.roundData.photoId, secondId)

  // Deleting ALL remaining photos ends the game kindly.
  const emptyEnd = onPhotos(afterRevealRemove.state, { photos: [], seats, now: now + 2_000, random })
  assert.equal(emptyEnd.state.phase, 'over')
  assert.ok(rulesMod.finished(emptyEnd.state).moment.text.length > 0)
})

test('1 player, 8 players, and longest 4-byte UTF-8 names stay well within 6 KiB view limit', async () => {
  // 1-player solo game works start to finish.
  const solo = await startPhoto({ players: 1, options: { photos: 'p5' } })
  solo.wait(INTRO_MS)
  for (let r = 1; r <= 5; r++) {
    solo.act('p1', 'pick', { choice: solo.rightIndexOf('p1') })
    assert.equal(solo.tv().phase, 'reveal')
    solo.wait(REVEAL_MS)
  }
  assert.equal(solo.view().stage, 'results')
  assert.equal(solo.scores().p1, 5 * POINTS[0])

  // 8 players with longest 4-byte UTF-8 letters (12 codepoints max) and long 4-byte photo names.
  const longUnit = '\u{20000}' // 4-byte UTF-8 Unicode letter (\p{L})
  const names = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i + 1}`, `${longUnit.repeat(11)}${i + 1}`]))
  const longPhotos = Array.from({ length: 12 }, (_, i) => ({
    id: `lp${String(i).padStart(4, '0')}`,
    kind: 'place',
    name: `${longUnit.repeat(24)} Place ${i + 1}`,
    year: 2010 + i,
  }))
  const eight = await startPhoto({ players: 8, options: { photos: 'p12' }, photos: longPhotos, names })
  eight.wait(INTRO_MS)
  for (const id of eight.players()) {
    const tvBytes = Buffer.byteLength(JSON.stringify(eight.tv()), 'utf8')
    const phoneBytes = Buffer.byteLength(JSON.stringify(eight.phone(id)), 'utf8')
    assert.ok(tvBytes < MAX_VIEW_BYTES, `tv view too big: ${tvBytes}`)
    assert.ok(phoneBytes < MAX_VIEW_BYTES, `phone view too big: ${phoneBytes}`)
    eight.act(id, 'pick', { choice: eight.rightIndexOf(id) })
  }
  assert.equal(eight.tv().phase, 'reveal')
  assert.ok(Buffer.byteLength(JSON.stringify(eight.tv()), 'utf8') < MAX_VIEW_BYTES)
  assert.ok(Buffer.byteLength(JSON.stringify(eight.phone('p1')), 'utf8') < MAX_VIEW_BYTES)
})

test('fairness: blind instant guesser scores strictly less than patient players (normal and Little)', async () => {
  let blindTotal = 0
  let step3Total = 0
  let step4Total = 0
  let littleBlindTotal = 0
  let littlePatientTotal = 0
  const games = 120

  for (let seed = 1; seed <= games; seed++) {
    const rng = mulberry32(seed * 7919)
    const t = await startPhoto({ players: 5, little: ['p4', 'p5'], seed, options: { photos: 'p8' } })
    t.wait(INTRO_MS)
    for (let r = 0; r < 8; r++) {
      // Step 0: p1 (normal) and p4 (little) always guess blindly at once.
      t.act('p1', 'pick', { choice: Math.floor(rng() * 4) })
      t.act('p4', 'pick', { choice: Math.floor(rng() * 2) })
      // Advance to step 3: p2 (normal, 95% sure) answers.
      t.wait(STEP_MS * 3)
      const p2Right = t.rightIndexOf('p2')
      t.act('p2', 'pick', { choice: rng() < 0.95 ? p2Right : (p2Right + 1) % 4 })
      // Advance to step 4: p3 (normal, 100% sure) and p5 (little, 100% sure) answer.
      t.wait(STEP_MS)
      t.act('p3', 'pick', { choice: t.rightIndexOf('p3') })
      t.act('p5', 'pick', { choice: t.rightIndexOf('p5') })
      t.wait(REVEAL_MS)
    }
    const s = t.scores()
    blindTotal += s.p1
    step3Total += s.p2
    step4Total += s.p3
    littleBlindTotal += s.p4
    littlePatientTotal += s.p5
  }

  assert.ok(blindTotal < step3Total, `blind (${blindTotal}) must lose to step-3 patient (${step3Total})`)
  assert.ok(blindTotal < step4Total, `blind (${blindTotal}) must lose to step-4 patient (${step4Total})`)
  assert.ok(littleBlindTotal < littlePatientTotal, `little blind (${littleBlindTotal}) must lose to little patient (${littlePatientTotal})`)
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

test('panel files satisfy phone module, ES5 TV, textContent-only, and scoped CSS rules', async () => {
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
    }
  }
})
