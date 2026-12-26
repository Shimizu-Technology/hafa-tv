// Both panels on a pretend page, through whole games: nothing throws, the words are right,
// computer players are tagged, and the TV stays inside its drawing budget.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { playLiveRound } from '../../live/play.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import bot, { person } from './bot.test.mjs'

function makePage() {
  const page = { now: 0, drawn: {}, frames: [], animations: 0, fills: [], canvases: 0, timeouts: [], clearedTimeouts: new Set() }
  const count = name => { page.drawn[name] = (page.drawn[name] ?? 0) + 1 }
  class Element {
    constructor(tag, className = '', text = '') {
      Object.assign(this, { tag, className, children: [], attributes: {}, listeners: {}, own: text, parentNode: null })
      this.style = { setProperty() {} }
      const names = () => this.className.split(' ').filter(Boolean)
      this.classList = {
        contains: name => names().includes(name),
        add: name => { this.className = [...new Set([...names(), name])].join(' ') },
        toggle: (name, on) => {
          const has = names().includes(name)
          const want = on === undefined ? !has : Boolean(on)
          if (want) this.className = [...new Set([...names(), name])].join(' ')
          else this.className = names().filter(n => n !== name).join(' ')
        },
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
      if (this.className === 'boom-refill') page.fills.push([page.now + delay, page.now + delay + duration])
      else page.animations += 1
      return { cancel() {} }
    }
    getContext() {
      this.context ??= new Proxy({ canvas: this }, {
        get: (target, name) => target[name] ?? ((...args) => {
          for (const arg of args) assert.ok(typeof arg !== 'number' || Number.isFinite(arg), `${String(name)}(${args})`)
          if (name === 'drawImage') assert.ok(args[0], 'a picture that is there')
          if (this.onStage) count(name)
          else if (this.width === 960 && this.height === 540) page.ground = (page.ground ?? 0) + 1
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
    setTimeout: (fn, ms) => { const id = page.timeouts.length + 1; page.timeouts.push({ id, fn, ms }); return id },
    clearTimeout: id => { page.clearedTimeouts.add(id) },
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
  page.window.HafaGames = { add: (id, made) => { assert.equal(id, 'boom'); panel = made } }
  runInNewContext(readFileSync(new URL('./screen.js', import.meta.url), 'utf8'), page.window)
  panel.mount(page.root, page.ctx)
  return { page, panel, says: text => page.root.textContent.includes(text) }
}

test('the TV through a whole 8-player game: every stage renders, reconnect works, draw calls stay bounded', async t => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 8, options: { rounds: 'three' } })
  const { page, panel, says } = await openTV()
  const random = mulberry32(4)
  const people = Object.fromEntries(table.players().map(id => [id, person(random)]))
  const states = new Set()
  let maxImages = 0
  while (table.room.getState().status === 'playing') {
    panel.update(view(table))
    states.add(table.tv().step)
    const { step } = table.tv()
    if (step === 'ready') {
      assert.ok(says('Drop a coconut, then run!') && says('Name 7'))
      for (let i = 0; i < 60; i++) page.frames.shift()(page.now += 16)
    }
    if (step === 'count') assert.ok(says('last crab standing!') || says('share the beach!') || says('got splashed!'))
    if (step !== 'play') { table.waitForDeadline(); continue }
    let sc = null
    let seen = null
    let before = null
    playLiveRound(table, id => seen && bot.steer({ frame: seen, scene: sc, state: table.state(), id, me: people[id] }), {
      seed: table.room.getState().stageNumber,
      onStep(tick, round) {
        page.now += 33
        if (tick === 1 || tick === 300) {
          sc = JSON.parse(round.scene().json).s
          panel.scene(sc)
        }
        if (tick === 400 && table.players().length > 2) {
          table.leave(table.players().at(-1))
          panel.update(view(table))
        }
        if (tick % 3 === 1) return
        before = seen
        seen = JSON.parse(round.frame(tick - 2).json).f
        panel.frame(seen)
        page.drawn = {}
        panel.draw(before ?? seen, seen, 0.5)
        maxImages = Math.max(maxImages, page.drawn.drawImage ?? 0)
      },
    })
  }
  panel.unmount()
  assert.deepEqual([...states], ['ready', 'play', 'count'])
  t.diagnostic(`max drawImage per frame with 8 players: ${maxImages}`)
  assert.ok(maxImages <= 60, `too many drawImage calls: ${maxImages}`)
  for (const name of ['tick', 'go', 'win']) assert.ok(page.ctx.sounds.includes(name), name)
})

test('alone against computer players: TV shows Computer tags on ready and count covers', async () => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 1 })
  const { panel, says } = await openTV()
  panel.update(view(table))
  assert.ok(says('Computer') && says('Salty') && says('Sandy') && says('Shelly'))
  table.waitForDeadline()
  const res = table.room.dispatch({
    type: 'world',
    stage: table.room.getState().stageNumber,
    outcome: { order: [1_000_000, 300, 200, 100], hits: [2, 0, 0, 0], castles: [3, 1, 0, 0], comebacks: [0, 0, 0, 0] },
  }, table.room.getState().lastNow)
  assert.ok(res.ok)
  panel.update(view(table))
  assert.ok(says('Computer') && says('last crab standing!') && says('1 \u00b7 Computer 0'))
  panel.unmount()
})

test('without motion, TV ready screen draws one static picture and starts no animation loop', async () => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 2 })
  const { page, panel } = await openTV({ reducedMotion: true })
  panel.update(view(table))
  assert.equal(page.frames.length, 0)
  panel.unmount()
})

