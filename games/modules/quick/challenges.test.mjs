// Tests for the 22 distinct Quick Hands challenges: art keys, variants, little-player simplification,
// TV spoiler safety, compact payloads, and non-repeating deck selection across games.

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { mulberry32 } from '../../test-helpers.mjs'
import { BY_ID, CHALLENGES, pickDeck } from './challenges.mjs'

const ART_DIR = fileURLToPath(new URL('../../art/', import.meta.url))
const NON_ART_STRINGS = new Set([
  'left', 'right', 'up', 'down', 'milk', 'juice', 'air', 'sand', 'cloud',
  ...CHALLENGES.map(c => c.id),
  ...CHALLENGES.map(c => c.shout),
])

function collectArtKeys(obj, found = new Set()) {
  if (!obj || typeof obj !== 'object') return found
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (typeof item === 'string' && !NON_ART_STRINGS.has(item)) found.add(item)
      else collectArtKeys(item, found)
    }
    return found
  }
  for (const [k, v] of Object.entries(obj)) {
    if (['id', 'shout', 'dir', 'dirs', 'fill', 'cover', 'seaSide'].includes(k)) continue
    if (typeof v === 'string' && !NON_ART_STRINGS.has(v)) found.add(v)
    else if (typeof v === 'object') collectArtKeys(v, found)
  }
  return found
}

test('at least 20 unique challenges exist, all with valid art, distinct jobs, and simpler little-player variants', () => {
  assert.ok(CHALLENGES.length >= 20, `expected >= 20 challenges, got ${CHALLENGES.length}`)
  assert.equal(new Set(CHALLENGES.map(c => c.id)).size, CHALLENGES.length)
  // Removed duplicate/dull jobs must stay gone; upgraded arcade jobs present.
  for (const removed of ['stop-meter', 'two-taps', 'pick-biggest', 'feed-animal']) {
    assert.equal(BY_ID[removed], undefined, `${removed} should have been removed`)
  }
  assert.ok(BY_ID['whack-crab'] && BY_ID['switch-all'])

  for (const ch of CHALLENGES) {
    assert.ok(ch.shout.length >= 3 && ch.shout.length <= 16, `${ch.id} shout too long: ${ch.shout}`)
    assert.ok(ch.minMs >= 150 && ch.minMs <= 1000, `${ch.id} minMs out of range: ${ch.minMs}`)
    assert.ok(ch.weakChance > 0 && ch.weakChance < ch.strongChance && ch.strongChance <= 0.96, `${ch.id} rival chances`)

    const seenVariants = new Set()
    for (let seed = 1; seed <= 30; seed++) {
      const built = ch.build(mulberry32(seed * 97 + ch.id.length))
      assert.equal(built.tv.id, ch.id)
      assert.equal(built.tv.shout, ch.shout, `${ch.id} tv.shout matches shout`)
      assert.equal(built.normal.id, ch.id)
      assert.equal(built.little.id, ch.id)

      // Every art key referenced must exist in games/art/
      for (const key of collectArtKeys(built)) {
        assert.ok(existsSync(`${ART_DIR}${key}.svg`), `${ch.id}: missing games/art/${key}.svg`)
      }

      // Specs stay tiny so views stay well under 1 KiB
      assert.ok(Buffer.byteLength(JSON.stringify(built.tv)) < 256, `${ch.id} tv spec too big`)
      assert.ok(Buffer.byteLength(JSON.stringify(built.normal)) < 420, `${ch.id} normal spec too big`)
      assert.ok(Buffer.byteLength(JSON.stringify(built.little)) < 420, `${ch.id} little spec too big`)

      seenVariants.add(JSON.stringify(built.normal))
    }
    assert.ok(seenVariants.size >= 3, `${ch.id} should produce multiple distinct variants, got ${seenVariants.size}`)
  }
})

test('TV pictures match the job without giving away or contradicting phone answers', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = mulberry32(seed * 53)
    // Put hat: TV only sends the hat art, never an animal that could be wrong or leak the answer.
    const hat = BY_ID['put-hat'].build(r)
    assert.equal(hat.tv.other, undefined)
    assert.equal(hat.tv.art, hat.normal.hat)

    // Match: TV shows a neutral matching picture, NOT the phone's secret match.
    const pair = BY_ID['connect-pair'].build(r)
    assert.notEqual(pair.tv.art, pair.normal.left[pair.normal.leftHit])
    assert.notEqual(pair.tv.art, pair.little.left[pair.little.leftHit])

    // Uncover it: TV never receives the hidden prize.
    const sand = BY_ID['clear-sand'].build(r)
    assert.equal(sand.tv.art, undefined)
    assert.equal(sand.tv.prize, undefined)
    assert.ok(sand.tv.cover === 'sand' || sand.tv.cover === 'cloud')

    // Fix it: always requires 2 or 3 taps (90 or 180 deg), never a dull 1-tap (270 deg).
    const turn = BY_ID['turn-upright'].build(r)
    assert.ok(turn.normal.startAngle === 90 || turn.normal.startAngle === 180)
    assert.equal(turn.little.startAngle, 180)

    // Spot missing & shadow: TV never leaks the phone's answer.
    const miss = BY_ID['spot-missing'].build(r)
    assert.notEqual(miss.tv.art, miss.normal.items[miss.normal.gone])
    assert.notEqual(miss.tv.other, miss.normal.items[miss.normal.gone])
    const shadow = BY_ID['match-shadow'].build(r)
    assert.notEqual(shadow.tv.art, shadow.normal.choices[shadow.normal.answer])
  }
})

test('dont-touch computer players are never better than human players', () => {
  const dt = BY_ID['dont-touch']
  assert.equal(dt.dontTouch, true)
  assert.ok(dt.strongChance <= 0.60, `dont-touch strongChance too high: ${dt.strongChance}`)
})

test('pickDeck never repeats within a game and avoids recent games', () => {
  const random = mulberry32(42)
  const game1 = pickDeck([], 10, random).map(c => c.id)
  assert.equal(new Set(game1).size, 10)

  const game2 = pickDeck(game1, 10, random).map(c => c.id)
  assert.equal(new Set(game2).size, 10)
  // 24 total challenges: game 1 used 10, so game 2 must have 0 overlap!
  assert.equal(game2.filter(id => game1.includes(id)).length, 0)

  const game3 = pickDeck([...game1, ...game2], 10, random).map(c => c.id)
  assert.equal(new Set(game3).size, 10)
  // The remaining 4 fresh challenges must all appear in game 3, and the rest from the oldest half (game 1).
  const freshLeft = CHALLENGES.map(c => c.id).filter(id => !game1.includes(id) && !game2.includes(id))
  for (const id of freshLeft) assert.ok(game3.includes(id), `expected fresh challenge ${id} in game 3`)
  assert.equal(game3.filter(id => game2.includes(id)).length, 0, 'game 3 should not repeat game 2 immediately')
})
