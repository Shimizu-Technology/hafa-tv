// Rules, privacy, fairness, and panel-logic tests for Guess the Year (`year`).
// Covers every rule in games-rules.md, secret isolation, anti-leak wheel range,
// photo filtering & mid-game removal, Little player cap, solo scoring, local timezone,
// all 9 mutation-tested protections, reviewer's fixed-year exploit check,
// panel auto-lock & timeline layout, and 40 seeded games per player count (1 to 8).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import test from 'node:test'
import { MAX_NOTE_LETTERS, MAX_VIEW_BYTES } from '../../module-game.mjs'
import { loadModule } from '../../modules.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { createRoom } from '../../room.mjs'
import { WAIT_MS } from '../../standstill.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import bot from './bot.test.mjs'
import phonePanel from './phone.js'
import {
  BAND_SIZE,
  GUESS_MS,
  LITTLE_MAX_POINTS,
  SHOW_MS,
  SLIDE_MS,
  checkPhotos,
  computeWheelRange,
  currentYearOf,
  drawDeck,
  photos as onPhotosChanged,
  resolveYear,
  scoreGuesses,
  start as startRule,
  usablePhotos,
} from './rules.mjs'

const FOLDER = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '')
const SAMPLE_PHOTOS = JSON.parse(readFileSync(new URL('./data/sample.json', import.meta.url), 'utf8'))
const PACK = { id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }

let cachedModule = null
async function getModule() {
  if (!cachedModule) cachedModule = await loadModule(FOLDER, 'year')
  return cachedModule
}

