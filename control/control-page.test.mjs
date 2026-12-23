import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const uploadScript = readFileSync(new URL('./public/upload-page.js', import.meta.url), 'utf8')
const script = uploadScript.replace('export function', 'function') +
  readFileSync(new URL('./public/control.js', import.meta.url), 'utf8').replace(/^import [^\n]+\n/, '')
const owner = { id: 'owner', name: 'Test owner', role: 'owner', state: 'active' }
const tablet = { id: 'tablet', name: 'Test tablet', role: 'member' }
const waiting = { ...tablet, id: 'waiting', code: '0123' }
const invitation = { id: 'invite', role: 'member', expires: 1_800_000_000_000 }
const secret = 'synthetic-invite'
const overview = (overrides = {}) => ({ devices: [owner, tablet], invites: [], waiting: [], ...overrides })

function page(path, respond, storage = new Map()) {
  let focused
  const location = new URL(path, 'https://example.test')
  let scrollY = 0
  let elapsed = 0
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
    get childElementCount() { return this.children.length }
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
    remove() {
      this.parentElement.children = this.parentElement.children.filter(child => child !== this)
      this.parentElement = null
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
  const entries = [{ state: null, url: location.href }]
  const history = {
    get state() { return entries.at(-1).state },
    replaceState(state, _title, path) {
      location.href = new URL(path, location).href
      entries[entries.length - 1] = { state, url: location.href }
    },
    pushState(state, _title, path) {
      location.href = new URL(path, location).href
      entries.push({ state, url: location.href })
    },
    back() {
      entries.pop()
      location.href = entries.at(-1).url
      windowEvents.get('hashchange')()
    }
  }
  function timer(callback, ms, interval = false) {
    const key = Symbol()
    timers.set(key, { callback, ms, interval })
    return key
  }
  runInNewContext(script, {
    document, location, history, navigator: {}, AbortSignal, performance: { now: () => elapsed },
    window: {
      get scrollY() { return scrollY },
      scrollTo(_x, y) { scrollY = y },
      addEventListener: (name, callback) => windowEvents.set(name, callback)
    },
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
      return { ok: !result.error, status: result.status, json: async () => structuredClone(result) }
    }
  })
  return {
    document, main, dialog, notice, calls, location, storage, history,
    get scrollY() { return scrollY },
    scroll(y) { scrollY = y },
    advance(ms) { elapsed += ms },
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

const photo = (index, state = 'shown') => ({
  id: index.toString(16).padStart(32, '0'), version: 1, state,
  added: Date.UTC(2026, 11, 3), inRotation: state === 'shown'
})
const photoPath = (item, action) => '/api/photos/' + item.id + '/' + action
const toggle = (screen, item) => screen.buttonByKey('change:' + item.id)
const grid = screen => screen.main.querySelectorAll('div').find(item => item.className === 'photo-grid')
const feedback = screen => screen.main.querySelectorAll('p').find(item => item.className === 'photo-message')

function gallery(items, { role = owner, storage } = {}) {
  let listError
  const writes = new Map()
  const library = new Map(items.map(item => [item.id, item]))
  const screen = page('/', (path, data) => {
    if (path === '/api/session') return listError?.status === 403 ? { state: 'removed' } : role
    if (path === '/api/photos') {
      if (listError) return listError
      const shown = [...library.values()].filter(item => item.state === 'shown')
      return role.role === 'owner'
        ? { shown, hidden: [...library.values()].filter(item => item.state === 'hidden') }
        : { shown }
    }
    assert.ok(data, path)
    const write = Promise.withResolvers()
    writes.set(path, write)
    return write.promise
  }, storage)
  return {
    screen, library, writes,
    listError(error) { listError = error },
    confirm(item, action, state = action === 'hide' ? 'hidden' : 'shown') {
      const value = { ...item, state, inRotation: state === 'shown', version: library.get(item.id).version + 1 }
      if (state === 'deleted') library.delete(item.id)
      else library.set(item.id, value)
      writes.get(photoPath(item, action)).resolve(value)
    },
    refuse(item, action, error) { writes.get(photoPath(item, action)).resolve(error) }
  }
}

test('two hides settle independently in place and a failed refresh does not block Undo', async () => {
  const [a, b, c] = [photo(1), photo(2), photo(3)]
  const f = gallery([a, b, c])
  const { screen } = f
  await setImmediate()
  const original = [...grid(screen).children]
  screen.scroll(740)
  toggle(screen, a).focus()
  toggle(screen, a).fire('click')
  toggle(screen, b).fire('click')
  assert.deepEqual([...f.writes.keys()], [photoPath(a, 'hide'), photoPath(b, 'hide')])
  assert.equal(toggle(screen, a).textContent, 'Hiding…')
  assert.equal(toggle(screen, b).textContent, 'Hiding…')
  assert.equal(screen.main.querySelectorAll('button').some(button => button.textContent === 'Undo'), false)
  toggle(screen, a).fire('click')
  assert.equal(feedback(screen).textContent, 'This change is still in progress.')
  f.confirm(b, 'hide')
  await setImmediate()
  assert.equal(toggle(screen, b)?.textContent, 'Undo')
  assert.equal(toggle(screen, a).textContent, 'Hiding…')
  f.listError({ status: 503, error: 'try-again' })
  f.confirm(a, 'hide')
  await setImmediate()
  assert.equal(feedback(screen).textContent, 'Can’t reach Hafa TV. Trying again…')
  assert.ok(grid(screen).children.every((tile, index) => tile === original[index]))
  assert.equal(grid(screen).children.length, original.length)
  assert.equal(screen.scrollY, 740)
  assert.equal(screen.document.activeElement, toggle(screen, a))
  assert.match(toggle(screen, a).attributes.get('aria-label'), /photo 1, added 3 December/)
  toggle(screen, a).fire('click')
  assert.equal(screen.calls.at(-1).data.version, 2)
  f.confirm(a, 'restore')
  await setImmediate()
  assert.equal(toggle(screen, a).textContent, 'Hide')
  assert.equal(toggle(screen, b)?.textContent, 'Undo')
  assert.equal(screen.document.activeElement, toggle(screen, a))
  screen.advance(60_000)
  screen.tick(10_000)
  assert.equal(toggle(screen, b)?.textContent, 'Undo')
  f.listError(null)
  screen.tick(3000)
  await setImmediate()
  assert.equal(feedback(screen).textContent, '')
  assert.ok(grid(screen).children.every((tile, index) => tile === original[index]))
  assert.equal(grid(screen).children.length, original.length)
  screen.button('Refresh').fire('click')
  await setImmediate()
  assert.equal(grid(screen).children.length, 2)
})

test('a stale hide shows the server state, and rate limiting gives a visible refusal', async () => {
  const a = photo(1)
  const f = gallery([a, photo(2)])
  const { screen } = f
  await setImmediate()
  const original = grid(screen).children[0]
  toggle(screen, a).fire('click')
  const current = { ...a, version: 2, state: 'hidden', inRotation: false }
  f.library.set(a.id, current)
  f.refuse(a, 'hide', { status: 409, error: 'photo-changed', current })
  await setImmediate()
  assert.equal(feedback(screen).textContent, 'This photo is already hidden.')
  assert.equal(grid(screen).children[0], original)
  assert.match(original.textContent, /Hidden/)
  assert.equal(toggle(screen, a), undefined)
  screen.button('Hidden').fire('click')
  toggle(screen, a).focus()
  toggle(screen, a).fire('click')
  f.refuse(a, 'restore', { status: 429, error: 'slow-down' })
  await setImmediate()
  assert.equal(feedback(screen).textContent, 'Wait a moment and try again.')
  assert.equal(toggle(screen, a).textContent, 'Restore')
  toggle(screen, a).fire('click')
  f.confirm(a, 'restore')
  await setImmediate()
  assert.match(grid(screen).children[0].textContent, /ShownUndo/)
  assert.equal(screen.document.activeElement, toggle(screen, a))
  assert.equal(screen.calls.filter(call => call.path === photoPath(a, 'hide')).length, 1)
})

test('deleting from the full view closes only the dialog that initiated the request', async () => {
  const a = photo(1)
  const b = { ...photo(2), fileMissing: true }
  const f = gallery([a, b])
  const { screen } = f
  await setImmediate()
  assert.equal(screen.buttonByKey('delete:' + a.id), undefined)
  grid(screen).children[0].querySelector('button').fire('click')
  screen.buttonByKey('delete:' + a.id).fire('click')
  screen.button('Delete photo', screen.dialog).fire('click')
  screen.button('Cancel', screen.dialog).fire('click')
  screen.button('Back to photos').fire('click')
  grid(screen).children[1].querySelector('button').fire('click')
  screen.buttonByKey('delete:' + b.id).fire('click')
  const dialogB = screen.dialog.firstChild
  f.confirm(a, 'delete', 'deleted')
  await setImmediate()
  f.listError({ status: 503, error: 'try-again' })
  screen.tick(3000)
  await setImmediate()
  assert.equal(screen.dialog.firstChild, dialogB)
  assert.equal(screen.dialog.open, true)
  assert.equal(screen.location.hash, '#photo=' + b.id)
  screen.button('Delete photo', screen.dialog).fire('click')
  f.confirm(b, 'delete', 'deleted')
  await setImmediate()
  assert.equal(screen.dialog.open, false)
  assert.equal(screen.location.hash, '')
})

test('image retry replaces failed requests and Back and reload restore the filter and scroll', async () => {
  const a = photo(1, 'hidden')
  const b = photo(2, 'hidden')
  const f = gallery([a, b])
  const { screen } = f
  await setImmediate()
  assert.equal(screen.main.querySelectorAll('p').find(item => item.className === 'photo-count').textContent, '')
  assert.match(grid(screen).textContent, /No photos are shown yet/)
  screen.button('Hidden').fire('click')
  assert.equal(screen.main.querySelectorAll('p').find(item => item.className === 'photo-count').textContent, '2 photos hidden')
  const tile = grid(screen).children[0]
  const failed = tile.querySelector('img')
  failed.fire('error')
  screen.button('Retry image').fire('click')
  assert.notEqual(tile.querySelector('img'), failed)
  screen.scroll(825)
  tile.querySelector('button').fire('click')
  assert.equal(screen.scrollY, 0)
  const full = screen.main.querySelectorAll('section').find(item => item.className === 'photo-full stack')
  const fullFailed = full.querySelector('img')
  fullFailed.fire('error')
  screen.button('Retry image', full).fire('click')
  assert.notEqual(full.querySelector('img'), fullFailed)
  screen.history.back()
  assert.equal(screen.scrollY, 825)
  screen.event('pagehide')
  const reloaded = gallery([a, b], { storage: screen.storage }).screen
  await setImmediate()
  assert.equal(reloaded.scrollY, 825)
  assert.equal(toggle(reloaded, a).textContent, 'Restore')
})

test('background refresh clears inaccessible member tiles in place and removes all photos when access ends', async () => {
  const a = photo(1)
  const b = photo(2)
  const f = gallery([a, b], { role: { ...tablet, state: 'active' } })
  const { screen } = f
  await setImmediate()
  const original = [...grid(screen).children]
  f.library.delete(a.id)
  screen.tick(3000)
  await setImmediate()
  assert.ok(grid(screen).children.every((tile, index) => tile === original[index]))
  assert.equal(grid(screen).children.length, original.length)
  assert.equal(original[0].attributes.get('aria-hidden'), 'true')
  assert.equal(original[0].querySelector('img'), undefined)
  assert.ok(original[1].querySelector('img'))
  f.listError({ status: 403, error: 'access-denied' })
  screen.tick(3000)
  await setImmediate()
  assert.equal(screen.main.querySelector('img'), undefined)
})

test('a member sees the empty message once every photo is gone, and new photos after that', async () => {
  const a = photo(1)
  const f = gallery([a], { role: { ...tablet, state: 'active' } })
  const { screen } = f
  await setImmediate()
  f.library.delete(a.id)
  screen.tick(3000)
  await setImmediate()
  assert.equal(grid(screen).children.length, 1)
  assert.match(grid(screen).textContent, /No photos are shown yet/)
  f.library.set(photo(2).id, photo(2))
  screen.tick(3000)
  await setImmediate()
  assert.ok(grid(screen).querySelector('img'))
  assert.doesNotMatch(grid(screen).textContent, /No photos are shown yet/)
})

test('after someone else changes a photo and changes it back, the next tap uses the new version', async () => {
  const a = photo(1)
  const f = gallery([a, photo(2)])
  const { screen } = f
  await setImmediate()
  f.library.set(a.id, { ...a, version: 3 })
  screen.tick(3000)
  await setImmediate()
  toggle(screen, a).fire('click')
  assert.equal(screen.calls.findLast(call => call.path === photoPath(a, 'hide')).data.version, 3)
})

test('the first photo load shows a retry and a later failed refresh keeps the last successful list', async () => {
  const f = gallery([photo(1)])
  const { screen } = f
  f.listError({ status: 503, error: 'try-again' })
  await setImmediate()
  assert.match(screen.main.textContent, /Couldn’t load photos/)
  assert.equal(screen.main.querySelector('img'), undefined)
  f.listError(null)
  screen.button('Try again').fire('click')
  await setImmediate()
  assert.ok(screen.main.querySelector('img'))
  f.listError({ status: 503, error: 'try-again' })
  screen.tick(3000)
  await setImmediate()
  assert.ok(screen.main.querySelector('img'))
  assert.doesNotMatch(screen.main.textContent, /Couldn’t load photos/)
  assert.equal(feedback(screen).textContent, 'Can’t reach Hafa TV. Trying again…')
})

test('Undo stays on a hidden photo until the list is opened again', async () => {
  const a = photo(1)
  const f = gallery([a, photo(2)])
  const { screen } = f
  await setImmediate()
  toggle(screen, a).fire('click')
  f.confirm(a, 'hide')
  await setImmediate()
  screen.advance(600_000)
  screen.tick(10_000)
  screen.tick(3000)
  await setImmediate()
  assert.equal(toggle(screen, a).textContent, 'Undo')
  toggle(screen, a).fire('click')
  assert.equal(f.writes.size, 2)
  f.confirm(a, 'restore')
  await setImmediate()
  assert.equal(toggle(screen, a).textContent, 'Hide')
})
