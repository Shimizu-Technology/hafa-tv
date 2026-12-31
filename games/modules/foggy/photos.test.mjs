// The family's photos in Foggy Photo: who is told what, at every step of whole games. The real server's side of it is in
// games/photos.test.mjs.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startTable } from '../../table.mjs'
import { helloThen, openCamera, playBodyRound } from '../../test-body.mjs'
import { AT_HOME, GAMES } from '../../far/list.mjs'
import { PHOTOS } from './bench.test.mjs'
import bot from './bot.test.mjs'
import { ASKS, SHOWS, WIPES, photos } from './rules.mjs'

const folder = new URL('.', import.meta.url)
const a = helloThen(bot.person(0, 1))
const nameOf = new Map(PHOTOS.map(({ id, name }) => [id, name]))
const NAMES = [...new Set(nameOf.values())]

async function begin(photos = PHOTOS) {
  const t = await startTable({ folder, players: 3, photos })
  openCamera(t)
  playBodyRound(t, { a })
  assert.equal(t.state().step, 'play')
  return t
}

test('a phone never hears of a photo: no id, no name, not whether there is one', async () => {
  const t = await begin()
  const see = () => {
    for (const id of t.players()) {
      const text = JSON.stringify(t.view(id))
      for (const { id: photo, name } of PHOTOS) assert.ok(!text.includes(photo) && !text.includes(name), text)
      assert.ok(!/photoId|choices|foggy|serial/.test(JSON.stringify(t.phone(id))))
    }
  }
  while (t.state().step === 'play') {
    see()
    playBodyRound(t, { a, onStep: (numbers, tick) => { if (tick % 40 === 0) see() } })
  }
  see()
})

test('the TV has one photo at a time, only while it is played, and never says which of the two names is right', async () => {
  const t = await begin()
  let firsts = 0
  for (let n = 0; t.state().step === 'play'; n++) {
    const { photo, row } = t.state().foggy
    const { panel } = t.view()
    assert.equal(panel.photoId, photo?.id)
    assert.deepEqual(panel.photos.map(({ name }) => name), row.map(({ name }) => name))
    assert.ok(!JSON.stringify(panel).includes('made-up') || JSON.stringify(panel).split('made-up').length === 2, 'one id, and none of the row')
    if (photo) {
      assert.deepEqual(Object.keys(panel).filter(key => /name|answer|right|choice/i.test(key)), [])
      assert.ok(!JSON.stringify({ ...panel, photos: [] }).includes(photo.name))
      assert.ok(!row.some(({ id }) => id === photo.id), 'never the same one twice')
    }
    let views = 0
    let was = JSON.stringify(panel)
    playBodyRound(t, { a, seed: n + 1, onStep([, , , , show]) {
      if (!photo) return
      const { panel: now } = t.view()
      if (JSON.stringify(now) !== was) { views += 1; was = JSON.stringify(now) }
      if (show[0] === WIPES) return assert.equal(now.choices, undefined, 'the two names come with the signs')
      if (!now.choices) return assert.equal(show[0], ASKS)
      assert.deepEqual(Object.keys(now).filter(key => /name|answer|right/i.test(key)), [])
      assert.equal(new Set(now.choices).size, 2)
      assert.ok(now.choices.includes(photo.name))
      if (show[0] === SHOWS) return
      assert.equal(now.photoId, photo.id, 'the same photo, and the same round')
    } })
    if (photo) assert.equal(views, 1, 'one more view for each photo')
    firsts += photo?.choices[0] === photo?.name && photo ? 1 : 0
  }
  assert.ok(firsts > 0 && firsts < 6, `on both sides: ${firsts}`)
  assert.equal(t.tv().photoId, undefined, 'and none in the rest')
})

test('a frame has numbers and no names, and says which one is right only when it has been answered', async () => {
  const t = await begin()
  playBodyRound(t, { a, onStep(numbers, tick, live) {
    const { json } = live.frame(tick)
    assert.ok(NAMES.every(name => !json.includes(name)) && !json.includes('made-up'))
    assert.equal(numbers[4][7] >= 0, numbers[4][0] === SHOWS)
  } })
})

test('a photo taken away while it is on: out of the view with the same command, and another one in its place', async () => {
  const t = await begin()
  let list = PHOTOS
  const seen = new Set()
  for (let n = 0; n < 4; n++) {
    const { id } = t.state().foggy.photo
    seen.add(id)
    playBodyRound(t, { a, onStep(numbers, tick) {
      if (tick !== 20 + n * 30) return
      list = list.filter(photo => photo.id !== id)
      t.photos(list)
      const { panel } = t.view()
      assert.deepEqual([panel.photoId, panel.choices, panel.kind], [undefined, undefined, undefined])
      assert.ok(!JSON.stringify(t.state()).includes(`"${id}"`) || t.state().foggy.usedIds.includes(id))
      assert.ok(!JSON.stringify(t.view()).includes(id))
    } })
    assert.equal(t.state().step, 'play')
    assert.ok(!seen.has(t.state().foggy.photo.id))
    assert.equal(t.state().foggy.part, 0, 'it was none of the six')
  }
})

test('a new name for the person on it, or for the wrong answer, takes it away too', async () => {
  const t = await begin()
  const { id, choices, name } = t.state().foggy.photo
  const wrong = choices.find(other => other !== name)
  t.photos(PHOTOS.map(photo => (photo.name === wrong ? { ...photo, name: 'Somebody Else' } : photo)))
  assert.equal(t.view().panel.photoId, undefined)
  assert.ok(!JSON.stringify(t.view()).includes(wrong) && id)
})

