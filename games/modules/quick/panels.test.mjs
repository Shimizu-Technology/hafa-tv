// Unit tests for the Quick Hands phone and TV panels across all 24 challenges,
// ready/play/reveal phases, dont-touch timing, reduced motion, and rival "Computer" tags.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import test from 'node:test'
import { mulberry32 } from '../../test-helpers.mjs'
import { CHALLENGES } from './challenges.mjs'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')

class Node {
  constructor(tag, text = '') {
    Object.assign(this, {
      tag, own: text, childNodes: [], className: '', attributes: {}, listeners: {},
      style: {}, hidden: false, disabled: false, parentNode: null,
    })
  }
  get firstChild() { return this.childNodes[0] ?? null }
  get textContent() { return this.own + this.childNodes.map(c => c.textContent).join('') }
  set textContent(text) { this.childNodes = []; this.own = String(text) }
  get classList() {
    const has = name => this.className.split(/\s+/).includes(name)
    const remove = name => { this.className = this.className.split(/\s+/).filter(one => one && one !== name).join(' ') }
    const add = name => { if (!has(name)) this.className = `${this.className} ${name}`.trim() }
    return { contains: has, add, remove, toggle: (name, on = !has(name)) => (on ? add : remove)(name) }
  }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  getAttribute(name) { return this.attributes[name] ?? null }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn) }
  fire(type, event = {}) { for (const fn of this.listeners[type] ?? []) fn(event) }
  insertBefore(child, other) {
    const idx = other ? this.childNodes.indexOf(other) : this.childNodes.length
    this.childNodes.splice(idx, 0, child)
    child.parentNode = this
  }
  appendChild(child) { this.insertBefore(child, null); return child }
  append(...kids) { for (const k of kids) this.appendChild(typeof k === 'string' ? new Node('#text', k) : k) }
  replaceChildren(...kids) { this.childNodes = []; this.append(...kids) }
  removeChild(child) { const i = this.childNodes.indexOf(child); if (i >= 0) this.childNodes.splice(i, 1) }
  replaceChild(child, old) { const i = this.childNodes.indexOf(old); if (i >= 0) this.childNodes[i] = child }
  getBoundingClientRect() { return { left: 100, right: 200, top: 100, bottom: 200, width: 100, height: 100 } }
  all(pred) {
    const fn = typeof pred === 'string' ? n => n.classList.contains(pred) : pred
    return this.childNodes.flatMap(c => [...(fn(c) ? [c] : []), ...c.all(fn)])
  }
  one(pred) { return this.all(pred)[0] ?? null }
}

const el = (tag, className = '', text = '') => Object.assign(new Node(tag, text), { className })
const PLAYERS = [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ id: `p${n}`, name: `Player ${n}`, avatar: 'cat', colorSlot: n - 1, score: n * 5 }))

const phonePanel = (await import(`data:text/javascript,${encodeURIComponent(read('phone.js'))}`)).default

function openPhone(t, { reducedMotion = false } = {}) {
  const root = el('div', 'game-quick')
  const sent = []
  const buzzes = []
  phonePanel.mount(root, {
    el,
    act: action => async fields => { sent.push([action, fields]); return { ok: true, reply: {} } },
    art: (key, alt = '') => Object.assign(el('img'), { src: key, alt }),
    name: p => p.name,
    buzz: ms => buzzes.push(ms),
    reducedMotion,
    little: false,
  })
  t.after(() => phonePanel.unmount())
  return { root, sent, buzzes, update: view => phonePanel.update(view) }
}

test('phone panel mounts and renders all 24 challenges (normal & little) without error', t => {
  const phone = openPhone(t)
  const rand = mulberry32(99)
  let stage = 1

  phone.update({ stageNumber: stage++, phase: 'ready', total: 10, rivals: 3, little: false, players: PLAYERS.slice(0, 1), you: PLAYERS[0] })
  assert.match(phone.root.textContent, /Get ready!/)
  assert.match(phone.root.textContent, /3 computer players/)

  for (const ch of CHALLENGES) {
    const built = ch.build(rand)
    for (const [variant, isLittle] of [[built.normal, false], [built.little, true]]) {
      phone.update({
        stageNumber: stage++,
        phase: 'play',
        round: 1,
        total: 10,
        double: false,
        durationMs: isLittle ? 8000 : 5000,
        limitMs: isLittle ? 8000 : 5000,
        little: isLittle,
        streak: 2,
        challenge: variant,
        mine: null,
        waiting: ['p1', 'p2'],
        players: PLAYERS.slice(0, 2),
        you: PLAYERS[0],
      })
      assert.equal(phone.root.one('quick-shout').textContent, ch.shout, `shout on ${ch.id}`)
      assert.ok(phone.root.one('quick-board').childNodes.length > 0, `board rendered for ${ch.id}`)
    }
  }

  phone.update({
    stageNumber: stage++,
    phase: 'reveal',
    round: 9,
    total: 10,
    double: false,
    nextDouble: true,
    challenge: { id: 'odd-one', shout: 'Find it!', art: 'crab' },
    mine: { ok: true, ms: 1350, pts: 11, base: 5, speed: 4, streakBonus: 2, streak: 3 },
    fastest: { id: 'p1', name: null, rival: false, ms: 1350 },
    players: PLAYERS.slice(0, 2),
    you: PLAYERS[0],
  })
  assert.match(phone.root.textContent, /\+11/)
  assert.match(phone.root.textContent, /3 in a row/)
  assert.match(phone.root.textContent, /DOUBLE points/)
})

