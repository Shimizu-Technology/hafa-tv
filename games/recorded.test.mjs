// The two games recorded before games/registry.mjs existed must still play exactly the same, except
// where a rule was changed on purpose. Those games are named here and digests.json stays as recorded.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GAMES_PER_KIND, RECORDED_DIR, SAMPLE_SEEDS, digest, recordGame } from './record-games.mjs'

// Nothing drawn, no points: in these a turn ended after right guesses at a blank canvas, or (200) paid
// a drawer who had gone away before drawing anything.
const CHANGED_ON_PURPOSE = {
  match: {},
  draw: {
    15: '2eba59053ba760b9',
    54: '8888058951d2b9a5',
    63: '6fdd4031ae27990e',
    66: '03be340b134d0e62',
    69: 'c0f9af99c2457ba5',
    71: 'c97491343659a5eb',
    79: '9f76991d8da0ce1c',
    100: '8d0f67d52cf3bd7f',
    104: '5bb5b8151adc13a8',
    113: 'b8747d5331a55958',
    138: '6c5a3aa7ddcffdaa',
    157: 'ae7b733e981c0051',
    172: '3655df3b78526ef6',
    177: '784632674905acc5',
    200: '5d75130a92ad1d23',
  },
}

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
    const changed = Object.fromEntries(digests
      .map((expected, i) => [i + 1, expected, digest(recordGame(kind, i + 1))])
      .filter(([, expected, played]) => played !== expected)
      .map(([seed, , played]) => [seed, played]))
    assert.deepEqual(changed, CHANGED_ON_PURPOSE[kind], `${kind} games that changed (compare them with record-games.mjs --full)`)
  }
})
