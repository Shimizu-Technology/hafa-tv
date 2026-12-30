import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('screen.js', import.meta.url), 'utf8')

function mount({ still = true } = {}) {
  let game
  const images = []
  const transforms = []
  const turns = []
  const words = []
  const sprites = []
  const paths = []
  const g = new Proxy({}, {
    get(own, key) {
      return own[key] ?? ((...args) => {
        if (key === 'drawImage') images.push(args)
        if (key === 'translate') transforms.push(args)
        if (key === 'rotate') turns.push(args[0])
        if (key === 'moveTo') paths.push(args)
        if (key === 'createLinearGradient') return { addColorStop() {} }
      })
    },
  })
  runInNewContext(source, { window: { HafaBody: { add: (id, value) => { game = value } } } })
  game.mount({
    still,
    art: { oval() {} },
    sound() {},
    write: (...args) => words.push(args),
    drawn(width, height, paint) {
      const sprite = { width, height }
      sprites.push(sprite)
      paint(g)
      return sprite
    },
  })
  paths.length = 0
  transforms.length = turns.length = 0
  const draw = (items, { x = 322, y = 279, ms = 19_000, hint = 0, bank = 0, thumb = false, events = [] } = {}) => {
    const show = [[x, y, bank, 0, 0, 0], 17, items, events, hint]
    game.draw(g, { from: show, to: show, newest: show, mix: 0.5, ms, people: thumb ? [{ here: true, joints: null }] : [] })
  }
  return { draw, images, transforms, turns, words, sprites, paths, demo: () => game.demo(g, 0) }
}

test('the TV draws the bat at the flight coordinates and all three hazards to the correct side', () => {
  const { draw, images, transforms, sprites, words } = mount()
  draw([
    [0, 4, 700, 390, 0, 0, 0],
    [1, 5, 660, 347, 40, 0, 0],
    [2, 6, 655, 312, 90, 0, 0],
  ])
  assert.ok(transforms.some(([x, y]) => x === 322 && y === 279))
  for (const [kind, x, y] of [[4, 700, 390], [5, 660, 347], [6, 655, 312]]) {
    const stamp = images.find(row => row[0] === sprites[3 + kind])
    assert.ok(stamp, `missing hazard ${kind}`)
    assert.ok(Math.abs(stamp[1] + stamp[3] / 2 - x) < 12)
    assert.ok(Math.abs(stamp[2] + stamp[4] / 2 - y) < 12)
  }
  assert.deepEqual(words.find(row => row[0] === '17')?.slice(1, 3), [115, 62])
})

test('the TV shows height guides and cues for high fruit, diving and fruit rain', () => {
  const { draw, paths, words, demo } = mount()
  demo()
  assert.deepEqual(words.splice(0).map(([label]) => label), ['Glide', 'Flap', 'Tilt', 'Dive'])
  draw([[0, 3, 525, 269, 470, 0, 0]], { y: 360, hint: 1 })
  assert.ok(paths.some(([x, y]) => x > 510 && x < 525 && y > 270 && y < 310), 'the ring casts a guide down')
  assert.ok(words.some(([label]) => label === 'Flap to rise'))
  words.length = 0
  draw([[0, 0, 535, 419, 890, 0, 0]], { y: 275, hint: -1, ms: 66_000 })
  assert.ok(words.some(([label]) => label === 'Arms down to dive'))
  assert.ok(words.some(([label]) => label === 'Fruit rain!'))
  assert.ok(!words.some(([label]) => label === 'Flap to rise'))
})

test('banking dips the requested wing and the fruit stays at its flight height', () => {
  const { draw, turns, images, sprites } = mount({ still: false })
  draw([[0, 1, 421, 352, 0, 0, 0]], { bank: 22 })
  assert.ok(turns.includes(22 * Math.PI / 180))
  const fruit = images.find(row => row[0] === sprites[4])
  assert.equal(fruit[2] + fruit[4] / 2, 352)
})

test('the rain shows the tree, swarm, thumb dive cue, and a fruit traveling into the bat', () => {
  const { draw, words, images, sprites } = mount()
  const event = [1, 1, 440, 335, 66980, 2]
  draw([], { ms: 950, thumb: true })
  draw([], { ms: 2400, thumb: true })
  images.length = 0
  draw([], { ms: 66960, events: [event], thumb: true, hint: -1 })
  assert.ok(words.some(([label]) => label === 'Slide down to dive'))
  assert.ok(!words.some(([label]) => /arms|wing/i.test(label)))
  assert.ok(images.some(row => row[0] === sprites[10]), 'the rain has a tree')
  assert.ok(images.some(row => sprites.slice(11, 15).includes(row[0])), 'the rain has a swarm')
  function fruitCenter() {
    const [, x, y, w, h] = images.find(row => row[0] === sprites[5])
    return [x + w / 2, y + h / 2]
  }
  assert.deepEqual(fruitCenter(), [440, 335], 'keep drawing the caught fruit across frame interpolation')
  images.length = 0
  draw([], { ms: 67140, events: [event], thumb: true })
  const [x, y] = fruitCenter()
  assert.ok(x > 322 && x < 440 && y > 279 && y < 335, 'the catch travels through the gap')
})
