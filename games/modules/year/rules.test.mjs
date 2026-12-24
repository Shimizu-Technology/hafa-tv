// Rules and contract tests for Guess the Year (`year`).
// Covers every rule in games-rules.md, secret isolation, anti-leak wheel range,
// photo filtering & mid-game removal, Little player, seat lifecycle, view bounds,
// and 40 seeded games per player count (1 to 8).

import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { MAX_NOTE_LETTERS, MAX_VIEW_BYTES } from '../../module-game.mjs'
import { loadModule } from '../../modules.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { createRoom } from '../../room.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import bot from './bot.test.mjs'
import {
  BAND_SIZE,
  GUESS_MS,
  READY_MS,
  SHOW_MS,
  checkPhotos,
  computeWheelRange,
  photos as onPhotosChanged,
  scoreGuesses,
  usablePhotos,
} from './rules.mjs'

const FOLDER = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '')
const PACK = { id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }

let cachedModule = null
async function getModule() {
  if (!cachedModule) cachedModule = await loadModule(FOLDER, 'year')
  return cachedModule
}

// Plays Guess the Year through the real `room.mjs` + `module-game.mjs` contract.
// `room.mjs` on feature/p7.01-game-contract marks `missing.photos = true` until p7.22 lands,
// so this helper verifies manifest.needs === ['photos'] and injects `data.photos` for the room.
async function startYear({
  players = 4,
  seed = 1,
  options = {},
  little = [],
  photos = undefined,
  names = {},
  startNow = Date.UTC(2026, 11, 24, 12, 0, 0),
} = {}) {
  const mod = await getModule()
  assert.deepEqual(mod.manifest.needs, ['photos'])
  const manifest = {
    ...mod.manifest,
    needs: [],
    options: mod.manifest.options.map(row => ({ ...row, value: options[row.key] ?? row.value })),
  }
  const data = photos === undefined ? mod.data : { ...mod.data, photos }
  const random = mulberry32(seed * 104_729)
  let now = startNow
  let joined = 0
  const room = createRoom({
    now,
    random,
    packs: [PACK],
    modules: [{ ...mod, manifest, data }],
    settings: { chosen: 'year', options: { year: Object.fromEntries(manifest.options.map(r => [r.key, r.value])) } },
  })
  const token = id => `token-${id}`
  const seats = () => room.getState().players
  const run = command => room.dispatch(command, now)
  const act = (id, action, fields = {}, stage = room.getState().stageNumber) => {
    const result = run({ type: 'act', tokenHash: token(id), stage, action, fields })
    return result.ok ? { ok: true, reply: result.reply.reply } : { ok: false, code: result.code }
  }
  function join(extra = {}) {
    const id = `p${++joined}`
    const avatar = DEFAULT_AVATARS.find(key => !seats().some(seat => seat.avatar === key))
    const result = run({
      type: 'join',
      code: room.getState().code,
      tokenHash: token(id),
      avatar,
      little: extra.little ?? little.includes(id),
    })
    if (!result.ok) throw new Error(`join failed: ${result.code}`)
    const name = extra.name ?? names[id]
    if (name) {
      const named = run({ type: 'set-name', tokenHash: token(id), name })
      if (!named.ok) throw new Error(`set-name failed: ${named.code}`)
    }
    return id
  }
  const wait = ms => { now += ms; run({ type: 'tick' }) }
  const waitForDeadline = () => {
    const due = room.nextDeadline()
    if (due !== null) wait(Math.max(0, due - now))
  }
  const view = id => room.view(id ? { role: 'player', tokenHash: token(id) } : { role: 'tv' }, now)
  const skip = () => run({ type: 'operator-skip', stage: room.getState().stageNumber })
  const lock = id => run({ type: 'disconnect', tokenHash: token(id) })
  const unlock = id => run({ type: 'connect', tokenHash: token(id) })
  const leave = id => run({ type: 'leave', tokenHash: token(id) })

  for (let i = 0; i < players; i++) join()
  const started = run({ type: 'start-game', tokenHash: token('p1'), game: 'year', stage: room.getState().stageNumber })
  if (!started.ok) throw new Error(`Could not start: ${started.code}`)

  return {
    room, act, view, wait, waitForDeadline, skip, join, leave, lock, unlock,
    now: () => now,
    tv: () => view().panel,
    phone: id => view(id).panel,
    state: () => room.getState().game?.state ?? null,
    status: () => room.getState().status,
    players: () => seats().map(seat => seat.id),
    scores: () => Object.fromEntries(seats().map(seat => [seat.id, seat.score])),
  }
}

