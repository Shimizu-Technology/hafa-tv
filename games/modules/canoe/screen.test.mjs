// The TV's real code on a made-up page that writes down what is copied onto which canvas.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { LENGTH } from './rules.mjs'

const code = readFileSync(new URL('./screen.js', import.meta.url), 'utf8')

function element(tag, className = '', text = '') {
  const children = []
  const attributes = {}
  const all = () => children.flatMap(child => [child, ...child.all()])
  return {
    tag, className, children, all, hidden: false, complete: true, naturalWidth: 256, clientWidth: 1200, clientHeight: 56,
    setAttribute: (name, value) => { attributes[name] = String(value) },
    getAttribute: name => attributes[name],
    appendChild(child) {
      children.push(child)
      child.parentNode = this
    },
    removeChild: child => children.splice(children.indexOf(child), 1),
    querySelectorAll: selector => all().filter(child => child.className.split(' ').includes(selector.slice(1))),
    get textContent() { return text },
    set textContent(value) { [text, children.length] = [value, 0] },
  }
}

// Every canvas keeps a list of what was copied onto it, and where.
function canvas(width = 960, height = 540) {
  const made = Object.assign(element('canvas'), { width, height, copied: [] })
  const context = new Proxy({ drawImage: (from, x, y) => made.copied.push({ from, x, y }) }, {
    get: (own, name) => own[name] ?? (() => {}),
    set: () => true,
  })
  made.getContext = () => context
  return made
}

function openTv(players, more = {}) {
  let panel
  let picture
  const window = { HafaGames: { add: (id, made) => { panel = made } } }
  const document = { createElement: () => canvas() }
  vm.runInNewContext(code, {
    window, document, performance: { now: () => 5_000 }, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
  })
  const root = element('div', 'game-canoe')
  const files = {}
  panel.mount(root, {
    el: element, reducedMotion: false, name: ({ name }) => name, sound() {},
    art: name => (files[name] = Object.assign(element('img'), { name })),
    canvas(to) {
      picture = canvas()
      to.appendChild(picture)
      return picture.getContext()
    },
  })
  const view = {
    stageNumber: 1, step: 'race', race: 3, double: true, doubleNext: false, places: [], points: {}, close: false, ready: [],
    players: players.map((id, i) => ({ id, name: id, avatar: `${id}.svg`, score: i })),
    canoes: players.map((id, slot) => ({ id, slot })), ...more,
  }
  panel.update(view)
  for (const file of Object.values(files)) file.onload?.()
  return {
    panel, root, view, files, bar: root.children[0],
    // canoes: [x, up, place]
    show(canoes, { waves = [] } = {}) {
      const numbers = [[1, 0], LENGTH - 340, canoes.flatMap(([x, up, place]) => [x, up, 0, 0, place]), waves, []]
      picture.copied.length = 0
      panel.frame(numbers)
      panel.draw(numbers, numbers, 0)
      return picture.copied
    },
  }
}

const racing = players => {
  const tv = openTv(players)
  tv.panel.scene({ length: LENGTH, reefs: [] })
  return tv
}

test('at the flag the strip shows the canoe with the 1, however close it was', () => {
  const tv = racing(['a', 'b', 'c'])
  const atTheFlag = () => tv.bar.copied.at(-1).from.name
  tv.show([[200, 330, 0], [500, 325, 0], [800, 300, 0]])
  assert.equal(atTheFlag(), 'a.svg')
  tv.show([[200, 338, 0], [500, 339, 0], [800, 300, 0]])
  assert.equal(atTheFlag(), 'a.svg', 'a hair ahead is not clearly ahead')
  tv.show([[200, 339, 0], [500, 341, 1], [800, 300, 0]])
  assert.equal(atTheFlag(), 'b.svg')
  tv.show([[200, 420, 2], [500, 390, 1], [800, 300, 0]])
  assert.equal(atTheFlag(), 'b.svg', 'and it stays that way')

  const level = racing(['a', 'b'])
  level.show([[200, 330, 0], [500, 335, 0]])
  level.show([[200, 341, 1], [500, 341, 1]])
  assert.equal(level.bar.copied.at(-1).from.name, 'b.svg', 'two at once: it stays with the one who has it')
})

test('place numbers lie over every canoe, and the best place on top', () => {
  const tv = racing(['a', 'b', 'c'])
  const copied = tv.show([[480, 440, 1], [490, 430, 3], [470, 450, 2]])
  const [first, second, third] = [[480, 440], [470, 450], [490, 430]].map(([x, up]) => [x - 24, 540 - up - 92])
  assert.deepEqual(copied.slice(-3).map(({ x, y }) => [x, y]), [third, second, first])
})

test('during a race the TV only copies canvases: no drawing file is drawn again', () => {
  const tv = racing(['a', 'b'])
  const files = copied => copied.filter(({ from }) => Object.values(tv.files).includes(from))
  const wave = [7, 480, 200, 60]
  const without = tv.show([[200, 300, 0], [700, 250, 0]]).length
  const copied = tv.show([[200, 300, 0], [700, 250, 0]], { waves: wave })
  assert.equal(copied.length, without + 1, 'the wave is there')
  assert.deepEqual(files(copied), [])
})

test('the places card has a star on the best total, also when it is shared, and not before anybody has more than one race', () => {
  const starred = (scores, race = 2) => {
    const players = Object.keys(scores)
    const { root } = openTv(players, {
      step: 'places', race, places: [2, 1, 3], points: { a: 5, b: 8, c: 1 },
      players: players.map(id => ({ id, name: id, avatar: `${id}.svg`, score: scores[id] })),
    })
    return root.all().filter(({ className }) => className.includes('is-most')).map(({ textContent }) => textContent)
  }
  assert.deepEqual(starred({ a: 13, b: 9, c: 6 }), ['13 in all'])
  assert.deepEqual(starred({ a: 13, b: 13, c: 6 }), ['13 in all', '13 in all'])
  assert.deepEqual(starred({ a: 5, b: 8, c: 1 }, 1), [])
})
