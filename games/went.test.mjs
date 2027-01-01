import assert from 'node:assert/strict'
import test from 'node:test'
import { createWent } from './went.mjs'

test('Lantern Run logs a bounded numeric render summary only for its own game', () => {
  let clock = 0
  const logs = []
  const went = createWent({ now: () => clock, report: line => logs.push(line) })
  const run = [3580, 17, 17, 1, 34, 55, 147, 180, 29, 236, 540]
  assert.equal(went('mix', run), false)
  assert.equal(went('lantern', [...run.slice(0, -1), 'player']), false)
  assert.equal(went('lantern', run), true)
  assert.equal(went('lantern', run), false)
  assert.deepEqual(logs, ['gamesTvWent:lantern:frames=3580:median=17:p95=17:quality=1:max=34:cues=55:cueMedian=147:cueP95=180:verdicts=29:verdictMedian=236:verdictP95=540'])
  clock = 3010
  assert.equal(went('mix', [3500, 17, 19, 0]), true)
})

test('a six-second stall retains the entire Lantern summary', () => {
  const logs = []
  const went = createWent({ report: line => logs.push(line) })
  assert.equal(went('lantern', [20, 17, 6000, 1, 6000, 1, 6147, 6147, 1, 236, 236]), true)
  assert.match(logs[0], /p95=6000:quality=1:max=6000:cues=1:cueMedian=6147/)
})
