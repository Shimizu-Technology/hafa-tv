// Pure-Node DOM-shim tests for phone.js and screen.js (runs fast without launching a browser).
// Covers double taps (same & different cards), "You got the crown!", seat order & no zeros,
// no dimming/shrinking on TV, softer copy under 5 players, reveal leaver copy, and self-timed "Hurry".

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import phonePanel from './phone.js'

const HERE = dirname(fileURLToPath(import.meta.url))

function createFakeDom() {
  class FakeClassList {
    constructor(el) {
      this.el = el
    }
    _set() {
      return new Set(this.el.className.split(/\s+/).filter(Boolean))
    }
    _save(set) {
      this.el.className = [...set].join(' ')
    }
    add(...names) {
      const s = this._set()
      for (const n of names) s.add(n)
      this._save(s)
    }
    remove(...names) {
      const s = this._set()
      for (const n of names) s.delete(n)
      this._save(s)
    }
    toggle(name, force) {
      const s = this._set()
      const on = force === undefined ? !s.has(name) : Boolean(force)
      if (on) s.add(name)
      else s.delete(name)
      this._save(s)
      return on
    }
    contains(name) {
      return this._set().has(name)
    }
  }

  class FakeElement {
    constructor(tag, className = '', text = '') {
      this.tagName = tag.toUpperCase()
      this.className = className
      this.children = []
      this.attrs = {}
      this.dataset = {}
      this.style = {}
      this.listeners = new Map()
      this.disabled = false
      this.hidden = false
      this._text = text ? String(text) : ''
      this.classList = new FakeClassList(this)
    }
    get firstChild() { return this.children[0] ?? null }
    get textContent() {
      if (this.children.length === 0) return this._text
      return this.children.map(c => c.textContent).join(' ')
    }
    set textContent(val) {
      this.children = []
      this._text = val == null ? '' : String(val)
    }
    appendChild(child) { this.children.push(child); return child }
    append(...nodes) { for (const n of nodes) this.children.push(n) }
    removeChild(child) {
      const i = this.children.indexOf(child)
      if (i >= 0) this.children.splice(i, 1)
    }
    replaceChildren(...nodes) { this.children = [...nodes] }
    setAttribute(k, v) { this.attrs[k] = String(v) }
    getAttribute(k) { return this.attrs[k] ?? null }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type)
      if (!list) return
      const i = list.indexOf(fn)
      if (i >= 0) list.splice(i, 1)
    }
    click() {
      if (this.disabled) return
      for (const fn of this.listeners.get('click') ?? []) fn({ target: this })
    }
    closest() { return null }
    findAll(pred) {
      const out = []
      const walk = node => {
        if (pred(node)) out.push(node)
        for (const child of node.children) walk(child)
      }
      walk(this)
      return out
    }
  }

  const makeCtx = ({ onAct } = {}) => ({
    el: (tag, cls = '', text = '') => new FakeElement(tag, cls, text),
    art: (key, alt = '') => {
      const img = new FakeElement('img')
      img.src = key
      img.alt = alt
      return img
    },
    name: p => p.name || p.avatar,
    buzz: () => {},
    act: action => fields => (onAct ? onAct(action, fields) : Promise.resolve({ ok: true, reply: { voted: true } })),
  })

  return { FakeElement, makeCtx }
}

function loadScreenPanel() {
  let registered = null
  const sandbox = {
    HafaGames: { add: (id, panel) => { registered = { id, panel } } },
    setTimeout,
    clearTimeout,
    isFinite,
    Object,
    Array,
    String,
    Number,
    RegExp,
  }
  const source = readFileSync(join(HERE, 'screen.js'), 'utf8')
  new Script(source, { filename: 'screen.js' }).runInNewContext(sandbox)
  assert.equal(registered?.id, 'likely')
  return registered.panel
}

const PLAYERS_4 = [
  { id: 'p1', avatar: 'avatar-01', name: 'Alex' },
  { id: 'p2', avatar: 'avatar-02', name: 'Sam' },
  { id: 'p3', avatar: 'avatar-03', name: 'Maya' },
  { id: 'p4', avatar: 'avatar-04', name: 'Kai' },
]

const PLAYERS_5 = [
  ...PLAYERS_4,
  { id: 'p5', avatar: 'avatar-05', name: 'Jules' },
]

