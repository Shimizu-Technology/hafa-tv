// The TV's shared part on a pretend page: every step and sign draws, says the right words, and never draws more than an
// old TV can. How it looks is for real pages: node games/test-body.mjs reach.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startTable } from '../table.mjs'
import { PEOPLE, helloThen, newCamera, openCamera, playBodyRound, pretendBodyTv } from '../test-body.mjs'

const folder = new URL('../samples/reach/', import.meta.url)
const { stand, up, gone } = PEOPLE

// One live round on the TV. Returns every word it wrote for the first time, and the most calls of one picture.
async function open(options = {}, { still = false } = {}) {
  const t = await startTable({ folder, players: 2, options })
  const page = await pretendBodyTv(folder, { still })
  const said = new Set()
  let most = 0
  return {
    t, page, said, most: () => most,
    round(how) {
      return playBodyRound(t, { ...how, onStep(numbers) {
        page.paint(t, numbers)
        page.texts.forEach(text => said.add(text))
        most = Math.max(most, page.draws)
      } })
    },
  }
}

test('one or two, moving or calm: every step draws, within what an old TV can', async t => {
  for (const [people, still] of [['one', false], ['two', false], ['two', true]]) {
    const all = await open({ people }, { still })
    all.page.paint(all.t)
    openCamera(all.t)
    for (const step of ['meet', 'play', 'rest', 'play']) {
      assert.equal(all.t.state().step, step)
      all.round({ a: helloThen(PEOPLE.jump), b: helloThen(PEOPLE.wave) })
    }
    const both = ['Both arms up', 'to go again', 'Catch your breath']
    for (const words of [people === 'two' ? 'I see you both!' : 'I see you!', 'Camera on', '3', '2', '1', ...both]) assert.ok(all.said.has(words), words)
    assert.equal(all.page.sounds.filter(name => name === 'tick').length, 6)
    t.diagnostic(`${people}: at most ${all.most()} calls in one picture`)
    assert.ok(all.most() < 1500, `${all.most()}`)
  }
})

test('what it says when something is wrong, one big thing at a time', async () => {
  const signs = [[1, 'Move back', 'You’re too near'], [4, 'I can’t see you', 'Is the phone looking'], [5, 'Too dark', 'Turn on a light'], [10, 'Turn to face', 'the phone'], [9, 'The phone is slow', 'Turn on its Wi-Fi,']]
  for (const [sign, big, small] of signs) {
    const all = await open()
    openCamera(all.t)
    all.round({ a: stand })
    const camera = newCamera()
    let n = 0
    all.round({ a: stand, camera: () => { n += 1; return n > 120 && n < 260 ? (sign === 9 ? undefined : camera({ sign })) : camera({}) } })
    for (const words of [big, small, 'There you are!']) assert.ok(all.said.has(words), `${sign}: ${words} in ${[...all.said]}`)
  }
})

test('two of them: the first one is told that the second is missing', async () => {
  const all = await open({ people: 'two' })
  openCamera(all.t)
  all.round({ a: stand, b: gone })
  assert.ok(all.said.has('I see one!') && all.said.has('And the second?'))
  all.said.clear()
  all.round({ a: ({ ms }) => (ms > 9_000 ? up() : {}), b: gone })
  assert.ok(![...all.said].some(words => /can’t see/.test(words)), `one is enough: ${[...all.said]}`)
})

test('the pictures of the set-up, and nothing of a picture stays when the panel goes', async () => {
  const all = await open()
  const { page, t } = all
  t.skip()
  page.paint(t)
  for (const words of ['Reach for the stars', 'Pick a phone or iPad', 'Lay it on its side under the TV, screen facing you', 'Step back, or sit on a chair', 'or play with your thumb']) assert.ok(page.says(words), words)
  t.act('p1', 'camera', { on: 'soon' })
  const { panel, players } = t.view()
  page.panel.update({ ...panel, players, stageNumber: 9 })
  assert.ok(page.says('Getting the camera ready'))
  assert.ok(!page.says('thumb'))
  assert.doesNotThrow(() => { page.panel.mirror({ src: '/mirror/x' }); page.panel.mirror({}); page.panel.unmount() })
})