function assertNoSecretsBeforeReveal(t, lastReply = null) {
  const st = t.state()
  if (!st || (st.step !== 'ready' && st.step !== 'guess')) return
  const current = st.step === 'guess' ? st.deck[st.round - 1] : null
  const tvJson = JSON.stringify(t.tv())
  if (current) {
    assert.equal(tvJson.includes(String(current.year)), false, `TV view leaked true year ${current.year}: ${tvJson}`)
    assert.equal(tvJson.includes(current.name), false, `TV view leaked caption ${current.name}`)
    assert.equal(/"year"|"caption"|"guesses"|"closestIds"|"maxYear"/.test(tvJson), false, `TV view leaked secret field: ${tvJson}`)
  } else {
    for (const p of st.deck) {
      assert.equal(tvJson.includes(String(p.year)), false, `TV ready view leaked year ${p.year}`)
      assert.equal(tvJson.includes(p.name), false, `TV ready view leaked caption ${p.name}`)
    }
  }
  for (const id of t.players()) {
    const pv = t.phone(id)
    if (pv === null) continue
    const pJson = JSON.stringify(pv)
    assert.equal(/"photoId"|"photoStep"/.test(pJson), false, `Phone ${id} received photoId!`)
    assert.equal(/"year"|"caption"|"guesses"|"closestIds"|"maxYear"/.test(pJson), false, `Phone ${id} leaked secret field: ${pJson}`)
    if (current) {
      assert.equal(pJson.includes(String(current.year)), false, `Phone ${id} leaked true year ${current.year}: ${pJson}`)
      assert.equal(pJson.includes(current.name), false, `Phone ${id} leaked caption ${current.name}`)
    }
  }
  if (lastReply && current) {
    const rJson = JSON.stringify(lastReply)
    assert.equal(rJson.includes(String(current.year)), false, `Act reply leaked true year ${current.year}: ${rJson}`)
    assert.equal(rJson.includes(current.name), false, `Act reply leaked caption ${current.name}`)
  }
}

test('full game: ready -> guess -> show -> results with default 6, 4, and 10 photos settings', async () => {
  for (const [setting, expectedRounds] of [['four', 4], ['six', 6], ['ten', 10]]) {
    const t = await startYear({ players: 3, seed: 7, options: { photos: setting } })
    assert.equal(t.tv().step, 'ready')
    assert.equal(t.tv().durationMs, READY_MS)
    assert.equal(t.tv().totalPhotos, expectedRounds)
    assertNoSecretsBeforeReveal(t)

    t.waitForDeadline() // ready -> photo 1 guess
    for (let r = 1; r <= expectedRounds; r++) {
      assert.equal(t.tv().step, 'guess')
      assert.equal(t.tv().pill, `Photo ${r} of ${expectedRounds}`)
      assert.equal(t.tv().photoStep, 4)
      assertNoSecretsBeforeReveal(t)

      const trueYear = t.state().deck[r - 1].year
      const { minYear, maxYear } = t.state()
      const r1 = t.act('p1', 'guess', { year: trueYear })
      assert.equal(r1.ok, true)
      assertNoSecretsBeforeReveal(t, r1.reply)
      const r2 = t.act('p2', 'guess', { year: Math.max(minYear, trueYear - 2) })
      assert.equal(r2.ok, true)
      assertNoSecretsBeforeReveal(t, r2.reply)
      const r3 = t.act('p3', 'guess', { year: trueYear - 5 })
      assert.equal(r3.ok, true)

      // Everyone locked in -> immediate reveal
      assert.equal(t.tv().step, 'show')
      assert.equal(t.tv().durationMs, SHOW_MS)
      assert.equal(t.tv().year, trueYear)
      assert.equal(t.tv().caption, t.state().deck[r - 1].name)
      assert.equal(t.phone('p1').photoId, undefined)
      assert.equal(t.phone('p1').mine.points, 5)
      assert.equal(t.phone('p2').mine.points, 3)
      assert.equal(t.phone('p3').mine.points, 0)
      t.waitForDeadline() // show -> next guess or results
    }
    assert.equal(t.view().stage, 'results')
    assert.deepEqual(t.scores(), { p1: 5 * expectedRounds, p2: 3 * expectedRounds, p3: 0 })
    assert.ok([...t.view().moment.text].length <= MAX_NOTE_LETTERS)
  }
})

