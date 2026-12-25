// What the TV shows in a wave, without a browser: a canvas that only remembers what was drawn on it.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const code = await readFile(new URL('screen.js', import.meta.url), 'utf8')

// Every canvas knows its words and the pictures on it, each with its place.
function fakeCanvas(width = 0, height = 0) {
  const canvas = { width, height, words: [], pictures: [] }
  let place = [0, 0]
  const saved = []
  const known = {
    canvas,
    save: () => saved.push(place),
    restore: () => { place = saved.pop() },
    translate: (x, y) => { place = [place[0] + x, place[1] + y] },
    fillText: text => canvas.words.push(text),
    measureText: text => ({ width: text.length * 12 }),
    clearRect: () => Object.assign(canvas, { words: [], pictures: [] }),
    drawImage: (picture, x, y) => canvas.pictures.push({ picture, x: place[0] + x, y: place[1] + y, alpha: context.globalAlpha }),
  }
  const context = new Proxy(known, { get: (all, key) => (key in all ? all[key] : () => {}), set: (all, key, value) => { all[key] = value; return true } })
  canvas.getContext = () => context
  return canvas
}

function openTV({ together = false, had = [], names = ['Ana', 'Ben', 'Cleo'], rivals = [] } = {}) {
  let panel
  let time = 1000
  const element = () => ({ appendChild() {}, removeChild() {}, setAttribute() {}, style: {}, className: '', parentNode: { className: '' } })
  const window = { HafaGames: { add: (_, made) => { panel = made } } }
  vm.runInNewContext(code, {
    window, clearTimeout() {}, cancelAnimationFrame() {}, performance: { now: () => time },
    document: { createElement: () => fakeCanvas() },
  })
  const picture = fakeCanvas(960, 540)
  panel.mount(element(), {
    reducedMotion: true, el: element, canvas: () => picture.getContext('2d'), sound() {}, name: player => player.name,
    art: name => ({ art: name, complete: true, naturalWidth: 10 }),
  })
  const players = names.map((name, i) => ({ id: `p${i}`, name, avatar: `animal-${i}` }))
  panel.update({
    step: 'play', stageNumber: 1, together, half: 46, wave: 2, last: false, fall: 56, players,
    baskets: [...players.map(({ id }, i) => ({ id, slot: i })), ...rivals.map((name, i) => ({ id: null, slot: names.length + i, name }))],
    had: had.length > 0 ? had : [...names, ...rivals].map(() => 0),
  })
  // baskets: [x, state, caught] each. Returns what is on the TV, from back to front.
  const show = (all, { events = [], secret = false, waiting = false } = {}) => {
    time += 5000
    const numbers = [waiting ? [0, 2, time] : [1, 20, time], all.flat(), [], [], secret ? [] : [10, 100, 0], events]
    panel.draw(numbers, numbers, 0) // Where everybody is.
    panel.frame(numbers)
    picture.getContext('2d').clearRect()
    panel.draw(numbers, numbers, 0)
    const wordsOn = ({ words = [], pictures = [] }) => [...words, ...pictures.flatMap(one => wordsOn(one.picture))]
    const facesOn = ({ pictures = [] }) => pictures.map(one => one.picture.art).filter(Boolean)
    const on = picture.pictures.filter(({ picture: { height } }) => height !== 540 && height !== 90)
    const words = on.filter(one => wordsOn(one.picture).length > 0)
      .map(({ picture: made, x, y }) => ({ words: wordsOn(made).join(' '), faces: facesOn(made), middle: x + made.width / 2, half: made.half, y }))
    const baskets = on.filter(({ picture: { width } }) => width === 180).map(({ picture: made, alpha = 1 }) => [facesOn(made)[0], alpha])
    const boat = picture.pictures.find(({ picture: { width, height } }) => width === 960 && height === 90).picture
    const seats = boat.pictures.map(one => one.picture.art).filter(name => name?.startsWith('animal'))
    return { words, seats, baskets, order: baskets.map(([face]) => face.slice(-1)).join(''), says: words.map(one => one.words) }
  }
  return { show }
}

