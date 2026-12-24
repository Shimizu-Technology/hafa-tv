// What the two panels do with the views they get, on a small stand-in for a page. How it looks needs a browser.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { startTable } from '../../table.mjs'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')

class Node {
  constructor(tag, text = '') {
    Object.assign(this, { tag, own: text, childNodes: [], className: '', attributes: {}, listeners: {}, style: {}, value: '', hidden: false, disabled: false, parentNode: null })
  }
  get firstChild() { return this.childNodes[0] ?? null }
  get textContent() { return this.own + this.childNodes.map(child => child.textContent).join('') }
  set textContent(text) { this.childNodes = []; this.own = String(text) }
  get classList() {
    const has = name => this.className.split(' ').includes(name)
    const remove = name => { this.className = this.className.split(' ').filter(one => one !== name).join(' ') }
    const add = name => { if (!has(name)) this.className = `${this.className} ${name}`.trim() }
    return { contains: has, add, remove, toggle: (name, on = !has(name)) => (on ? add : remove)(name) }
  }
  setAttribute(name, value) { this.attributes[name] = value }
  addEventListener(type, run) { this.listeners[type] = run }
  insertBefore(child, other) {
    this.childNodes.splice(other ? this.childNodes.indexOf(other) : this.childNodes.length, 0, child)
    child.parentNode = this
  }
  appendChild(child) { this.insertBefore(child, null) }
  append(...children) { for (const child of children) this.appendChild(typeof child === 'string' ? new Node('#text', child) : child) }
  replaceChildren(...children) { this.childNodes = []; this.append(...children) }
  removeChild(child) { this.childNodes.splice(this.childNodes.indexOf(child), 1) }
  replaceChild(child, old) { this.childNodes[this.childNodes.indexOf(old)] = child }
  focus() {}
  select() {}
  blur() {}
  all(name) { return this.childNodes.flatMap(child => [...(child.classList.contains(name) ? [child] : []), ...child.all(name)]) }
  one(name) { return this.all(name)[0] }
}
const el = (tag, className = '', text = '') => Object.assign(new Node(tag, text), { className })
// How far down each answer and the lower edge of the screen are, for this stand-in.
let boxes = () => ({ top: 0, bottom: 0 })
Node.prototype.getBoundingClientRect = function () { return boxes(this) }
Node.prototype.scrollIntoView = function (how) { this.brought = how }
const onPage = {}
Object.assign(globalThis, {
  addEventListener: (type, run) => { onPage[type] = run },
  removeEventListener: (type, run) => { if (onPage[type] === run) delete onPage[type] },
  matchMedia: () => ({ matches: true }),
})
const settle = () => new Promise(done => { setImmediate(done) })

const PLAYERS = [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ id: `p${n}`, name: `Player ${n}`, avatar: 'cat', score: n }))

// ---- The phone

const phonePanel = (await import(`data:text/javascript,${encodeURIComponent(read('phone.js'))}`)).default

// `answers` says what the room answers to each action, or holds a function that does.
function openPhone(t, view, answers = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const root = el('div', 'game-fake')
  new Node('main').append(root)
  const sent = []
  const buzzes = []
  const phone = { root, sent, buzzes, note: () => root.one('fake-note').textContent, yes: true, answers }
  phonePanel.mount(root, {
    el,
    act: action => async fields => {
      sent.push([action, fields])
      const answer = phone.answers[action] ?? { ok: true, reply: {} }
      return typeof answer === 'function' ? answer(fields) : answer
    },
    ask: async () => phone.yes,
    art: () => new Node('img'),
    name: player => player.name,
    buzz: ms => buzzes.push(ms),
  })
  phone.show = more => {
    view = { ...view, ...more }
    phonePanel.update(view)
  }
  phone.press = async node => { assert.equal(node.disabled, false); node.listeners.click(); await settle() }
  phone.type = text => { const input = root.one('fake-input'); input.value = text; input.listeners.input() }
  phone.send = async () => { root.one('fake-form').listeners.submit({ preventDefault() {} }); await settle() }
  t.after(() => phonePanel.unmount())
  phone.show({})
  return phone
}

