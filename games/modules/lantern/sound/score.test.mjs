// What is only true of our own tune (score.mjs) and its four layers. With another piece in the game, this goes with score.mjs.
import assert from 'node:assert/strict'
import test from 'node:test'
import { middle, openSound, render } from './mix.mjs'
import { RATE, filter, loudness } from './dsp.mjs'
import { piece } from './check.mjs'
import { LAYERS, PIECES } from './score.mjs'
import { pieceOf } from './piece.mjs'

const share = (data, low, high) => { const sum = one => one.reduce((a, b) => a + b * b, 0); return sum(filter(filter(data, 'high', low), 'low', high)) / sum(data) }

test('the tune at the tower is as warm as on the pier', () => {
  const lead = piece('lead'), part = (from, to) => share(lead.slice(from * RATE, to * RATE), 1_300, 20_000)
  for (const [name, from, to] of [['storm', 34, 45], ['tower', 52, 60]]) assert.ok(part(from, to) < part(0, 13) + 0.1, `${name} ${part(from, to).toFixed(2)}, pier ${part(0, 13).toFixed(2)}`)
})

test('lanterns and streak can be heard', { timeout: 60_000 }, async t => {
  const page = await openSound(t)
  if (!page) return t.skip('no Chrome')
  if (!await page.run('HafaLanternAudio.load().then(bank => Object.keys(bank).length)')) return t.skip('this Chrome has no AAC')
  const beats = (from, long) => Array.from({ length: long * 4 }, (_, i) => [i / 4, '@run', 1 + from + i / 4])
  const all = []
  for (const more of [[], [['@streak', 7]], [['@lanterns', 2]]]) all.push(middle(await render(page, [...more.map(([name, value]) => [0, name, value]), ...beats(3, 8)], 0, 8, { effects: false })))
  const apart = (a, b) => loudness(a.map((one, i) => one - b[i])) - loudness(a)
  assert.ok(apart(all[0], all[1]) > -9 && apart(all[0], all[2]) > -12, `${apart(all[0], all[1]).toFixed(1)} and ${apart(all[0], all[2]).toFixed(1)} dB`)
})

test('the run is as long as the course and has its four layers', () => {
  const { title, run } = pieceOf().music
  assert.deepEqual(run.layers.map(one => one.file), LAYERS)
  assert.ok(Math.abs(title.loop[1] - title.loop[0] - PIECES.title.seconds) < 1e-9)
  const long = LAYERS.map(name => piece(name).length / RATE)
  for (const one of long) assert.ok(one > 61.4, `${one}`)
})