test('the phone: crab with helmet for Little player, thumb lean, Drop press, pad persists across rounds', async t => {
  const page = makePage()
  const { window } = page
  const { document, performance } = window
  const before = { window: globalThis.window, document: globalThis.document, performance: globalThis.performance }
  Object.assign(globalThis, { window, document, performance })
  t.after(() => Object.assign(globalThis, before))
  const { default: panel } = await import('./phone.js')
  const says = text => page.root.textContent.includes(text)
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 2, little: ['p1'], options: { rounds: 'three' } })
  const show = () => panel.update(view(table, 'p1'))

  panel.mount(page.root, page.ctx)
  show()
  assert.ok(says('This is your crab!') && says('Your own coconuts can’t get you 4 times. Watch out for the others!') && says('Drop!'))
  assert.match(page.root.querySelectorAll('.boom-me')[0].getAttribute('aria-label'), /coconut helmet/)

  table.waitForDeadline()
  show()
  assert.ok(says('Slide your thumb!'))
  // Live note from rules.mjs: own-bomb save shows remaining count, helmet gone warns "Helmet gone, careful!", hit -> "Throw!", comeback -> "Drop!"
  panel.note([0, 0, 1, 4])
  panel.note([0, 0, 1, 3])
  assert.ok(says('Helmet saved you! 3 left') && says('Drop!'))
  panel.note([0, 0, 0, 0])
  assert.ok(says('Helmet gone, careful!') && says('Drop!'))
  panel.note([1, 0, 0, 0])
  assert.ok(says('Throw!') && says('You’re a ghost!') && says('Move along the edge. Hit someone to come back!'))
  panel.note([0, 1, 0, 0])
  assert.ok(says('Drop!') && says("You're back in!"))
  panel.note(null)
  assert.ok(says('Drop!'))
  const { pad } = page
  pad.classList.add('is-held')
  pad.fire('pointerdown', { clientX: 10, clientY: 10 })
  pad.fire('pointermove', { clientX: 70, clientY: 10 })
  assert.match(page.root.querySelectorAll('.boom-me')[0].style.transform, /rotate/)
  page.animations = 0
  page.button.fire('pointerdown')
  assert.equal(page.animations, 1)

  const samePad = page.pad
  table.room.dispatch({
    type: 'world',
    stage: table.room.getState().stageNumber,
    outcome: { order: [1_000_000, 400], hits: [1, 0], castles: [2, 1], comebacks: [0, 0] },
  }, table.room.getState().lastNow)
  show()
  assert.ok(says('Last crab standing!') && says('+40 points'))
  assert.equal(page.pad, samePad, 'pad stays mounted so nobody has to lift their thumb')
  pad.fire('pointerup')
  panel.unmount()
})

