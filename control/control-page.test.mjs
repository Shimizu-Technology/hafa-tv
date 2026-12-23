import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const script = readFileSync(new URL('./public/control.js', import.meta.url), 'utf8')
const owner = { id: 'owner', name: 'Test owner', role: 'owner', state: 'active' }
const tablet = { id: 'tablet', name: 'Test tablet', role: 'member' }
const waiting = { ...tablet, id: 'waiting', code: '0123' }
const invitation = { id: 'invite', role: 'member', expires: 1_800_000_000_000 }
const secret = 'synthetic-invite'
const overview = (overrides = {}) => ({ devices: [owner, tablet], invites: [], waiting: [], ...overrides })

function page(path, respond) {
  let focused
  const location = new URL(path, 'https://example.test')
  const storage = new Map()
  const timers = new Map()
  const calls = []
  const windowEvents = new Map()

  class Element {
    constructor(tag, text = '') {
      this.tag = tag
      this.text = text
    }
    children = []
    dataset = {}
    events = new Map()
    attributes = new Map()
    classes = new Set()
    classList = {
      add: name => this.classes.add(name),
      toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name)
    }
    get firstChild() { return this.children[0] }
    get lastChild() { return this.children.at(-1) }
    get isConnected() { return this === body || Boolean(this.parentElement?.isConnected) }
    get textContent() { return this.text + this.children.map(child => child.textContent).join('') }
    set textContent(text) { this.text = text; this.replaceChildren() }
    append(...children) {
      for (const child of children) {
        child.parentElement = this
        this.children.push(child)
      }
    }
    replaceChildren(...children) {
      for (const child of this.children) child.parentElement = null
      this.children = []
      this.append(...children)
    }
    contains(element) { return element === this || this.children.some(child => child.contains(element)) }
    querySelectorAll(selector) {
      const match = element => selector === element.tag || (selector === '[data-control]' && element.dataset.control)
      return this.children.flatMap(child => [...(match(child) ? [child] : []), ...child.querySelectorAll(selector)])
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] }
    setAttribute(name, value) { this.attributes.set(name, value) }
    removeAttribute(name) { this.attributes.delete(name) }
    addEventListener(name, callback) { this.events.set(name, callback) }
    fire(name) {
      let prevented = false
      this.events.get(name)?.({ currentTarget: this, preventDefault() { prevented = true } })
      return prevented
    }
    focus() { focused = this }
    showModal() { this.open = true }
    close() { this.open = false }
    reportValidity() { return Boolean(this.value) }
  }

  const body = new Element('body')
  const main = new Element('main')
  const nav = new Element('nav')
  const dialog = new Element('dialog')
  const notice = new Element('div')
  const reload = new Element('button')
  main.append(new Element('h1', 'Connecting to Hafa TV'), reload)
  for (const pathname of ['/', '/devices']) {
    const anchor = new Element('a')
    anchor.pathname = pathname
    nav.append(anchor)
  }
  body.append(nav, notice, main, dialog)
  const document = {
    body, visibilityState: 'visible',
    addEventListener: (name, callback) => windowEvents.set(name, callback),
    get activeElement() { return focused?.isConnected ? focused : body },
    querySelector: selector => ({ main, nav, dialog, '#notice': notice, '#reload': reload })[selector],
    createElement: tag => new Element(tag)
  }
  const history = { state: null, replaceState(state, _title, path) {
    this.state = state
    location.href = new URL(path, location).href
  } }
  function timer(callback, ms, interval = false) {
    const key = Symbol()
    timers.set(key, { callback, ms, interval })
    return key
  }
  runInNewContext(script, {
    document, location, history, navigator: {}, AbortSignal,
    window: { scrollTo() {}, addEventListener: (name, callback) => windowEvents.set(name, callback) },
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    setTimeout: timer,
    setInterval: (callback, ms) => timer(callback, ms, true),
    clearTimeout: key => timers.delete(key),
    fetch: async (path, options) => {
      const data = options.body && JSON.parse(options.body)
      calls.push({ path, data })
      const result = await respond(path, data)
      return { ok: !result.error, json: async () => result }
    }
  })
  return {
    document, main, dialog, notice, calls, location,
    event: name => windowEvents.get(name)(),
    tick: ms => {
      for (const [key, job] of [...timers]) {
        if (job.ms !== ms) continue
        if (!job.interval) timers.delete(key)
        job.callback()
      }
    },
    button(label, root = body) {
      const control = root.querySelectorAll('button').find(item => item.textContent === label)
      assert.ok(control, 'missing button ' + label)
      return control
    },
    buttonByKey: key => main.querySelectorAll('[data-control]').find(item => item.dataset.control === key)
  }
}

test('changing the join hash uses the newest invite and preserves the waiting announcement', async () => {
  const older = Promise.withResolvers()
  let sessions = 0
  const p = page('/join#old', path => {
    if (path === '/api/session') return sessions++ === 0 ? older.promise : { state: 'signed-out' }
    if (path === '/api/join-cookie') return {}
    if (path === '/api/join') return { state: 'waiting', code: '0123' }
    assert.fail(path)
  })
  p.location.hash = '#new'
  p.event('hashchange')
  await setImmediate()
  older.resolve({ state: 'removed' })
  await setImmediate()
  assert.equal(p.main.querySelector('h1').textContent, 'Join Hafa TV')
  p.main.querySelector('input').value = 'Test phone'
  p.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.deepEqual(p.calls.at(-1), { path: '/api/join', data: { secret: 'new', name: 'Test phone' } })
  assert.equal(p.location.hash, '')
  assert.equal(p.main.querySelector('h1').textContent, 'Waiting for approval')
  assert.equal(p.notice.textContent, 'Waiting for approval.')
  assert.ok(p.notice.classes.has('sr-only'))
})

