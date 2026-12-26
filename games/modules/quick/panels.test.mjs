// Unit tests for the Quick Hands phone and TV panels across all 22 challenges,
// per-finger pointerdown input, dont-touch guard, wave-ring start & server refusal recovery,
// reload clock preservation, reduced motion, and rival "Computer" tags.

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

function makeStorage() {
  const map = new Map()
  return {
    get length() { return map.size },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)) },
    removeItem: k => { map.delete(String(k)) },
    clear: () => { map.clear() },
    _map: map,
  }
}

function openPhone(t, { reducedMotion = false, reply = { ok: true, reply: {} }, storage = makeStorage() } = {}) {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true, writable: true })
  const root = el('div', 'game-quick')
  const sent = []
  const buzzes = []
  phonePanel.mount(root, {
    el,
    act: action => async fields => {
      sent.push([action, fields])
      return typeof reply === 'function' ? reply(action, fields) : reply
    },
    art: (key, alt = '') => Object.assign(el('img'), { src: key, alt }),
    name: p => p.name,
    buzz: ms => buzzes.push(ms),
    reducedMotion,
    little: false,
  })
  t.after(() => {
    phonePanel.unmount()
    if (prevDesc) Object.defineProperty(globalThis, 'sessionStorage', prevDesc)
    else delete globalThis.sessionStorage
  })
  return { root, sent, buzzes, storage, update: view => phonePanel.update(view) }
}