test('TV render budget & accessibility: clock ticks do not redraw ground, fonts >= 16px, reduced motion stops shout animations', async () => {
  const css = readFileSync(new URL('./screen.css', import.meta.url), 'utf8')
  const js = readFileSync(new URL('./screen.js', import.meta.url), 'utf8')
  const rmBlock = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
  for (const sel of ['.is-count', '.is-word', '.is-short']) {
    assert.ok(rmBlock.includes(sel), `reduced motion block must include ${sel}`)
  }
  for (const m of js.matchAll(/font\s*=\s*['"][0-9]+\s+(\d+)['"]\s*\+\s*FONT/g)) {
    assert.ok(Number(m[1]) >= 16, `TV canvas font ${m[1]}px should be >= 16px`)
  }
  for (const m of js.matchAll(/wordsOf\([^,]+,\s*(\d+)/g)) {
    assert.ok(Number(m[1]) >= 16, `wordsOf font ${m[1]}px should be >= 16px`)
  }

  // Clock ticks must NOT redraw the 960x540 ground canvas (clock has its own 108x62 canvas).
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 2 })
  table.waitForDeadline()
  const { page, panel } = await openTV()
  panel.update(view(table))
  const emptyTiles = '0'.repeat(15 * 9)
  panel.scene({ cols: 15, rows: 9, tiles: emptyTiles, tideRing: -1 })
  const f1 = [[1, 60, -1, -1], [200, 120, 0, 0, 400, 200, 0, 0], [], [], [], [], [], []]
  const f2 = [[1, 59, -1, -1], [200, 120, 0, 0, 400, 200, 0, 0], [], [], [], [], [], []]
  panel.frame(f1)
  panel.draw(f1, f1, 0)
  assert.ok(page.ground > 100, `the ground was drawn once: ${page.ground}`)
  page.drawn = {}
  page.ground = 0
  panel.frame(f2)
  panel.draw(f2, f2, 0)
  assert.equal(page.ground, 0, `the ground was drawn again on a clock tick: ${page.ground}`)
  assert.ok((page.drawn.fillRect ?? 0) < 20)
  // m2: whole coconut draws the crab's colour + pattern on cached per-slot canvases.
  assert.match(js, /props\.coconuts/, 'coconuts should stamp full patterned per-slot coconut canvases')
  panel.unmount()
})

test('M3: reduced motion clears short shouts (Drop!, tide warning) after ~1.25 s instead of leaving them on screen', async () => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 2 })
  table.waitForDeadline()
  const { page, panel } = await openTV({ reducedMotion: true })
  panel.update(view(table))
  panel.scene({ cols: 15, rows: 9, tiles: '0'.repeat(15 * 9), tideRing: -1 })
  const waitFrame = [[0, 1, -1, -1], [200, 120, 0, 0, 400, 200, 0, 0], [], [], [], [], [], []]
  const playFrame = [[1, 75, -1, -1], [200, 120, 0, 0, 400, 200, 0, 0], [], [], [], [], [], []]
  panel.frame(waitFrame); panel.draw(waitFrame, waitFrame, 0)
  panel.frame(playFrame); panel.draw(playFrame, playFrame, 0)
  assert.ok(page.root.textContent.includes('Drop!'), 'Drop! shout appears at round start')
  const shortTimer = page.timeouts.find(t => !page.clearedTimeouts.has(t.id) && t.ms >= 800 && t.ms <= 2000)
  assert.ok(shortTimer, 'is-short shout must schedule a timer to remove itself under reduced motion')
  shortTimer.fn()
  assert.ok(!page.root.textContent.includes('Drop!'), 'Drop! shout disappears after ~1.25 s')
  panel.unmount()
})

test('m4: phone does not say Next round! after the last round', async t => {
  const page = makePage()
  const { window } = page
  const { document, performance } = window
  const before = { window: globalThis.window, document: globalThis.document, performance: globalThis.performance }
  Object.assign(globalThis, { window, document, performance })
  t.after(() => Object.assign(globalThis, before))
  const { default: panel } = await import('./phone.js')
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 4, options: { rounds: 'three' } })
  panel.mount(page.root, page.ctx)
  table.waitForDeadline()
  for (let r = 0; r < 3; r++) {
    table.room.dispatch({
      type: 'world',
      stage: table.room.getState().stageNumber,
      outcome: { order: [100, 1_000_000, 500, 300], hits: [0, 2, 1, 0], castles: [0, 2, 1, 0], comebacks: [0, 0, 0, 0] },
    }, table.room.getState().lastNow)
    if (r < 2) table.waitForDeadline()
  }
  panel.update(view(table, 'p1'))
  assert.ok(!page.root.textContent.includes('Next round!'), `after last round, phone said: ${page.root.textContent}`)
  panel.unmount()
})