test('scoring: exact 5 down to 1 at 4 off, closest always gets at least 2, ties share it', () => {
  // Exact, 1, 2, 3, 4, 5 off
  const res1 = scoreGuesses({
    p0: { year: 2010, bandEnd: 2010 },
    p1: { year: 2011, bandEnd: 2011 },
    p2: { year: 2008, bandEnd: 2008 },
    p3: { year: 2013, bandEnd: 2013 },
    p4: { year: 2006, bandEnd: 2006 },
    p5: { year: 2015, bandEnd: 2015 },
  }, 2010)
  assert.deepEqual(res1.points, { p0: 5, p1: 4, p2: 3, p3: 2, p4: 1 })
  assert.deepEqual(res1.closestIds, ['p0'])

  // Closest is 4 years off -> bumped from 1 to 2; tie -> both get 2
  const res2 = scoreGuesses({
    p1: { year: 2006, bandEnd: 2006 },
    p2: { year: 2014, bandEnd: 2014 },
    p3: { year: 2020, bandEnd: 2020 },
  }, 2010)
  assert.deepEqual(res2.points, { p1: 2, p2: 2 })
  assert.deepEqual(res2.closestIds.sort(), ['p1', 'p2'])

  // Closest is 9 years off -> gets 2 instead of 0; tie -> both get 2
  const res3 = scoreGuesses({
    p1: { year: 2001, bandEnd: 2001 },
    p2: { year: 2019, bandEnd: 2019 },
    p3: { year: 1995, bandEnd: 1995 },
  }, 2010)
  assert.deepEqual(res3.points, { p1: 2, p2: 2 })

  // Nobody guessed -> empty points
  assert.deepEqual(scoreGuesses({}, 2010).points, {})
})

test('true year is in no byte before reveal even when oldest is multiple of 5, photo is this year, or player guesses exact', async () => {
  const trickyPhotos = [
    { id: 'x-1', kind: 'event', name: 'Oldest Multiple of Five', year: 1995 },
    { id: 'x-2', kind: 'place', name: 'Millennium Harbor', year: 2000 },
    { id: 'x-3', kind: 'event', name: 'Current Year Picnic', year: 2026 },
    { id: 'x-4', kind: 'person', name: 'Midway Parade', year: 2010 },
  ]
  for (let seed = 1; seed <= 12; seed++) {
    const t = await startYear({ players: 2, seed, options: { photos: 'four' }, photos: trickyPhotos })
    assertNoSecretsBeforeReveal(t)
    t.waitForDeadline() // ready -> round 1
    for (let r = 1; r <= 4; r++) {
      const current = t.state().deck[r - 1]
      assertNoSecretsBeforeReveal(t)
      // p1 guesses the EXACT true year (including 1995, 2000, or 2026!) while p2 hasn't guessed yet
      const res = t.act('p1', 'guess', { year: current.year })
      assert.equal(res.ok, true)
      assertNoSecretsBeforeReveal(t, res.reply)
      // Phone view for p1 lets client reconstruct exact locked-in year without sending raw 4-digit year
      const p1View = t.phone('p1')
      assert.equal(p1View.minYear + p1View.guessOffset, current.year)
      assert.equal(p1View.minYear + p1View.span, 2026)

      t.act('p2', 'guess', { year: current.year - 1 })
      assert.equal(t.tv().step, 'show')
      t.waitForDeadline()
    }
    assert.equal(t.view().stage, 'results')
  }
})