test('Enter cannot approve, and an explicit retry recovers an approval whose reply was lost', async () => {
  let attempts = 0
  const p = page('/devices', (path, data) => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview({ waiting: attempts ? [] : [waiting] })
    if (path === '/api/joins/confirm') {
      assert.deepEqual(data, { id: waiting.id, code: waiting.code, name: waiting.name })
      if (++attempts === 1) throw Error('offline')
      return { alreadyApproved: true }
    }
    assert.fail(path)
  })
  await setImmediate()
  p.button('Review code').fire('click')
  assert.equal(p.dialog.querySelector('form').fire('submit'), true)
  assert.equal(p.button('Codes match').type, 'button')
  assert.equal(attempts, 0)
  p.button('Codes match').fire('click')
  await setImmediate()
  assert.equal(attempts, 1)
  assert.equal(p.dialog.open, true)
  assert.match(p.dialog.textContent, /Try again/)
  p.button('Codes match').fire('click')
  await setImmediate()
  assert.equal(attempts, 2)
  assert.equal(p.dialog.open, false)
  assert.equal(p.notice.textContent, 'This device was already approved.')
  assert.match(p.main.textContent, /No devices waiting for approval/)
})

test('successful writes stay successful if the refresh fails, and unfocused retry taps return focus', async () => {
  let renamed = false
  let failRefresh = false
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') {
      if (failRefresh) return { error: 'try-again' }
      return overview({ devices: [owner, { ...tablet, name: renamed ? 'New name' : tablet.name }] })
    }
    if (path === '/api/devices/rename') { renamed = true; failRefresh = true; return {} }
    assert.fail(path)
  })
  await setImmediate()
  const rename = p.buttonByKey('rename:tablet')
  assert.notEqual(p.document.activeElement, rename)
  rename.fire('click')
  p.button('Back').fire('click')
  assert.equal(p.document.activeElement, rename)
  rename.fire('click')
  p.dialog.querySelector('input').value = 'New name'
  p.dialog.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(p.dialog.open, false)
  assert.equal(p.notice.textContent, 'Name saved.')
  assert.match(p.main.textContent, /Couldn’t refresh Devices/)
  failRefresh = false
  const retry = p.button('Try again')
  assert.notEqual(p.document.activeElement, retry)
  retry.fire('click')
  await setImmediate()
  assert.equal(p.document.activeElement, p.button('Refresh'))
  assert.match(p.main.textContent, /New name/)
  assert.equal(p.calls.filter(call => call.path === '/api/devices/rename').length, 1)
})

test('a late list cannot replace a newer response', async () => {
  const older = Promise.withResolvers()
  let reads = 0
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (++reads === 1) return older.promise
    return overview({ devices: [owner, { ...tablet, name: 'Newest name' }] })
  })
  await setImmediate()
  p.button('Refresh').fire('click')
  await setImmediate()
  older.resolve(overview())
  await setImmediate()
  assert.match(p.main.textContent, /Newest name/)
  assert.doesNotMatch(p.main.textContent, /Test tablet/)
})

test('a delayed rename leaves a newer dialog open and polling preserves typing and focus', async () => {
  const save = Promise.withResolvers()
  let updated = false
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/devices/rename') return save.promise
    return overview({ devices: [owner, updated ? { ...tablet, name: 'Saved name' } : tablet],
      waiting: updated ? [waiting] : [] })
  })
  await setImmediate()
  p.buttonByKey('rename:tablet').fire('click')
  p.dialog.querySelector('form').fire('submit')
  p.button('Back').fire('click')
  p.buttonByKey('rename:owner').fire('click')
  const input = p.dialog.querySelector('input')
  input.value = 'Still typing'
  input.fire('input')
  updated = true
  save.resolve({})
  await setImmediate()
  p.tick(3000)
  await setImmediate()
  assert.equal(p.dialog.open, true)
  assert.equal(p.dialog.querySelector('input'), input)
  assert.equal(input.value, 'Still typing')
  assert.equal(p.document.activeElement, input)
  assert.match(p.main.textContent, /Saved name/)
  assert.ok(p.buttonByKey('review:waiting'))
  assert.equal(p.buttonByKey('remove:owner'), undefined)
  assert.match(p.main.textContent, /Add another owner/)
})

test('refresh removes the share panel for used or expired invites and still offers recovery for open links', async () => {
  let invites = [invitation]
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview({ invites })
    if (path === '/api/invites') return { ...invitation, secret }
    assert.fail(path)
  })
  await setImmediate()
  assert.match(p.main.textContent, /This link can’t be shown again.*cancel this invite and make a new one/)
  const form = p.main.querySelector('form')
  for (const outcome of ['used', 'expired']) {
    invites = [invitation]
    form.fire('submit')
    await setImmediate()
    const input = p.main.querySelector('input')
    assert.equal(input.value, 'https://example.test/join#' + secret)
    assert.doesNotMatch(p.main.textContent, /This link can’t be shown again/)
    invites = []
    p.tick(3000)
    await setImmediate()
    assert.equal(p.main.querySelector('input'), undefined, outcome)
    assert.equal(input.isConnected, false, outcome)
    assert.match(p.main.textContent, /No open invites/, outcome)
  }
  const [left] = p.main.lastChild.children
  assert.match(left.firstChild.textContent, /No devices waiting/)
  assert.equal(left.lastChild.firstChild.textContent, 'Invite a device')
})
