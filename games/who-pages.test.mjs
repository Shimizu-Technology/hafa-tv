// Who plays is somebody of the house, on the real pages: the signed TV page with a remote, the device under the TV, which
// sees two made-up people, and phones where a game needs them. Skipped where there is no Chrome. PICTURES=<folder> keeps
// a picture of every state. Nobody of any house is called that here.

import assert from 'node:assert/strict'
import test from 'node:test'
import { until } from './live/tv-server.mjs'
import { GUARD, openRoom, pause, says } from './test-living-room.mjs'

const NAMES = [['Kai'], ['Lani'], ['Tano', true], ['Isa'], ['Malia']]

// Two beside each other, each with both hands going up and down. The one on the left of the TV is quicker.
const PAIR = `
export class PoseLandmarker {
  static async createFromOptions() { return new PoseLandmarker() }
  close() {}
  detectForVideo(picture, at, done) {
    const p = (x, y) => ({ x, y, visibility: 1 })
    const somebody = (middle, ms, far) => {
      const up = (1 - Math.cos(at / ms * Math.PI)) / 2
      const wide = 0.05 + far * (1 + Math.sin(at / 1700)) / 2
      const body = Array.from({ length: 33 }, () => p(middle, 0.27))
      const both = (left, right, x, y) => { body[left] = p(middle + x, y); body[right] = p(middle - x, y) }
      both(11, 12, 0.05, 0.37); both(13, 14, (0.05 + wide) / 2 + 0.03, 0.46 - 0.18 * up); both(15, 16, wide, 0.55 - 0.40 * up)
      both(23, 24, 0.035, 0.59); both(25, 26, 0.035, 0.74); both(27, 28, 0.035, 0.89)
      return body
    }
    done({ landmarks: [somebody(0.72, 420, 0.14), somebody(0.28, 1100, 0.07)] })
  }
}`

async function openHouse(t, options) {
  const room = await openRoom(t, { model: PAIR, ...options })
  if (!room) return null
  const { hub, tv, press, state } = room
  for (const [name, little = false] of NAMES) hub.people.edit('add', { name, little })
  NAMES.forEach((_, n) => hub.people.go(`h${n}`))
  return {
    ...room,
    // To a button with the arrows, wherever it is.
    async walk(key) {
      for (let i = 0; i < 24 && await room.ring() !== key; i++) {
        const way = await tv.run(`(() => {
          const box = key => [...document.querySelectorAll('[data-focus-key="' + key + '"]')].find(node => node.offsetParent).getBoundingClientRect()
          const [here, there] = [document.querySelector('.is-focused').getBoundingClientRect(), box(${JSON.stringify(key)})]
          if (Math.abs(here.top + here.height / 2 - there.top - there.height / 2) > 30) return there.top > here.top ? 'ArrowDown' : 'ArrowUp'
          return there.left > here.left ? 'ArrowRight' : 'ArrowLeft'
        })()`)
        await press(way)
      }
      assert.equal(await room.ring(), key)
    },
    async puts(...people) {
      for (const person of people) {
        await this.walk(`who:${person}`)
        await press('Enter')
        await until(() => state().noPhone.some(one => one.person === person), person)
      }
    },
    // OK during a round opens the bar, and Skip is on it.
    async skipRound() {
      const { round } = state().game.state
      await press('Enter')
      await tv.until(`!document.getElementById('round-bar').hidden`)
      for (let i = 0; i < 4 && !await tv.run(`document.activeElement.id === 'bar-skip-btn' || document.getElementById('bar-skip-btn').classList.contains('is-focused')`); i++) await press('ArrowRight')
      await press('Enter')
      await until(() => state().status !== 'playing' || state().game.state.step === 'rest' || state().game.state.round !== round, 'the next round')
    },
  }
}
const table = tv => tv.run(`[...document.querySelectorAll('.standing-row')].map(row => ['place', 'name', 'score'].map(what => row.querySelector('.standing-' + what)?.textContent ?? null))`)

test('from the photos, with the remote alone: two people, side by side, a score for each, and another game', { timeout: 150_000 }, async t => {
  const house = await openHouse(t)
  if (!house) return
  const { tv, hub, state, step, press } = house
  await house.at('lobby')
  await house.addCamera()
  await tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 12`)
  await pause(GUARD)
  await house.shot('1-1-the-games')
  await house.walkTo('bubbles')
  await press('Enter')
  await house.at('before')
  await pause(GUARD)
  assert.equal(await house.ring(), 'who:h0', 'the first thing to do is to say who plays')
  await house.shot('1-2-who-is-playing')
  await house.puts('h0', 'h1')
  await tv.until(`document.querySelectorAll('.before-chip.is-in').length === 2`)
  await house.walk('before:start')
  await house.shot('1-3-two-and-start')
  await press('Enter')
  await until(() => step() === 'ready', 'the game')
  await until(() => step() === 'meet', 'the camera', 30_000)
  await tv.until(says('Now'))
  await pause(900)
  await house.shot('1-4-the-camera-sees-them')
  await until(() => step() === 'play', 'the round', 30_000)
  await pause(6_000)
  await house.shot('1-5-the-round')
  await until(() => step() === 'rest', 'the end of the round', 60_000)
  await pause(1_200)
  await house.shot('1-6-the-rest')
  while (state().status === 'playing') {
    hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
    await pause(60)
  }
  await house.at('results')
  await pause(GUARD)
  await house.shot('1-7-results')
  const rows = await table(tv)
  assert.deepEqual(rows.map(([place]) => place), ['#1', '#2'])
  assert.deepEqual(rows.map(([, name]) => name).sort(), ['Kai', 'Lani'])
  assert.ok(rows.every(([, , score]) => Number(score) > 0), JSON.stringify(rows))
  assert.equal(state().players.length + state().remotes.length, 0, 'no phone at any time')

  // Another game, and the same two are still in.
  await house.walk('results:another')
  await press('Enter')
  await tv.until(`document.querySelector('[data-game-id="crab"]')`)
  await pause(GUARD)
  await house.walkTo('crab')
  await press('Enter')
  await house.at('before')
  await pause(GUARD)
  assert.equal(await house.ring(), 'before:start')
  await house.shot('1-8-another-game')
  await press('Enter')
  await until(() => state().game?.kind === 'crab', 'the other game')
})
