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
  const page = { now: 0, drawn: {}, frames: [], stopped: 0, fills: [], canvases: 0, patterns: 0, pads: 0 }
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
    animate(frames, { duration }) {
      if (this.className === 'ball-fill') page.fills.push(duration)
      return { cancel() { page.stopped += 1 } }
    }
    getContext() {
      this.context ??= new Proxy({ canvas: this }, {
        get: (target, name) => target[name] ?? ((...args) => {
          for (const arg of args) assert.ok(typeof arg !== 'number' || Number.isFinite(arg), `${String(name)}(${args})`)
          if (name === 'fillRect') this.painted = true
          if (name === 'drawImage') {
            assert.ok(args[0], 'a picture that is there')
            if (args[0].painted) this.painted = true
            if (this.className === 'ball-clip' && args[1] === 0 && args[2] === 0) page.replayCourt = args[0].painted
          }
          if (this.onStage) count(name)
          if (this.className === 'ball-clip' && name === 'arc' && this.context.fillStyle === '#ffffff') page.replayBallX = args[0]
          if (name === 'createPattern') page.patterns += 1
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
    input: { pad(surface, { button }) { page.pad = surface; page.button = button; page.pads += 1; return () => { page.pads -= 1 } } },
  }
  return page
}

const folder = new URL('.', import.meta.url)
const view = (t, id) => {
  const { panel, players, stageNumber, you } = t.view(id)
  return panel && { ...panel, players: players.map((player, i) => ({ ...player, name: i ? `Name ${i}` : 'Wwwwwwwwwwwwwwwwwwww' })), stageNumber, you }
}
const end = (t, goal, { by = -1, left = 0 } = {}) => {
  const none = t.state().crabs.map(() => 0)
  t.room.dispatch({ type: 'world', stage: t.room.getState().stageNumber, outcome: { goal, by, left, saves: none, lines: none, ran: 1000, played: none.map(() => 1000), there: none.map(() => true) } }, t.room.getState().lastNow)
}

function openTV(more = {}) {
  const page = makePage()
  Object.assign(page.ctx, more)
  let panel
  page.window.HafaGames = { add: (id, made) => { assert.equal(id, 'ball'); panel = made } }
  runInNewContext(readFileSync(new URL('./screen.js', import.meta.url), 'utf8'), page.window)
  panel.mount(page.root, page.ctx)
  return { page, panel, says: text => page.root.textContent.includes(text) }
}

test('the TV through a whole game: every state is there, and never too much to draw at once', async t => {
  let goals
  for (const [players, reducedMotion] of [[8, false], [1, true]]) {
    const table = await startTable({ folder, players, options: { time: 'two' } })
    const { page, panel, says } = openTV({ reducedMotion })
    const random = mulberry32(4)
    const people = Object.fromEntries(table.players().map(id => [id, person(random)]))
    const states = new Set()
    goals = 0
    let most = 0
    while (table.room.getState().status === 'playing') {
      panel.update(view(table))
      const { step } = table.tv()
      states.add(step)
      if (step !== 'play') {
        if (step === 'ready') assert.ok(says('Push the ball into their goal!') && says('Coral') && says('Lagoon'))
        if (step === 'half') assert.ok(says('Half time!'))
        if (step === 'end') assert.ok(says('wins!') || says('Nobody could win it!'))
        assert.equal(page.frames.length, reducedMotion || (step !== 'ready' && !goals) ? 0 : 1, 'nothing moves without motion, or without a goal to see again')
        const made = [page.canvases, page.patterns]
        for (let i = 0; i < 200 && page.frames.length; i++) page.frames.shift()(i ? page.now += 16 : page.now - 5)
        assert.deepEqual([page.canvases, page.patterns], made, 'nothing new is made while it moves')
        table.waitForDeadline()
        continue
      }
      let seen = null
      let before = null
      let shown = 0
      playLiveRound(table, id => bot.steer({ frame: seen, state: table.state(), id, me: people[id] }), { seed: table.room.getState().stageNumber, onStep(tick, round) {
        page.now += 33
        if (tick === 1 || tick === 300) panel.scene(JSON.parse(round.scene().json).s) // 300: the line was cut.
        before = seen
        seen = JSON.parse(round.frame(shown).json).f
        shown = tick
        goals += seen[3].filter((kind, i) => i % 3 === 0 && kind === 6).length
        panel.frame(seen)
        page.drawn = {}
        const made = [page.canvases, page.patterns]
        panel.draw(before ?? seen, seen, 0.5)
        assert.deepEqual([page.canvases, page.patterns], made)
        const { drawImage = 0, stroke = 0, fill = 0 } = page.drawn
        most = Math.max(most, drawImage + stroke + fill)
      } })
    }
    panel.unmount()
    assert.deepEqual([...states], ['ready', 'play', 'half', 'end'])
    t.diagnostic(`${players}: at most ${most} pictures and shapes at once`)
    assert.ok(most <= 100, `${most}`)
    for (const name of ['tick', 'go', 'bump', 'gold', 'win']) assert.ok(page.ctx.sounds.includes(name), name)
  }
  assert.ok(goals > 0)
})

test('the TV says who scored, and only when it was their own team\'s goal', async () => {
  const table = await startTable({ folder, players: 2 })
  table.waitForDeadline()
  const { panel, says } = openTV()
  panel.update(view(table))
  panel.scene({ r: 27, left: 60 })
  const frame = (events, goal, by) => [[2, 40, 76, 76], [900, 304], [300, 304, -1, 0, 600, 304, 5, 21], events, [goal, by]]
  const show = numbers => { panel.frame(numbers); panel.draw(numbers, numbers, 0) }
  show(frame([6, -1, 0], 0, -1))
  assert.ok(says('Goal!') && says('Coral scores!'))
  panel.update({ ...view(table), stageNumber: 99 })
  const by = table.state().crabs.findIndex(({ id }) => id === 'p2')
  show(frame([], table.state().teams.p2, by))
  assert.ok(says('Name 1 scores!'), 'also when the TV missed the moment itself')
})

test('the goal replay shows about two seconds before the goal and plays at game speed', async () => {
  const table = await startTable({ folder, players: 2 })
  table.waitForDeadline()
  const { page, panel, says } = openTV()
  panel.update(view(table))
  panel.scene({ r: 27, left: 60 })
  const goalAt = 90
  for (let step = 0; step < goalAt + 65; step++) {
    const goal = step >= goalAt ? 0 : -1
    page.now += 1000 / 30
    panel.frame([[1, 40, 0, 0], [step, 304], [300, 304, -1, 0, 600, 304, -1, 0], [], [goal, -1]])
  }
  end(table, 0, { left: 2000 })
  end(table, -1)
  panel.update(view(table))
  assert.ok(says('The last goal'))
  assert.ok(page.replayCourt, 'the court is there even when the goal arrives before the first paint')
  assert.equal(page.replayBallX, goalAt - 57)
  page.frames.shift()(page.now + 1_000)
  assert.ok(Math.abs(page.replayBallX - (goalAt - 27)) < 0.1, `ball at ${page.replayBallX}`)
  page.frames.shift()(page.now + 3_000)
  assert.equal(page.replayBallX, goalAt + 17, 'about 600 ms after the goal')
  panel.unmount()
})

test('a crab is made once, when its pictures are there, and a picture that never comes keeps nobody', async () => {
  const table = await startTable({ folder, players: 4 })
  const pictures = []
  const art = () => { const img = { complete: false, naturalWidth: 0 }; pictures.push(img); return img }
  const { page, panel } = openTV({ art })
  panel.update(view(table))
  const dots = page.canvases
  for (const img of pictures.slice(0, -1)) { Object.assign(img, { complete: true, naturalWidth: 256 }); img.onload() }
  assert.ok(page.canvases > dots)
  Object.assign(pictures.at(-1), { complete: true })
  pictures.at(-1).onerror()
  const made = page.canvases
  panel.update(view(table))
  assert.equal(page.canvases, made)
})

test('the phone: the team, which way, the words for each state, and the button that fills up', async t => {
  const page = makePage()
  const { window } = page
  const { document, performance } = window
  const before = { window: globalThis.window, document: globalThis.document, performance: globalThis.performance }
  Object.assign(globalThis, { window, document, performance })
  t.after(() => Object.assign(globalThis, before))
  const { default: panel } = await import('./phone.js')
  const says = text => page.root.textContent.replaceAll('\u00a0', ' ').includes(text) // The score stays on one line.
  const table = await startTable({ folder, players: 3 })
  const small = table.state().small
  const me = table.players().find(id => table.state().teams[id] === small)
  const name = ['Coral', 'Lagoon'][small]
  const show = () => panel.update(view(table, me))
  panel.mount(page.root, page.ctx)
  show()
  const { pad, button } = page
  assert.ok(says(`You're ${name}!`) && says('Kick!') && says('Their goal'))
  assert.equal(page.root.querySelectorAll(small === 0 ? '.is-right' : '.is-left').length, 1)
  table.waitForDeadline()
  show()
  assert.ok(says(`${name} 0 to 0`) && says('your goal is smaller'))
  const [one, two] = [{ pointerId: 1, isPrimary: true }, { pointerId: 2, isPrimary: false }]
  button.fire('pointerdown', one)
  assert.deepEqual(page.fills, [1000])
  button.fire('pointerup', one)
  button.fire('lostpointercapture', one)
  assert.equal(page.stopped, 1)
  // A second finger kicks and starts again. Lifting it kicks nothing while the first is still there.
  button.fire('pointerdown', one)
  button.fire('pointerdown', two)
  assert.deepEqual([page.fills.length, page.stopped], [3, 2])
  button.fire('pointerup', two)
  button.fire('lostpointercapture', two)
  assert.equal(page.stopped, 2)
  button.fire('pointerup', one)
  assert.equal(page.stopped, 3)
  end(table, small, { by: table.state().crabs.findIndex(({ id }) => id === me), left: 2000 })
  show()
  assert.ok(says(`${name} 1 to 0`))
  assert.equal(page.pad, pad, 'the pad stays, so a thumb can too')
  end(table, -1)
  show()
  assert.ok(says('You lead!') && says('1 to 0'))
  button.fire('pointerdown', one)
  assert.equal(page.fills.length, 3, 'no kick at half time')
  assert.equal(button.getAttribute('aria-disabled'), 'true')
  table.waitForDeadline()
  end(table, -1)
  show()
  assert.ok(says('You won!') && says('+20 points'))
  // Somebody who changes over gets a new pad, and the old one listens no more.
  const changed = view(table, me)
  panel.update({ ...changed, team: 1 - changed.team })
  assert.notEqual(page.pad, pad)
  assert.equal(page.pads, 1)
  panel.unmount()
  assert.equal(page.pads, 0)
})
