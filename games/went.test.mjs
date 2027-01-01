import assert from 'node:assert/strict'
import test from 'node:test'
import { WENT_MAX_BYTES, createWent } from './went.mjs'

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

test('how the sound of a run went is a line of its own, beside the other one', () => {
  let clock = 0
  const logs = [], went = createWent({ now: () => clock, report: line => logs.push(line) }), sound = [1, 8, 2300, 48000, 11, -1, 190, 24, 0, 2, 12, 41]
  assert.equal(went('lantern', { sound }), true)
  assert.equal(went('lantern', [3580, 17, 17, 1, 34, 55, 147, 180, 29, 236, 540]), true)
  assert.equal(went('lantern', { sound }), false) // Once a game.
  assert.equal(logs[0], 'gamesTvSound:lantern:on=1:files=8:open=2300:rate=48000:base=11:output=none:stamp=190:coarse=24:early=0:begins=2:off=12:off95=41')
  clock = 3010
  for (const wrong of [{ sound: sound.slice(1) }, { sound: [...sound.slice(1), 'player'] }, { sound: [...sound.slice(1), 5001] }, { sound: [...sound.slice(1), -2] }, { sound: 'on' }, { sound, name: 'Ana' }, { name: sound }, 7]) assert.equal(went('lantern', wrong), false)
  assert.ok(JSON.stringify({ sound: [1, 20, 600000, 384000, 5000, 5000, 5000, 5000, 300, 1000, 5000, 5000] }).length <= WENT_MAX_BYTES)
  assert.equal(logs.length, 2)
})
