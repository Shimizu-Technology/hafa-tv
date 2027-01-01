// Both panels on a pretend page, through whole games: nothing throws, the words are right, and the TV never has
// more to draw than it should. How it looks is for real pages.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { playLiveRound } from '../../live/play.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import bot, { person } from './bot.test.mjs'

// Just enough of a page for these two panels.
function makePage() {
  const page = { now: 0, drawn: {}, frames: [], animations: 0, fills: [], canvases: 0 }
  const count = name => { page.drawn[name] = (page.drawn[name] ?? 0) + 1 }
  class Element {
    constructor(tag, className = '', text = '') {
      Object.assign(this, { tag, className, children: [], attributes: {}, listeners: {}, own: text, parentNode: null })
      this.style = { setProperty() {} }
      const names = () => this.className.split(' ').filter(Boolean)
      this.classList = {
        contains: name => names().includes(name),
        add: name => { this.className = [...new Set([...names(), name])].join(' ') },
        remove: (...gone) => { this.className = names().filter(name => !gone.includes(name)).join(' ') },
      }
    }
    get textContent() { return this.own + this.children.map(child => child.textContent).join(' ') }
    set textContent(text) { this.children = []; this.own = String(text) }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child }
    removeChild(child) {
      assert.ok(this.children.includes(child), 'only a child can be removed')
      this.children = this.children.filter(other => other !== child)
    }
    append(...all) { all.forEach(child => this.appendChild(child)) }
    replaceChildren(...all) { this.children = []; this.append(...all) }
    setAttribute(name, value) { this.attributes[name] = String(value) }
    getAttribute(name) { return this.attributes[name] }
    addEventListener(type, run) { (this.listeners[type] ??= []).push(run) }
    fire(type, event = {}) { for (const run of this.listeners[type] ?? []) run(event) }
    all() { return this.children.flatMap(child => [child, ...child.all()]) }
    querySelectorAll(selector) { return this.all().filter(node => node.classList.contains(selector.slice(1))) }
    animate(frames, { delay = 0, duration }) {
      if (this.className === 'sumo-refill') page.fills.push([page.now + delay, page.now + delay + duration])
      else page.animations += 1
      return { cancel() {} }
    }
    getContext() {
      this.context ??= new Proxy({ canvas: this }, {
        get: (target, name) => target[name] ?? ((...args) => {
          for (const arg of args) assert.ok(typeof arg !== 'number' || Number.isFinite(arg), `${String(name)}(${args})`)
          if (name === 'drawImage') assert.ok(args[0], 'a picture that is there')
          if (this.onStage) count(name)
          return name === 'createPattern' ? {} : undefined
        }),
      })
      return this.context
    }
  }
  const art = () => ({ complete: true, naturalWidth: 256 })
  page.window = {
    document: { createElement: tag => { page.canvases += tag === 'canvas' ? 1 : 0; return new Element(tag) } },
    performance: { now: () => page.now },
    requestAnimationFrame: run => page.frames.push(run),
    cancelAnimationFrame: () => { page.frames = [] },
  }
  page.window.window = page.window
  page.root = new Element('div')
  page.ctx = {
    el: (tag, className, text) => new Element(tag, className, text),
    art, reducedMotion: false, buzz() {}, name: player => player.name, sounds: [],
    sound(name) { assert.equal(typeof name, 'string'); this.sounds.push(name) },
    canvas(parent) {
      const canvas = new Element('canvas')
      canvas.onStage = true
      parent.appendChild(canvas)
      return canvas.getContext('2d')
    },
    input: { pad(surface, { button }) { page.pad = surface; page.button = button } },
  }
  return page
}

const view = (t, id) => {
  const { panel, players, stageNumber, you } = t.view(id)
  return panel && { ...panel, players: players.map((player, i) => ({ ...player, name: i ? `Name ${i}` : 'Wwwwwwwwwwwwwwwwwwww' })), stageNumber, you }
}

async function openTV(more = {}) {
  const page = makePage()
  Object.assign(page.ctx, more)
  let panel
  page.window.HafaGames = { add: (id, made) => { assert.equal(id, 'sumo'); panel = made } }
  runInNewContext(readFileSync(new URL('./screen.js', import.meta.url), 'utf8'), page.window)
  panel.mount(page.root, page.ctx)
  return { page, panel, says: text => page.root.textContent.includes(text) }
}