test('phone.js: double-tapping the same card or two different cards sends only one vote', async () => {
  const { FakeElement, makeCtx } = createFakeDom()
  const sent = []
  let resolveFirst
  const root = new FakeElement('div', 'game-likely')
  phonePanel.mount(root, makeCtx({
    onAct: (action, fields) => new Promise(resolve => {
      sent.push([action, fields])
      resolveFirst = resolve
    }),
  }))

  phonePanel.update({
    stageNumber: 3,
    phase: 'vote',
    round: 1,
    total: 8,
    question: "Who's most likely to hide the last cookie?",
    candidates: ['p1', 'p2', 'p3', 'p4'],
    voted: false,
    votedCount: 0,
    voterCount: 4,
    timeLeftMs: 14_000,
    players: PLAYERS_4,
    you: PLAYERS_4[0],
  })

  const cards = root.findAll(n => n.classList.contains('lk-card'))
  assert.equal(cards.length, 4)

  // Version 1: rapid double tap on the exact same card before server responds.
  cards[1].click()
  cards[1].click()
  // Version 2: rapid tap on a second different card right after the first.
  cards[2].click()
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0], ['vote', { pick: 1 }])
  assert.equal(cards[1].classList.contains('is-picked'), true)
  assert.equal(cards[2].disabled, true)

  resolveFirst({ ok: true, reply: { voted: true } })
  await Promise.resolve()
  // Clicking again after resolution still does nothing.
  cards[1].click()
  cards[3].click()
  assert.equal(sent.length, 1)
  phonePanel.unmount()
})

test('phone.js: shows "You got the crown!", "You share the crown!", seat order, and no zeros', () => {
  const { FakeElement, makeCtx } = createFakeDom()
  const root = new FakeElement('div', 'game-likely')
  phonePanel.mount(root, makeCtx())

  // Solo win for you (p1) while p3 has 1 vote and p2/p4 have 0 votes.
  phonePanel.update({
    stageNumber: 5,
    phase: 'show',
    round: 1,
    total: 8,
    question: "Who's most likely to hide the last cookie?",
    title: 'Cookie Hider',
    counts: [
      { id: 'p1', count: 3 },
      { id: 'p2', count: 0 },
      { id: 'p3', count: 1 },
      { id: 'p4', count: 0 },
    ],
    winners: ['p1'],
    hadVotes: true,
    players: PLAYERS_4,
    you: PLAYERS_4[0],
  })
  assert.ok(root.textContent.includes('You got the crown!'))
  // Pills keep seat order (p1 then p3) and omit 0-vote players (p2, p4).
  const pills1 = root.findAll(n => n.classList.contains('lk-tally-pill')).map(n => n.textContent)
  assert.deepEqual(pills1, ['Alex 3', 'Maya 1'])

  // Shared tie win for you (p3) and p1 -> p1 appears BEFORE p3 (seat order, not sorted by winner/count).
  phonePanel.update({
    stageNumber: 9,
    phase: 'show',
    round: 2,
    total: 8,
    question: "Who's most likely to build the biggest sandcastle?",
    title: 'Sandcastle Boss',
    counts: [
      { id: 'p1', count: 2 },
      { id: 'p2', count: 1 },
      { id: 'p3', count: 2 },
      { id: 'p4', count: 0 },
    ],
    winners: ['p1', 'p3'],
    hadVotes: true,
    players: PLAYERS_4,
    you: PLAYERS_4[2],
  })
  assert.ok(root.textContent.includes('You share the crown!'))
  const pills2 = root.findAll(n => n.classList.contains('lk-tally-pill')).map(n => n.textContent)
  assert.deepEqual(pills2, ['Alex 2', 'Sam 1', 'Maya 2'])

  // Someone else wins (p2)
  phonePanel.update({
    stageNumber: 13,
    phase: 'show',
    round: 3,
    total: 8,
    question: "Who's most likely to build the biggest sandcastle?",
    title: 'Sandcastle Boss',
    counts: [
      { id: 'p1', count: 0 },
      { id: 'p2', count: 4 },
      { id: 'p3', count: 0 },
      { id: 'p4', count: 0 },
    ],
    winners: ['p2'],
    hadVotes: true,
    players: PLAYERS_4,
    you: PLAYERS_4[0],
  })
  assert.ok(root.textContent.includes('Sam got the crown!'))

  // Winner left during reveal (`winners: []`, `hadVotes: true`): must NOT say "No votes this round"!
  phonePanel.update({
    stageNumber: 14,
    phase: 'show',
    round: 3,
    total: 8,
    question: "Who's most likely to build the biggest sandcastle?",
    title: 'Sandcastle Boss',
    counts: [
      { id: 'p1', count: 0 },
      { id: 'p3', count: 0 },
      { id: 'p4', count: 0 },
    ],
    winners: [],
    hadVotes: true,
    players: [PLAYERS_4[0], PLAYERS_4[2], PLAYERS_4[3]],
    you: PLAYERS_4[0],
  })
  assert.equal(root.textContent.includes('No votes this round'), false)
  assert.ok(root.textContent.includes('Next question coming up'))
  phonePanel.unmount()
})

