// The end of a game on the TV's page: who stands where, with whose points, whatever the page has missed. Without a browser:
// the words and the figures are noted down in place of being painted.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const plain = value => JSON.parse(JSON.stringify(value))

function open() {
  const made = { addColorStop() {} }
  const brush = () => new Proxy({ canvas: { width: 1280, height: 720 } }, { get: (all, key) => all[key] ?? (() => made), set: () => true })
  const page = vm.createContext({ console, document: { createElement: () => ({ getContext: brush }) } })
  for (const name of ['paint.js', 'figure.js', 'stage.js']) vm.runInContext(read(`../../storybook/${name}`), page)
  let game = null
  let said = []
  let shown = []
  page.HafaStory.add = (_, theirs) => { game = theirs }
  page.HafaStory.figure = slot => ({ draw: () => shown.push(slot), head() {} })
  vm.runInContext(read('screen.js'), page)
  game.mount({
    still: true, name: ({ name }) => name, words: (_, text) => said.push(String(text)), light: () => 0, sound() {}, calm() {}, change() {}, comes: () => 1,
    drawn: page.HafaStory.paint.layer,
  })
  return paint => { said = []; shown = []; paint(game, brush()); return plain({ said, shown }) }
}

const seat = (id, name, colorSlot, note) => ({ id, name, colorSlot, note })

test('a round skipped before anybody rolled still has its end, with nobody’s points', () => {
  const paint = open()
  const { said, shown } = paint((game, g) => game.rest(g, { players: [seat('a', 'Kai', 2)], roster: ['a'], names: ['Kai'], result: { cards: [[]], frames: 5, done: false } }, 0))
  assert.deepEqual(shown, [2])
  assert.ok(said.includes('Kai') && said.includes('0') && said.includes('Nobody has rolled yet'), said.join(' | '))
})

test('two with the same name keep their own animal and their own points on a page that came later', () => {
  const paint = open()
  const standings = [seat('a', 'Kai', 0, '12 points'), seat('b', 'Kai', 1, '31 points'), seat('c', 'Malia', 5, '1 point'), seat('d', 'Malia', 6, 'Cheered from the beach')]
  const text = 'Kai 31  ·  Kai 12  ·  Malia 1'
  const { said, shown } = paint((game, g) => game.results(g, { standings, moment: { title: 'Kai wins!', text } }, 60_000, null))
  assert.deepEqual(shown, [1, 0, 5], 'best first')
  assert.deepEqual(said.filter(word => /^\d+$/.test(word)), ['31', '12', '1'])
})

test('the last view of the game counts only while it has the points of the results', () => {
  const paint = open()
  const last = { players: [seat('a', 'Ben', 3), seat('b', 'Leilani', 4)], roster: ['a', 'b'], result: { scores: [9, 20], rolls: 7, done: true } }
  const standings = [seat('a', 'Ben', 3, '9 points'), seat('b', 'Leilani', 4, '30 points')]
  const end = (text, title = 'Leilani wins!') => paint((game, g) => game.results(g, { standings, moment: { title, text } }, 60_000, last)).said.filter(word => /^\d+$/.test(word))
  assert.deepEqual(end('Leilani 20  ·  Ben 9'), ['20', '9'])
  assert.deepEqual(end('Leilani 30  ·  Ben 9'), ['30', '9'], 'the last roll was missed')
})
