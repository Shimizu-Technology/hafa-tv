// A game's painter on the Mac (stage/show.js) is given what its painter on the TV is given (body/screen.js), field by field. So
// a new field that only one of the two pages passes on is found here, and not by whoever reads the wrong words on the TV.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { STEP_MS } from './live/world.mjs'
import { PEOPLE, newCamera, openCamera, playBodyRound, pretendBodyTv } from './test-body.mjs'
import { PROFILES, pilot } from './modules/lantern/bot.test.mjs'
import { startTable } from './table.mjs'

const folder = new URL('./modules/lantern/', import.meta.url)
const source = file => readFileSync(new URL(file, import.meta.url), 'utf8')

// Keeps what it's told to draw, in place of drawing it.
function notebook() {
  const all = { pictures: [], views: [] }
  const painter = {
    isReady: () => true, metrics: () => ({ gaps: [0, 0, 0, 0] }), close() {}, away() {},
    draw: picture => all.pictures.push(picture), view: view => all.views.push(view), intent() {},
  }
  return { ...all, painter }
}

// stage/show.js on a page that isn't one. paint() is one picture of it, as the player in live/tv.js would have it.
async function pretendStage() {
  const seen = notebook(), on = {}
  let player = null, panel = null, turns = [], at = 0
  const canvas = {}, body = { dataset: { painter: 'modules/lantern/look/painter.js', height: '1080' }, appendChild: node => node }
  const window = {
    HafaLive: { STEP_MS, createPlayer: options => { player = options; return { round() {}, attach: to => { panel = to }, stats: () => ({ behind: 0 }), scene() {}, frame() {} } } },
    HafaCameraPicture: { create: () => ({ show: () => null, stats: { lines: 0 } }) },
    HafaShowVideo: { create: () => ({ picture() {}, answer() {}, begin() {}, stats: { sent: 0, filled: 0, left: 0, encode: [], fullMost: 0, refused: 0, keyWaits: 0, asked: 0, keys: 0, rate: 0, queue: [] } }) },
  }
  class EventSource { addEventListener(type, run) { on[type] = run } }
  const text = source('./stage/show.js')
  assert.equal(text.split('await import(').length, 2)
  new Function('window', 'document', 'EventSource', 'fetch', 'requestAnimationFrame', 'load', text.replace('await import(', 'await load('))(
    window, { body, baseURI: 'http://made-up.test/', createElement: () => ({ querySelector: () => canvas }) }, EventSource, async () => {}, run => turns.push(run), async () => ({ create: () => seen.painter }))
  await new Promise(resolve => setImmediate(resolve))
  const hear = (type, data) => on[type]({ data: JSON.stringify(data), lastEventId: '1' })
  return {
    seen,
    view: next => hear('view', next),
    paint(run) {
      at += STEP_MS
      if (run) player.raf(() => run(panel))
      const now = turns
      turns = []
      now.forEach(turn => turn(at))
    },
  }
}

// The time of a page is its own. The camera's large picture is only on the Mac, and so is what a painter needs to draw Pip in its place (the
// joints) and to ask for another round (`breath`): on the TV the page shows both itself. And that one isn't told who plays: no names go there.
const plain = ({ at, view, camera, mirror, breath, ...picture }) => JSON.parse(JSON.stringify({ ...picture, ...(view && { view: { ...view, players: undefined } }) }))

test('the painter on the Mac and the one on the TV are given the same, for two people, somebody who goes away, and a hold-up', { timeout: 120_000 }, async () => {
  const tv = notebook(), stage = await pretendStage()
  const page = await pretendBodyTv(folder, { prepare: window => Object.defineProperty(window, 'HafaLanternScene', { get: () => ({ create: () => tv.painter }), set() {} }) })
  const table = await startTable({ folder, options: { people: 'two', course: 'fixed' } })
  const showView = () => {
    const { panel, stageNumber } = table.view()
    stage.view({ ...panel, stageNumber })
  }
  openCamera(table)
  const camera = newCamera({ count: 2 }), people = ['good', 'ordinary'].map((profile, i) => pilot(PROFILES[profile], i + 1, 'plan'))
  let compared = 0
  const waits = new Set(), steps = []
  for (const step of ['meet', 'play', 'rest']) {
    assert.equal(table.state().step, step)
    showView()
    page.paint(table)
    stage.paint()
    let before = null, n = 0, newest = null
    const runs = i => () => {
      const runner = newest?.[4]?.[2]?.[i]
      if (step !== 'play' || !runner) return PEOPLE.stand()
      // One of them is away for a while, and later the camera says nothing at all.
      if (i === 0 && n > 300 && n < 420) return null
      return people[i]((runner[9] ?? []).map(([id, at, a, b, c, reward, spark]) => ({ id, at, lanes: [a, b, c], reward, spark, tier: 'standard' })), newest[1][0] * STEP_MS, runner[11])
    }
    playBodyRound(table, {
      a: runs(0), b: runs(1),
      camera: (a, b) => (step === 'play' && n > 600 && n < 760 ? undefined : camera(a, b)),
      onStep(numbers, tick) {
        n = tick
        newest = numbers[0] === 2 ? numbers : null
        const from = tv.pictures.length, mark = stage.seen.pictures.length, was = before ?? numbers
        before = numbers
        page.paint(table, numbers)
        stage.paint(panel => panel.draw(was, numbers, 0.5, numbers, tick))
        if (step === 'meet') return
        const mine = tv.pictures.slice(from).map(plain), theirs = stage.seen.pictures.slice(mark).map(plain)
        assert.ok(mine.length === 1 && theirs.length === 1)
        assert.deepEqual(theirs, mine, `${step}, frame ${tick}`)
        compared++
        if (step === 'play') waits.add(numbers[1][4] || 0)
        steps.push(step)
      },
    })
  }
  assert.ok(compared > 1_000, compared)
  assert.deepEqual([...waits].sort(), [-1, 0, 1, 2, 3], 'somebody was away, and came back with three, two, one')
  assert.ok(tv.pictures.some(one => one.isStill) && tv.pictures.some(one => one.isStill === false))
  assert.ok(steps.includes('rest'))
  // And what each of them is told besides: every view of the panel.
  assert.deepEqual(stage.seen.views.map(view => plain({ view })), tv.views.map(view => plain({ view })))
})