test('wheel range never equals any photo year and hides the oldest photo across a 15-year window', () => {
  for (let oldest = 1990; oldest <= 2023; oldest++) {
    const seen = new Set()
    for (let s = 1; s <= 60; s++) {
      const { minYear, maxYear } = computeWheelRange(oldest, 2026, mulberry32(s * 97 + oldest))
      assert.equal(minYear % 5, 0, `minYear ${minYear} must be a multiple of 5`)
      assert.ok(minYear <= oldest - 5, `minYear ${minYear} must be at least 5 years below oldest ${oldest}`)
      assert.ok(minYear >= oldest - 19, `minYear ${minYear} should stay reasonably close to oldest ${oldest}`)
      assert.equal(maxYear, 2026)
      seen.add(minYear)
    }
    assert.equal(seen.size, 3, `oldest ${oldest} should map across 3 possible minYear values (15-year ambiguity)`)
  }
})

test('photo filtering: rejects null/bad years and sets where all photos are within 2 years', async () => {
  const now = Date.UTC(2026, 6, 1)
  const raw = [
    { id: 'a1', kind: 'event', name: 'No Year', year: null },
    { id: 'a2', kind: 'place', name: 'String Year', year: '2015' },
    { id: 'a3', kind: 'event', name: 'Future Photo', year: 2027 },
    { id: 'a4', kind: 'badkind', name: 'Bad Kind', year: 2015 },
    { id: 'a5', kind: 'event', name: '   ', year: 2015 },
    { id: 'ok1', kind: 'event', name: 'Valid One', year: 2018 },
    { id: 'ok1', kind: 'event', name: 'Duplicate ID', year: 2010 },
    { id: 'ok2', kind: 'place', name: 'Valid Two', year: 2022 },
  ]
  const usable = usablePhotos(raw, now)
  assert.deepEqual(usable.map(p => p.id), ['ok1', 'ok2'])

  // Within 2 years (2022..2024 => span 2) -> rejected
  const narrow = [
    { id: 'n1', kind: 'event', name: 'A', year: 2022 },
    { id: 'n2', kind: 'place', name: 'B', year: 2023 },
    { id: 'n3', kind: 'person', name: 'C', year: 2024 },
  ]
  assert.equal(checkPhotos(narrow, now).ok, false)
  assert.equal(checkPhotos(narrow, now).reason, 'narrow-span')
  const tNarrow = await startYear({ players: 2, photos: narrow })
  assert.equal(tNarrow.view().stage, 'results')
  assert.ok(tNarrow.view().moment.text.length <= MAX_NOTE_LETTERS)

  // Span 3 (2021..2024) -> accepted
  const wideEnough = [...narrow, { id: 'n4', kind: 'event', name: 'D', year: 2021 }]
  assert.equal(checkPhotos(wideEnough, now).ok, true)
})