test('screen.js & phone.js: "Votes stay secret" only for 5+ players, no zeros/dimming/shrinking on TV, and own Hurry timer', async () => {
  const { FakeElement, makeCtx } = createFakeDom()
  const screenPanel = loadScreenPanel()

  // 1. Secret copy threshold: 4 players -> softer copy; 5 players -> "Votes stay secret".
  const pRoot = new FakeElement('div', 'game-likely')
  const tRoot = new FakeElement('div', 'game-likely')
  phonePanel.mount(pRoot, makeCtx())
  screenPanel.mount(tRoot, makeCtx())

  const intro4 = { stageNumber: 1, phase: 'intro', total: 8, players: PLAYERS_4, you: PLAYERS_4[0] }
  phonePanel.update(intro4)
  screenPanel.update(intro4)
  assert.equal(pRoot.textContent.includes('Votes stay secret'), false)
  assert.equal(tRoot.textContent.includes('Votes stay secret'), false)

  const intro5 = { stageNumber: 2, phase: 'intro', total: 8, players: PLAYERS_5, you: PLAYERS_5[0] }
  phonePanel.update(intro5)
  screenPanel.update(intro5)
  assert.equal(pRoot.textContent.includes('Votes stay secret'), true)
  assert.equal(tRoot.textContent.includes('Votes stay secret'), true)

  // 2. Own "Hurry" timer fires without another server update when timeLeftMs crosses 5 s!
  const voteSoon = {
    stageNumber: 3,
    phase: 'vote',
    round: 1,
    total: 8,
    question: "Who's most likely to hide the last cookie?",
    candidates: ['p1', 'p2', 'p3', 'p4'],
    voted: false,
    votedCount: 3,
    voterCount: 4,
    timeLeftMs: 5_040, // 40 ms until Hurry!
    players: PLAYERS_4,
    you: PLAYERS_4[0],
  }
  phonePanel.update(voteSoon)
  screenPanel.update(voteSoon)
  assert.equal(pRoot.textContent.includes('Hurry'), false)
  assert.equal(tRoot.textContent.includes('Hurry'), false)
  assert.equal(tRoot.textContent.includes('Votes stay secret'), false) // 4 voters -> no "Votes stay secret"

  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(pRoot.textContent.includes('Hurry'), true, 'phone Hurry timer should fire on its own')
  assert.equal(tRoot.textContent.includes('Hurry'), true, 'TV Hurry timer should fire on its own')

  // 3. TV show: no zeros, no dimming (is-other), no shrinking (scale >= 1.0), and leaver reveal copy.
  screenPanel.update({
    stageNumber: 5,
    phase: 'show',
    round: 1,
    total: 8,
    question: "Who's most likely to hide the last cookie?",
    title: 'Cookie Hider',
    counts: [
      { id: 'p1', count: 3 },
      { id: 'p2', count: 0 },
      { id: 'p3', count: 1 },
      { id: 'p4', count: 0 },
    ],
    winners: ['p1'],
    hadVotes: true,
    players: PLAYERS_4,
  })
  const pills = tRoot.findAll(n => n.classList.contains('lk-count-pill')).map(n => n.textContent)
  assert.deepEqual(pills, ['3', '1'], 'TV must not show 0 badges')
  assert.equal(tRoot.findAll(n => n.classList.contains('is-other')).length, 0, 'TV must not dim anyone')
  const scales = tRoot.findAll(n => n.classList.contains('lk-figure-inner')).map(n => {
    const m = /scale\(([0-9.]+)\)/.exec(n.style.transform || '')
    return m ? Number(m[1]) : 1
  })
  assert.equal(scales.length, 4)
  for (const s of scales) assert.ok(s >= 1, `animal shrunk below 1.0: ${s}`)

  // Winner removed during show -> must NOT say "No votes this round!"
  screenPanel.update({
    stageNumber: 5,
    phase: 'show',
    round: 1,
    total: 8,
    question: "Who's most likely to hide the last cookie?",
    title: 'Cookie Hider',
    counts: [
      { id: 'p2', count: 0 },
      { id: 'p4', count: 0 },
    ],
    winners: [],
    hadVotes: true,
    players: [PLAYERS_4[1], PLAYERS_4[3]],
  })
  assert.equal(tRoot.textContent.includes('No votes this round!'), false)
  assert.ok(tRoot.textContent.includes('Next question coming up'))

  phonePanel.unmount()
  screenPanel.unmount()
})