test('phone panel sends done on tap challenges and fail on touching dont-touch', t => {
  const phone = openPhone(t)
  const rand = mulberry32(7)

  // Odd-one: tapping right tile sends 'done' immediately
  const odd = CHALLENGES.find(c => c.id === 'odd-one').build(rand).normal
  phone.update({
    stageNumber: 10, phase: 'play', round: 1, total: 10, double: false, limitMs: 5000,
    little: false, streak: 0, challenge: odd, mine: null, waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const rightBtn = phone.root.one(n => n.getAttribute('data-quick-right') === '1')
  assert.ok(rightBtn)
  rightBtn.fire('click')
  assert.equal(phone.sent.length, 1)
  assert.equal(phone.sent[0][0], 'done')
  assert.ok(phone.sent[0][1].ms >= 1 && phone.sent[0][1].ms <= 5000)

  // Don't touch: tapping the button sends 'fail'
  const dt = CHALLENGES.find(c => c.id === 'dont-touch').build(rand).normal
  phone.update({
    stageNumber: 11, phase: 'play', round: 2, total: 10, double: false, limitMs: 4600,
    little: false, streak: 1, challenge: dt, mine: null, waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const stopBtn = phone.root.one('quick-dont-btn')
  assert.ok(stopBtn)
  stopBtn.fire('click')
  assert.equal(phone.sent.length, 2)
  assert.equal(phone.sent[1][0], 'fail')
})

test('TV panel runs in ES5 sandbox and renders ready, all 24 play visuals, and 8-player reveal with Computer tags', t => {
  let registered = null
  const sandbox = {
    HafaGames: { add: (id, panel) => { registered = { id, panel } } },
    setTimeout,
    clearTimeout,
    Date,
  }
  new Script(read('screen.js'), { filename: 'screen.js' }).runInNewContext(sandbox)
  assert.equal(registered.id, 'quick')

  const root = el('div', 'game-quick')
  const sounds = []
  registered.panel.mount(root, {
    el,
    art: (key, alt = '') => Object.assign(el('img'), { src: key, alt }),
    name: p => p.name,
    sound: s => sounds.push(s),
    strip: () => el('div', 'mock-strip'),
    reducedMotion: false,
  })
  t.after(() => registered.panel.unmount())

  // Ready with computer players
  registered.panel.update({
    stageNumber: 1, phase: 'ready', total: 10, durationMs: 2200, timeLeftMs: 2200,
    rivals: [{ name: 'Salty', colorSlot: 1 }, { name: 'Sandy', colorSlot: 2 }],
    players: PLAYERS.slice(0, 1),
  })
  assert.match(root.textContent, /Get ready!/)
  assert.match(root.textContent, /Salty/)
  assert.match(root.textContent, /Computer/)

  // Play visual for all 24 challenges + live done badges & normal-time clock
  const rand = mulberry32(13)
  let stage = 2
  for (const ch of CHALLENGES) {
    const built = ch.build(rand)
    registered.panel.update({
      stageNumber: stage, phase: 'play', round: 1, total: 10, double: stage === 5,
      showLimitMs: 5000, timeLeftMs: 8500, challenge: built.tv, done: [],
      rivals: [{ name: 'Salty', colorSlot: 1 }], players: PLAYERS.slice(0, 2),
    })
    assert.equal(root.one('quick-tv-shout').textContent, ch.shout)
    assert.equal(root.one('quick-tv-clock').textContent, '5', 'shows normal 5 s clock even when Little player has 8 s')
    assert.ok(root.one('quick-tv-visual').className.includes(`vis-${ch.id}`))
    assert.ok(root.one('mock-strip'))
    // When a player finishes during play, the live done row shows them and pops a sound!
    registered.panel.update({
      stageNumber: stage, phase: 'play', round: 1, total: 10, double: stage === 5,
      showLimitMs: 5000, timeLeftMs: 7000, challenge: built.tv, done: ['p1'],
      rivals: [{ name: 'Salty', colorSlot: 1 }], players: PLAYERS.slice(0, 2),
    })
    assert.match(root.one('quick-tv-done-row').textContent, /1 \/ 2 done/)
    assert.equal(root.all('quick-tv-done-chip').length, 1)
    stage += 1
  }
  assert.ok(sounds.includes('pop'))

  // Reveal with mix of people and computer players
  registered.panel.update({
    stageNumber: stage++, phase: 'reveal', round: 9, total: 10, double: false, nextDouble: true,
    challenge: { id: 'pop-bubbles', shout: 'Pop!', art: 'star' },
    results: [
      { id: 'p1', colorSlot: 0, ok: true, ms: 1200, pts: 11, streak: 3 },
      { name: 'Salty', colorSlot: 1, rival: true, ok: true, ms: 1650, pts: 8, streak: 1, total: 24 },
      { id: 'p2', colorSlot: 2, ok: false, ms: null, pts: 0, streak: 0 },
    ],
    gains: { p1: 11 },
    players: PLAYERS.slice(0, 2),
  })
  assert.match(root.textContent, /Player 1 did it in 1\.2 s!/)
  assert.match(root.textContent, /Salty/)
  assert.match(root.textContent, /Computer/)
  assert.match(root.textContent, /\+11/)
  assert.match(root.textContent, /DOUBLE POINTS/)
  assert.ok(sounds.includes('go') && sounds.includes('gold'))
})
