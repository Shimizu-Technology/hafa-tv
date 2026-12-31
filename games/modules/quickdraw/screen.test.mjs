import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { HOP, STRETCH, FISH, HAND, BOTH, DUCK, CLAP, OPPOSITE } from './moves.mjs'
import { WAIT, GO, REPLAY } from './rules.mjs'

function screen() {
  let api
  const page = { HafaBody: { add: (_, body) => { api = body } } }
  runInNewContext(readFileSync(new URL('../../body/art.js', import.meta.url), 'utf8'), page)
  runInNewContext(readFileSync(new URL('screen.js', import.meta.url), 'utf8'), page)
  const sprites = []
  const puppets = []
  function context(canvas = {}, drawImage = () => {}) {
    let path
    return new Proxy({
      drawImage,
      createLinearGradient: () => ({ addColorStop() {} }),
      fillText(word) { canvas.word = word },
      beginPath() { path = []; canvas.paths?.push(path) },
      moveTo(...p) { path?.push(p) },
      lineTo(...p) { path?.push(p) },
      translate(...p) { canvas.translations?.push(p) },
    }, { get: (own, key) => own[key] ?? (() => {}) })
  }
  api.mount({
    art: { ...page.HafaBodyArt, warm() {}, drawPuppet: (_, slot, points) => puppets.push({ slot, points }) },
    sound() {}, fit() {}, write() {},
    drawn(width, height, paint) {
      const canvas = { width, height, paths: [], translations: [] }
      paint(context(canvas))
      return canvas
    },
  })
  return {
    paint(moves, ways, phase, solo = false) {
      sprites.length = 0
      puppets.length = 0
      const from = [4, phase, moves, ways, [1, 1], [0, 0], [0, 0], 0, [-1, 50], -1, 0, 0, [], [1, 1], 0, 1]
      const people = Array.from({ length: solo ? 1 : 2 }, () => ({}))
      api.draw(context({}, (art, ...rect) => sprites.push({ art, rect })), { from, people, ms: 1300 })
      return { cards: sprites.filter(({ art }) => art.width === 244 && art.height === 199), puppets: [...puppets] }
    },
  }
}

const pointsIn = (card, x, y) => card.art.paths.some(path =>
  path.some(([atX, atY]) => atX === x && atY === y))

test('each two-player move draws a matching shared cue or a separate, outward-facing card', () => {
  const panel = screen()
  for (const phase of [WAIT, GO]) {
    for (const [move, label] of [[HAND, 'Raise!'], [BOTH, 'Both!'], [DUCK, 'Duck!'], [CLAP, 'Clap!'],
      [HOP, 'Hop!'], [OPPOSITE, 'Duck!']]) {
      const { cards } = panel.paint([move, move], [-1, 1], phase)
      assert.deepEqual(cards.map(card => card.art.word), [label])
    }
    const { cards: [fish] } = panel.paint([FISH, FISH], [-1, 1], phase)
    assert.equal(fish.art.word, 'Point!')
    assert.ok(pointsIn(fish, 42, 96) && pointsIn(fish, 202, 96))
    for (const moves of [[STRETCH, STRETCH], [HOP, STRETCH], [STRETCH, HOP]]) {
      const { cards } = panel.paint(moves, [-1, 1], phase)
      assert.deepEqual(cards.map(card => card.art.word), moves.map(move => move === STRETCH ? 'Stretch!' : 'Hop!'))
      assert.ok(cards[0].rect[0] < cards[1].rect[0])
      moves.forEach((move, i) => {
        if (move !== STRETCH) return
        assert.ok(pointsIn(cards[i], i ? 166 : 78, 79))
        assert.ok(!pointsIn(cards[i], i ? 78 : 166, 79))
      })
    }
  }
})

test('the Clap card puts two visible hands together below its word', () => {
  const { cards: [card] } = screen().paint([CLAP, CLAP], [-1, 1], GO)
  assert.ok(card.art.translations.some(([x, y]) => x === 115 && y === 90))
  assert.ok(card.art.translations.some(([x, y]) => x === 129 && y === 90))
})

test('the solo replay shows the villager doing each move and uses the cue direction', () => {
  const panel = screen()
  const pose = (move, way = 1) => {
    const { puppets } = panel.paint([move], [way], REPLAY, true)
    return puppets.find(({ slot }) => slot === 6).points
  }
  assert.ok(pose(HAND)[6][1] < 115 && pose(HAND)[5][1] > 280)
  assert.ok([5, 6].every(i => pose(BOTH)[i][1] < 115))
  assert.ok(Math.abs(pose(CLAP)[5][0] - pose(CLAP)[6][0]) < 35)
  assert.ok(pose(DUCK)[0][1] > 190 && pose(OPPOSITE)[0][1] > 190)
  assert.ok([11, 12].every(i => pose(HOP)[i][1] < 475))
  for (const move of [FISH, STRETCH]) {
    assert.ok(pose(move, -1)[5][0] < 560 && pose(move, -1)[6][1] > 280)
    assert.ok(pose(move, 1)[6][0] > 850 && pose(move, 1)[5][1] > 280)
  }
  assert.equal(pose(STRETCH)[11], null)
})
