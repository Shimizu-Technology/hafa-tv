// What the TV shows of a whole song, measured without a browser: no word on a face or on the camera's picture, the move now
// and the next one always in the row, and a TV that opens in the middle draws no more in one picture than any other.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { startTable } from '../../table.mjs'
import { helloThen, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { dancer } from './bot.test.mjs'
import { INTRO, SONGS } from './moves.mjs'
import { ALMOST, planOf } from './rules.mjs'

const CAMERA = [788, 10, 950, 166] // Its small picture and the line below it: games/body/screen.js.
const NOW = 290
const meet = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]

// A panel whose brush only notes where things go. It knows moving and scaling; what turns, turns only a little.
function openPanel() {
  const seen = { words: [], faces: [], cards: [] }
  let at = { x: 0, y: 0, size: 1 }
  const saved = []
  const put = (x, y) => [at.x + x * at.size, at.y + y * at.size]
  const moves = {
    save() { saved.push(at) }, restore() { at = saved.pop() },
    translate(x, y) { const [a, b] = put(x, y); at = { ...at, x: a, y: b } },
    scale(size) { at = { ...at, size: at.size * size } },
    drawImage(picture, x, y, wide = picture.width, high = picture.height) {
      const box = [...put(x, y), ...put(x + wide, y + high)]
      if (picture.width === 320 && picture.height === 320) seen.faces.push([...put(-60, -58), ...put(60, 48)])
      if (picture.width === 344) seen.words.push(['the bubble', box])
      if (picture.height === 78) seen.cards.push([box[0], box[2]])
    },
  }
  const plain = new Proxy({}, { get: (own, name) => own[name] ?? (() => ({ addColorStop() {} })) })
  const g = new Proxy(moves, { get: (own, name) => own[name] ?? (() => {}) })
  const window = { performance: { now: () => seen.at }, document: { createElement: () => ({ getContext: () => plain }) }, HafaBody: { add(_, all) { window.panel = all } } }
  window.window = window
  runInNewContext(readFileSync(new URL('../../body/art.js', import.meta.url), 'utf8'), window)
  runInNewContext(readFileSync(new URL('screen.js', import.meta.url), 'utf8'), window)
  const art = { ...window.HafaBodyArt, drawPuppet(_, slot, points) { const [x, y] = points[0]; seen.faces.push([...put(x - 40, y - 46), ...put(x + 40, y + 40)]) } }
  const write = (text, x, y, size, fill, align, grow = 1) => {
    const [wide, high] = [text.length * size * 0.56 * grow, size * grow]
    seen.words.push([text, [x - wide / 2, y - high / 2, x + wide / 2, y + high / 2]])
  }
  window.panel.mount({ art, still: false, sound() {}, write, fit() {}, drawn: (width, height, paint) => { paint(plain); return { width, height } } })
  return { panel: window.panel, seen, g }
}

// Calls look(beat, seen) for every picture of a song in which each move ends with the next word.
function showSong(song, people, look) {
  const { panel, seen, g } = openPanel()
  const plan = planOf(song)
  const { bpm } = SONGS[song]
  const said = Array(people).fill(0).map(() => [0, -1, 0, 80])
  panel.begin()
  let n = 0
  for (let beat = -3 * bpm / 60; beat < plan.at(-1).to + 1; beat += 0.1) {
    seen.at = 10_000 + beat * 60_000 / bpm
    for (const list of ['words', 'faces', 'cards']) seen[list].length = 0
    const slot = plan.findIndex(({ to }) => beat < to + 0.5 && beat >= to)
    if (slot >= 0 && said[0][1] !== slot) { n += 1; said.forEach((one, i) => { one[1] = slot; one[2] = (n + i) % ALMOST + 1 }) }
    const show = [song, 80, 50, said.map(one => [...one])]
    panel.frame(show)
    const centres = people === 2 ? [270, 690] : [480]
    const bodies = centres.map((x, i) => ({ slot: i, points: panel.moves.jointsOf(panel.moves.danceAt(song, Math.max(0, beat), i, people), x, null, false) }))
    panel.draw(g, { newest: show, ms: beat * 60_000 / bpm, at: seen.at, isStill: false, people: bodies })
    look(beat, seen)
  }
}

test('no word and no bubble is ever on a face, on the camera\'s picture or on its line', () => {
  for (const song of SONGS.keys()) for (const people of [1, 2]) {
    const all = new Set()
    showSong(song, people, (beat, { words, faces }) => {
      assert.ok(beat < 1 || faces.length > people, 'the faces are found')
      for (const [text, box] of words) {
        all.add(text)
        const where = `song ${song}, ${people}, beat ${beat.toFixed(1)}: "${text}" at ${box.map(Math.round)}`
        assert.ok(!meet(box, CAMERA), `${where} is on the camera's picture`)
        for (const face of faces) assert.ok(!meet(box, face), `${where} is on a face at ${face.map(Math.round)}`)
        assert.ok(box[0] >= 0 && box[2] <= 960, where)
      }
    })
    for (const text of ['Good!', 'Super!', 'Wow!', 'Your own dance!', 'Nice moves!', 'the bubble']) assert.ok(all.has(text), text)
  }
})

test('from the count-in on, the row has the move now and the next one, both of them whole', () => {
  for (const song of SONGS.keys()) showSong(song, 1, (beat, { cards }) => {
    const plan = planOf(song)
    if (beat >= plan.at(-1).from) return
    cards.sort(([a], [b]) => a - b)
    const now = beat < INTRO ? 0 : cards.findIndex(([left, right]) => left <= NOW + 0.01 && right + 10 > NOW - 0.01)
    const where = `song ${song}, beat ${beat.toFixed(1)}: ${cards.map(card => card.map(Math.round).join('-'))}`
    assert.ok(now >= 0 && cards.length > now + 1, where)
    for (const [left, right] of [cards[now], cards[now + 1]]) assert.ok(left >= 0 && right <= 960, where)
  })
})

test('a TV that opens in the middle of a song draws no more in one picture than the limit, and soon has all of it', async () => {
  const folder = new URL('.', import.meta.url)
  for (const { name: song } of SONGS) for (const people of [1, 2]) {
    const t = await startTable({ folder, players: 2, options: { people: people === 2 ? 'two' : 'one', song } })
    openCamera(t)
    const how = { a: helloThen(dancer(0, people)), b: people === 2 ? helloThen(dancer(1, people)) : null }
    playBodyRound(t, how)
    const page = await pretendBodyTv(folder)
    const draws = []
    playBodyRound(t, { ...how, onStep(numbers, tick) {
      if (tick < 900 || draws.length >= 90) return
      page.paint(t, numbers)
      draws.push(page.draws)
    } })
    assert.equal(draws.length, 90)
    assert.ok(Math.max(...draws) < 1500, `${song}, ${people}: ${Math.max(...draws)} calls`)
    if (process.env.SONGS) console.log(`${song}, ${people}: the first ${draws[0]}, at most ${Math.max(...draws)}`)
  }
})
