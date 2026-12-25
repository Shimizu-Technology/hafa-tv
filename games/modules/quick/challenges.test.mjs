// Tests for the 24 Quick Hands challenges: art keys, variants, little-player simplification,
// compact payloads, and non-repeating deck selection across games.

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

test('at least 24 unique challenges exist, all with valid art and simpler little-player variants', () => {
  assert.ok(CHALLENGES.length >= 24, `expected >= 24 challenges, got ${CHALLENGES.length}`)
  assert.equal(new Set(CHALLENGES.map(c => c.id)).size, CHALLENGES.length)

  for (const ch of CHALLENGES) {
    assert.ok(ch.shout.length >= 3 && ch.shout.length <= 16, `${ch.id} shout too long: ${ch.shout}`)
    assert.ok(ch.minMs >= 180 && ch.minMs <= 1000, `${ch.id} minMs out of range: ${ch.minMs}`)
    assert.ok(ch.weakChance > 0 && ch.weakChance < ch.strongChance && ch.strongChance <= 0.96, `${ch.id} rival chances`)

    const seenVariants = new Set()
    for (let seed = 1; seed <= 30; seed++) {
      const built = ch.build(mulberry32(seed * 97 + ch.id.length))
      assert.equal(built.tv.id, ch.id)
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
