// The TV's and the phone's part on a pretend page: what they say when somebody has left, or after a page was loaded again.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { pretendPage, pretendTv } from '../../pretend-tv.mjs'
import { startTable } from '../../table.mjs'
import { INTRO_STEPS, frame, scene, step, world } from './rules.mjs'

const folder = new URL('.', import.meta.url)

function endHole({ room }, putts) {
  const outcome = { putts: putts.map(([strokes, at]) => ({ strokes, in: at, ace: strokes === 1 })), best: null }
  assert.ok(room.dispatch({ type: 'world', stage: room.getState().stageNumber, outcome }, room.getState().lastNow).ok)
}

test('the TV never says "You": the line with who won how many holes is empty once that player has left', async () => {
  const table = await startTable({ folder, players: 1, options: { holes: 'three' } })
  const tv = pretendTv('golf', folder)
  tv.show(table)
  table.waitForDeadline()
  tv.show(table)
  endHole(table, [[1, 100], [2, 100], [2, 100], [2, 100]])
  tv.show(table)
  assert.ok(tv.says('Name 1 1 · Computer 0'), tv.root.textContent)
  table.join()
  table.leave('p1')
  tv.show(table)
  assert.doesNotMatch(tv.root.textContent, /\bYou\b|Computer 0/)
})

test('a picture that arrives after the game is over draws nothing', async () => {
  const table = await startTable({ folder, players: 1 })
  const tv = pretendTv('golf', folder)
  tv.show(table)
  assert.ok(tv.pictures.length > 1)
  tv.pictures[0].onload()
  tv.panel.unmount()
  tv.draws = 0
  for (const picture of tv.pictures) picture.onload()
  assert.equal(tv.draws, 0)
})

test('FREE goes with the free putt, also on a TV that was switched on after it', async () => {
  const table = await startTable({ folder, players: 2 })
  table.waitForDeadline()
  const state = { ...table.state(), golfers: table.state().golfers.map((golfer, i) => ({ ...golfer, free: i === 0 ? 1 : 0 })) }
  const round = world(state, { random: () => 0.5 })
  const go = (steps, more) => { for (let i = 0; i < steps; i++) step(round, { p1: { x: 0, y: 0, held: false, pressed: false, button: false, away: false, ...more } }, () => 0.5) }
  const says = () => {
    const tv = pretendTv('golf', folder)
    const { panel, players, stageNumber } = table.view()
    tv.panel.update({ ...panel, golfers: panel.golfers.map((golfer, i) => ({ ...golfer, free: i === 0 ? 1 : 0 })), players: players.map(player => ({ ...player, name: 'Name' })), stageNumber })
    tv.panel.scene(scene(round))
    const numbers = frame(round, round.step)
    tv.panel.frame(numbers)
    tv.panel.draw(numbers, numbers, 0)
    return tv.texts.includes('FREE')
  }
  go(INTRO_STEPS + 1)
  assert.equal(says(), true)
  go(1, { x: -0.3, held: true, pressed: true })
  go(5)
  assert.equal(says(), false)
})

test('the phone: "Pull farther!" after the ball rolled back, and a page loaded again knows which tries are still free', async t => {
  const page = pretendPage()
  const before = Object.fromEntries(['window', 'document', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'].map(name => [name, globalThis[name]]))
  Object.assign(globalThis, page.window, { setTimeout, clearTimeout })
  t.after(() => Object.assign(globalThis, before))
  const { default: panel } = await import('./phone.js')
  const table = await startTable({ folder, players: 2 })
  table.waitForDeadline()
  const { panel: mine, players, stageNumber, you } = table.view('p1')
  const open = free => {
    page.root.replaceChildren()
    panel.mount(page.root, page.ctx)
    panel.update({ ...mine, free, wide: true, players, stageNumber, you })
    panel.note(null)
  }
  open(2)
  assert.ok(page.says('You get a bigger hole!') && page.says('The first 2 tries don’t count'), page.root.textContent)
  open(2)
  panel.note([0, 0, 1])
  assert.ok(page.says('This try doesn’t count either') && !page.says('bigger hole'), page.root.textContent)
  panel.note([0, 0, 0])
  assert.ok(page.says('Pull back, let go!') && !page.says('count'), page.root.textContent)
  panel.note([0, 1, 0])
  assert.ok(page.says('Pull farther!'))
  panel.note([2, 1, 0])
  assert.ok(page.says('In! 2 strokes'))
  panel.unmount?.()
})

test('nothing on the TV is too small to read from the couch', () => {
  const small = [...readFileSync(new URL('screen.css', folder), 'utf8').matchAll(/font(?:-size)?:[^;}]*?([\d.]+)vw/g)].filter(([, size]) => Number(size) < 1.25)
  assert.deepEqual(small.map(([all]) => all), [])
})