test('phone panel mounts and renders all 22 challenges (normal & little) without error', t => {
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

test('per-finger pointerdown handles overlapping two-thumb taps, finger slides, and resting second fingers', async t => {
  const phone = openPhone(t)
  const rand = mulberry32(7)

  // 1. Two alternating thumbs with overlap (pointerId 1 & 2, zero click events!) on Tap fast!
  const crack = CHALLENGES.find(c => c.id === 'crack-coconut').build(rand).normal
  phone.update({
    stageNumber: 10, phase: 'play', round: 1, total: 10, double: false, limitMs: 5000, minMs: 1,
    little: false, streak: 0, challenge: crack, mine: null, waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const crackBtn = phone.root.one('quick-crack-btn')
  assert.ok(crackBtn)
  for (let i = 0; i < crack.taps; i++) {
    crackBtn.fire('pointerdown', { pointerId: (i % 2) + 1, pointerType: 'touch', button: 0 })
  }
  assert.equal(phone.sent.length, 1, 'all overlapping two-thumb taps should count without click synthesis')
  assert.equal(phone.sent[0][0], 'done')

  // 2. Resting second finger on dark board + sliding finger on the right tile on Find it!
  const odd = CHALLENGES.find(c => c.id === 'odd-one').build(rand).normal
  phone.update({
    stageNumber: 11, phase: 'play', round: 2, total: 10, double: false, limitMs: 5000, minMs: 1,
    little: false, streak: 0, challenge: odd, mine: null, waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  phone.root.one('quick-board').fire('pointerdown', { pointerId: 9, pointerType: 'touch', clientX: 5, clientY: 5 })
  const rightBtn = phone.root.one(n => n.getAttribute('data-quick-right') === '1')
  assert.ok(rightBtn)
  rightBtn.fire('pointerdown', { pointerId: 10, pointerType: 'touch', clientX: 140, clientY: 140 })
  rightBtn.fire('pointermove', { pointerId: 10, pointerType: 'touch', clientX: 158, clientY: 140 })
  rightBtn.fire('pointerup', { pointerId: 10, pointerType: 'touch', clientX: 158, clientY: 140 })
  assert.equal(phone.sent.length, 2, 'sliding tap with resting second finger must still count')
  assert.equal(phone.sent[1][0], 'done')
})

test('Hands off! ignores lingering thumb release / pointer click and only fails on fresh pointerdown', t => {
  const phone = openPhone(t)
  const dt = CHALLENGES.find(c => c.id === 'dont-touch').build(mulberry32(3)).normal
  phone.update({
    stageNumber: 20, phase: 'play', round: 3, total: 10, double: false, limitMs: 4600, minMs: 180,
    little: false, streak: 1, challenge: dt, mine: null, waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const stopBtn = phone.root.one('quick-dont-btn')
  assert.ok(stopBtn)
  // A thumb already down from the previous screen fires pointerup / click(detail: 1) — must NOT fail!
  stopBtn.fire('pointerup', { pointerId: 1, pointerType: 'touch' })
  stopBtn.fire('click', { detail: 1 })
  assert.equal(phone.sent.length, 0, 'thumb already down from previous screen must not fail Hands off!')

  // A fresh touch starting on the button AFTER the job appeared DOES fail.
  stopBtn.fire('pointerdown', { pointerId: 2, pointerType: 'touch', button: 0 })
  assert.equal(phone.sent.length, 1)
  assert.equal(phone.sent[0][0], 'fail')
})

test('Catch it! starts outside the ring and phone unlocks if server refuses an action', async t => {
  let refuse = true
  const phone = openPhone(t, {
    reply: () => (refuse ? { ok: false, code: 'too-fast' } : { ok: true, reply: {} }),
  })
  const wave = CHALLENGES.find(c => c.id === 'wave-ring').build(mulberry32(5)).normal
  for (const side of [0, 1]) {
    phone.update({
      stageNumber: 30 + side, phase: 'play', round: 1, total: 10, double: false, limitMs: 5000, minMs: 200,
      little: false, streak: 0, challenge: { ...wave, side }, mine: null, waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
    })
    const btn = phone.root.one('quick-timing-btn')
    assert.equal(btn.getAttribute('data-in-zone'), '0', `wave-ring side=${side} must start outside the ring`)
    btn.fire('pointerdown', { pointerId: 1, pointerType: 'touch', button: 0 })
    assert.equal(phone.sent.length, 0, 'early tap outside ring must not claim Caught it!')
  }

  // Server refusal recovery: if server rejects a done action, board unlocks so player isn't trapped.
  const odd = CHALLENGES.find(c => c.id === 'odd-one').build(mulberry32(8)).normal
  phone.update({
    stageNumber: 35, phase: 'play', round: 2, total: 10, double: false, limitMs: 5000, minMs: 1,
    little: false, streak: 0, challenge: odd, mine: null, waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const rightBtn = phone.root.one(n => n.getAttribute('data-quick-right') === '1')
  rightBtn.fire('pointerdown', { pointerId: 1, pointerType: 'touch', button: 0 })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(phone.root.one('quick-done').hidden, true, 'phone must unlock when server refuses done')
  assert.equal(phone.root.one('quick-board').classList.contains('is-locked'), false)

  // Retry succeeds when server accepts.
  refuse = false
  rightBtn.fire('pointerdown', { pointerId: 2, pointerType: 'touch', button: 0 })
  await Promise.resolve()
  assert.equal(phone.sent.length, 2)
  assert.equal(phone.root.one('quick-done').hidden, false)
})

test('reloaded phone resumes remaining time in same game, while a new room/game starts fresh and clears old keys', t => {
  const storage = makeStorage()
  const odd = CHALLENGES.find(c => c.id === 'odd-one').build(mulberry32(11)).normal

  // 1. Mid-round reload via server timeLeftMs fallback when storage is empty.
  const phone1 = openPhone(t, { storage })
  phone1.update({
    stageNumber: 1, gameId: 'game-A', phase: 'play', round: 1, total: 10, double: false,
    limitMs: 5000, timeLeftMs: 2600, roundGraceMs: 1000, minMs: 150,
    little: false, streak: 0, challenge: odd, mine: null, waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const shownSec = Number(phone1.root.one('quick-clock').textContent)
  assert.ok(shownSec >= 1.0 && shownSec <= 2.2, `reloaded clock should resume near 1.6 s, got ${shownSec}`)

  // 2. Simulate an old expired entry from a previous room at the SAME stageNumber = 1!
  storage.clear()
  storage.setItem('quick-stage-start::p1:old-room-game:1', String(Date.now() - 60_000))
  phone1.update({
    stageNumber: 1, gameId: 'new-room-game', phase: 'ready', total: 10, rivals: 0,
    little: false, players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  assert.equal(storage.length, 0, 'entering ready clears old stage keys')

  // Even without visiting ready first (joining mid-stage in a new room at stageNumber 1),
  // a different gameId must start with full 5.0 s and prune the old room key.
  storage.setItem('quick-stage-start::p1:old-room-game:1', String(Date.now() - 60_000))
  phone1.update({
    stageNumber: 1, gameId: 'new-room-game', phase: 'play', round: 1, total: 10, double: false,
    limitMs: 5000, timeLeftMs: 6000, roundGraceMs: 1000, minMs: 150,
    little: false, streak: 0, challenge: odd, mine: null, waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  assert.equal(Number(phone1.root.one('quick-clock').textContent), 5.0, 'new room/game at stage 1 must start with full 5.0 s')
  assert.equal(storage.getItem('quick-stage-start::p1:old-room-game:1'), null, 'old room key must be pruned')
})

test('wrong tap locks the board against button mashing and stays visible with reduced motion', t => {
  const phone = openPhone(t, { reducedMotion: true })
  const count = CHALLENGES.find(c => c.id === 'count-tap').build(mulberry32(19)).normal
  phone.update({
    stageNumber: 50, gameId: 'g-mash', phase: 'play', round: 1, total: 10, double: false,
    limitMs: 5000, minMs: 1, little: false, streak: 0, challenge: count, mine: null,
    waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const wrongBtn = phone.root.one(n => n.classList.contains('quick-num-btn') && n.getAttribute('data-quick-right') !== '1')
  const rightBtn = phone.root.one(n => n.getAttribute('data-quick-right') === '1')
  assert.ok(wrongBtn && rightBtn)

  // Tapping wrong button marks it is-wrong (even with reducedMotion!) and locks the board.
  wrongBtn.fire('pointerdown', { pointerId: 1, pointerType: 'touch', button: 0 })
  assert.equal(wrongBtn.classList.contains('is-wrong'), true, 'wrong tap must stay visible under reduced motion')
  assert.equal(phone.root.one('quick-board').classList.contains('is-penalty'), true, 'board must enter penalty lock')

  // Immediately mashing the right button while locked must NOT win!
  rightBtn.fire('pointerdown', { pointerId: 2, pointerType: 'touch', button: 0 })
  assert.equal(phone.sent.length, 0, 'mashing right button during wrong-tap lock must be ignored')
})

test('Swat it! requires swiping through the bug, Uncover it! clears one puff per tap, and To the sea! ignores a resting finger', t => {
  const phone = openPhone(t)

  // 1. Swat it!: far-away swipe misses; steady swipe starting > 60 px away and passing through bug hits!
  const swat = CHALLENGES.find(c => c.id === 'swipe-fly').build(mulberry32(2)).little
  phone.update({
    stageNumber: 60, gameId: 'g-swat', phase: 'play', round: 1, total: 10, double: false,
    limitMs: 5000, minMs: 1, little: true, streak: 0, challenge: swat, mine: null,
    waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const arena = phone.root.one('quick-arena')
  // Default mock getBoundingClientRect is [100..200, 100..200]; swipe at y=10..10 (far away!) must miss!
  arena.fire('pointerdown', { pointerId: 1, clientX: 10, clientY: 10 })
  arena.fire('pointermove', { pointerId: 1, clientX: 80, clientY: 10 })
  arena.fire('pointerup', { pointerId: 1, clientX: 160, clientY: 10 })
  assert.equal(phone.sent.length, 0, 'swipe far from bug must not count')
  // Steady swipe starting 90 px left of the bug (0 -> 40 -> 80 -> 150) keeps following finger and hits!
  arena.fire('pointerdown', { pointerId: 2, clientX: 10, clientY: 150 })
  arena.fire('pointermove', { pointerId: 2, clientX: 46, clientY: 150 })
  arena.fire('pointermove', { pointerId: 2, clientX: 70, clientY: 150 })
  arena.fire('pointermove', { pointerId: 2, clientX: 150, clientY: 150 })
  arena.fire('pointerup', { pointerId: 2, clientX: 220, clientY: 150 })
  assert.equal(phone.sent.length, 1, 'steady swipe starting > 60 px away and passing through bug must count')
  assert.equal(phone.sent[0][0], 'done')

  // 2. Uncover it!: one tap in the center (pointerdown on top puff + follow-up click on puff underneath) clears ONLY 1 puff!
  const sand = CHALLENGES.find(c => c.id === 'clear-sand').build(mulberry32(4)).normal
  phone.update({
    stageNumber: 61, gameId: 'g-sand', phase: 'play', round: 2, total: 10, double: false,
    limitMs: 5000, minMs: 1, little: false, streak: 0, challenge: sand, mine: null,
    waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const puffs = phone.root.all('quick-puff')
  assert.equal(puffs.length, 5)
  puffs[4].fire('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 150, clientY: 150, stopPropagation() {} })
  // Browser dispatches follow-up synthetic click to the puff revealed underneath!
  puffs[3].fire('click', { detail: 1 })
  assert.equal(puffs.filter(p => !p.classList.contains('is-gone')).length, 4, 'single tap + follow-up click must clear only 1 puff')
  assert.equal(phone.sent.length, 1, 'single tap in middle must not finish Uncover it!')

  // 3. To the sea!: resting second finger (pointerId 1) does not block or cancel dragging with pointerId 2!
  const sea = { ...CHALLENGES.find(c => c.id === 'drag-sea').build(mulberry32(6)).normal, seaSide: 'right' }
  phone.update({
    stageNumber: 62, gameId: 'g-sea', phase: 'play', round: 3, total: 10, double: false,
    limitMs: 5000, minMs: 1, little: false, streak: 0, challenge: sea, mine: null,
    waiting: ['p1'], players: PLAYERS.slice(0, 1), you: PLAYERS[0],
  })
  const seaArena = phone.root.one('quick-arena')
  // Finger 1 rests on the arena first
  seaArena.fire('pointerdown', { pointerId: 1, clientX: 110, clientY: 110 })
  // Finger 2 drags the critter to the sea, even if finger 1 lifts mid-drag!
  seaArena.fire('pointerdown', { pointerId: 2, clientX: 120, clientY: 150 })
  seaArena.fire('pointerup', { pointerId: 1, clientX: 110, clientY: 110 })
  seaArena.fire('pointermove', { pointerId: 2, clientX: 185, clientY: 150 })
  assert.equal(phone.sent.length, 2, 'dragging with second finger while another rests/lifts must finish To the sea!')
  assert.equal(phone.sent[1][0], 'done')
})

test('TV panel runs in ES5 sandbox and renders ready, all 22 play visuals (without leaking clear-sand prize), and reveal', t => {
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

  // Ready with computer players — tells the room to look at their phones!
  registered.panel.update({
    stageNumber: 1, phase: 'ready', total: 10, durationMs: 2200, timeLeftMs: 2200,
    rivals: [{ name: 'Salty', colorSlot: 1 }, { name: 'Sandy', colorSlot: 2 }],
    players: PLAYERS.slice(0, 1),
  })
  assert.match(root.textContent, /Get ready!/)
  assert.match(root.textContent, /Look at your phone!/)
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
    if (ch.id === 'clear-sand') {
      assert.ok(root.one('quick-tv-mystery-prize'), 'TV clear-sand must show mystery ? instead of hidden prize')
      assert.equal(root.one('quick-tv-visual').all(n => n.tag === 'img').length, 0)
    }
    if (ch.id === 'put-hat') {
      assert.ok(root.one('quick-tv-mystery-head'), 'TV put-hat must show mystery ? head instead of an animal')
    }
    if (ch.id === 'count-tap') {
      assert.ok(root.one('quick-tv-count-hero') && root.one('quick-tv-count-q'), 'TV count-tap must show non-countable hero + ×?')
      assert.equal(root.one('quick-tv-visual').all(n => n.tag === 'img').length, 1)
    }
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

  // Reveal where computer has MORE points (rows[0]) even though Player 1 had faster ms -> headline names computer!
  registered.panel.update({
    stageNumber: stage++, phase: 'reveal', round: 4, total: 10, double: false, nextDouble: false,
    challenge: { id: 'odd-one', shout: 'Find it!', art: 'crab' },
    results: [
      { name: 'Salty', colorSlot: 1, rival: true, ok: true, ms: 1650, pts: 11, streak: 3, total: 24 },
      { id: 'p1', colorSlot: 0, ok: true, ms: 400, pts: 10, streak: 1 },
    ],
    gains: { p1: 10 },
    players: PLAYERS.slice(0, 1),
  })
  assert.match(root.one('quick-tv-headline').textContent, /Salty \(Computer\)/, 'headline must name who is on top of the board, not slower/lower-point player')

  // Reveal with a tie at top points -> headline says it was a tie!
  registered.panel.update({
    stageNumber: stage++, phase: 'reveal', round: 5, total: 10, double: false, nextDouble: false,
    challenge: { id: 'odd-one', shout: 'Find it!', art: 'crab' },
    results: [
      { id: 'p1', colorSlot: 0, ok: true, ms: 2000, pts: 8, streak: 1 },
      { name: 'Salty', colorSlot: 1, rival: true, ok: true, ms: 2300, pts: 8, streak: 1, total: 32 },
    ],
    gains: { p1: 8 },
    players: PLAYERS.slice(0, 1),
  })
  assert.match(root.one('quick-tv-headline').textContent, /Tie/, 'headline must say it was a tie when top points tie')
  assert.equal(root.all('is-first').length, 2, 'both tied leaders highlighted')

  // Reveal with mix of people and computer players (one clear leader)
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

test('Waiting for shows player names when offline/broken and keeps already-loaded avatars', t => {
  const phone = openPhone(t)
  const challenge = CHALLENGES[0].build(mulberry32(7)).normal
  const baseView = {
    stageNumber: 1,
    phase: 'play',
    round: 1,
    total: 10,
    double: false,
    durationMs: 5000,
    limitMs: 5000,
    little: false,
    streak: 0,
    challenge,
    mine: { ok: true, ms: 600 },
    players: PLAYERS.slice(0, 3),
    you: PLAYERS[0],
  }

  // Connection gone: waiting avatars have not loaded (naturalWidth = 0) and fire error -> show readable names!
  phone.update({ ...baseView, waiting: ['p2', 'p3'] })
  const items = phone.root.all('quick-waiting-who')
  assert.equal(items.length, 2)
  for (const item of items) {
    assert.equal(item.classList.contains('is-fallback'), true, 'unloaded avatar shows fallback name')
    const img = item.one(n => n.tag === 'img')
    img.fire('error')
    assert.equal(item.classList.contains('is-fallback'), true, 'errored avatar stays on fallback name')
  }
  assert.match(phone.root.one('quick-waiting').textContent, /Player 2/)
  assert.match(phone.root.one('quick-waiting').textContent, /Player 3/)

  // Once p2's avatar finishes loading, it drops fallback and stays cached on subsequent waiting updates.
  const p2Img = items[0].one(n => n.tag === 'img')
  p2Img.complete = true
  p2Img.naturalWidth = 64
  p2Img.fire('load')
  assert.equal(items[0].classList.contains('is-fallback'), false, 'loaded avatar clears fallback')

  phone.update({ ...baseView, waiting: ['p2'] })
  const after = phone.root.all('quick-waiting-who')
  assert.equal(after.length, 1)
  assert.equal(after[0].classList.contains('is-fallback'), false, 'cached avatar stays loaded without re-fetching')

  // They changed their name: whoever has the page read to them hears the new one.
  const alt = () => phone.root.one('quick-waiting-who').one(n => n.tag === 'img').alt
  const renamed = PLAYERS.slice(0, 3).map(player => (player.id === 'p2' ? { ...player, name: 'Mia' } : player))
  phone.update({ ...baseView, players: renamed, waiting: ['p2'] })
  assert.equal(alt(), 'Mia')
})