test('the TV through a whole game of eight: every state is there, and never too much to draw at once', async t => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 8, options: { rounds: 'three' } })
  const { page, panel, says } = await openTV()
  const random = mulberry32(4)
  const people = Object.fromEntries(table.players().map(id => [id, person(random)]))
  const most = {}
  const states = new Set()
  while (table.room.getState().status === 'playing') {
    panel.update(view(table))
    states.add(table.tv().step)
    const { step } = table.tv()
    if (step === 'ready') {
      assert.ok(says('Bump them off the island!') && says('Name 7'))
      for (let i = 0; i < 260; i++) page.frames.shift()(page.now += 16)
    }
    if (step === 'count') assert.ok(says('stayed on!') || says('They share it!'))
    if (step !== 'play') { table.waitForDeadline(); continue }
    let seen = null
    let before = null
    playLiveRound(table, id => {
      return seen && bot.steer({ frame: seen, state: table.state(), id, me: people[id] })
    }, { seed: table.room.getState().stageNumber, onStep(tick, round) {
      page.now += 33
      if (tick === 1 || tick === 300) panel.scene(JSON.parse(round.scene().json).s) // 300: the line was cut.
      if (tick === 400) table.leave(table.players().at(-1))
      if (tick === 400) panel.update(view(table))
      if (tick % 3 === 1) return
      before = seen
      seen = JSON.parse(round.frame(tick - 2).json).f
      panel.frame(seen)
      page.drawn = {}
      panel.draw(before ?? seen, seen, 0.5)
      const { drawImage = 0, stroke = 0, fill = 0 } = page.drawn
      for (const [name, n] of Object.entries({ drawImage, 'fill and stroke': fill + stroke })) most[name] = Math.max(most[name] ?? 0, n)
    } })
  }
  panel.unmount()
  assert.deepEqual([...states], ['ready', 'play', 'count'])
  t.diagnostic(`at most in one picture: ${most.drawImage} pictures, ${most['fill and stroke']} shapes`)
  assert.ok(most.drawImage <= 1 + 8 + 8 + 8 && most['fill and stroke'] <= 40, JSON.stringify(most))
  for (const name of ['tick', 'go', 'dash', 'bump', 'fall', 'splash', 'gold', 'win']) assert.ok(page.ctx.sounds.includes(name), name)
})

test('alone: computer crabs have a name, a tag and an animal nobody has, and the rounds are counted', async () => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 1, options: { rounds: 'three' } })
  const pictures = []
  const { page, panel, says } = await openTV({ art: key => { pictures.push(key); return { complete: true, naturalWidth: 256 } } })
  panel.update(view(table))
  assert.ok(says('Salty') && says('Sandy') && says('Shelly'))
  assert.equal(page.root.querySelectorAll('.sumo-tag').length, 3)
  const animals = pictures.filter(key => key.startsWith('avatar'))
  assert.equal(new Set(animals).size, 4)
  table.waitForDeadline()
  panel.update(view(table))
  playLiveRound(table, () => null, { onStep(tick, round) {
    const { s, f } = JSON.parse(round.scene().json)
    if (tick === 1) panel.scene(s)
    page.now += 33
    panel.frame(f)
    panel.draw(f, f, 0)
  } })
  panel.update(view(table))
  assert.ok(says('Computer 1') || says('They share it!'))
  assert.equal(page.root.querySelectorAll('.sumo-tag').length, 3)
})

test('the rounds won are only told for whoever played alone, not for a latecomer when that one has left', async () => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 1, options: { rounds: 'three' } })
  const { panel, says } = await openTV()
  table.waitForDeadline()
  panel.update(view(table))
  table.join()
  const { stageNumber, lastNow } = table.room.getState()
  assert.ok(table.room.dispatch({ type: 'world', stage: stageNumber, outcome: { last: [1], stayed: true, bumps: [0, 0, 0, 0] } }, lastNow).ok)
  const see = () => { const made = view(table); made.players = made.players.map(player => ({ ...player, name: player.id })); panel.update(made) }
  see()
  assert.ok(says('p1 0 \u00b7 Computer 1'))
  table.leave('p1')
  see()
  assert.ok(says('Salty stayed on!') && !says('Computer 1'))
})

test('the line is cut in the middle of a round: the TV goes on without starting its words again', async () => {
  for (const reducedMotion of [false, true]) {
    const table = await startTable({ folder: new URL('.', import.meta.url), players: 3 })
    const { page, panel } = await openTV({ reducedMotion })
    table.waitForDeadline()
    panel.update(view(table))
    playLiveRound(table, () => null, { onStep(tick, round) {
      if (tick > 200) return
      page.now += 33
      const scene = JSON.parse(round.scene().json)
      if (tick === 1 || tick === 150) panel.scene(scene.s)
      panel.frame(scene.f)
      panel.draw(scene.f, scene.f, 0)
    } })
    assert.equal(page.ctx.sounds.filter(name => name === 'go').length, 1)
    assert.equal(page.ctx.sounds.filter(name => name === 'tick').length, 3)
  }
})

