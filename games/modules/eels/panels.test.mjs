// Both panels on a pretend page, through whole games: nothing throws, the words are right, the bodies on the TV lie
// where the server has them, and the TV never has more to draw than it should. How it looks is for real pages.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { playLiveRound } from '../../live/play.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { openEyes, person, steer } from './bot.test.mjs'

// Just enough of a page for these two panels.
function makePage() {
  const page = { now: 0, drawn: {}, frames: [] }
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
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
    getContext() {
      this.context ??= new Proxy({ canvas: this }, {
        get: (target, name) => target[name] ?? ((...args) => {
          for (const arg of args) assert.ok(typeof arg !== 'number' || Number.isFinite(arg), `${String(name)}(${args})`)
          if (name === 'drawImage') assert.ok(args[0], 'a picture that is there')
          if (this.onStage) count(name)
          if (this.onStage && name === 'drawImage' && args[0].width === 960) count('whole')
          if (this.onStage && /To$|^arc$/.test(name)) count('points')
          if (name === 'fillText') page.texts.push({ text: args[0], colour: target.fillStyle, font: target.font })
          return name === 'createRadialGradient' ? { addColorStop() {} } : undefined
        }),
      })
      return this.context
    }
  }
  page.texts = []
  const art = key => ({ key, complete: true, naturalWidth: 256 })
  page.window = {
    document: { createElement: tag => { return new Element(tag) } },
    performance: { now: () => page.now },
    requestAnimationFrame: run => page.frames.push(run),
    cancelAnimationFrame: () => { page.frames = [] },
    clearTimeout() {},
    setTimeout: () => 1,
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
  page.window.HafaGames = { add: (id, made) => { assert.equal(id, 'eels'); panel = made } }
  runInNewContext(readFileSync(new URL('./screen.js', import.meta.url), 'utf8'), page.window)
  panel.mount(page.root, page.ctx)
  return { page, panel, says: text => page.root.textContent.includes(text) }
}

const start = more => startTable({ folder: new URL('.', import.meta.url), options: { length: 'one' }, ...more })

// A whole round on the TV, with frames as the server sends them.
function playRound(table, { page, panel }, { seed = 1, each = () => {}, at = {} } = {}) {
  const random = mulberry32(seed)
  const people = {}
  const eyes = openEyes()
  let [shown, before] = [0, null]
  playLiveRound(table, id => {
    people[id] ??= person(random)
    return eyes.seen.scene ? steer(eyes.seen, table.state().eels.findIndex(eel => eel.id === id), people[id]) : null
  }, { seed, onStep(tick, round) {
    page.now += 33
    at[tick]?.()
    if (tick % 3 === 1 && tick > 1) return
    const first = tick === 1 || at.scene === tick
    const { f, s } = JSON.parse((first ? round.scene() : round.frame(shown)).json)
    if (s) panel.scene(s)
    panel.frame(f)
    eyes.take(f, s ?? null)
    page.drawn = {}
    panel.draw(before ?? f, f, 0.5)
    each({ f, tick, round })
    before = f
    shown = tick
  } })
}

test('the TV through a whole game of eight: every state is there, and never too much to draw at once', async t => {
  const table = await start({ players: 8 })
  const tv = await openTV()
  const { page, panel, says } = tv
  const most = {}
  const states = []
  while (table.room.getState().status === 'playing') {
    panel.update(view(table))
    const { step } = table.tv()
    states.push(step)
    if (step !== 'play') {
      for (let i = 0; i < 340; i++) page.frames.shift()(page.now += 16)
      if (step === 'ready') assert.ok(says("Eat, grow, and don't bump an eel!"))
      else assert.ok(says('ate the most!') || says('Level at the top!'))
      table.waitForDeadline()
      continue
    }
    playRound(table, tv, {
      at: { 400: () => { table.leave(table.players().at(-1)); panel.update(view(table)) }, 600: () => { table.join(); panel.update(view(table)) }, scene: 300 },
      each() {
        const { drawImage = 0, stroke = 0, fill = 0, points = 0, whole = 0 } = page.drawn
        for (const [name, n] of Object.entries({ drawImage, points, whole, 'fill and stroke': fill + stroke })) most[name] = Math.max(most[name] ?? 0, n)
      },
    })
  }
  panel.unmount()
  assert.deepEqual(states, ['ready', 'play', 'count'])
  t.diagnostic(`at most in one picture: ${most.drawImage} pictures, ${most['fill and stroke']} shapes, ${most.points} points of paths`)
  assert.ok(most.drawImage <= 110 && most['fill and stroke'] <= 130 && most.points <= 380 && most.whole === 1, JSON.stringify(most))
  for (const name of ['tick', 'go', 'dash', 'splat', 'good', 'pop', 'splash', 'gold', 'win']) assert.ok(page.ctx.sounds.includes(name), name)
})