const shell = { stageNumber: 5, question: 'It is ___.', double: false, players: PLAYERS.slice(0, 4), you: { ...PLAYERS[0], isHost: false }, waiting: [] }
const writing = { ...shell, phase: 'write', timeLeftMs: 50_000, durationMs: 50_000, mine: null }
const choosing = {
  ...shell, phase: 'choose', timeLeftMs: 25_000, durationMs: 25_000, own: 0, choice: null,
  cards: ['SOCK', 'BOOT', 'MOON', 'HAT'].map(text => ({ text })),
}
const idea = { ok: true, reply: { idea: 'old pearls' } }

test('"Give me one" says it is the only one, and never writes over what somebody typed', async t => {
  const phone = openPhone(t, writing, { idea })
  const [give, input] = [phone.root.one('fake-give'), phone.root.one('fake-input')]
  await phone.press(give)
  assert.equal(input.value, 'old pearls')
  assert.match(phone.note(), /one idea for this question/)
  phone.type('old pearls and a sock')
  assert.equal(give.disabled, true)
  phone.type('')
  await phone.press(give) // Lost it by mistake: the same one comes back.
  assert.equal(input.value, 'old pearls')
})

test('an idea that comes while somebody types is said and not written, and one after sending says nothing', async t => {
  let answer
  const phone = openPhone(t, writing, { idea: () => new Promise(done => { answer = () => done(idea) }) })
  const input = phone.root.one('fake-input')
  await phone.press(phone.root.one('fake-give'))
  phone.type('my own')
  answer()
  await settle()
  assert.equal(input.value, 'my own')
  assert.match(phone.note(), /“old pearls”/)

  phone.type('')
  await phone.press(phone.root.one('fake-give'))
  phone.type('my own')
  phone.answers.write = { ok: true, reply: { close: false } }
  await phone.send()
  phone.show({ mine: 'MY OWN', waiting: ['p2'] })
  answer()
  await settle()
  assert.deepEqual([input.value, phone.note()], ['my own', ''])
})

test('what is too close empties the box, but not what was typed since', async t => {
  const phone = openPhone(t, writing, { write: { ok: true, reply: { close: true } } })
  phone.type('the answer')
  await phone.send()
  assert.equal(phone.root.one('fake-input').value, '')
  assert.match(phone.note(), /Too close/)
  phone.answers.write = () => { phone.type('something new'); return { ok: true, reply: { close: true } } }
  phone.type('the answer')
  await phone.send()
  assert.equal(phone.root.one('fake-input').value, 'something new')
})

test('half an answer goes by itself just before the end', async t => {
  const phone = openPhone(t, writing, { write: { ok: true, reply: { close: false } } })
  phone.type('half an ans')
  t.mock.timers.tick(48_400)
  assert.equal(phone.sent.length, 0)
  t.mock.timers.tick(200)
  assert.deepEqual(phone.sent, [['write', { text: 'half an ans' }]])
})

test('"Change it" in the last moment leaves the box open, and earlier it still goes by itself', async t => {
  const phone = openPhone(t, writing, { write: { ok: true, reply: { close: false } } })
  const change = () => phone.root.one('fake-sent').childNodes.at(-1)
  phone.type('a sock')
  await phone.send()
  phone.show({ mine: 'SOCK', timeLeftMs: 1_200 })
  await phone.press(change())
  t.mock.timers.tick(100)
  await settle()
  assert.deepEqual([phone.sent.length, phone.root.one('fake-form').hidden], [1, false])

  phone.show({ stageNumber: 7, mine: null, timeLeftMs: 50_000 })
  phone.type('a sock')
  await phone.send()
  phone.show({ mine: 'SOCK', timeLeftMs: 20_000 })
  await phone.press(change())
  phone.type('a boot')
  t.mock.timers.tick(19_000)
  assert.deepEqual(phone.sent.at(-1), ['write', { text: 'a boot' }])
})