test('photo removed mid-game: dropped without points during guess and hidden immediately during show', async () => {
  const pool = [
    { id: 'k1', kind: 'event', name: 'Photo One', year: 1995 },
    { id: 'k2', kind: 'place', name: 'Photo Two', year: 2002 },
    { id: 'k3', kind: 'event', name: 'Photo Three', year: 2009 },
    { id: 'k4', kind: 'place', name: 'Photo Four', year: 2016 },
    { id: 'k5', kind: 'event', name: 'Photo Five', year: 2023 },
  ]
  const t = await startYear({ players: 2, seed: 3, options: { photos: 'four' }, photos: pool })
  t.waitForDeadline() // ready -> round 1 guess
  const cur1 = t.state().deck[0]
  t.act('p1', 'guess', { year: cur1.year })
  const remainingAfter1 = pool.filter(p => p.id !== cur1.id)
  const seats = t.room.getState().players.map(p => ({ id: p.id, connected: p.connected, away: p.away, little: false, crown: p.id === 'p1' }))
  const resGuess = onPhotosChanged(t.state(), { seats, photos: remainingAfter1, now: t.now(), random: mulberry32(9) })
  assert.equal(resGuess.window, true)
  assert.equal(resGuess.points, undefined)
  assert.equal(resGuess.state.step, 'guess')
  assert.equal(resGuess.state.round, 1)
  assert.notEqual(resGuess.state.deck[0].id, cur1.id)
  assert.equal(JSON.stringify(resGuess.state).includes(cur1.name), false)

  // During `show`: removing the currently shown photo hides it immediately and advances to round 2 without extra rounds
  const t2 = await startYear({ players: 2, seed: 3, options: { photos: 'four' }, photos: pool })
  t2.waitForDeadline() // ready -> round 1 guess
  const firstPhoto = t2.state().deck[0]
  t2.act('p1', 'guess', { year: firstPhoto.year })
  t2.act('p2', 'guess', { year: firstPhoto.year })
  assert.equal(t2.tv().step, 'show')
  const remainingAfterShow = pool.filter(p => p.id !== firstPhoto.id)
  const resShow = onPhotosChanged(t2.state(), { seats, photos: remainingAfterShow, now: t2.now(), random: mulberry32(11) })
  assert.equal(resShow.window, true)
  assert.equal(resShow.state.step, 'guess')
  assert.equal(resShow.state.round, 2)
  assert.equal(resShow.state.deck.length, 4)
  assert.equal(JSON.stringify(resShow.state).includes(firstPhoto.name), false)
})

test('little player: picks a 5-year band, scores exact if true year is inside band, never marked on TV', async () => {
  const photos = [
    { id: 'l1', kind: 'event', name: 'Harbor Morning', year: 2012 },
    { id: 'l2', kind: 'place', name: 'Mountain Trail', year: 2020 },
    { id: 'l3', kind: 'event', name: 'Beach Bonfire', year: 2005 },
    { id: 'l4', kind: 'place', name: 'Garden Bridge', year: 2017 },
  ]
  const t = await startYear({ players: 2, seed: 2, options: { photos: 'four' }, little: ['p2'], photos })
  assert.equal(t.phone('p1').band, false)
  assert.equal(t.phone('p2').band, true)
  assert.equal(JSON.stringify(t.tv()).includes('little'), false)
  assert.equal(JSON.stringify(t.tv()).includes('band'), false)

  t.waitForDeadline() // ready -> round 1
  const trueYear = t.state().deck[0].year
  const minYear = t.state().minYear
  const bandStart = minYear + Math.floor((trueYear - minYear) / BAND_SIZE) * BAND_SIZE
  // p2 guesses bandStart (which may be up to 4 years from trueYear, but inside their 5-year band!)
  t.act('p1', 'guess', { year: trueYear - 2 })
  t.act('p2', 'guess', { year: bandStart })

  assert.equal(t.tv().step, 'show')
  assert.equal(JSON.stringify(t.tv()).includes('little'), false)
  assert.equal(JSON.stringify(t.tv()).includes('band'), false)
  assert.equal(t.phone('p2').mine.diff, 0)
  assert.equal(t.phone('p2').mine.points, 5)
  assert.equal(t.phone('p2').mine.bandEnd, Math.min(bandStart + 4, t.state().maxYear))
  assert.equal(t.phone('p1').mine.points, 3)
})

