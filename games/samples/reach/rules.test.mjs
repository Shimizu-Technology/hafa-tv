// Star Reach on the test bench: made-up people play it from the camera's first word to the results.

import assert from 'node:assert/strict'
import test from 'node:test'
import { helloThen, openCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { startTable } from '../../table.mjs'
import bot from './bot.test.mjs'

const folder = new URL('.', import.meta.url)

test('one person takes stars, rests and goes again, six times', async () => {
  const t = await startTable({ folder, players: 2 })
  openCamera(t)
  const outcomes = playBody(t, { a: helloThen(bot.person(0, 1)) })
  const rounds = outcomes.filter(({ result }) => result)
  assert.equal(rounds.length, 6)
  assert.ok(rounds.every(({ result: { score } }) => score >= 10), JSON.stringify(rounds))
  const { moment, standings } = t.view()
  assert.match(moment.title, /^Best: \d+ stars!$/)
  assert.deepEqual(standings.map(({ note }) => note), ['Was the camera', 'Played or cheered'])
})

test('two side by side each take their own, and the number is of both', async () => {
  const t = await startTable({ folder, players: 2, options: { people: 'two' } })
  openCamera(t)
  playBodyRound(t, { a: () => ({}), b: () => ({}) })
  const { result } = playBodyRound(t, { a: helloThen(bot.person(0, 2)), b: helloThen(bot.person(1, 2)) })
  assert.ok(result.each.every(n => n > 2), JSON.stringify(result))
  assert.equal(result.score, result.each[0] + result.each[1])
})

test('the TV shows it, with a sound for each star', async () => {
  const t = await startTable({ folder, players: 1 })
  const page = await pretendBodyTv(folder)
  page.paint(t)
  openCamera(t)
  let most = 0
  const onStep = numbers => { page.paint(t, numbers); most = Math.max(most, page.draws) }
  playBodyRound(t, { a: () => ({}), onStep })
  const { result } = playBodyRound(t, { a: helloThen(bot.person(0, 1)), onStep })
  assert.equal(page.sounds.filter(name => name === 'good').length, result.score + 1, 'and one for the hello')
  assert.ok(most < 1500, `${most}`)
})
