// The two games recorded before games/registry.mjs existed must still play exactly the same, except
// where a rule was changed on purpose. Those games are named here and digests.json stays as recorded.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GAMES_PER_KIND, RECORDED_DIR, SAMPLE_SEEDS, digest, recordGame } from './record-games.mjs'

// Nothing drawn, no points: in these a turn ended after right guesses at a blank canvas, or (200) paid
// a drawer who had gone away before drawing anything. In the match games and the others the crown goes back to
// whoever had it when their phone comes back. In the others too few phones are here for a while, and the game now waits
// for them (standstill.mjs).
const CHANGED_ON_PURPOSE = {
  match: {
    7: 'ece83140b377c3d0',
    28: '5d5be85517c94ee4',
    35: '9db3ac686ea2d119',
    37: 'e8e34cdb2228bf19',
    38: 'e3b340b28d560b98',
    44: 'cb1875a9e82a5ae1',
    82: '78f21b46e44bd200',
    93: 'ae23000252ab01cb',
    98: '69af81151bd68738',
    104: 'fae01f10c559f8e2',
    110: 'dd3e4d60043ea946',
    118: '0a6ff62b4da2111c',
    123: '69cfaefead7eedcd',
    132: '30078e9b7c202c42',
    140: '1974e391ef4826e2',
    147: '959cc6b7212047ba',
    154: 'd71908fff0100069',
    166: 'e0e1aab86f0b9edd',
    172: '3f829f98d2baf6c9',
    176: '620aa397717c1aa9',
    177: '158d73e2a6863a33',
    186: 'e75b48ae332a13f6',
    197: '4d911853e2ce5b74',
    199: '982d592c435309de',
  },
  draw: {
    1: '3883a8b0680d1b58',
    9: '12dea2b46d855b79',
    15: '93dacd61c51be9ea',
    17: 'b81342130806bbf8',
    18: '983d5e72e009531f',
    24: '3690a4acb3a83901',
    33: 'ff3e8d0f25900106',
    38: 'b57a798d3daec535',
    43: 'd6e06e8d52a26660',
    45: '484b0dac3d0af2f4',
    54: '8888058951d2b9a5',
    57: 'eb5eab4071e14cde',
    63: '6fdd4031ae27990e',
    66: '1656a990b66ab867',
    67: 'f3bc2a93acbf4fec',
    69: 'c0f9af99c2457ba5',
    71: 'dcc7423595988853',
    79: '9f76991d8da0ce1c',
    100: '5ff81f1a54254085',
    104: '5bb5b8151adc13a8',
    105: 'a9fa76c26ea70da2',
    113: '9fd2bc73da276c9c',
    115: '970601d5891f7dea',
    120: '2185d3c993f91d1f',
    138: '6c5a3aa7ddcffdaa',
    150: '296948e62d0aea81',
    154: 'ff0abcb22234b013',
    155: 'bc9c6f3127817bfe',
    157: 'd5f98ac05dacd3d8',
    161: '084e3e7a8022f8fe',
    162: 'e0f984d9c697e1b7',
    163: '3aa4ccfdb0019181',
    172: '3655df3b78526ef6',
    173: '383cfb70d339d2a6',
    177: '784632674905acc5',
    184: 'e6d8b31f4fa8fece',
    185: 'f4d351c4544a8665',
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