test('leavers, latecomers, away & back, Skip, and action validation', async () => {
  const t = await startYear({ players: 3, seed: 4, options: { photos: 'four' } })
  // Skip refused during ready
  assert.equal(t.skip().ok, false)
  assert.equal(t.act('p1', 'guess', { year: 2010 }).code, 'not-now')

  t.waitForDeadline() // ready -> photo 1
  // Latecomer joins mid-round -> null phone view, refused if acting, joins next round
  const late = t.join()
  assert.equal(t.phone(late), null)
  assert.equal(t.act(late, 'guess', { year: 2010 }).code, 'not-you')

  // Bad choice (below minYear / above maxYear)
  assert.equal(t.act('p1', 'guess', { year: t.state().minYear - 1 }).code, 'bad-choice')
  assert.equal(t.act('p1', 'guess', { year: t.state().maxYear + 1 }).code, 'bad-choice')

  // p1 guesses, duplicate attempt with different value refused 'already'
  const y1 = t.state().deck[0].year
  const stage1 = t.view().stageNumber
  const first = t.act('p1', 'guess', { year: y1 })
  assert.equal(first.ok, true)
  // Exact same stage+action+fields is idempotent replay
  assert.deepEqual(t.act('p1', 'guess', { year: y1 }, stage1), first)
  // Different year in same stage -> already
  assert.equal(t.act('p1', 'guess', { year: y1 - 1 }, stage1).code, 'already')

  // p2 guesses, p3 leaves -> no longer waited for -> immediate reveal!
  t.act('p2', 'guess', { year: y1 - 3 })
  assert.equal(t.tv().step, 'guess')
  t.leave('p3')
  assert.equal(t.tv().step, 'show')
  assert.equal(t.scores().p1, 5)
  assert.equal(t.scores().p2, 2)

  // Skip refused during show
  assert.equal(t.skip().ok, false)
  // Stale stage tap refused
  assert.equal(t.act('p1', 'guess', { year: y1 - 2 }, stage1).code, 'stale-stage')

  t.waitForDeadline() // show -> photo 2: latecomer is now playing!
  assert.equal(t.tv().step, 'guess')
  assert.notEqual(t.phone(late), null)

  // Away & back: p1 locks in, goes away; p2 locks in; late goes away -> immediate reveal, p1 keeps points!
  const y2 = t.state().deck[1].year
  t.act('p1', 'guess', { year: y2 })
  t.lock('p1')
  t.act('p2', 'guess', { year: y2 - 1 })
  t.lock(late)
  // Wait for away threshold (room marks disconnected players away after 15s)
  t.wait(16_000)
  assert.equal(t.tv().step, 'show')
  assert.equal(t.scores().p1, 10)
  assert.equal(t.scores().p2, 6)
  t.unlock('p1')
  t.unlock(late)

  t.waitForDeadline() // show -> photo 3
  assert.equal(t.tv().step, 'guess')
  // Skip ends round with no points
  const beforeSkip = t.scores()
  assert.equal(t.skip().ok, true)
  assert.equal(t.tv().step, 'show')
  assert.equal(t.tv().skipped, true)
  assert.deepEqual(t.scores(), beforeSkip)
})