test('the table: everybody level at the top is gold, and it says where the points come from', async () => {
  const table = await start({ players: 4 })
  const { page, panel, says } = await openTV({ reducedMotion: true })
  table.waitForDeadline()
  const of = (longest, points, caught = 0) => ({ longest, points, caught })
  const outcome = { eels: [of(17, 23, 1), of(23, 23), of(9, 9), of(0, 0)] }
  table.room.dispatch({ type: 'world', stage: table.room.getState().stageNumber, outcome }, table.room.getState().lastNow)
  page.texts = []
  panel.update(view(table))
  assert.ok(says('Level at the top!'))
  const colours = points => page.texts.filter(({ text }) => text === points).map(({ colour }) => colour)
  assert.deepEqual([colours('23'), colours('9')], [['#ffd13b', '#ffd13b'], ['#ffffff']])
  const words = page.texts.map(({ text }) => text)
  for (const line of ['grew to 17, caught 1', '+6 eaten from others', 'grew to 23', 'did not swim']) assert.ok(words.includes(line), line)
  assert.equal(words.filter(text => text.startsWith('+')).length, 1)
})

test('names under the lagoon are big enough to read', async () => {
  const table = await start({ players: 8 })
  const tv = await openTV()
  table.waitForDeadline()
  tv.panel.update(view(table))
  playRound(table, tv)
  const names = tv.page.texts.filter(({ text, font }) => text === 'Name 3' && !font.startsWith('900'))
  assert.ok(names.length > 0 && names.every(({ font }) => parseInt(font.split(' ')[1], 10) >= 16))
})

test('somebody who came just now is in a frame before they are in the view, and the TV waits for the view', async () => {
  const table = await start({ players: 1 })
  const tv = await openTV()
  table.waitForDeadline()
  tv.panel.update(view(table))
  let more = 0
  playRound(table, tv, { at: { 200: () => table.join(), 240: () => tv.panel.update(view(table)) }, each: ({ f }) => { more = f[1].length / 6 } })
  assert.equal(more, 5)
})

test('the line is cut in the middle of a round: the TV goes on without starting its words again', async () => {
  for (const reducedMotion of [false, true]) {
    const table = await start({ players: 2 })
    const tv = await openTV({ reducedMotion })
    table.waitForDeadline()
    tv.panel.update(view(table))
    playRound(table, tv, { at: { scene: 150 } })
    assert.equal(tv.page.ctx.sounds.filter(name => name === 'go').length, 1)
    assert.equal(tv.page.ctx.sounds.filter(name => name === 'gold').length, 1)
  }
})

test('without motion the explaining is one picture', async () => {
  const table = await start({ players: 2 })
  const { page, panel } = await openTV({ reducedMotion: true })
  panel.update(view(table))
  assert.equal(page.frames.length, 0, 'nothing moves')
})

test('the computer is named with its own name and as a computer', async () => {
  const table = await start({ players: 1 })
  const { page, panel } = await openTV()
  panel.update(view(table))
  const [row] = page.root.querySelectorAll('.eels-row')
  assert.match(row.getAttribute('aria-label'), /, Salty, Sandy, Shelly$/)
})

test('the phone: its eel, the words for each state, and the button', async t => {
  const page = makePage()
  const { window } = page
  const kept = {}
  for (const name of ['window', 'document', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    kept[name] = globalThis[name]
    globalThis[name] = name === 'window' ? window : window[name]
  }
  t.after(() => Object.assign(globalThis, kept))
  const { default: panel } = await import('./phone.js')
  const says = text => page.root.textContent.includes(text)
  const table = await start({ players: 2 })
  const show = () => panel.update(view(table, 'p1'))
  panel.mount(page.root, page.ctx)
  show()
  assert.ok(says('This is your eel!') && says('Dash!'))
  assert.equal(page.root.querySelectorAll('.eels-me')[0].getAttribute('aria-label'), 'Your eel: coral with dots')
  table.waitForDeadline()
  show()
  assert.ok(says('Point with your thumb!'))
  page.pad.classList.add('is-held')
  page.pad.fire('pointerdown', { clientX: 10, clientY: 10 })
  page.pad.fire('pointermove', { clientX: 10, clientY: 80 })
  assert.ok(!says('Point with your thumb!'))
  for (let i = 0; i < 60; i++) page.frames.shift()(page.now += 16)
  assert.equal(page.frames.length, 1, 'it swims on, once per picture')
  const pad = page.pad
  const outcome = { eels: [{ longest: 40, points: 52, caught: 2 }, { longest: 20, points: 20, caught: 0 }] }
  table.room.dispatch({ type: 'world', stage: table.room.getState().stageNumber, outcome }, table.room.getState().lastNow)
  show()
  assert.ok(says('You ate the most!') && says('+52 points') && says('+12 from others, 2 caught'))
  assert.equal(page.pad, pad, 'the pad stays, so a thumb can too')
  panel.update({ ...view(table, 'p1'), against: 3, shared: true })
  assert.ok(says('You share first place!') && !says('You beat them all!'))
  assert.ok(says('Hold to go fast. You get shorter.'))
  panel.unmount()
})