test('the TV names who is being waited for, and says when there is an extra round', async () => {
  const sit = async players => {
    const table = await startTable({ folder: new URL('.', import.meta.url), players })
    table.waitForDeadline()
    const last = list => table.room.dispatch({ type: 'world', stage: table.room.getState().stageNumber, outcome: { last: list, stayed: true, bumps: Array(players).fill(0) } }, table.room.getState().lastNow)
    last([0])
    return { table, last }
  }
  const { panel, says } = await openTV()
  // One is here, and the seven who went dark have every colour a computer could take.
  const full = await sit(8)
  for (const id of full.table.players().slice(1)) full.table.lock(id)
  full.table.wait(11_000)
  while (full.table.tv().step !== 'wait') full.table.tv().step === 'play' ? full.last([0]) : full.table.waitForDeadline()
  panel.update(view(full.table))
  assert.ok(says('Waiting for') && says('Name 2'))

  const { table, last } = await sit(2)
  table.waitForDeadline()
  last([0])
  table.waitForDeadline()
  table.skip()
  for (const players of [[1], [1]]) {
    panel.update(view(table))
    assert.ok(!says('Waiting for'))
    last(players)
    panel.update(view(table))
    if (table.tv().level) break
    table.waitForDeadline()
  }
  assert.ok(table.tv().level && says('Level! One extra round.'))
})

// A TV in a round, with frames made by hand: [clock, crabs, waves, events, last, pushes].
async function inRound(players, view) {
  const { page, panel } = await openTV()
  const crabs = Array.from({ length: players }, (_, i) => [300 + i * 40, 284, -1, 0]).flat()
  const show = ({ clock = [1, 20, 190, 0], events = [], at = crabs } = {}) => {
    const numbers = [clock, at, [], events, [], new Array(players).fill(0)]
    panel.frame(numbers)
    page.drawn = {}
    panel.draw(numbers, numbers, 0)
    return page.drawn
  }
  panel.update(view)
  panel.scene({ island: 200 })
  show()
  page.now += 5_000
  return { page, panel, show, crabs }
}

test('+1 is only for those whose points count, and there are never more than 8 effects', async () => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 3 })
  table.waitForDeadline()
  const extra = view(table)
  Object.assign(extra, { extra: true, crabs: extra.crabs.map((crab, i) => ({ ...crab, off: i === 2 })) })
  const { page, show, crabs } = await inRound(3, extra)
  const afloat = crabs.map((n, i) => (i === 11 || i === 3 ? 8 : n))
  const pictures = by => {
    page.now += 5_000
    return show({ events: [4, 0, by], at: afloat }).drawImage
  }
  assert.equal(pictures(1), pictures(2) + 1)
  page.now += 5_000
  const few = show().stroke
  assert.equal(show({ events: Array.from({ length: 20 }, () => [3, 0, -1]).flat() }).stroke, few + 8)
})

test('the hint about waves comes at each fall until somebody has sent one, and "Move!" once', async () => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 3 })
  table.waitForDeadline()
  const { page, show, crabs } = await inRound(3, view(table))
  const state = (i, value) => crabs.map((n, at) => (at === i * 4 + 3 ? value : n))
  const plain = show().drawImage
  const fall = () => {
    page.now += 5_000
    show({ events: [4, 0, -1], at: state(0, 8) })
    page.now += 1_000
    return show({ at: state(0, 8) }).drawImage - plain
  }
  assert.deepEqual([fall(), fall()], [1, 1])
  show({ events: [5, 0, -1], at: state(0, 8) })
  assert.equal(fall(), 0)
  page.now += 5_000
  assert.equal(show({ at: state(1, 32) }).drawImage - plain, 1)
  page.now += 2_000
  assert.equal(show({ at: state(1, 32) }).drawImage - plain, 0)
  show()
  assert.equal(show({ at: state(1, 32) }).drawImage - plain, 0)
})

test('words go where they hide no float, and somebody who is gone still falls in', async () => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 3 })
  table.waitForDeadline()
  const { page, show, crabs } = await inRound(3, view(table))
  const word = () => page.root.querySelectorAll('.sumo-shout')[0].className
  const float = y => crabs.map((n, i) => [480, y, -1, 8][i - 8] ?? n)
  show({ clock: [1, 13, 190, 1], at: float(64) })
  assert.match(word(), /is-low/)
  show({ clock: [2, 0, 100, 1], at: float(504) })
  assert.match(word(), /is-high/)
  page.now += 5_000
  const left = crabs.map((n, i) => (i === 3 ? 24 : n))
  const without = show({ at: left }).drawImage
  assert.equal(show({ at: left, events: [4, 0, -1] }).drawImage, without + 1)
})

