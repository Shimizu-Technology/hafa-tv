// The TV's part on a pretend page.

import assert from 'node:assert/strict'
import test from 'node:test'
import { pretendTv } from '../../pretend-tv.mjs'
import { startTable } from '../../table.mjs'
import { CELLS } from './rules.mjs'

const folder = new URL('.', import.meta.url)

test('the line with who won how many rounds goes with the player it is about', async () => {
  const table = await startTable({ folder, players: 1 })
  const tv = pretendTv('splash', folder)
  tv.show(table)
  table.waitForDeadline()
  tv.show(table)
  const { room } = table
  const outcome = { cells: [40, 20, 20, 10].map(share => share * CELLS / 100) }
  assert.ok(room.dispatch({ type: 'world', stage: room.getState().stageNumber, outcome }, room.getState().lastNow).ok)
  tv.show(table)
  while (table.tv().step !== 'count') {
    table.waitForDeadline()
    tv.show(table)
  }
  assert.ok(tv.says('Name 1 1 · Computer 0'), tv.root.textContent)
  table.join()
  table.leave('p1')
  tv.show(table)
  assert.ok(!tv.says('· Computer'), tv.root.textContent)
})