test('a photo that gets another name, or is of something else now, is gone, also when another one has the name it had', async () => {
  for (const change of [{ name: 'Somebody Else' }, { kind: 'place' }]) for (const during of [WIPES, ASKS]) {
    const t = await begin()
    const { id, name, kind } = t.state().foggy.photo
    const twin = { ...PHOTOS[0], id: 'made-up-twin', name, kind }
    t.photos([...PHOTOS, twin])
    assert.equal(t.view().panel.photoId, id, 'another one of the same person changes nothing')
    let isDone = false
    playBodyRound(t, { a, onStep([, , , , show]) {
      if (isDone || show[0] !== during || (during === ASKS && !t.view().panel.choices)) return
      isDone = true
      t.photos([...PHOTOS.map(photo => (photo.id === id ? { ...photo, ...change } : photo)), twin])
      const { panel } = t.view()
      assert.deepEqual([panel.photoId, panel.choices], [undefined, undefined], JSON.stringify(change))
    } })
    assert.ok(isDone)
    assert.notEqual(t.state().foggy.photo.id, id)
    assert.equal(t.state().foggy.part, 0)
  }
})

test('a photo in the row that gets another name is out of it, also when another one has the name it had', async () => {
  const t = await begin()
  playBodyRound(t, { a })
  const [{ id, name, kind }] = t.state().foggy.row
  const twin = { ...PHOTOS[0], id: 'made-up-twin', name, kind }
  t.photos([...PHOTOS, twin])
  assert.equal(t.view().panel.photos.length, 1)
  t.photos([...PHOTOS.map(photo => (photo.id === id ? { ...photo, name: 'Somebody Else' } : photo)), twin])
  assert.deepEqual(t.view().panel.photos, [])
})

test('a name that is only written differently is another name, for the photo of now and in the row, also when another one keeps the old one', async () => {
  for (const inRow of [false, true]) for (const twinFirst of [false, true]) {
    const t = await begin()
    if (inRow) playBodyRound(t, { a })
    const { foggy } = t.state()
    const { id, name, kind } = inRow ? foggy.row[0] : foggy.photo
    const twin = { ...PHOTOS[0], id: 'made-up-twin', name, kind }
    const shown = () => { const { panel } = t.view(); return inRow ? panel.photos.length === 1 : panel.photoId === id }
    const listOf = photos => (twinFirst ? [twin, ...photos] : [...photos, twin])
    t.photos(listOf(PHOTOS))
    assert.ok(shown(), 'another one of the same person changes nothing')
    t.photos(listOf(PHOTOS.map(photo => (photo.id === id ? { ...photo, name: name.toUpperCase() } : photo))))
    assert.ok(!shown(), `${inRow ? 'in the row' : 'the photo of now'}, ${twinFirst}`)
    assert.ok(!t.view().panel.photos.some(({ name: other }) => other === name))
    assert.ok(!JSON.stringify([t.view(), t.phone(t.players()[0])]).includes('label'))
  }
})

test('a spelling that no photo has any more is not shown either: it came from another one that is hidden now', async () => {
  const t = await begin()
  playBodyRound(t, { a })
  const state = t.state()
  const [was] = state.foggy.row
  const own = { id: was.id, kind: was.kind, name: was.name.toUpperCase() }
  const others = PHOTOS.filter(({ name }) => name !== was.name)
  const before = { ...state, foggy: { ...state.foggy, row: [{ ...was, label: own.name }] } }
  const rowWith = list => photos(before, { photos: list }).state.foggy.row.length
  assert.equal(rowWith([{ ...own, id: 'made-up-twin', name: was.name }, own, ...others]), 1)
  assert.equal(rowWith([own, ...others]), 0)
})

test('all photos taken away in the middle: a kind end, no photo and no name anywhere', async () => {
  const t = await begin()
  playBodyRound(t, { a })
  playBodyRound(t, { a, onStep(numbers, tick) { if (tick === 30) t.photos([]) } })
  assert.equal(t.room.getState().status, 'results')
  const { moment } = t.view()
  assert.ok(moment.title.length > 0)
  assert.ok(NAMES.every(name => !JSON.stringify(t.view()).includes(name)))
})

test('too few photos for six: as many as nobody can tell by elimination, by the rule of Photo Reveal, and then the row', async () => {
  const four = PHOTOS.slice(0, 4)
  const t = await begin(four)
  assert.equal(t.view().panel.total, 2)
  let shown = 0
  while (t.state().step === 'play') { if (t.state().foggy.photo) shown += 1; playBodyRound(t, { a }) }
  assert.equal(shown, 2)
  assert.equal(t.state().step, 'rest')
  assert.equal(t.state().results.at(-1).shown, 2)
})

test('four rounds: never twice in one, and hardly one again while there are others', async () => {
  const t = await begin()
  const order = []
  while (t.room.getState().status === 'playing' && order.length < 24) {
    if (t.state().step === 'play' && t.state().foggy.photo) order.push(t.state().foggy.photo.id)
    if (['meet', 'play', 'rest'].includes(t.state().step)) playBodyRound(t, { a, seed: order.length + 1 })
    else t.waitForDeadline()
  }
  assert.equal(order.length, 24)
  for (let n = 0; n < 24; n += 6) assert.equal(new Set(order.slice(n, n + 6)).size, 6)
  assert.ok(new Set(order).size >= 21, `${new Set(order).size}`)
})

test('it stays at home: nothing of it is made for a player far away', () => {
  assert.equal(GAMES.foggy, AT_HOME)
})