test('a little player sees a tick on the one they picked, and a complaint goes with the next tap', async t => {
  const phone = openPhone(t, { ...writing, ready: ['CAT', 'DOG', 'COW'] }, { pick: { ok: false, code: 'no-answer' } })
  const cards = phone.root.all('fake-card')
  const ticks = () => cards.map(card => card.one('fake-tag').textContent)
  await phone.press(cards[1])
  assert.deepEqual([ticks(), phone.note()], [['', '', ''], 'That didn’t work. Try again.'])
  phone.answers.pick = { ok: true, reply: { close: false } }
  await phone.press(cards[2])
  assert.deepEqual([ticks(), phone.note()], [['', '', '✓'], ''])
  phone.show({ mine: 'COW' })
  assert.deepEqual([ticks(), cards[2].attributes['aria-pressed']], [['', '', '✓'], 'true'])
})

test('a complaint about a vote goes with the next tap', async t => {
  const phone = openPhone(t, choosing, { choose: { ok: false, code: 'no-answer' } })
  await phone.press(phone.root.all('fake-card')[1])
  assert.match(phone.note(), /didn’t work/)
  phone.answers.choose = { ok: true, reply: {} }
  await phone.press(phone.root.all('fake-card')[2])
  assert.equal(phone.note(), '')
})

test('whoever chose an answer that is taken away hears of it, and nobody else does', async t => {
  const phone = openPhone(t, choosing)
  const without = n => choosing.cards.map((card, i) => (i === n ? { hidden: true } : card))
  phone.show({ choice: 1 })
  phone.show({ cards: without(3) })
  assert.deepEqual([phone.note(), phone.buzzes], ['', []])
  phone.show({ cards: without(1), choice: null })
  assert.equal(phone.note(), 'That answer was taken away. Pick another one!')
  assert.equal(phone.buzzes.length, 1)
  phone.show({ waiting: ['p2'] })
  assert.equal(phone.buzzes.length, 1)
  await phone.press(phone.root.all('fake-card')[2])
  assert.equal(phone.note(), '')
})

test('answers below the edge of a small phone are counted until they are scrolled into sight', async t => {
  // Four answers of 50 px each, the edge at 130 px: the middle of the third is above it.
  let scrolled = 0
  boxes = node => {
    const n = node.parentNode?.childNodes.indexOf(node)
    return node.classList.contains('fake-card') ? { top: n * 50 - scrolled, bottom: n * 50 + 50 - scrolled } : { top: 110, bottom: 130 }
  }
  t.after(() => { boxes = () => ({ top: 0, bottom: 0 }) })
  const phone = openPhone(t, choosing)
  const more = phone.root.one('fake-more')
  assert.deepEqual([more.hidden, more.textContent], [false, '↓ 2 more'])
  await phone.press(more)
  assert.equal(phone.root.one('fake-waiting').brought.block, 'end')
  scrolled = 40
  onPage.scroll()
  assert.deepEqual([more.hidden, more.textContent], [false, '↓ 1 more'])
  scrolled = 90
  onPage.scroll()
  assert.equal(more.hidden, true)
  phone.show({ ...step({}) })
  onPage.resize() // Nothing to count any more.
  phonePanel.unmount()
  assert.deepEqual(onPage, {})
})

test('the answers have the same numbers on the TV and the phone, also when one is taken away', t => {
  const cards = [{ text: 'HAT' }, { hidden: true }, { text: 'MOON' }]
  const phone = openPhone(t, { ...choosing, cards })
  const tv = openTv()
  tv.show({ phase: 'choose', cards })
  const read = root => root.all('fake-card').map(card => [card.one('fake-number').textContent, card.one('fake-text').textContent])
  assert.deepEqual(read(phone.root), [['1', 'HAT'], ['2', 'Taken away'], ['3', 'MOON']])
  assert.deepEqual(read(tv.root), read(phone.root))
})