test('phone.js & screen.js: "Tap who!", "Read it out loud, then vote!", 2 s picked fade, "They left, pick again", and many-winner cues', async () => {
  const { FakeElement, makeCtx } = createFakeDom()
  const screenPanel = loadScreenPanel()
  const pRoot = new FakeElement('div', 'game-likely')
  const tRoot = new FakeElement('div', 'game-likely')
  phonePanel.mount(pRoot, makeCtx())
  screenPanel.mount(tRoot, makeCtx())

  // 1. "Tap who!" on intro and "Read it out loud, then vote!" on TV prompt.
  const intro = { stageNumber: 1, phase: 'intro', total: 8, players: PLAYERS_5, you: PLAYERS_5[0] }
  phonePanel.update(intro)
  screenPanel.update(intro)
  assert.ok(pRoot.textContent.includes('Tap who!'))
  assert.ok(tRoot.textContent.includes('Tap who!'))
  assert.equal(tRoot.textContent.includes('Point your phone!'), false)

  screenPanel.update({
    stageNumber: 2,
    phase: 'prompt',
    round: 1,
    total: 8,
    question: "Who's most likely to build the biggest sandcastle?",
    candidates: PLAYERS_5.map(p => p.id),
    players: PLAYERS_5,
  })
  assert.ok(tRoot.textContent.includes('Read it out loud, then vote!'))

  // 2. Chosen card fades after ~2 s so shoulder-surfers cannot see who you picked.
  const vote1 = {
    stageNumber: 3,
    phase: 'vote',
    round: 1,
    total: 8,
    question: "Who's most likely to build the biggest sandcastle?",
    candidates: ['p1', 'p2', 'p3', 'p4'],
    voted: false,
    votedCount: 0,
    voterCount: 4,
    timeLeftMs: 14_000,
    players: PLAYERS_4,
    you: PLAYERS_4[0],
  }
  phonePanel.update(vote1)
  const cards = pRoot.findAll(n => n.classList.contains('lk-card'))
  cards[1].click()
  await Promise.resolve()
  assert.equal(cards[1].classList.contains('is-picked'), true)
  phonePanel.update({ ...vote1, voted: true, votedCount: 1 })
  assert.equal(cards[1].classList.contains('is-picked'), true)

  await new Promise(resolve => setTimeout(resolve, 2_080))
  assert.equal(cards[1].classList.contains('is-picked'), false, 'picked card must fade after 2 s')
  assert.equal(cards[1].classList.contains('is-dimmed'), true)
  // Another server update while still voted keeps it faded.
  phonePanel.update({ ...vote1, voted: true, votedCount: 2 })
  assert.equal(cards[1].classList.contains('is-picked'), false)

  // 3. Chosen player leaves during voting -> cards unlock with "They left, pick again".
  phonePanel.update({
    stageNumber: 4,
    phase: 'vote',
    round: 1,
    total: 8,
    question: "Who's most likely to build the biggest sandcastle?",
    candidates: ['p1', null, 'p3', 'p4'],
    voted: false,
    votedCount: 1,
    voterCount: 3,
    timeLeftMs: 10_000,
    players: [PLAYERS_4[0], PLAYERS_4[2], PLAYERS_4[3]],
    you: PLAYERS_4[0],
  })
  assert.ok(pRoot.textContent.includes('They left, pick again'))

  // 4. 8-way tie uses compact "8-way tie!" TV banner and includes a "More below ↓" cue on phone reveal.
  const players8 = Array.from({ length: 8 }, (_, i) => ({
    id: `p${i + 1}`,
    avatar: `avatar-0${i + 1}`,
    name: i === 0 ? 'GRANDMA MARY' : `Player ${i + 1}`,
  }))
  const tieShow = {
    stageNumber: 5,
    phase: 'show',
    round: 1,
    total: 8,
    question: "Who's most likely to build the biggest sandcastle?",
    title: 'Sandcastle Boss',
    counts: players8.map(p => ({ id: p.id, count: 1 })),
    winners: players8.map(p => p.id),
    hadVotes: true,
    players: players8,
    you: players8[0],
  }
  screenPanel.update(tieShow)
  phonePanel.update(tieShow)
  assert.ok(tRoot.textContent.includes('8-way tie!'))
  const showCue = pRoot.findAll(n => n.classList.contains('lk-scroll-cue'))
  assert.equal(showCue.length, 1)
  assert.equal(showCue[0].textContent, 'More below ↓')

  phonePanel.unmount()
  screenPanel.unmount()
})
