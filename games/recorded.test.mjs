// The two games recorded before games/registry.mjs existed must still play exactly the same, except
// where a rule was changed on purpose. Those games are named here and digests.json stays as recorded.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GAMES_PER_KIND, RECORDED_DIR, SAMPLE_SEEDS, digest, recordGame } from './record-games.mjs'

// Nothing drawn, no points: in these a turn ended after right guesses at a blank canvas, or (200) paid
// a drawer who had gone away before drawing anything. In the match games and the others the crown goes back to
// whoever had it when their phone comes back. In 16 of them every phone is away for a while, and the game now waits
// for one (standstill.mjs): all the match games that came in with that, and draw 150.
const CHANGED_ON_PURPOSE = {
  match: {
    7: 'ece83140b377c3d0',
    28: '5d5be85517c94ee4',
    35: 'de81ffcfe77a7979',
    37: 'e8e34cdb2228bf19',
    38: '588f601de392a6b6',
    44: '8435f77bcd2c460b',
    82: '78f21b46e44bd200',
    93: '0f2bd4cbe2e3c2ab',
    98: '69af81151bd68738',
    104: '57bde438d065497f',
    110: 'dd3e4d60043ea946',
    118: 'c8d3d89255134ac6',
    123: '69cfaefead7eedcd',
    132: '6e56ed05e2ea37b3',
    140: 'dd40296cad7ffc05',
    147: '4167f8fe3e78b78e',
    154: '5b3268394ee70e68',
    166: 'e0e1aab86f0b9edd',
    172: '3f829f98d2baf6c9',
    176: '620aa397717c1aa9',
    177: '158d73e2a6863a33',
    186: '47915e43e39c7f26',
    197: 'b3d05a1b6ed99d2d',
    199: '982d592c435309de',
  },
  draw: {
    1: '3883a8b0680d1b58',
    9: '4e672f9602171365',
    15: '93dacd61c51be9ea',
    18: '983d5e72e009531f',
    33: 'ff3e8d0f25900106',
    38: 'b57a798d3daec535',
    45: '484b0dac3d0af2f4',
    54: '8888058951d2b9a5',
    57: 'eb5eab4071e14cde',
    63: '6fdd4031ae27990e',
    66: '03be340b134d0e62',
    69: 'c0f9af99c2457ba5',
    71: 'c97491343659a5eb',
    79: '9f76991d8da0ce1c',
    100: '0742f4c0bf020220',
    104: '5bb5b8151adc13a8',
    113: 'b8747d5331a55958',
    115: '970601d5891f7dea',
    120: '2185d3c993f91d1f',
    138: '6c5a3aa7ddcffdaa',
    150: '21f1e976f9fbfc02',
    154: 'ff0abcb22234b013',
    155: 'bc9c6f3127817bfe',
    157: '93cf78ca5dfa6701',
    161: '084e3e7a8022f8fe',
    162: 'e0f984d9c697e1b7',
    172: '3655df3b78526ef6',
    173: '383cfb70d339d2a6',
    177: '784632674905acc5',
    184: 'e6d8b31f4fa8fece',
    187: '2666ad5d05fa4bb6',
    195: '923118aa69150441',
    196: '52473e617774839d',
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
