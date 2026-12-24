// The two games recorded before games/registry.mjs existed must still play exactly the same.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GAMES_PER_KIND, RECORDED_DIR, SAMPLE_SEEDS, digest, recordGame } from './record-games.mjs'

for (const [kind, seed] of Object.entries(SAMPLE_SEEDS)) {
  test(`recorded ${kind} game ${seed} plays the same, step by step`, () => {
    const recorded = readFileSync(join(RECORDED_DIR, `${kind}-sample.jsonl`), 'utf8').trimEnd().split('\n')
    const played = recordGame(kind, seed)
    for (const [i, line] of recorded.entries()) {
      assert.deepEqual(JSON.parse(JSON.stringify(played[i] ?? null)), JSON.parse(line), `step ${i + 1}`)
      assert.equal(JSON.stringify(played[i]), line, `step ${i + 1}: the order of the fields`)
    }
    assert.equal(played.length, recorded.length)
  })
}

test(`all ${GAMES_PER_KIND} recorded games of each kind play the same, byte for byte`, () => {
  const recorded = JSON.parse(readFileSync(join(RECORDED_DIR, 'digests.json'), 'utf8'))
  for (const [kind, digests] of Object.entries(recorded)) {
    assert.equal(digests.length, GAMES_PER_KIND)
    const changed = digests
      .map((expected, i) => (digest(recordGame(kind, i + 1)) === expected ? null : i + 1))
      .filter(Boolean)
    assert.deepEqual(changed, [], `${kind} games that changed (compare them with record-games.mjs --full)`)
  }
})