test('the TV makes each crab once, when its pictures are there, and doesn\'t wait for one that never comes', async () => {
  for (const broken of [false, true]) {
    const table = await startTable({ folder: new URL('.', import.meta.url), players: 8 })
    const pictures = []
    const art = () => { const img = { complete: false, naturalWidth: 0 }; pictures.push(img); return img }
    const { page, panel } = await openTV({ art })
    panel.update(view(table))
    const dots = page.canvases
    const early = pictures.splice(0, pictures.length - 1)
    for (const img of early) {
      Object.assign(img, { complete: true, naturalWidth: 256 })
      img.onload()
    }
    const [last] = pictures
    const before = page.canvases
    assert.ok(before - dots < 7 * 40, `${before - dots} canvases for seven crabs`)
    if (broken) {
      last.complete = true
      last.onerror()
    } else {
      Object.assign(last, { complete: true, naturalWidth: 256 })
      last.onload()
    }
    assert.ok(page.canvases > before && page.canvases - before < 40, `${page.canvases - before} for the last one`)
    const made = page.canvases
    panel.update(view(table))
    assert.equal(page.canvases, made, 'and not again')
  }
})

test('without motion the explaining is one picture, and it is painted again when the drawings come', async () => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 2 })
  const pictures = []
  const art = () => { const img = { complete: false, naturalWidth: 0 }; pictures.push(img); return img }
  const { page, panel } = await openTV({ reducedMotion: true, art })
  panel.update(view(table))
  assert.equal(page.frames.length, 0, 'nothing moves')
  const [demo] = page.root.querySelectorAll('.sumo-demo')
  demo.onStage = true
  page.drawn = {}
  for (const img of pictures) {
    Object.assign(img, { complete: true, naturalWidth: 256 })
    img.onload()
  }
  assert.ok(page.drawn.drawImage >= 2, 'both crabs again')
})

test('the phone: its crab, the words for each state, and the button that fills up again', async t => {
  const page = makePage()
  const { window } = page
  const { document, performance } = window
  const before = { window: globalThis.window, document: globalThis.document, performance: globalThis.performance }
  Object.assign(globalThis, { window, document, performance })
  t.after(() => Object.assign(globalThis, before))
  const { default: panel } = await import('./phone.js')
  const says = text => page.root.textContent.includes(text)
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 3, options: { rounds: 'three' } })
  const end = (last, bumps) => table.room.dispatch({ type: 'world', stage: table.room.getState().stageNumber, outcome: { last, stayed: true, bumps } }, table.room.getState().lastNow)
  const show = () => panel.update(view(table, 'p1'))
  panel.mount(page.root, page.ctx)
  show()
  const { pad } = page
  assert.ok(says('This is your crab!') && says('Bump!'))
  assert.equal(page.root.querySelectorAll('.sumo-me')[0].getAttribute('aria-label'), 'Your crab: coral with dots')
  table.waitForDeadline()
  show()
  assert.ok(says('Slide your thumb!'))
  pad.classList.add('is-held')
  pad.fire('pointerdown', { clientX: 10, clientY: 10 })
  pad.fire('pointermove', { clientX: 70, clientY: 10 })
  assert.ok(!says('Slide your thumb!'))
  assert.match(page.root.querySelectorAll('.sumo-me')[0].style.transform, /translate\(16px, 0px\)/)
  // The button fills up while the TV counts 3, 2, 1. A press then is a hop, and one at the very end counts.
  page.animations = 0
  const press = at => { page.now = at; page.button.fire('pointerdown') }
  assert.deepEqual(page.fills.splice(0), [[0, 3_000]])
  press(1_000)
  assert.equal(page.animations, 1)
  assert.deepEqual(page.fills, [])
  press(2_800)
  assert.deepEqual(page.fills, [[3_000, 5_000]])
  press(3_500)
  press(4_700)
  assert.equal(page.fills.length, 1, 'too soon, and the crab does nothing either')
  press(4_800)
  assert.deepEqual(page.fills[1], [5_000, 7_000], 'the crab remembers it, so the button is empty again as soon as it is full')
  press(6_800)
  press(9_500)
  assert.deepEqual(page.fills.slice(2), [[7_000, 9_000], [9_500, 11_500]])
  // The page is loaded again in the middle of the round: there's nothing to wait for.
  table.wait(10_000)
  panel.unmount()
  panel.mount(page.root, page.ctx)
  page.fills = []
  show()
  press(20_000)
  assert.deepEqual(page.fills.at(-1), [20_000, 22_000])
  pad.classList.remove('is-held')
  const again = page.pad
  end([1], [2, 0, 0])
  show()
  assert.ok(says('You bumped 2 off!') && says('+2 points'))
  assert.equal(page.pad, again, 'the pad stays, so a thumb can too')
  table.waitForDeadline()
  end([0], [0, 0, 0])
  show()
  assert.ok(says('You stayed on!') && says('+3 points'))
  table.waitForDeadline()
  end([1, 2], [0, 0, 1])
  show()
  assert.ok(says('You got wet!') && !says('point'))
  page.pad.fire('pointerup')
  panel.unmount()
})