test('the crown player is told what to tap until the end', async t => {
  const phone = openPhone(t, { ...choosing, you: { ...PLAYERS[0], isHost: true } })
  await phone.press(phone.root.one('fake-bin'))
  const says = () => phone.root.one('fake-label').textContent
  assert.equal(says(), 'Tap the one to take away')
  t.mock.timers.tick(18_000)
  assert.equal(says(), 'Tap the one to take away: 7')
  await phone.press(phone.root.one('fake-bin'))
  assert.equal(says(), 'Hurry! 7')
})

test('when the crown moves on, taps choose again', async t => {
  const phone = openPhone(t, { ...choosing, you: { ...PLAYERS[0], isHost: true } })
  await phone.press(phone.root.one('fake-bin'))
  assert.equal(phone.root.classList.contains('is-hiding'), true)
  phone.show({ you: { ...PLAYERS[0], isHost: false } })
  assert.equal(phone.root.classList.contains('is-hiding'), false)
  await phone.press(phone.root.all('fake-card')[2])
  assert.deepEqual(phone.sent, [['choose', { card: 2 }]])
})

test('taking one away that did not work says so', async t => {
  const phone = openPhone(t, { ...choosing, you: { ...PLAYERS[0], isHost: true } }, { hide: { ok: false, code: 'not-you' } })
  await phone.press(phone.root.one('fake-bin'))
  await phone.press(phone.root.all('fake-card')[2])
  assert.deepEqual([phone.sent, phone.note()], [[['hide', { card: 2 }]], 'That didn’t work. Try again.'])
})

test('the phone says that the last question counts double when the TV does', async t => {
  const table = await startTable({ folder: new URL('.', import.meta.url), players: 3, options: { questions: 'three' } })
  const phone = openPhone(t, { ...shell, ...table.view('p1'), ...table.phone('p1') })
  const boards = []
  while (table.view().stage === 'playing') {
    if (table.tv().phase === 'board') {
      phone.show({ ...table.view('p1'), ...table.phone('p1'), you: PLAYERS[0] })
      boards.push([table.tv().nextDouble, phone.root.textContent.includes('counts double')])
    }
    table.waitForDeadline()
  }
  assert.deepEqual(boards, [[false, false], [true, true]])
})

test('the writer hears of everybody they fooled, also of who has left since', t => {
  const phone = openPhone(t, shell)
  const says = more => {
    phone.show({ ...step({ mine: true, ...more }), double: true })
    return [phone.root.one('fake-title').textContent, phone.root.one('fake-points')?.textContent]
  }
  assert.deepEqual(says({ gone: 1 }), ['1 person chose yours!', undefined])
  assert.deepEqual(says({ beat: 'writer', by: ['p1'], fell: ['p2'], gone: 1 }), ['You fooled 2 people!', '+4'])
  assert.deepEqual(says({ beat: 'writer', by: ['p1'], gone: 1 }), ['You fooled 1 person!', '+2'])
  assert.deepEqual(says({ beat: 'writer', by: ['p1'] }), ['Nobody fell for yours', undefined])
})

// ---- The TV

function openTv() {
  let panel
  const document = { createTextNode: text => new Node('#text', text) }
  new Function('HafaGames', 'document', 'setTimeout', 'clearTimeout', read('screen.js'))(
    { add: (id, made) => { panel = made } }, document, () => 0, () => {})
  const root = el('div', 'game-fake')
  panel.mount(root, { el, name: player => player.name, art: () => new Node('img'), strip: () => el('div', 'strip') })
  let n = 0
  return { root, show: view => panel.update({ ...shell, players: PLAYERS, stageNumber: ++n, ...view }), line: () => root.one('fake-line').textContent }
}
const step = more => ({ phase: 'show', step: { n: 1, beat: 'fell', text: 'SOCK', fell: [], gone: 0, by: [], ours: false, counts: true, gains: {}, ...more } })