test('fewest (1) and most (8) players with longest 4-byte names and long captions stay under 6 KiB', async () => {
  // 1 player solo
  const solo = await startYear({ players: 1, seed: 5, options: { photos: 'four' } })
  solo.waitForDeadline()
  for (let r = 1; r <= 4; r++) {
    const y = solo.state().deck[r - 1].year
    solo.act('p1', 'guess', { year: y })
    assert.equal(solo.tv().step, 'show')
    solo.waitForDeadline()
  }
  assert.equal(solo.view().stage, 'results')
  assert.equal(solo.scores().p1, 20)
  assert.ok([...solo.view().moment.text].length <= MAX_NOTE_LETTERS)

  // 8 players with longest 4-byte UTF-8 letter names (MAX_NAME_LENGTH = 12) and 120-char captions
  const longName = '𠀀'.repeat(12)
  const names = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i + 1}`, longName]))
  const longPhotos = Array.from({ length: 6 }, (_, i) => ({
    id: `long-${i}`,
    kind: 'event',
    name: '🌺'.repeat(120),
    year: 1995 + i * 5,
  }))
  const full = await startYear({ players: 8, seed: 6, options: { photos: 'six' }, names, photos: longPhotos })
  const checkSizes = () => {
    const tvBytes = Buffer.byteLength(JSON.stringify(full.tv()), 'utf8')
    assert.ok(tvBytes <= MAX_VIEW_BYTES, `TV view ${tvBytes} exceeds ${MAX_VIEW_BYTES}`)
    for (const id of full.players()) {
      const pv = full.phone(id)
      if (!pv) continue
      const pBytes = Buffer.byteLength(JSON.stringify(pv), 'utf8')
      assert.ok(pBytes <= MAX_VIEW_BYTES, `Phone view ${pBytes} exceeds ${MAX_VIEW_BYTES}`)
    }
  }
  checkSizes()
  full.waitForDeadline()
  checkSizes()
  for (const id of full.players()) full.act(id, 'guess', { year: 2010 })
  assert.equal(full.tv().step, 'show')
  checkSizes()
})

test('40 seeded games for each player count (1 to 8) always end, score accurately, and leak no secret', async () => {
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= 40; seed++) {
      const rand = mulberry32(players * 10_000 + seed * 131)
      const pick = n => Math.floor(rand() * n)
      const chance = p => rand() < p
      const little = players >= 3 && seed % 3 === 0 ? [`p${players}`] : []
      const options = { photos: ['four', 'six', 'ten'][seed % 3] }
      const t = await startYear({ players, seed, options, little })

      let steps = 0
      while (t.status() === 'playing') {
        assert.ok(++steps < 5_000, `Stuck at players=${players} seed=${seed}`)
        assertNoSecretsBeforeReveal(t)
        const st = t.state()
        if (st.step === 'ready' || st.step === 'show') {
          t.waitForDeadline()
          continue
        }
        const beforeScores = t.scores()
        const prevStage = t.view().stageNumber
        if (chance(0.06)) {
          t.skip()
        } else if (chance(0.15)) {
          t.waitForDeadline()
        } else {
          t.wait(pick(4_000))
          if (t.status() !== 'playing') break
          const currentPlayers = t.players()
          const id = currentPlayers[pick(currentPlayers.length)]
          if (chance(0.03) && currentPlayers.length > 1) {
            t.leave(id)
          } else if (chance(0.03) && currentPlayers.length < 8) {
            t.join()
          } else if (chance(0.04)) {
            const seat = t.room.getState().players.find(p => p.id === id)
            if (seat?.connected) t.lock(id)
            else t.unlock(id)
          } else {
            const pv = t.phone(id)
            if (pv && pv.step === 'guess' && pv.guessOffset === null) {
              const y = pv.minYear + pick(pv.span + 1)
              const r = t.act(id, 'guess', { year: y })
              assert.equal(r.ok, true)
              if (t.state()?.step === 'guess') assertNoSecretsBeforeReveal(t, r.reply)
            }
          }
        }
        // Whenever a round transitioned into `show`, verify points against bot.points()
        if (t.status() === 'playing' && t.view().stageNumber !== prevStage && t.state()?.step === 'show') {
          const expected = bot.points(t.state())
          const afterScores = t.scores()
          for (const id of t.players()) {
            const delta = (afterScores[id] ?? 0) - (beforeScores[id] ?? 0)
            assert.equal(delta, expected[id] ?? 0, `Score mismatch for ${id} at players=${players} seed=${seed}`)
          }
        }
      }
      assert.equal(t.view().stage, 'results')
    }
  }
})