test('for yourself the baskets show the whole game, as the star counts it, and "?" in the rain', () => {
  const tv = openTV({ had: [30, 12, 25] })
  const now = tv.show([[200, 4, 6], [480, 4, 16], [760, 4, 3]])
  assert.deepEqual(now.says, ['36', '28', '28'])
  assert.equal(now.seats[0], 'animal-0', 'the star sits with the highest number')
  const next = tv.show([[200, 4, 6], [480, 4, 30], [760, 4, 3]])
  assert.deepEqual([next.says, next.seats[0]], [['36', '42', '28'], 'animal-1'])
  const rain = tv.show([[200, 4, -1], [480, 4, -1], [760, 4, -1]], { secret: true })
  assert.deepEqual(rain.says, ['?', '?', '?'])
  assert.deepEqual(rain.seats, [], 'and nobody is told who has the most')
})

test('together the baskets show this wave', () => {
  assert.deepEqual(openTV({ together: true, had: [30, 12, 25] }).show([[200, 4, 6], [480, 4, 16], [760, 4, 3]]).says, ['6', '16', '3'])
})

test('whoever just caught something is in front, a wide basket behind, and what they got has their animal', () => {
  const tv = openTV()
  const all = [[470, 4, 1], [480, 12, 2], [490, 4, 3]]
  assert.equal(tv.show(all).order, '102')
  const caught = tv.show(all, { events: [1, 0, 480] })
  assert.equal(caught.order, '120')
  assert.deepEqual([caught.words.at(-1).words, caught.words.at(-1).faces], ['+5', ['animal-0']])
  assert.equal(caught.words.at(-1).middle, 470, 'above their basket, not where it fell')
  assert.equal(tv.show(all, { events: [2, 1, 480] }).order, '021')
  assert.equal(tv.show([[470, 4, 1], [480, 12, 2], [490, 5, 3]], { events: [0, 0, 480] }).order, '102', 'a tipped one stays on top')
})

test('a computer basket has a name, a tag and an animal nobody has, and stays behind everybody else', () => {
  const tv = openTV({ names: ['Ana'], rivals: ['Salty', 'Sandy'] })
  const all = [[470, 4, 1], [480, 4, 2], [490, 5, 3]]
  const { baskets, seats } = tv.show(all, { events: [1, 1, 480] })
  assert.equal(baskets.at(-1)[0], 'animal-0', 'also over one that is tipped, or just caught something')
  assert.deepEqual(baskets.slice(0, 2).map(([face]) => face), ['avatar-01', 'avatar-02'])
  assert.deepEqual(seats, ['animal-0'])
  const { says } = tv.show([[200, 4, 0], [480, 4, 0], [760, 4, 0]], { waiting: true })
  assert.equal(says.filter(words => words.includes('Computer')).length, 2)
  assert.ok(says.includes('Ana') && says.some(words => words.includes('Salty')))
})

test('a basket whose phone nobody touched is pale, without a number, and the TV says what to do', () => {
  const tv = openTV({ together: true })
  const { baskets, says, words } = tv.show([[200, 4, 6], [480, 16, 0], [760, 4, 3]])
  assert.deepEqual(says, ['6', '3', 'Touch your phone'])
  assert.deepEqual(words.at(-1).faces, ['animal-1'], 'and who')
  assert.deepEqual(baskets, [['animal-1', 0.6], ['animal-0', 1], ['animal-2', 1]])
})

test('names never cover each other, wherever the baskets are', () => {
  const names = ['Maximiliana', 'Christopher', 'Bernadette', 'Alexandria', 'Ana', 'Ben', 'Cleo', 'Dan']
  for (const apart of [0, 12, 40, 108]) {
    const { words } = openTV({ names }).show(names.map((_, i) => [102 + i * apart, 4, 0]), { waiting: true })
    const boxes = words.filter(one => names.includes(one.words))
    assert.ok(boxes.length >= 4, String(boxes.length))
    for (const a of boxes) {
      for (const b of boxes) assert.ok(a === b || a.y !== b.y || Math.abs(a.middle - b.middle) >= a.half + b.half - 0.01, `${a.words} and ${b.words}`)
    }
  }
})