test('the TV has words for everybody who has left, and never an empty name', () => {
  const tv = openTv()
  for (const [more, words] of [
    [{ fell: ['p1'] }, 'Player 1 believes it…'],
    [{ gone: 1 }, 'Somebody who left believes it…'],
    [{ gone: 2 }, '2 people who left believe it…'],
    [{ fell: ['p1'], gone: 1 }, 'Player 1 and somebody who left believe it…'],
    [{ fell: ['p1', 'p2', 'p3'], gone: 1 }, '4 people believe it…'],
    [{ beat: 'writer', by: ['p2'], gone: 1 }, 'Player 2 fooled 1 person!'],
    [{ beat: 'writer', by: ['p2'], fell: ['p1'], gone: 1 }, 'Player 2 fooled 2 people!'],
    [{ beat: 'writer', gone: 1 }, 'Written by somebody who has left'],
    [{ beat: 'real' }, 'Nobody found it!'],
    [{ beat: 'real', gone: 1 }, 'Somebody who left found it!'],
    [{ beat: 'real', fell: ['p1'], gone: 2 }, 'Player 1 and 2 people who left found it!'],
  ]) {
    tv.show(step(more))
    assert.equal(tv.line(), words)
  }
  tv.show(step({ beat: 'writer', by: ['p2'], fell: ['p1'], gone: 1 }))
  assert.equal(tv.root.one('fake-gain').textContent, '+2')
})

test('no answer on the TV stands out by its size', () => {
  const tv = openTv()
  tv.show({ phase: 'choose', cards: [{ text: 'HAT' }, { text: 'THE BIG ROUND GRANDMOTHER TREE' }, { text: 'SEVEN SOCKS' }, { hidden: true }] })
  const looks = tv.root.all('fake-card').filter(card => !card.classList.contains('is-hidden')).map(card => card.className)
  assert.equal(looks.length, 3)
  assert.equal(new Set(looks).size, 1)
  assert.match(looks[0], /is-long/)
})

// The widths come from the two style sheets, so a change in either is counted.
test('everybody in the reveal fits beside each other, however many wrote or believed the same', () => {
  const css = read('screen.css')
  const rule = name => {
    const from = css.indexOf(`\n${name} {`)
    assert.ok(from >= 0, name)
    return css.slice(from, css.indexOf('}', from))
  }
  const width = name => Number(rule(name).match(/ width: ([\d.]+)vw/)[1])
  const gap = 2 * Number(rule('.game-fake .fake-face').match(/margin: 0 ([\d.]+)vw/)[1])
  const code = Number(readFileSync(new URL('../../screen/screen.css', import.meta.url), 'utf8').match(/\.panel-layout \{[^}]*padding-right: ([\d.]+)vw/)[1])
  const tv = openTv()
  let small = 0
  for (let players = 3; players <= 8; players++) {
    const room = 100 - 2 * 5 - (players < 8 ? code : 0) // 5 % on each side is not safe on every TV.
    const ids = PLAYERS.slice(0, players).map(({ id }) => id)
    const views = [step({ fell: ids }), step({ beat: 'real', fell: ids }), step({ beat: 'writer', ours: true, fell: ids })]
    for (let writers = 1; writers <= players; writers++) {
      for (let fooled = 0; fooled <= players - writers; fooled++) {
        views.push(step({ beat: 'writer', by: ids.slice(0, writers), fell: ids.slice(writers, writers + fooled) }))
      }
    }
    for (const view of views) {
      tv.show(view)
      const row = tv.root.one('fake-faces')
      const crowded = row.classList.contains('is-crowded') ? '.is-crowded ' : ''
      if (crowded) small++
      const all = row.all('fake-face').reduce((sum, face) => (
        sum + gap + width(`.game-fake ${crowded}.fake-face${face.classList.contains('is-writer') ? '.is-writer' : ''}`)), 0)
      assert.ok(all <= room, `${players} players, ${JSON.stringify(view.step)}: ${all.toFixed(1)} of ${room} vw`)
    }
  }
  assert.ok(small > 0)
})
