import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

function screen() {
  let game
  const paints = [], words = [], sounds = []
  const context = name => {
    const saved = []
    return {
      name,
      globalCompositeOperation: 'source-over',
      beginPath() { this.path = [] },
      moveTo(x, y) { this.path.push([x, y]) },
      lineTo(x, y) { this.path.push([x, y]) },
      fill() { paints.push({ context: name, mode: this.globalCompositeOperation, path: this.path, colour: this.fillStyle }) },
      stroke() { paints.push({ context: name, mode: this.globalCompositeOperation, path: this.path, colour: this.strokeStyle }) },
      save() { saved.push(this.globalCompositeOperation) },
      restore() { this.globalCompositeOperation = saved.pop() },
      scale(x, y) { paints.push({ context: name, scale: [x, y] }) },
      translate() {},
      rotate() {},
      clearRect(...rect) { paints.push({ context: name, clear: rect }) },
      fillRect() {},
      drawImage(canvas, x) { paints.push({ bitmap: canvas.width, x }) },
      createLinearGradient() { return { addColorStop() {} } },
    }
  }
  const main = context('tv')
  const body = { add(id, api) { assert.equal(id, 'shapes'); game = api } }
  runInNewContext(readFileSync(new URL('screen.js', import.meta.url), 'utf8'), { HafaBody: body })
  const write = words.push.bind(words)
  game.mount({
    write, fit: write, sound: sounds.push.bind(sounds),
    art: {
      newCanvas: width => ({ width, getContext: () => context('wall') }),
      shape(g, list) { g.path = list },
      inked(g, fill) { g.fillStyle = fill; g.fill() },
      oval(g, x, y) { g.path = { x, y } },
      dot() {},
      clamp: (value, low, high) => Math.max(low, Math.min(value, high)),
      mix: (a, b, t) => a + (b - a) * t,
      drawPuppet(g, slot, points) { paints.push({ slot, points }) },
    },
  })
  const draw = (items, people = [], advance = 100, wall = 2) => {
    const drawing = [wall, advance, 0, 0, 0, items]
    game.draw(main, { from: drawing, to: drawing, newest: drawing, mix: 0, ms: 200, people })
  }
  const frame = (items, advance = 100, wall = 2) => game.frame([wall, advance, 0, 0, 0, items])
  return { draw, frame, paints, words, sounds }
}

function shifted(slot, x) {
  const points = [[0, 140], [-42, 205], [42, 205], [-50, 170], [80, 205], [-55, 111], [105, 205],
    [-26, 330], [26, 330], [-26, 400], [26, 400], [-26, 480], [26, 480]].map(([p, y]) => [x + p, y])
  return { points, slot }
}

test('each coral slab is copied with a real, mirrored cutout and the matching arm lights up', () => {
  const { draw, paints, words } = screen()
  draw([[2, 1, 0, -89, 0, 0, 0, 0, 1, 0], [3, 2, 0, 0, -89, 0, 0, 0, 1, 0]], [shifted(0, 375), shifted(1, 570)])
  const walls = paints.filter(p => p.context === 'wall' && Array.isArray(p.path) && p.path.length >= 22 && p.mode === 'source-over')
  assert.ok(walls.length >= 2, 'both slabs are painted')
  const bitmaps = paints.filter(p => p.bitmap)
  assert.equal(bitmaps.length, 2)
  assert.ok(bitmaps.every(p => p.bitmap < 400), 'only the lane is copied')
  const cut = paints.filter(p => p.mode === 'destination-out' && p.path?.length === 2 && p.path[0][1] === 217)
  assert.equal(cut.length, 4)
  assert.deepEqual(cut.map(p => p.path[1][1] < 160), [true, false, false, true])
  const green = paints.filter(p => p.colour === '#a4ffbf' && p.path?.length === 2)
  assert.equal(green.length, 2)
  assert.deepEqual(green.map(p => p.path[1][0] < p.path[0][0]), [true, false])
  assert.deepEqual(words.filter(value => value === 'One arm up'), ['One arm up', 'One arm up'])
  const puppets = [...new Map(paints.filter(p => p.points).map(p => [p.slot, p.points])).values()]
  const hipX = puppets.map(points => (points[7][0] + points[8][0]) / 2 * 0.74)
  assert.deepEqual(hipX.map(Math.round), bitmaps.map(p => p.x + p.bitmap / 2), 'the hips stay in their own cutout despite lateral drift')
})

test('the opposite lean tips the cutout to the other side and the early wall starts small', () => {
  const page = screen()
  const row = (id, angle, shown = 1, changed = 0) => [id, 4, 0, -18, 78, angle, 0, 0, shown, changed]
  page.draw([row(4, -21, 1, 1), row(5, 21)], [shifted(0, 270), shifted(1, 690)], 4, 7)
  const heads = page.paints.filter(p => p.mode === 'destination-out' && p.path?.y === 166)
  assert.equal(heads.length, 2)
  assert.ok(heads[0].path.x < 245 && heads[1].path.x > 605)
  const wallScales = page.paints.filter(p => p.context === 'tv' && p.scale?.[0] > 0.25 && p.scale[0] < 0.3)
  assert.equal(wallScales.length, 2)
  assert.ok(page.words.includes('Switch!'))
})

test('a lane that was empty never draws or splashes, while a seen lane can sink', () => {
  const { draw, frame, paints, sounds } = screen()
  const empty = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  const played = [0, 0, 0, -89, -89, 0, 0, 0, 1, 0]
  draw([empty, played], [null, shifted(1, 690)])
  assert.equal(paints.filter(p => p.bitmap).length, 1)
  frame([empty, played])
  frame([[...empty.slice(0, 2), 1, ...empty.slice(3)], [...played.slice(0, 2), 1, ...played.slice(3)]])
  assert.deepEqual(sounds, ['splash'])
})

test('on a fit the figure comes in front of the departing wall, with room beside the mirror', () => {
  const { draw, paints } = screen()
  const passed = [5, 7, 4, 78, -18, 21, 0, 20, 1, 0]
  draw([passed, passed], [shifted(0, 270), shifted(1, 690)], 100, 9)
  const wall = paints.findIndex(paint => paint.bitmap)
  const puppet = paints.findIndex(paint => paint.points)
  assert.ok(wall >= 0 && puppet > wall)
  assert.ok(paints.filter(p => p.bitmap).every(p => p.x + p.bitmap < 792))
})

test('each newly matching arm plays a cue once, even while the wall is distant', () => {
  const { frame, sounds } = screen()
  const matching = mask => [[0, mask, 0, -89, -89, 0, 0, 0, 1, 0]]
  frame(matching(0), 16)
  frame(matching(1), 19)
  frame(matching(0), 23)
  frame(matching(1), 26)
  frame(matching(3), 30)
  assert.deepEqual(sounds, ['pop', 'pop'])
})
