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
  const page = { now: 0, drawn: {}, frames: [], animations: 0 }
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
    animate() { page.animations += 1; return { playState: 'running', cancel() {} } }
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
    document: { createElement: tag => new Element(tag) },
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
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 2 })
  const { panel, says } = await openTV()
  table.waitForDeadline()
  const last = players => table.room.dispatch({ type: 'world', stage: table.room.getState().stageNumber, outcome: { last: players, bumps: [0, 0] } }, table.room.getState().lastNow)
  table.lock('p2')
  table.wait(11_000)
  last([0])
  table.waitForDeadline()
  panel.update(view(table))
  assert.ok(says('Waiting for') && says('Name 1') && !says('Wwww'))
  table.unlock('p2')
  for (const players of [[1], [0], [1], [0, 1]]) {
    panel.update(view(table))
    assert.ok(!says('Waiting for'))
    last(players)
    panel.update(view(table))
    if (table.tv().level) break
    table.waitForDeadline()
  }
  assert.ok(table.tv().level && says('They share it!') && says('Level! One extra round.'))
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
  const before = { window: globalThis.window, document: globalThis.document }
  Object.assign(globalThis, { window, document: window.document })
  t.after(() => Object.assign(globalThis, before))
  const { default: panel } = await import('./phone.js')
  const says = text => page.root.textContent.includes(text)
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 3, options: { rounds: 'three' } })
  const end = (last, bumps) => table.room.dispatch({ type: 'world', stage: table.room.getState().stageNumber, outcome: { last, bumps } }, table.room.getState().lastNow)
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
  page.animations = 0
  page.button.fire('pointerdown')
  assert.equal(page.animations, 1, 'before the start it only hops')
  end([1], [2, 0, 0])
  show()
  assert.ok(says('You bumped 2 off!') && says('+2 points'))
  assert.equal(page.pad, pad, 'the pad stays, so a thumb can too')
  table.waitForDeadline()
  end([0], [0, 0, 0])
  show()
  assert.ok(says('You stayed on!') && says('+3 points'))
  table.waitForDeadline()
  end([1, 2], [0, 0, 1])
  show()
  assert.ok(says('You got wet!') && !says('point'))
  pad.classList.remove('is-held')
  pad.fire('pointerup')
  panel.unmount()
})
