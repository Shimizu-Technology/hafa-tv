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
      globalAlpha: 1,
      beginPath() { this.path = [] },
      moveTo(x, y) { this.path.push([x, y]) },
      lineTo(x, y) { this.path.push([x, y]) },
      fill() { paints.push({ context: name, mode: this.globalCompositeOperation, path: this.path, colour: this.fillStyle }) },
      stroke() { paints.push({ context: name, mode: this.globalCompositeOperation, path: this.path, colour: this.strokeStyle }) },
      save() { saved.push([this.globalCompositeOperation, this.globalAlpha]) },
      restore() { [this.globalCompositeOperation, this.globalAlpha] = saved.pop() },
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
      drawPuppet(g, slot, points) { paints.push({ slot, points, opacity: g.globalAlpha }) },
    },
  })
  const draw = (items, people = [], advance = 100, wall = 2) => {
    const drawing = [wall, advance, 0, 0, 0, items, 4]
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

test('the player stays opaque in front throughout the approach and the distant guide is visible', () => {
  for (const advance of [5, 55, 70, 92, 100]) {
    const { draw, paints } = screen()
    draw([[0, 0, 0, -89, -89, 0, 0, 0, 1, 0]], [shifted(0, 480)], advance)
    const wall = paints.findIndex(p => p.bitmap)
    const figure = paints.findIndex(p => p.points)
    assert.ok(wall >= 0 && figure > wall)
    assert.equal(paints.filter(p => p.points).length, 1)
    assert.equal(paints[figure].opacity, 1)
    if (advance < 78) assert.ok(paints.slice(figure + 1).some(p => p.context === 'tv' && p.path?.y === 166))
  }
})

test('Strong arms has two bent elbows and the star cutout opens around spread legs', () => {
  const { draw, paints } = screen()
  draw([[6, 0, 0, -27, -27, 0, 0, 0, 1, 0], [7, 0, 0, -36, -36, 0, 22, 0, 1, 0]])
  const cut = paints.filter(p => p.mode === 'destination-out' && Array.isArray(p.path))
  const arms = cut.filter(p => p.path.length === 3 && p.path[0][1] === 217)
  assert.equal(arms.length, 2)
  assert.ok(arms.every(({ path }) => path[1][1] > path[0][1] && path[2][1] < path[0][1]))
  const legs = cut.filter(p => p.path[0][1] === 311 && p.path[1][1] === 442)
  assert.equal(legs.length, 2)
  assert.ok(legs[0].path[0][0] - legs[0].path[1][0] > 40 && legs[1].path[1][0] - legs[1].path[0][0] > 40)
})

test('three approach beats and the switch cue are distinct from the fit and bonk cues', () => {
  const { draw, frame, sounds, words, paints } = screen()
  const lane = [0, 0, 0, -89, -89, 0, 0, 0, 1, 0]
  frame([lane], 16)
  frame([[6, 0, 0, -27, -27, 0, 0, 0, 1, 1]], 41)
  for (const approach of [71, 78, 83, 89, 94, 99]) frame([[6, 0, 0, -27, -27, 0, 0, 0, 1, 0]], approach)
  assert.deepEqual(sounds, ['side', 'tick', 'tick', 'tick'])

  const passed = [0, 3, 4, -89, -89, 0, 0, 93, 1, 0]
  const bonk = [0, 0, 2, -89, -89, 0, 0, 33, 1, 0]
  draw([passed, bonk], [shifted(0, 245), shifted(1, 605)], 100, 9)
  assert.deepEqual(words.filter(w => ['Perfect!', 'Bonk!', 'Golden wall'].includes(w)), ['Perfect!', 'Bonk!', 'Golden wall'])
  assert.ok(paints.some(p => p.context === 'tv' && p.colour === '#fff2be'), 'the cheer remains visible after the gold wall lifts')
})

test('before its shape comes the slab has a round window and no stars or lines, and each turn has its own word', () => {
  const { draw, frame, sounds, words, paints } = screen()
  const waits = [-1, 0, 0, 0, 0, 0, 0, 0, 1, 0]
  draw([waits], [shifted(0, 480)], 50)
  const cut = paints.filter(({ context, mode }) => context === 'wall' && mode === 'destination-out')
  assert.equal(cut.length, 1)
  assert.equal(cut[0].path[0][0], cut[0].path[1][0], 'one fat line from top to bottom')
  assert.ok(words.includes('Wait for it…') && !words.includes(undefined))
  assert.ok(!paints.some(({ colour }) => colour === '#a4ffbf'))
  for (const [how, word] of [[1, 'Switch!'], [2, 'Now!'], [3, 'Flip!'], [4, 'One arm!']]) {
    draw([[8, 0, 0, -42, 42, 0, 0, 0, 1, how]], [shifted(0, 480)], 70)
    assert.ok(words.includes(word) && words.includes('Slide'), word)
  }
  assert.ok(words.includes('Level 4'))
  frame([waits], 50)
  frame([[8, 0, 0, -42, 42, 0, 0, 0, 1, 2]], 60)
  assert.deepEqual(sounds, ['side'])
})
