// Every game there is, played by simulate.mjs in seconds and without a browser: 40 games with the fewest players,
// with 5 and with 8, and 10 with every other number. Two games at a time, so that twelve of them fit into the
// five minutes a test run may take.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gameList } from './party.mjs'
import { loadGame } from './simulate.mjs'

const SIMULATE = fileURLToPath(new URL('simulate.mjs', import.meta.url))
const run = (...args) => new Promise(done => {
  execFile(process.execPath, [SIMULATE, ...args], (error, out, err) => done({ ok: !error, said: `${out}${err}` }))
})
const { ids } = await gameList()

describe('every game, with every number of players', { concurrency: 2 }, () => {
  for (const id of ids) {
    test(id, async () => {
      const { min } = await loadGame(id)
      const all = Array.from({ length: 9 - min }, (_, i) => min + i)
      const often = [...new Set([min, Math.max(min, 5), 8])]
      for (const [counts, games] of [[often, 40], [all.filter(n => !often.includes(n)), 10]]) {
        const { ok, said } = await run(id, '--games', String(games), '--players', counts.join(','))
        assert.ok(ok, said.split('\n').filter(line => /player|FAIL|Error/.test(line)).join('\n') || said)
        assert.equal(said.match(new RegExp(`: ${games} of ${games} games ended`, 'g'))?.length, counts.length, said)
      }
    })
  }
})
