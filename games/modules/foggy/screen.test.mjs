// The TV's part of Foggy Photo on a pretend page: every moment stays within what an old TV can draw and what a frame may
// weigh, a cloth is where it wipes, and of a family's photo nothing is loaded or kept that the view doesn't have.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { startTable } from '../../table.mjs'
import { helloThen, jointsOf, newCamera, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { PHOTOS, wiping } from './bench.test.mjs'
import bot from './bot.test.mjs'
import { handOf, onGlass, shouldersOf, torsoOf } from './glass.mjs'
import { ASKS, ROW, SHOWS, WIPES } from './rules.mjs'

const folder = new URL('.', import.meta.url)

// A table whose TV gets an address for the photo of now, as from the real server, and a page that notes what it loads.
async function open({ people = 'one', still = false } = {}) {
  const room = await startTable({ folder, players: 2, options: { people }, photos: PHOTOS })
  const view = room.view
  room.view = id => {
    const all = view(id)
    if (id || !all.panel?.photoId) return all
    const { serial, photoStep } = all.panel
    return { ...all, panel: { ...all.panel, photoId: `round-${serial}`, photo: { id: `round-${serial}`, step: photoStep, src: `/photos/${serial}` } } }
  }
  const page = async () => {
    const tv = await pretendBodyTv(folder, { still })
    const { document } = tv.window
    const create = document.createElement
    tv.images = []
    document.createElement = tag => {
      const node = create(tag)
      if (tag === 'img') tv.images.push(node)
      return node
    }
    tv.window.setTimeout = run => { tv.again = run; return 1 }
    tv.load = image => { Object.assign(image, { naturalWidth: 1280, naturalHeight: 960 }); image.onload?.() }
    return tv
  }
  return { room, page, tv: await page() }
}

// One round from "go" to the row. `each(numbers, tick, live)` comes after the TV has drawn it. Every picture comes at once.
function playOn({ room, tv }, { a, b = null, each = () => {}, loads = true, camera }) {
  return playBodyRound(room, { a, b, ...(camera ? { camera } : {}), onStep(numbers, tick, live) {
    tv.paint(room, numbers)
    if (loads) tv.images.filter(({ onload }) => onload).forEach(tv.load)
    each(numbers, tick, live)
  } })
}
function wholeRound(all, how) {
  while (all.room.state().step === 'meet') playOn(all, how)
  const steps = []
  while (all.room.state().step === 'play') steps.push(playOn(all, how))
  return steps
}
const plays = count => [0, 1].slice(0, count).map(place => helloThen(bot.person(place, count, { sits: false })))

test('a whole round, one and two, moving or calm, also on a TV that came in the middle: under 1,500 calls and 1,024 bytes', async t => {
  for (const [people, still] of [['one', false], ['two', false], ['two', true]]) {
    const all = await open({ people, still })
    const [a, b] = plays(people === 'two' ? 2 : 1)
    all.tv.paint(all.room)
    openCamera(all.room)
    const [most, said, phases] = [{}, new Set(), new Set()]
    let bytes = 0
    let late = null
    let n = 0
    while (all.room.state().step === 'meet') playOn(all, { a, b })
    while (all.room.state().step === 'play') {
      late = await all.page() // Another one for each photo, that comes at any moment of it and has nothing yet.
      const from = 20 + n++ * 41
      playOn(all, { a, b, camera: newCamera({ count: b ? 2 : 1, age: 220 }), each(numbers, tick, live) {
        const phase = numbers[4][0]
        phases.add(phase)
        bytes = Math.max(bytes, Buffer.byteLength(live.frame(tick).json))
        all.tv.texts.forEach(text => said.add(text))
        most[phase] = Math.max(most[phase] ?? 0, all.tv.draws)
        if (tick < from) return
        late.paint(all.room, numbers)
        most.late = Math.max(most.late ?? 0, late.draws)
      } })
    }
    t.diagnostic(`${people}${still ? ', calm' : ''}: at most ${JSON.stringify(most)} calls by phase, ${bytes} bytes`)
    assert.deepEqual([...phases].sort(), [WIPES, ASKS, SHOWS, ROW])
    assert.ok(Math.max(...Object.values(most)) < 1_500, JSON.stringify(most))
    assert.ok(bytes < 1_024, `${bytes}`)
    for (const words of ['Who is it?', 'Wipe!', 'Lean!']) assert.ok(said.has(words), `${words} in ${[...said]}`)
    if (!still) for (const sound of ['finger', 'pop', 'tick', 'wiper', 'squeak', 'squeal', 'win']) assert.ok(all.tv.sounds.includes(sound), sound)
  }
})

test('a window full of holes, three-digit names and two people: the heaviest frame there can be still fits', async t => {
  const { room, tv } = await open({ people: 'two' })
  openCamera(room)
  const [a, b] = plays(2)
  while (room.state().step === 'meet') playOn({ room, tv }, { a, b })
  let bytes = 0
  playBodyRound(room, { a, b, onStep(numbers, tick, live) {
    if (numbers[4][0] !== ASKS) return
    const show = [...numbers[4]]
    show[11] = Array(30).fill(2 ** 19 - 1)
    show[2] = 8_999
    show[4] = 30
    show[5] = -100
    show[10] = [[280, -1, 1], [280, -1, 1]]
    const text = live.frame(tick).json
    bytes = Math.max(bytes, Buffer.byteLength(text) + JSON.stringify(show).length - JSON.stringify(numbers[4]).length)
  } })
  t.diagnostic(`${bytes} bytes`)
  assert.ok(bytes > 500 && bytes < 1_024, `${bytes}`)
})

test('the cloth is drawn where it wipes: screen.js counts exactly as glass.mjs does', () => {
  const source = readFileSync(new URL('screen.js', folder), 'utf8')
  const pick = (from, to) => source.slice(source.indexOf(from), source.indexOf(to))
  const theirs = runInNewContext(`(function () {
    ${pick('  var WIDE = 600', '  // Which number of `show`')}
    ${pick('  var CENTRES =', '  var MIDDLE = ')}
    var art = { clamp: function (value, low, high) { return Math.max(low, Math.min(high, value)) } }
    ${pick('  function between(', '  // The cloths, large')}
    return handsOf
  })()`, {})
  const CENTRES = { 1: [480], 2: [270, 690] }
  for (const [people, i, hasAll] of [[1, 0, 0], [2, 0, 0], [2, 1, 0], [2, 1, 1]]) for (const sits of [true, false]) for (let ms = 0; ms < 6_000; ms += 170) {
    const centre = CENTRES[people][i]
    const points = jointsOf({ sits, side: Math.sin(ms) * 0.4, ...wiping(ms, centre) }, centre)
    if (ms % 510 === 0) points[5] = null
    if (ms % 850 === 0) points[6] = [points[6][0] + 400, 30]
    const torso = Math.round(torsoOf(points))
    const ours = [0, 1].map(side => onGlass(handOf(points, side, torso), { shoulders: shouldersOf(points), torso, centre, people: hasAll ? 1 : people, i: hasAll ? 0 : i }))
    const drawn = theirs({ points }, i, people, [torso, 0, hasAll])
    ours.forEach((at, side) => at.forEach((value, k) => assert.ok(Math.abs(value - drawn[side][k]) < 0.01, `${people} ${i} ${ms}`)))
  }
})

// ---------------------------------------------------------------- the photo

test('only the address in the view is loaded, once, and tried again when it does not come', async () => {
  const all = await open()
  const [a] = plays(1)
  all.tv.paint(all.room)
  openCamera(all.room)
  while (all.room.state().step === 'meet') playOn(all, { a })
  assert.deepEqual(all.tv.images, [], 'nothing before a photo is played')
  let ticks = 0
  playOn(all, { a, loads: false, each() {
    ticks += 1
    if (ticks === 10) { all.tv.images[0].onerror(); assert.equal(all.tv.images.length, 1); all.tv.again() }
    if (ticks === 60) all.tv.load(all.tv.images[1])
  } })
  assert.equal(all.tv.images.length, 2)
  assert.equal(all.tv.images[1].src, '', 'the large picture is let go once it is painted')
  playOn(all, { a })
  assert.equal(all.tv.images.length, 3)
})

test('a photo that is hidden while its picture is on the way is not painted any more', async () => {
  const all = await open()
  const [a] = plays(1)
  all.tv.paint(all.room)
  openCamera(all.room)
  while (all.room.state().step === 'meet') playOn(all, { a })
  let ticks = 0
  playOn(all, { a, loads: false, each() {
    ticks += 1
    if (ticks !== 30) return
    const [first] = all.tv.images
    const { onload } = first
    const { id } = all.room.state().foggy.photo
    all.room.photos(PHOTOS.filter(photo => photo.id !== id))
    const { panel, players, stageNumber } = all.room.view()
    assert.equal(panel.photoId, undefined, 'it is out of the view at once')
    assert.equal(panel.choices, undefined)
    all.tv.panel.update({ ...panel, players, stageNumber })
    assert.deepEqual([first.src, first.onload], ['', null])
    onload() // It comes all the same.
    all.tv.draws = 0
  } })
  assert.equal(all.room.state().step, 'play')
  assert.equal(all.room.state().foggy.part, 0, 'another photo in its place')
  assert.ok(ticks <= 32, `${ticks}: and at once`)
})

test('the row at the end: names of shown ones only, a hidden one is gone from it, and nothing stays after the round', async () => {
  const all = await open()
  const [a] = plays(1)
  all.tv.paint(all.room)
  openCamera(all.room)
  while (all.room.state().step === 'meet') playOn(all, { a })
  let hidden = null
  let after = null
  const written = new Set()
  while (all.room.state().step === 'play') {
    const isRow = all.room.state().foggy.photo === null
    let ticks = 0
    playOn(all, { a, each() {
      if (!isRow) return
      ticks += 1
      all.tv.texts.forEach(text => written.add(text))
      const names = all.room.view().panel.photos.map(({ name }) => name)
      if (ticks === 100) {
        assert.equal(names.length, 6)
        for (const word of names.flatMap(name => name.split(' '))) assert.ok([...written].some(text => String(text).includes(word)), word)
        hidden = all.room.state().foggy.row[2]
        all.room.photos(PHOTOS.filter(({ id }) => id !== hidden.id))
        const { panel, players, stageNumber } = all.room.view()
        assert.deepEqual(panel.photos.map(({ serial }) => serial).includes(hidden.serial), false)
        all.tv.panel.update({ ...panel, players, stageNumber })
      }
      if (ticks === 101) after = names.length
    } })
  }
  assert.equal(after, 5)
  assert.equal(all.room.state().step, 'rest')
  const { panel } = all.room.view()
  assert.deepEqual(panel.photos, [])
  assert.ok(!JSON.stringify(all.room.state().foggy.row).includes('made-up'))
})