// Plays Guess the Year through the real `room.mjs` + `module-game.mjs` contract.
// Because `feature/p7.01-game-contract` does not pass `photos` into `rules.start` yet (p7.22 wires that),
// this test helper passes `photos` explicitly to `rules.start` ONLY when supplied by the test.
async function startYear(opts = {}) {
  const {
    players = 4,
    seed = 1,
    options = {},
    little = [],
    names = {},
    startNow = new Date(2026, 11, 24, 12, 0, 0).getTime(),
    year,
  } = opts
  const photos = Object.hasOwn(opts, 'photos') ? opts.photos : SAMPLE_PHOTOS
  const mod = await getModule()
  assert.deepEqual(mod.manifest.needs, ['photos'])
  const manifest = {
    ...mod.manifest,
    needs: [],
    options: mod.manifest.options.map(row => ({ ...row, value: options[row.key] ?? row.value })),
  }
  const rules = {
    ...mod.rules,
    start: args => mod.rules.start({ ...args, photos, ...(year !== undefined ? { year } : {}) }),
  }
  const random = mulberry32(seed * 104_729)
  let now = startNow
  let joined = 0
  const room = createRoom({
    now,
    random,
    packs: [PACK],
    modules: [{ ...mod, manifest, rules }],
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
  const hostSkip = (id = 'p1', stage = room.getState().stageNumber) => run({ type: 'skip', tokenHash: token(id), stage })
  const lock = id => run({ type: 'disconnect', tokenHash: token(id) })
  const unlock = id => run({ type: 'connect', tokenHash: token(id) })
  const leave = id => run({ type: 'leave', tokenHash: token(id) })
  const setLittle = (targetId, flag) => run({ type: 'set-little', tokenHash: token('p1'), targetPlayerId: targetId, little: flag })

  for (let i = 0; i < players; i++) join()
  const started = run({ type: 'start-game', tokenHash: token('p1'), game: 'year', stage: room.getState().stageNumber })
  if (!started.ok) throw new Error(`Could not start: ${started.code}`)

  return {
    room, act, view, wait, waitForDeadline, skip, hostSkip, join, leave, lock, unlock, setLittle,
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
  if (!st || (st.step !== 'guess' && st.step !== 'slide')) return
  const current = st.deck[st.round - 1]
  const tvJson = JSON.stringify(t.tv())
  assert.equal(tvJson.includes(String(current.year)), false, `TV view leaked true year ${current.year}: ${tvJson}`)
  assert.equal(tvJson.includes(current.name), false, `TV view leaked caption ${current.name}`)
  assert.equal(/"year"|"caption"|"guesses"|"closestIds"|"points"|"maxYear"/.test(tvJson), false, `TV view leaked secret field: ${tvJson}`)
  for (const id of t.players()) {
    const pv = t.phone(id)
    if (pv === null) continue
    const pJson = JSON.stringify(pv)
    assert.equal(/"photoId"|"photoStep"/.test(pJson), false, `Phone ${id} received photoId!`)
    assert.equal(/"year"|"caption"|"guesses"|"closestIds"|"points"|"mine"|"maxYear"/.test(pJson), false, `Phone ${id} leaked secret field: ${pJson}`)
    assert.equal(pJson.includes(String(current.year)), false, `Phone ${id} leaked true year ${current.year}: ${pJson}`)
    assert.equal(pJson.includes(current.name), false, `Phone ${id} leaked caption ${current.name}`)
  }
  if (lastReply) {
    const rJson = JSON.stringify(lastReply)
    assert.equal(rJson.includes(String(current.year)), false, `Act reply leaked true year ${current.year}: ${rJson}`)
    assert.equal(rJson.includes(current.name), false, `Act reply leaked caption ${current.name}`)
  }
}

// ---- Finding 1: start({ ..., photos }) only, never falls back to sample pictures

test('start accepts only photos argument, never plays sample pictures when no list is given', async () => {
  const seats = [{ id: 'p1', connected: true, away: false, little: false, crown: true }]
  const now = new Date(2026, 11, 24, 12, 0, 0).getTime()
  const random = mulberry32(1)

  // Missing photos (even if data.photos and data.sample are populated!) -> ends kindly, never plays samples
  const resNoPhotos = startRule({
    seats,
    options: { photos: 'six' },
    data: { photos: SAMPLE_PHOTOS, sample: SAMPLE_PHOTOS },
    now,
    random,
  })
  assert.equal(resNoPhotos.state.step, 'over')
  assert.equal(resNoPhotos.state.noPhotos, true)
  assert.deepEqual(resNoPhotos.state.deck, [])

  // Through the real room with photos: undefined -> results kindly
  const t = await startYear({ players: 2, photos: undefined })
  assert.equal(t.view().stage, 'results')
  assert.equal(t.view().moment.text, 'Needs photos from different years')

  // checkPhotos returns exact { ok, reason } shape
  assert.deepEqual(checkPhotos(undefined, now), { ok: false, reason: 'no-photos' })
  assert.deepEqual(checkPhotos([], now), { ok: false, reason: 'no-photos' })
  assert.deepEqual(checkPhotos([
    { id: 'a', kind: 'event', name: 'A', year: 2022 },
    { id: 'b', kind: 'place', name: 'B', year: 2024 },
  ], now), { ok: false, reason: 'narrow-span' })
  assert.deepEqual(checkPhotos(SAMPLE_PHOTOS, now), { ok: true, reason: null })
})

// ---- Privacy promise first (Removal #1 of 9): hidden upcoming photo NEVER appears later

test('privacy: a photo hidden mid-game (upcoming in deck or reserve) never appears in any later round', () => {
  const pool = [
    { id: 'p-1', kind: 'event', name: 'Alpha Morning', year: 1992 },
    { id: 'p-2', kind: 'place', name: 'Bravo Valley', year: 1997 },
    { id: 'p-3', kind: 'event', name: 'Charlie Pier', year: 2003 },
    { id: 'p-4', kind: 'place', name: 'Delta Meadow', year: 2009 },
    { id: 'p-5', kind: 'event', name: 'Echo Harbor', year: 2015 },
    { id: 'p-6', kind: 'place', name: 'Foxtrot Ridge', year: 2021 },
    { id: 'p-7', kind: 'event', name: 'Golf Lanterns', year: 2024 },
  ]
  const seats = [
    { id: 'p1', connected: true, away: false, little: false, crown: true },
    { id: 'p2', connected: true, away: false, little: false, crown: false },
  ]
  const now = new Date(2026, 6, 1).getTime()
  const rand = mulberry32(42)
  let st = startRule({ seats, options: { photos: 'four' }, photos: pool, now, random: rand }).state
  // Pick an upcoming photo in deck (index 2) AND one in reserve to hide
  const hiddenDeckPhoto = st.deck[2]
  const hiddenReservePhoto = st.reserve[0]
  assert.ok(hiddenDeckPhoto && hiddenReservePhoto)
  const trimmed = pool.filter(p => p.id !== hiddenDeckPhoto.id && p.id !== hiddenReservePhoto.id)

  st = onPhotosChanged(st, { seats, photos: trimmed, now, random: rand }).state
  const stateJson = JSON.stringify(st)
  assert.equal(stateJson.includes(hiddenDeckPhoto.id), false)
  assert.equal(stateJson.includes(hiddenDeckPhoto.name), false)
  assert.equal(stateJson.includes(hiddenReservePhoto.id), false)
  assert.equal(stateJson.includes(hiddenReservePhoto.name), false)

  // Every deck & reserve photo in remaining game excludes both hidden photos
  const allIds = [...st.deck, ...st.reserve].map(p => p.id)
  assert.equal(allIds.includes(hiddenDeckPhoto.id), false)
  assert.equal(allIds.includes(hiddenReservePhoto.id), false)
})

// ---- Removal #2 of 9: a leaver's guess does NOT count for closest

test('leaver: a player who guesses exact then leaves does not steal closest from remaining players', async () => {
  const t = await startYear({ players: 3, seed: 11, options: { photos: 'four' } })
  const trueYear = t.state().deck[0].year
  const minYear = t.state().minYear
  const maxYear = t.state().maxYear
  const far1 = trueYear - 6 >= minYear ? trueYear - 6 : trueYear + 6
  const far2 = trueYear - 10 >= minYear ? trueYear - 10 : Math.min(maxYear, trueYear + 10)

  t.act('p1', 'guess', { year: trueYear }) // exact, then leaves!
  t.act('p2', 'guess', { year: far1 })     // 6 years off
  t.leave('p1')
  assert.equal(t.tv().step, 'guess')
  t.act('p3', 'guess', { year: far2 })     // 10 years off

  assert.equal(t.tv().step, 'slide')
  t.waitForDeadline() // slide -> show
  assert.equal(t.tv().step, 'show')
  assert.equal(t.tv().guesses.some(g => g.id === 'p1'), false)
  assert.equal(t.phone('p2').closestIds.includes('p1'), false)
  assert.deepEqual(t.phone('p2').closestIds, ['p2'])
  assert.equal(t.scores().p2, 2)
  assert.equal(t.scores().p3, 0)
})

// ---- Removal #3 of 9: a photo already played never comes again (even with removals/refills)

test('no repeats: a photo already played never comes up again across a full game or after mid-game removal', async () => {
  for (const setting of ['six', 'ten']) {
    const t = await startYear({ players: 2, seed: 19, options: { photos: setting } })
    const seen = new Set()
    while (t.status() === 'playing') {
      if (t.tv().step === 'guess') {
        const pid = t.tv().photoId
        assert.equal(seen.has(pid), false, `Photo ${pid} repeated!`)
        seen.add(pid)
        t.act('p1', 'guess', { year: t.state().deck[t.state().round - 1].year })
        t.act('p2', 'guess', { year: t.state().deck[t.state().round - 1].year })
      } else {
        t.waitForDeadline()
      }
    }
    assert.equal(seen.size, setting === 'six' ? 6 : 10)
  }

  // Also verify via photos() refill that an already-played photo is never pulled back into deck/reserve
  const seats = [{ id: 'p1', connected: true, away: false, little: false, crown: true }]
  const now = new Date(2026, 6, 1).getTime()
  const rand = mulberry32(7)
  let st = startRule({ seats, options: { photos: 'four' }, photos: SAMPLE_PHOTOS, now, random: rand }).state
  // Start round 1 (records deck[0] in playedIds), finish it, start round 2, then remove round 2's photo
  const r1 = onPhotosChanged(st, { seats, photos: SAMPLE_PHOTOS, now, random: rand }).state
  const playedId = r1.deck[0].id
  const step1 = { ...r1, step: 'guess', round: 1, playedIds: [playedId] }
  const step2 = { ...step1, step: 'guess', round: 2, playedIds: [playedId, r1.deck[1].id] }
  const withoutR2 = SAMPLE_PHOTOS.filter(p => p.id !== r1.deck[1].id)
  const after = onPhotosChanged(step2, { seats, photos: withoutR2, now, random: rand }).state
  const futureIds = [...after.deck.slice(1), ...after.reserve].map(p => p.id)
  assert.equal(futureIds.includes(playedId), false)
})

// ---- Finding 2 & Removal #4 of 9: distinct years first, never all within 2 years, fixed-year player exploit check

test('deck draws different years first, never draws a narrow set, and beats a fixed-year player on a skewed 89-photo library', () => {
  // Build reviewer's skewed 89-photo library: 70 photos from 2023-2025 + 19 older photos across 2005-2022
  const skewed = []
  let idx = 0
  for (let i = 0; i < 24; i++) skewed.push({ id: `s-${++idx}`, kind: 'event', name: `Recent A ${i}`, year: 2023 })
  for (let i = 0; i < 24; i++) skewed.push({ id: `s-${++idx}`, kind: 'place', name: `Recent B ${i}`, year: 2024 })
  for (let i = 0; i < 22; i++) skewed.push({ id: `s-${++idx}`, kind: 'person', name: `Recent C ${i}`, year: 2025 })
  for (let y = 2005; y <= 2022; y++) skewed.push({ id: `s-${++idx}`, kind: 'event', name: `Older ${y}`, year: y })
  skewed.push({ id: `s-${++idx}`, kind: 'place', name: 'Oldest 2002', year: 2002 })
  assert.equal(skewed.length, 89)

  const seats = [
    { id: 'p1', connected: true, away: false, little: false, crown: true },
    { id: 'p2', connected: true, away: false, little: false, crown: false },
  ]
  const now = new Date(2026, 6, 1).getTime()
  let fixedTotal = 0
  let rounds = 0
  for (let seed = 1; seed <= 300; seed++) {
    const st = startRule({ seats, options: { photos: 'six' }, photos: skewed, now, random: mulberry32(seed * 7919) }).state
    const years = st.deck.map(p => p.year)
    // All 6 drawn photos must have 6 distinct years (since 22 distinct years exist)
    assert.equal(new Set(years).size, 6, `Expected 6 distinct years, got ${years}`)
    assert.ok(Math.max(...years) - Math.min(...years) >= 3)
    for (const y of years) {
      // Fixed-year player always guesses 2024 (pure distance points without opponent)
      fixedTotal += Math.max(0, 5 - Math.abs(2024 - y))
      rounds++
    }
  }
  const fixedAvg = fixedTotal / rounds
  // Before distinct-years-first, always guessing 2024 scored ~3.48/photo; now it falls near ~1.1/photo
  assert.ok(fixedAvg < 1.8, `Fixed-year player averaged ${fixedAvg.toFixed(2)} pts/photo (expected < 1.8)`)

  // Even when a pool has only 2 distinct years (e.g. 8 photos from 2024 and 1 photo from 2015),
  // drawn 4-photo set is NEVER all 2024 (spread >= 3 guaranteed!)
  const twoYearPool = [
    ...Array.from({ length: 8 }, (_, i) => ({ id: `y24-${i}`, kind: 'event', name: `Same ${i}`, year: 2024 })),
    { id: 'y15-0', kind: 'place', name: 'Old One', year: 2015 },
  ]
  for (let seed = 1; seed <= 40; seed++) {
    const st = startRule({ seats, options: { photos: 'four' }, photos: twoYearPool, now, random: mulberry32(seed * 31) }).state
    const yrs = st.deck.map(p => p.year)
    assert.ok(Math.max(...yrs) - Math.min(...yrs) >= 3, `Drawn set was all within 2 years: ${yrs}`)
  }

  // Direct test of the drawDeck spread guard (when wanted <= 3 and 3 distinct years fall within 2 years):
  // removing the spread swap guard fails this test immediately.
  const tightPool = [
    { id: 't-22', kind: 'event', name: 'Tight 2022', year: 2022 },
    { id: 't-23', kind: 'place', name: 'Tight 2023', year: 2023 },
    { id: 't-24', kind: 'event', name: 'Tight 2024', year: 2024 },
    { id: 't-10', kind: 'place', name: 'Anchor 2010', year: 2010 },
  ]
  for (let seed = 1; seed <= 60; seed++) {
    const { deck } = drawDeck(tightPool, 3, mulberry32(seed * 53))
    const yrs = deck.map(p => p.year)
    assert.ok(Math.max(...yrs) - Math.min(...yrs) >= 3, `drawDeck spread guard failed on seed ${seed}: ${yrs}`)
  }
})

// ---- Removal #5 of 9: Little is read again at the start of each round

test('little flag is re-read at the start of each round, not frozen from round 1', async () => {
  const t = await startYear({ players: 2, seed: 8, options: { photos: 'four' }, little: [] })
  assert.equal(t.phone('p2').band, false)

  // Crown turns Little ON for p2 mid-round 1: stays false during round 1, becomes true in round 2!
  assert.equal(t.setLittle('p2', true).ok, true)
  assert.equal(t.phone('p2').band, false)
  const y1 = t.state().deck[0].year
  t.act('p1', 'guess', { year: y1 })
  t.act('p2', 'guess', { year: y1 })
  assert.equal(t.tv().step, 'slide')
  t.waitForDeadline() // slide -> show
  t.waitForDeadline() // show -> photo 2
  assert.equal(t.phone('p2').band, true)

  // Crown turns Little OFF mid-round 2: stays true during round 2, becomes false in round 3!
  assert.equal(t.setLittle('p2', false).ok, true)
  assert.equal(t.phone('p2').band, true)
  const y2 = t.state().deck[1].year
  t.act('p1', 'guess', { year: y2 })
  t.act('p2', 'guess', { year: y2 })
  assert.equal(t.tv().step, 'slide')
  t.waitForDeadline() // slide -> show
  t.waitForDeadline() // show -> photo 3
  assert.equal(t.phone('p2').band, false)
})

// ---- Finding 4 & Removal #6 of 9: away players excluded when others present, solo/all-away included

test('away players are excluded from next round when others are present, but a solo player briefly away is not shut out', async () => {
  // Multi-player: p2 goes away during round 1 -> excluded from round 2
  const t = await startYear({ players: 2, seed: 9, options: { photos: 'four' } })
  t.lock('p2')
  t.wait(11_000) // > AWAY_MS (10 s): p2 is now away
  const y1 = t.state().deck[0].year
  t.act('p1', 'guess', { year: y1 }) // p1 finishes round 1 immediately (p2 away, not waited for)
  assert.equal(t.tv().step, 'slide')
  t.waitForDeadline() // slide -> show
  assert.equal(t.tv().step, 'show')
  t.waitForDeadline() // show -> photo 2: p2 is still away, p1 is present
  assert.equal(t.tv().step, 'guess')
  assert.equal(t.phone('p2'), null, 'Away player must not be put in round 2 while p1 is present')
  assert.notEqual(t.phone('p1'), null)

  // Solo player locks phone during the reveal and comes back right after photo 2 starts
  const solo = await startYear({ players: 1, seed: 10, options: { photos: 'four' } })
  solo.act('p1', 'guess', { year: solo.state().deck[0].year })
  assert.equal(solo.tv().step, 'slide')
  solo.waitForDeadline() // slide -> show
  assert.equal(solo.tv().step, 'show')
  solo.lock('p1')
  solo.waitForDeadline() // 10 s AWAY_MS fires first -> p1 becomes away during reveal, and the game stands still
  solo.wait(60_000)
  assert.equal(solo.tv().step, 'show')
  solo.unlock('p1')
  solo.waitForDeadline() // What was left of SHOW_MS -> photo 2, and p1 is NOT shut out!
  assert.equal(solo.tv().step, 'guess')
  assert.notEqual(solo.phone('p1'), null, 'Solo player returning after reveal must not see You are in next')
  assert.equal(solo.act('p1', 'guess', { year: solo.state().deck[1].year }).ok, true)
})

// ---- Removal #7 of 9: Skip clears guesses and names NO closest player

test('skip clears all locked-in guesses, awards 0 points, and names no closest player', async () => {
  const t = await startYear({ players: 3, seed: 12, options: { photos: 'four' } })
  const y1 = t.state().deck[0].year
  t.act('p1', 'guess', { year: y1 })
  t.act('p2', 'guess', { year: y1 })
  const before = t.scores()
  assert.equal(t.skip().ok, true)

  assert.equal(t.tv().step, 'show')
  assert.equal(t.tv().skipped, true)
  assert.deepEqual(t.tv().guesses, [])
  assert.deepEqual(t.tv().points, {})
  assert.equal(t.phone('p1').mine, null)
  assert.deepEqual(t.phone('p1').closestIds, [])
  assert.deepEqual(t.scores(), before)
})

// ---- Removal #8 of 9 & Little cap: server lines up Little band and caps Little at 3 pts

test('little player: server aligns unaligned guesses to 5-year band, caps points at 3, and never marks TV', async () => {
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

  const trueYear = t.state().deck[0].year
  const minYear = t.state().minYear
  const bandStart = minYear + Math.floor((trueYear - minYear) / BAND_SIZE) * BAND_SIZE
  // Send an UNALIGNED year inside the band (bandStart + 3, clamped <= maxYear) to verify server alignment!
  const unaligned = Math.min(bandStart + 3, t.state().maxYear)
  const r2 = t.act('p2', 'guess', { year: unaligned })
  assert.equal(r2.ok, true)
  assert.equal(r2.reply.guessOffset, bandStart - minYear, 'Server must align Little guess to band start')
  t.act('p1', 'guess', { year: trueYear }) // normal player guesses exact -> 5 pts

  assert.equal(t.tv().step, 'slide')
  t.waitForDeadline() // slide -> show
  assert.equal(t.tv().step, 'show')
  assert.equal(JSON.stringify(t.tv()).includes('little'), false)
  assert.equal(JSON.stringify(t.tv()).includes('band'), false)
  assert.equal(t.phone('p2').mine.year, bandStart)
  assert.equal(t.phone('p2').mine.bandEnd, Math.min(bandStart + 4, t.state().maxYear))
  assert.equal(t.phone('p2').mine.diff, 0)
  assert.equal(t.phone('p2').mine.points, LITTLE_MAX_POINTS)
  assert.equal(t.phone('p1').mine.points, 5)
})

// ---- Removal #9 of 9: long captions are cut at 80 letters

test('long photo captions are trimmed to at most 80 letters with ellipsis', async () => {
  const longCaption = 'A'.repeat(120)
  const pool = [
    { id: 'c1', kind: 'event', name: longCaption, year: 1995 },
    { id: 'c2', kind: 'place', name: 'B'.repeat(95), year: 2015 },
    { id: 'c3', kind: 'event', name: 'Short Caption', year: 2022 },
  ]
  const t = await startYear({ players: 1, seed: 3, options: { photos: 'four' }, photos: pool })
  let sawLong = false
  while (t.status() === 'playing') {
    if (t.tv().step === 'guess') {
      t.act('p1', 'guess', { year: t.state().deck[t.state().round - 1].year })
    } else if (t.tv().step === 'slide') {
      t.waitForDeadline()
    } else {
      const cap = t.tv().caption
      assert.ok([...cap].length <= 80, `Caption length ${[...cap].length} exceeded 80`)
      if (cap.startsWith('AAAA')) {
        assert.equal([...cap].length, 80)
        assert.ok(cap.endsWith('…'))
        assert.equal(t.phone('p1').caption, cap)
        sawLong = true
      }
      t.waitForDeadline()
    }
  }
  assert.equal(sawLong, true)
})

// ---- Finding 5: mid-game photo changes checked against wheel range and spread

test('mid-game photo list changes exclude photos outside the wheel and end kindly if spread collapses to <= 2 years', () => {
  const seats = [
    { id: 'p1', connected: true, away: false, little: false, crown: true },
    { id: 'p2', connected: true, away: false, little: false, crown: false },
  ]
  const now = new Date(2026, 6, 1).getTime()
  const rand = mulberry32(15)
  const basePool = [
    { id: 'm1', kind: 'event', name: 'Old One', year: 2005 },
    { id: 'm2', kind: 'place', name: 'Mid One', year: 2018 },
    { id: 'm3', kind: 'event', name: 'Recent One', year: 2023 },
    { id: 'm4', kind: 'place', name: 'Recent Two', year: 2024 },
  ]
  let st = startRule({ seats, options: { photos: 'four' }, photos: basePool, now, random: rand }).state
  const { minYear } = st // <= 2000

  // 1) Adding a photo older than minYear (e.g. 1950) must NEVER enter deck or reserve
  const with1950 = [...basePool, { id: 'm-1950', kind: 'event', name: 'Way Too Old', year: 1950 }]
  st = onPhotosChanged(st, { seats, photos: with1950, now, random: rand }).state
  assert.equal([...st.deck, ...st.reserve].some(p => p.id === 'm-1950'), false)

  // 2) Editing the current photo's year outside the wheel drops & replaces it
  const inRound1 = { ...st, step: 'guess', round: 1, playedIds: [st.deck[0].id] }
  const editedCurrent = basePool.map(p => (p.id === inRound1.deck[0].id ? { ...p, year: minYear - 20 } : p))
  const resEdited = onPhotosChanged(inRound1, { seats, photos: editedCurrent, now, random: rand })
  assert.equal(resEdited.window, true)
  assert.notEqual(resEdited.state.deck[0]?.id, inRound1.deck[0].id)

  // 3) Hiding the only old photos so remaining library is all within 2 years (2023-2024) ends kindly
  const collapsed = basePool.filter(p => p.year >= 2023)
  const resCollapsed = onPhotosChanged(inRound1, { seats, photos: collapsed, now, random: rand })
  assert.equal(resCollapsed.state.step, 'over')
  assert.equal(resCollapsed.window, true)
})

// ---- Finding 7: solo scoring & "Closest!" badge, local timezone, multi-player scoring

test('solo play scores purely by distance with closest only within 3 years; multi-player closest gets >= 2', async () => {
  // Multi-player scoring checks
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

  // Multi-player tie far off -> both get 2
  const res2 = scoreGuesses({
    p1: { year: 2001, bandEnd: 2001 },
    p2: { year: 2019, bandEnd: 2019 },
    p3: { year: 1995, bandEnd: 1995 },
  }, 2010)
  assert.deepEqual(res2.points, { p1: 2, p2: 2 })
  assert.deepEqual(res2.closestIds.sort(), ['p1', 'p2'])

  // Solo scoring checks: exact 5 (closest true), 3 off -> 2 (closest true), 4 off -> 1 (closest false), 10 off -> 0 (closest false)
  const soloExact = scoreGuesses({ p1: { year: 2010, bandEnd: 2010 } }, 2010, { solo: true })
  assert.deepEqual(soloExact.points, { p1: 5 })
  assert.deepEqual(soloExact.closestIds, ['p1'])

  const soloThree = scoreGuesses({ p1: { year: 2013, bandEnd: 2013 } }, 2010, { solo: true })
  assert.deepEqual(soloThree.points, { p1: 2 })
  assert.deepEqual(soloThree.closestIds, ['p1'])

  const soloFour = scoreGuesses({ p1: { year: 2014, bandEnd: 2014 } }, 2010, { solo: true })
  assert.deepEqual(soloFour.points, { p1: 1 })
  assert.deepEqual(soloFour.closestIds, [])

  const soloFar = scoreGuesses({ p1: { year: 1998, bandEnd: 1998 } }, 2010, { solo: true })
  assert.deepEqual(soloFar.points, {})
  assert.deepEqual(soloFar.closestIds, [])

  // Verify end-to-end solo far miss gives 0 pts and solo: true in views
  const solo = await startYear({ players: 1, seed: 5, options: { photos: 'four' } })
  const y = solo.state().deck[0].year
  const farYear = y - 10 >= solo.state().minYear ? y - 10 : Math.min(solo.state().maxYear, y + 10)
  solo.act('p1', 'guess', { year: farYear })
  assert.equal(solo.tv().step, 'slide')
  solo.waitForDeadline() // slide -> show
  assert.equal(solo.tv().step, 'show')
  assert.equal(solo.tv().solo, true)
  assert.equal(solo.phone('p1').solo, true)
  assert.equal(solo.phone('p1').mine.closest, false)
  assert.equal(solo.phone('p1').mine.points, 0)
  assert.equal(solo.scores().p1, 0)
})

test('calendar year across New Year: reads explicit year field on monotonic clock and never falls back to fixed 2026', async () => {
  // Construct 00:30 AM on Jan 1, 2027 in the server's LOCAL time zone
  const localNewYear = new Date(2027, 0, 1, 0, 30, 0).getTime()
  assert.equal(currentYearOf(localNewYear), 2027)
  // Monotonic uptime clock (now = 1000) without explicit year uses machine's local date, never hardcoded 2026
  assert.equal(resolveYear(undefined, 1_000), new Date().getFullYear())
  // Explicit `year` overrides monotonic `now` cleanly
  assert.equal(resolveYear(2027, 1_000), 2027)
  assert.equal(resolveYear(2026, 1_000), 2026)

  // Across New Year on a monotonic room clock (startNow = 1_000):
  // - On Dec 31, 2026 (`year: 2026`), a 2027 photo is excluded and the wheel caps at 2026.
  // - On Jan 1, 2027 (`year: 2027`), the 2027 photo is included and the wheel reaches 2027.
  const nyPool = [
    { id: 'ny-1', kind: 'event', name: 'Old Harbor', year: 2010 },
    { id: 'ny-2', kind: 'place', name: 'Midway Coast', year: 2018 },
    { id: 'ny-3', kind: 'event', name: 'Late 2026', year: 2026 },
    { id: 'ny-4', kind: 'place', name: 'New Year 2027', year: 2027 },
  ]
  assert.deepEqual(usablePhotos(nyPool, 2026).map(p => p.id), ['ny-1', 'ny-2', 'ny-3'])
  assert.deepEqual(usablePhotos(nyPool, 2027).map(p => p.id), ['ny-1', 'ny-2', 'ny-3', 'ny-4'])
  assert.deepEqual(checkPhotos(nyPool, 2027), { ok: true, reason: null })

  const game2026 = await startYear({ players: 2, seed: 4, startNow: 1_000, year: 2026, options: { photos: 'four' }, photos: nyPool })
  assert.equal(game2026.state().maxYear, 2026)
  assert.equal(game2026.state().deck.some(p => p.id === 'ny-4'), false)

  const game2027 = await startYear({ players: 2, seed: 4, startNow: 1_000, year: 2027, options: { photos: 'four' }, photos: nyPool })
  assert.equal(game2027.state().maxYear, 2027)
  assert.equal(game2027.state().deck.some(p => p.id === 'ny-4'), true)

  // Live photos() call also honors `year: 2027` on monotonic clock
  const seats = [{ id: 'p1', connected: true, away: false, little: false, crown: true }]
  const afterNy = onPhotosChanged(game2027.state(), { seats, photos: nyPool, year: 2027, now: 5_000, random: mulberry32(9) }).state
  assert.equal([...afterNy.deck, ...afterNy.reserve].some(p => p.id === 'ny-4'), true)
})

test('evening memory (used) avoids repeating photos in the next game and finished() supports early ends', async () => {
  const seats = [
    { id: 'p1', connected: true, away: false, little: false, crown: true },
    { id: 'p2', connected: true, away: false, little: false, crown: false },
  ]
  const now = new Date(2026, 6, 1).getTime()
  const g1 = startRule({ seats, options: { photos: 'six' }, photos: SAMPLE_PHOTOS, used: [], now, random: mulberry32(21) }).state
  const firstIds = g1.deck.map(p => p.id)
  const g2 = startRule({ seats, options: { photos: 'six' }, photos: SAMPLE_PHOTOS, used: firstIds, now, random: mulberry32(22) }).state
  const secondIds = g2.deck.map(p => p.id)
  // Sample pool has 12 photos: second 6-photo game should draw all 6 unseen photos!
  assert.equal(secondIds.some(id => firstIds.includes(id)), false, `Second game repeated evening photos: ${secondIds}`)

  // Early end (e.g. everyone away for WAIT_MS) calls finished(state, { seats, early: true }) and gets a moment
  const t = await startYear({ players: 1, seed: 30, options: { photos: 'four' } })
  t.act('p1', 'guess', { year: t.state().deck[0].year })
  assert.equal(t.tv().step, 'slide')
  t.waitForDeadline() // slide -> show
  assert.equal(t.tv().step, 'show')
  t.waitForDeadline() // show -> photo 2
  t.lock('p1')
  t.wait(11_000) // away
  t.wait(WAIT_MS) // -> early end to results
  assert.equal(t.view().stage, 'results')
  assert.equal(t.view().endReason, 'too-few-players')
  assert.ok(t.view().moment && t.view().moment.text.length > 0 && [...t.view().moment.text].length <= MAX_NOTE_LETTERS)
})

// ---- Core game flow, secrets, wheel range, removals, and size bounds

test('full game: starts straight on Photo 1 (no duplicate intro) -> guess -> show -> results with 4, 6, and 10 photos', async () => {
  for (const [setting, expectedRounds] of [['four', 4], ['six', 6], ['ten', 10]]) {
    const t = await startYear({ players: 3, seed: 7, options: { photos: setting } })
    assert.equal(t.tv().step, 'guess')
    assert.equal(t.tv().durationMs, GUESS_MS)
    assert.equal(t.tv().pill, `Photo 1 of ${expectedRounds}`)
    assertNoSecretsBeforeReveal(t)

    for (let r = 1; r <= expectedRounds; r++) {
      assert.equal(t.tv().step, 'guess')
      assert.equal(t.tv().pill, `Photo ${r} of ${expectedRounds}`)
      assert.equal(t.tv().photoStep, 4)
      assertNoSecretsBeforeReveal(t)

      const trueYear = t.state().deck[r - 1].year
      const { minYear } = t.state()
      const r1 = t.act('p1', 'guess', { year: trueYear })
      assert.equal(r1.ok, true)
      assertNoSecretsBeforeReveal(t, r1.reply)
      assert.deepEqual(t.phone('p1').done, ['p1'])
      const r2 = t.act('p2', 'guess', { year: Math.max(minYear, trueYear - 2) })
      assert.equal(r2.ok, true)
      assertNoSecretsBeforeReveal(t, r2.reply)
      assert.deepEqual([...t.phone('p1').done].sort(), ['p1', 'p2'])
      const r3 = t.act('p3', 'guess', { year: trueYear - 5 })
      assert.equal(r3.ok, true)

      assert.equal(t.tv().step, 'slide')
      assert.equal(t.tv().durationMs, SLIDE_MS)
      assertNoSecretsBeforeReveal(t)
      t.waitForDeadline()

      assert.equal(t.tv().step, 'show')
      assert.equal(t.tv().durationMs, SHOW_MS)
      assert.equal(t.tv().year, trueYear)
      assert.equal(t.tv().caption, t.state().deck[r - 1].name)
      assert.equal(t.phone('p1').photoId, undefined)
      assert.equal(t.phone('p1').mine.points, 5)
      assert.equal(t.phone('p2').mine.points, 3)
      assert.equal(t.phone('p3').mine.points, 0)
      t.waitForDeadline()
    }
    assert.equal(t.view().stage, 'results')
    assert.deepEqual(t.scores(), { p1: 5 * expectedRounds, p2: 3 * expectedRounds, p3: 0 })
    assert.ok([...t.view().moment.text].length <= MAX_NOTE_LETTERS)
  }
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
    for (let r = 1; r <= 4; r++) {
      const current = t.state().deck[r - 1]
      assertNoSecretsBeforeReveal(t)
      const res = t.act('p1', 'guess', { year: current.year })
      assert.equal(res.ok, true)
      assertNoSecretsBeforeReveal(t, res.reply)
      const p1View = t.phone('p1')
      assert.equal(p1View.minYear + p1View.guessOffset, current.year)
      assert.equal(p1View.minYear + p1View.span, 2026)

      t.act('p2', 'guess', { year: current.year - 1 })
      assert.equal(t.tv().step, 'slide')
      assertNoSecretsBeforeReveal(t)
      t.waitForDeadline()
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
      assert.equal(minYear % 5, 0)
      assert.ok(minYear <= oldest - 5)
      assert.ok(minYear >= oldest - 19)
      assert.equal(maxYear, 2026)
      seen.add(minYear)
    }
    assert.equal(seen.size, 3)
  }
})

test('photo filtering and current-photo removal during guess and show', async () => {
  const now = new Date(2026, 6, 1).getTime()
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
  assert.deepEqual(usablePhotos(raw, now).map(p => p.id), ['ok1', 'ok2'])

  const pool = [
    { id: 'k1', kind: 'event', name: 'Photo One', year: 1995 },
    { id: 'k2', kind: 'place', name: 'Photo Two', year: 2002 },
    { id: 'k3', kind: 'event', name: 'Photo Three', year: 2009 },
    { id: 'k4', kind: 'place', name: 'Photo Four', year: 2016 },
    { id: 'k5', kind: 'event', name: 'Photo Five', year: 2023 },
  ]
  const t = await startYear({ players: 2, seed: 3, options: { photos: 'four' }, photos: pool })
  const cur1 = t.state().deck[0]
  t.act('p1', 'guess', { year: cur1.year })
  const seats = t.room.getState().players.map(p => ({ id: p.id, connected: p.connected, away: p.away, little: false, crown: p.id === 'p1' }))
  const resGuess = onPhotosChanged(t.state(), { seats, photos: pool.filter(p => p.id !== cur1.id), now: t.now(), random: mulberry32(9) })
  assert.equal(resGuess.window, true)
  assert.equal(resGuess.points, undefined)
  assert.equal(resGuess.state.step, 'guess')
  assert.equal(resGuess.state.round, 1)
  assert.equal(resGuess.state.replaced, true, 'Mid-round hidden photo must flag freshPhoto')
  assert.notEqual(resGuess.state.deck[0].id, cur1.id)
  assert.equal(JSON.stringify(resGuess.state).includes(cur1.name), false)

  const t2 = await startYear({ players: 2, seed: 3, options: { photos: 'four' }, photos: pool })
  const firstPhoto = t2.state().deck[0]
  t2.act('p1', 'guess', { year: firstPhoto.year })
  t2.act('p2', 'guess', { year: firstPhoto.year })
  assert.equal(t2.tv().step, 'slide')
  t2.waitForDeadline()
  assert.equal(t2.tv().step, 'show')
  const resShow = onPhotosChanged(t2.state(), { seats, photos: pool.filter(p => p.id !== firstPhoto.id), now: t2.now(), random: mulberry32(11) })
  assert.equal(resShow.window, true)
  assert.equal(resShow.state.step, 'guess')
  assert.equal(resShow.state.round, 2)
  assert.equal(resShow.state.deck.length, 4)
  assert.equal(JSON.stringify(resShow.state).includes(firstPhoto.name), false)
})

test('latecomers, action validation, stale stage, idempotent replay, and 8-player longest-text view size', async () => {
  const t = await startYear({ players: 2, seed: 4, options: { photos: 'four' } })
  const late = t.join()
  assert.equal(t.phone(late), null)
  assert.equal(t.act(late, 'guess', { year: 2010 }).code, 'not-you')
  assert.equal(t.act('p1', 'guess', { year: t.state().minYear - 1 }).code, 'bad-choice')
  assert.equal(t.act('p1', 'guess', { year: t.state().maxYear + 1 }).code, 'bad-choice')

  const y1 = t.state().deck[0].year
  const stage1 = t.view().stageNumber
  const first = t.act('p1', 'guess', { year: y1 })
  assert.deepEqual(t.act('p1', 'guess', { year: y1 }, stage1), first)
  assert.equal(t.act('p1', 'guess', { year: y1 - 1 }, stage1).code, 'already')
  t.act('p2', 'guess', { year: y1 - 2 })
  assert.equal(t.tv().step, 'slide')
  assert.equal(t.act('p1', 'guess', { year: y1 - 2 }, stage1).code, 'stale-stage')
  assert.equal(t.act('p1', 'guess', { year: y1 - 2 }).code, 'not-now')
  t.waitForDeadline()
  assert.equal(t.tv().step, 'show')
  assert.equal(t.act('p1', 'guess', { year: y1 - 2 }).code, 'not-now')

  t.waitForDeadline()
  assert.notEqual(t.phone(late), null)

  // 8 players with longest 4-byte names and long captions stay well under 6 KiB
  const longName = '𠀀'.repeat(12)
  const names = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i + 1}`, longName]))
  const longPhotos = Array.from({ length: 6 }, (_, i) => ({
    id: `long-${i}`, kind: 'event', name: '🌺'.repeat(120), year: 1995 + i * 5,
  }))
  const full = await startYear({ players: 8, seed: 6, options: { photos: 'six' }, names, photos: longPhotos })
  for (const id of full.players()) full.act(id, 'guess', { year: 2010 })
  assert.equal(full.tv().step, 'slide')
  assert.ok(Buffer.byteLength(JSON.stringify(full.tv()), 'utf8') <= MAX_VIEW_BYTES)
  full.waitForDeadline()
  assert.equal(full.tv().step, 'show')
  assert.ok(Buffer.byteLength(JSON.stringify(full.tv()), 'utf8') <= MAX_VIEW_BYTES)
  for (const id of full.players()) {
    assert.ok(Buffer.byteLength(JSON.stringify(full.phone(id)), 'utf8') <= MAX_VIEW_BYTES)
  }
})

// ---- Slide-before-reveal secrecy: NO answer, round points, or changed totals until the pin stops

test('before the pin stops (slide): no TV or player view contains answer, round points, or changed totals — including after reload and after Skip during slide', async () => {
  const t = await startYear({ players: 3, seed: 14, options: { photos: 'four' } })

  // Finish Round 1 so players enter Round 2 with non-zero prior totals (p1=5, p2=3, p3=0)
  const y1 = t.state().deck[0].year
  t.act('p1', 'guess', { year: y1 })
  t.act('p2', 'guess', { year: Math.max(t.state().minYear, y1 - 2) })
  t.act('p3', 'guess', { year: Math.max(t.state().minYear, y1 - 8) })
  assert.equal(t.tv().step, 'slide')
  t.waitForDeadline() // slide -> show
  assert.equal(t.tv().step, 'show')
  const scoresBeforeR2 = t.scores()
  assert.equal(scoresBeforeR2.p1, 5)
  assert.equal(scoresBeforeR2.p2, 3)
  t.waitForDeadline() // show -> Round 2 guess

  // Round 2: everyone guesses (p1 exact -> would score +5, p2 1 off -> would score +4)
  assert.equal(t.tv().step, 'guess')
  const guessStage = t.view().stageNumber
  const cur = t.state().deck[1]
  t.act('p1', 'guess', { year: cur.year })
  t.act('p2', 'guess', { year: cur.year > t.state().minYear ? cur.year - 1 : cur.year + 1 })
  t.act('p3', 'guess', { year: t.state().minYear })

  // Pin is now sliding! Helper checks EVERY full room view (TV + all 3 players) for zero leaks & unchanged totals.
  const assertCleanSlide = label => {
    assert.equal(t.tv().step, 'slide', `${label}: TV must be on slide`)
    assertNoSecretsBeforeReveal(t)
    assert.deepEqual(t.scores(), scoresBeforeR2, `${label}: totals changed before pin stopped!`)
    const tvFull = t.view()
    assert.equal(JSON.stringify(tvFull.panel).includes(String(cur.year)), false, `${label}: TV panel leaked true year`)
    assert.equal(JSON.stringify(tvFull.panel).includes(cur.name), false, `${label}: TV panel leaked caption`)
    for (const p of tvFull.players) {
      assert.equal(p.score, scoresBeforeR2[p.id], `${label}: TV player ${p.id} total changed during slide`)
    }
    for (const id of t.players()) {
      const pFull = t.view(id)
      assert.equal(pFull.panel.step, 'slide', `${label}: phone ${id} must be on slide`)
      assert.equal(pFull.canSkip, false, `${label}: Skip must not be offered during slide`)
      assert.equal(pFull.you.score, scoresBeforeR2[id], `${label}: phone ${id} own total changed during slide`)
      for (const p of pFull.players) {
        assert.equal(p.score, scoresBeforeR2[p.id], `${label}: phone ${id} saw ${p.id} total change during slide`)
      }
      const pJson = JSON.stringify(pFull.panel)
      assert.equal(pJson.includes(String(cur.year)), false, `${label}: phone ${id} panel leaked true year`)
      assert.equal(pJson.includes(cur.name), false, `${label}: phone ${id} panel leaked caption`)
      assert.equal(/"year"|"caption"|"points"|"closestIds"|"mine"|"diff"/.test(pJson), false, `${label}: phone ${id} leaked reveal field`)
    }
  }

  // 1) Immediately as slide starts
  assertCleanSlide('slide-start')

  // 2) Mid-slide after a simulated reload (700 ms in, fresh room.view calls for TV and every player)
  t.wait(700)
  assertCleanSlide('after-reload-mid-slide')

  // 3) After Skip during the slide (operator-skip, host skip, AND stale-stage skip from guess)
  assert.equal(t.skip().ok, false)
  assert.equal(t.hostSkip('p1').ok, false)
  assert.equal(t.hostSkip('p1', guessStage).ok, false)
  assertCleanSlide('after-skip-during-slide')

  // 4) Pin stops (SLIDE_MS ends): year, caption, round points, and updated totals ALL arrive together!
  t.waitForDeadline()
  assert.equal(t.tv().step, 'show')
  assert.equal(t.tv().year, cur.year)
  assert.equal(t.tv().caption, cur.name)
  assert.equal(t.tv().points.p1, 5)
  assert.equal(t.tv().points.p2, 4)
  assert.equal(t.scores().p1, scoresBeforeR2.p1 + 5)
  assert.equal(t.scores().p2, scoresBeforeR2.p2 + 4)
  assert.equal(t.view('p1').you.score, scoresBeforeR2.p1 + 5)
  assert.equal(t.phone('p1').year, cur.year)
  assert.equal(t.phone('p1').mine.points, 5)
})

// ---- Panel logic tests (DOM-free mock): phone auto-lock + TV timeline scaling & grouping

function makeMockEl(tag, className = '', text = '') {
  const listeners = new Map()
  const attrs = new Map()
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    className,
    textContent: text,
    value: '',
    disabled: false,
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    get firstChild() { return this.children[0] ?? null },
    get offsetWidth() { return 100 },
    classList: {
      add: cls => { const s = new Set(node.className.split(/\s+/).filter(Boolean)); s.add(cls); node.className = [...s].join(' ') },
      remove: cls => { const s = new Set(node.className.split(/\s+/).filter(Boolean)); s.delete(cls); node.className = [...s].join(' ') },
      toggle: (cls, force) => { if (force) node.classList.add(cls); else node.classList.remove(cls) },
      contains: cls => node.className.split(/\s+/).includes(cls),
    },
    append(...items) { for (const item of items) this.appendChild(item) },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child },
    removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); child.parentNode = null; return child },
    replaceChildren(...items) { this.children = []; this.append(...items) },
    setAttribute(k, v) { attrs.set(k, String(v)) },
    getAttribute(k) { return attrs.get(k) ?? null },
    addEventListener(type, fn) { const list = listeners.get(type) ?? []; list.push(fn); listeners.set(type, list) },
    dispatch(type, event = {}) { for (const fn of listeners.get(type) ?? []) fn({ preventDefault() {}, target: this, ...event }) },
    closest(sel) { const cls = sel.replace(/^\./, ''); return this.classList.contains(cls) ? this : null },
    findAll(cls) {
      const out = []
      const walk = n => { if (n.classList.contains(cls)) out.push(n); for (const c of n.children) walk(c) }
      walk(this)
      return out
    },
  }
  return node
}

test('phone panel: touching the wheel shows auto-use message, sends dialled year, shows live waiting strip, and holds reveal year', async () => {
  const root = makeMockEl('div')
  const sent = []
  const players = [
    { id: 'p1', name: 'Ada', avatar: 'avatar-01', colorSlot: 3 },
    { id: 'p2', name: 'Ben', avatar: 'avatar-02', colorSlot: 6 },
  ]
  const ctx = {
    el: makeMockEl,
    art: (key, alt) => makeMockEl('img', '', alt),
    name: p => p.name || p.id,
    buzz: () => {},
    act: name => async fields => { sent.push({ name, fields }); return { ok: true, reply: { locked: true, guessOffset: 0 } } },
  }
  phonePanel.mount(root, ctx)
  phonePanel.update({
    stageNumber: 2, step: 'guess', durationMs: GUESS_MS, timeLeftMs: 1_060,
    minYear: 1990, span: 36, band: false, guessOffset: null, lockedCount: 0, totalCount: 2,
    freshPhoto: true, done: [], players,
  })
  assert.match(root.findAll('year-kicker')[0].textContent, /Fresh photo/)
  // Tap "+" to dial a year (marks wheel as touched!)
  const steppers = root.findAll('year-step-btn')
  steppers[1].dispatch('pointerdown')
  const status = root.findAll('year-status')[0]
  assert.match(status.textContent, /^We’ll use 2009 unless you change it$/)

  // Wait ~120 ms so the (timeLeftMs - 1000 = 60 ms) auto-lock timer fires
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0], { name: 'guess', fields: { year: 2009 } })

  // While waiting after locking in, phone shows the live waiting strip with players' colorSlot rings
  phonePanel.update({
    stageNumber: 2, step: 'guess', durationMs: GUESS_MS, timeLeftMs: 12_000,
    minYear: 1990, span: 36, band: false, guessOffset: 19, lockedCount: 1, totalCount: 2,
    freshPhoto: false, done: ['p1'], players,
  })
  assert.equal(root.findAll('year-wait-wrap')[0].hidden, false)
  assert.equal(root.findAll('year-wait-chip').length, 2)
  assert.equal(root.findAll('year-wait-chip')[0].classList.contains('is-done'), true)
  assert.equal(root.findAll('year-wait-chip')[1].classList.contains('is-done'), false)

  // During `slide`, phone renders "Watch the TV!" / "••••" with NO answer or points in the view
  phonePanel.update({
    stageNumber: 3, step: 'slide', durationMs: SLIDE_MS, timeLeftMs: SLIDE_MS,
    minYear: 1990, span: 36, band: false, players,
  })
  assert.equal(root.findAll('year-reveal-year')[0].textContent, '••••')
  assert.equal(root.findAll('year-reveal-kicker')[0].textContent, 'Watch the TV!')

  // Once `show` arrives, phone renders the true year and points immediately
  phonePanel.update({
    stageNumber: 4, step: 'show', durationMs: SHOW_MS, timeLeftMs: SHOW_MS,
    year: 2015, caption: 'Beach Sunset', skipped: false, solo: false,
    mine: { year: 2015, bandEnd: 2015, diff: 0, points: 5, closest: true },
    closestIds: ['p1'], players,
  })
  assert.equal(root.findAll('year-reveal-year')[0].textContent, '2015')
  assert.equal(root.findAll('year-reveal-kicker')[0].textContent, 'The year was')
  phonePanel.unmount()
})

test('TV panel: colorSlot drives pin color, photo retries on error, Fresh photo badge shows, and slide hides answer until show', async () => {
  const screenSrc = readFileSync(new URL('./screen.js', import.meta.url), 'utf8')
  let panel = null
  const sandbox = {
    HafaGames: { add: (id, def) => { if (id === 'year') panel = def } },
    document: { createElement: tag => makeMockEl(tag) },
    window: { matchMedia: () => ({ matches: false }) },
    setTimeout,
    clearTimeout,
  }
  new Script(screenSrc, { filename: 'screen.js' }).runInNewContext(sandbox)
  assert.ok(panel)

  const root = makeMockEl('div')
  let photoRequests = 0
  const ctx = {
    el: makeMockEl,
    art: (k, a) => makeMockEl('img', '', a),
    photo: (id, step) => {
      photoRequests += 1
      return `/test-photo/${id}/${step}`
    },
    name: p => p.name || p.id,
    strip: () => makeMockEl('div', 'strip'),
  }
  panel.mount(root, ctx)

  // 1) Guess stage: Fresh photo badge + failed photo retries after ~550 ms
  const players = [
    { id: 'p2', name: 'P2', avatar: 'avatar-02', colorSlot: 5 },
    { id: 'p3', name: 'P3', avatar: 'avatar-03', colorSlot: 7 },
  ]
  panel.update({
    stageNumber: 2, step: 'guess', durationMs: GUESS_MS, timeLeftMs: GUESS_MS,
    photoId: 'ph-a7k2', photoStep: 4, freshPhoto: true, done: [], totalPlayers: 2,
    players,
  })
  assert.equal(root.findAll('year-fresh-pill')[0].textContent, 'Fresh photo')
  assert.equal(photoRequests, 1)
  const firstImg = root.findAll('year-photo-img')[0]
  assert.equal(typeof firstImg.onerror, 'function')
  firstImg.onerror()
  await new Promise(resolve => setTimeout(resolve, 650))
  assert.equal(photoRequests, 2, 'Failed photo must be retried after ~0.5 s while still showing')

  // 2) Slide stage: renders players' picks with colorSlot borders, sliding "????" pin, "••••", and zero points
  panel.update({
    stageNumber: 3, step: 'slide', durationMs: SLIDE_MS, timeLeftMs: SLIDE_MS,
    photoId: 'ph-a7k2', photoStep: 4, minYear: 1995, span: 31, players,
    picks: [
      { id: 'p2', offset: 24 }, // 2019
      { id: 'p3', offset: 15 }, // 2010
    ],
  })
  assert.equal(root.findAll('year-show-year')[0].textContent, '••••')
  assert.equal(root.findAll('year-true-year')[0].textContent, '????')
  assert.equal(root.findAll('year-pin-pts').length, 0)
  // colorSlot 5 -> #F0489A (index 5 of SLOT_COLORS), colorSlot 7 -> #AD6306 (index 7), NOT index 0/1!
  const pinCards = root.findAll('year-pin-card')
  assert.equal(pinCards[0].style.borderColor, '#AD6306')
  assert.equal(pinCards[1].style.borderColor, '#F0489A')

  // 3) Show stage: pin lands on true year with points immediately
  panel.update({
    stageNumber: 4, step: 'show', durationMs: SHOW_MS, timeLeftMs: SHOW_MS,
    photoId: 'ph-a7k2', photoStep: 4, minYear: 1995, span: 31, year: 2020, caption: 'Harbor Pier',
    skipped: false, solo: false, players,
    guesses: [
      { id: 'p2', year: 2019, diff: 1, points: 4, closest: true },
      { id: 'p3', year: 2010, diff: 10, points: 0, closest: false },
    ],
    points: { p2: 4 },
  })
  assert.equal(root.findAll('year-show-year')[0].textContent, '2020')
  assert.equal(root.findAll('year-true-year')[0].textContent, '2020')
  assert.equal(root.findAll('year-pin-pts')[0].textContent, '+4')
  panel.unmount()
})

test('TV panel: scales positions without clamping collisions, drops crowded edge ticks, and groups equal guesses', () => {
  const screenSrc = readFileSync(new URL('./screen.js', import.meta.url), 'utf8')
  let panel = null
  const sandbox = {
    HafaGames: { add: (id, def) => { if (id === 'year') panel = def } },
    document: { createElement: tag => makeMockEl(tag) },
    window: { matchMedia: () => ({ matches: true }) },
    setTimeout,
    clearTimeout,
  }
  new Script(screenSrc, { filename: 'screen.js' }).runInNewContext(sandbox)
  assert.ok(panel)

  const root = makeMockEl('div')
  const ctx = {
    el: makeMockEl,
    art: (k, a) => makeMockEl('img', '', a),
    name: p => p.name || p.id,
    strip: () => makeMockEl('div', 'strip'),
  }
  panel.mount(root, ctx)
  const players = Array.from({ length: 8 }, (_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}`, avatar: `avatar-0${i + 1}` }))
  // Wheel 1995..2026 (span 31): tick 2025 is too close to 2026 and must be dropped;
  // 4 players pick 2025 (grouped into 1 pin!) and 4 players pick 2026 (grouped into 1 pin at distinct %)
  panel.update({
    stageNumber: 3, step: 'show', durationMs: SHOW_MS, timeLeftMs: SHOW_MS,
    photoId: 'ph-a7k2', photoStep: 4, minYear: 1995, span: 31, year: 2025, caption: 'Test Scene',
    skipped: false, solo: false, players,
    guesses: [
      { id: 'p1', year: 2025, diff: 0, points: 5, closest: true },
      { id: 'p2', year: 2025, diff: 0, points: 5, closest: true },
      { id: 'p3', year: 2025, diff: 0, points: 5, closest: true },
      { id: 'p4', year: 2025, diff: 0, points: 3, closest: true },
      { id: 'p5', year: 2026, diff: 1, points: 4, closest: false },
      { id: 'p6', year: 2026, diff: 1, points: 4, closest: false },
      { id: 'p7', year: 2026, diff: 1, points: 4, closest: false },
      { id: 'p8', year: 2026, diff: 1, points: 4, closest: false },
    ],
    points: { p1: 5, p2: 5, p3: 5, p4: 3, p5: 4, p6: 4, p7: 4, p8: 4 },
  })

  // Clustered guesses (4 on 2025, 4 on 2026): zooms axis cleanly and groups equal guesses into 2 pins
  const tickLabels = root.findAll('year-axis-label').map(el => el.textContent)
  assert.ok(Number(tickLabels[0]) >= 1995 && Number(tickLabels[0]) <= 2020, `Zoomed axis start expected <= 2020: ${tickLabels}`)
  assert.equal(tickLabels.at(-1), '2026')

  const pins = root.findAll('year-pin')
  assert.equal(pins.length, 2, '8 guesses on 2 years should group into 2 pin cards')
  assert.notEqual(pins[0].style.left, pins[1].style.left, '2025 and 2026 pins must sit at distinct scaled positions')
  assert.equal(pins[0].findAll('year-pin-avatar').length, 4)
  assert.equal(pins[1].findAll('year-pin-avatar').length, 4)
  // Mixed points on grouped pin (5 and 3) omits slash-list so Little is never revealed on TV
  assert.equal(pins[0].findAll('year-pin-pts').length, 0)
  // 4+ closest winners use crisp count summary instead of wrapping 4 names
  assert.equal(root.findAll('year-show-winner')[0].textContent, '4 players nailed it!')

  // Wide spread (1995..2026): edge tick 2025 is too close to 2026 and must be dropped
  panel.update({
    stageNumber: 4, step: 'show', durationMs: SHOW_MS, timeLeftMs: SHOW_MS,
    photoId: 'ph-a7k2', photoStep: 4, minYear: 1995, span: 31, year: 2025, caption: 'Wide Spread',
    skipped: false, solo: false, players,
    guesses: [
      { id: 'p1', year: 1995, diff: 30, points: 0, closest: false },
      { id: 'p2', year: 2025, diff: 0, points: 5, closest: true },
    ],
    points: { p2: 5 },
  })
  const wideTicks = root.findAll('year-axis-label').map(el => el.textContent)
  assert.equal(wideTicks[0], '1995')
  assert.equal(wideTicks.at(-1), '2026')
  assert.equal(wideTicks.includes('2025'), false, `Edge tick 2025 should be dropped near 2026 on wide axis: ${wideTicks}`)
  panel.unmount()
})

// ---- 40 seeded games per player count (1 to 8)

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
        if (st.step === 'slide' || st.step === 'show') {
          const beforeScores = t.scores()
          const prevStage = t.view().stageNumber
          t.waitForDeadline()
          if (t.status() === 'playing' && t.view().stageNumber !== prevStage && t.state()?.step === 'show') {
            const expected = bot.points(t.state())
            const afterScores = t.scores()
            for (const id of t.players()) {
              const delta = (afterScores[id] ?? 0) - (beforeScores[id] ?? 0)
              assert.equal(delta, expected[id] ?? 0, `Score mismatch for ${id} at players=${players} seed=${seed}`)
            }
          }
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
