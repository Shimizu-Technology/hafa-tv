import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const albumsScript = readFileSync(new URL('./public/albums.js', import.meta.url), 'utf8')
const reviewScript = readFileSync(new URL('./public/review.js', import.meta.url), 'utf8')
const tvScript = readFileSync(new URL('./public/tv-page.js', import.meta.url), 'utf8')
const uploadScript = readFileSync(new URL('./public/upload-page.js', import.meta.url), 'utf8')
const script = albumsScript.replace('export function', 'function') +
  reviewScript.replace('export function', 'function') +
  tvScript.replace('export function', 'function') +
  uploadScript.replace('export function', 'function') +
  readFileSync(new URL('./public/control.js', import.meta.url), 'utf8').replace(/^(?:import [^\n]+\n)+/, '')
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
    set textContent(text) {
      this.textWrites = (this.textWrites ?? 0) + 1
      this.text = text
      this.replaceChildren()
    }
    getBoundingClientRect() {
      if (this._rect) return { ...this._rect }
      return { left: 10, top: 10 - scrollY, width: 100, height: 48 }
    }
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
    getAttribute(name) { return this.attributes.get(name) ?? null }
    setAttribute(name, value) { this.attributes.set(name, value) }
    removeAttribute(name) { this.attributes.delete(name) }
    addEventListener(name, callback) {
      const list = this.events.get(name) ?? []
      list.push(callback)
      this.events.set(name, list)
    }
    removeEventListener(name, callback) {
      const list = this.events.get(name)
      if (!list) return
      this.events.set(name, list.filter(fn => fn !== callback))
    }
    fire(name, detail = {}) {
      let prevented = false
      for (const callback of this.events.get(name) ?? []) {
        callback({ ...detail, currentTarget: this, preventDefault() { prevented = true } })
      }
      return prevented
    }
    click() {
      this.clicks = (this.clicks ?? 0) + 1
      this.fire('click')
    }
    focus(options) { focused = this; this.lastFocusOptions = options }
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
  for (const pathname of ['/', '/albums', '/tv', '/devices']) {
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
    get length() { return entries.length },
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
  const uploads = []
  class XMLHttpRequest {
    headers = {}
    events = new Map()
    upload = {
      events: new Map(),
      addEventListener(name, callback) {
        const list = this.events.get(name) ?? []
        list.push(callback)
        this.events.set(name, list)
      }
    }
    open(method, path) { this.method = method; this.path = path }
    setRequestHeader(name, value) { this.headers[name] = value }
    addEventListener(name, callback) {
      const list = this.events.get(name) ?? []
      list.push(callback)
      this.events.set(name, list)
    }
    emit(name, event = {}) {
      for (const callback of this.events.get(name) ?? []) callback(event)
    }
    send(file) {
      this.file = file
      const entry = {
        method: this.method, path: this.path, file, headers: this.headers, aborted: false,
        progress: (loaded, total) => {
          for (const callback of this.upload.events.get('progress') ?? []) callback({ loaded, total })
        },
        respond: (status, response) => {
          this.status = status
          this.response = response
          this.emit('load')
        },
        fail: (kind = 'error') => {
          this.status = 0
          this.response = null
          this.emit(kind)
        }
      }
      this.entry = entry
      uploads.push(entry)
    }
    abort() {
      if (this.entry) this.entry.aborted = true
      this.status = 0
      this.response = null
      this.emit('abort')
    }
  }
  function timer(callback, ms, interval = false) {
    const key = Symbol()
    timers.set(key, { callback, ms, interval })
    return key
  }
  runInNewContext(script, {
    document, location, history, navigator: {}, AbortSignal, performance: { now: () => elapsed },
    crypto: { randomUUID }, XMLHttpRequest, queueMicrotask,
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
      return { ok: !result.error && (!result.status || result.status < 400), status: result.status ?? (result.error ? 500 : 200), json: async () => structuredClone(result) }
    }
  })
  return {
    document, main, nav, dialog, notice, calls, uploads, location, storage, history,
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

function gallery(items, { role = owner, storage, receipt } = {}) {
  let listError
  const writes = new Map()
  const library = new Map(items.map(item => [item.id, item]))
  const screen = page('/', (path, data) => {
    if (path === '/api/session') return listError?.status === 403 ? { state: 'removed' } : role
    if (path.startsWith('/api/photos/receipt/')) {
      const id = path.slice('/api/photos/receipt/'.length)
      return receipt ? receipt(id) : { received: false }
    }
    if (path === '/api/review' && role.role === 'owner') {
      return { immich: 'not-set-up', paused: null, checking: false, waiting: 0, approving: 0, next: [], recent: [] }
    }
    if (path === '/api/review/skipped' && role.role === 'owner') {
      return { items: [], next: null }
    }
    if (path === '/api/photos') {
      if (listError) return listError
      const byState = state => [...library.values()].filter(item => item.state === state)
      const shown = byState('shown')
      return role.role === 'owner'
        ? { shown, hidden: byState('hidden'), waiting: byState('waiting'), skipped: byState('skipped') }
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
    confirm(item, action, state = { hide: 'hidden', restore: 'shown', show: 'shown', skip: 'skipped', reconsider: 'waiting' }[action] ?? 'shown') {
      const value = { ...item, state, inRotation: state === 'shown', version: library.get(item.id).version + 1 }
      delete value.sentAgain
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

const uploadPickers = screen => screen.main.querySelectorAll('input').filter(input => input.type === 'file')
const uploadRows = screen => screen.main.querySelectorAll('li').filter(item => item.className === 'upload-result')
const synthFile = (name, size = 1000, type = 'image/jpeg') => ({ name, size, type })

function pickFiles(screen, files, retry = false) {
  const picker = uploadPickers(screen)[retry ? 1 : 0]
  assert.ok(picker, 'missing file picker')
  picker.files = files
  picker.fire('change')
}

test('waiting list disables Show until the photo loads for 700 ms, stays off on error, and notes changes by others', async () => {
  const [w1, w2, w3] = [photo(1, 'waiting'), photo(2, 'waiting'), photo(3, 'waiting')]
  const f = gallery([w1, w2])
  const { screen } = f
  await setImmediate()
  screen.button('Waiting (2)').fire('click')

  const show1 = () => screen.buttonByKey('review:show')
  assert.equal(show1().disabled, true)
  show1().fire('click')
  assert.equal(f.writes.size, 0)

  grid(screen).querySelector('img').fire('load')
  assert.equal(show1().disabled, true)
  screen.advance(699)
  assert.equal(show1().disabled, true)
  screen.advance(1)
  screen.tick(700)
  assert.equal(show1().disabled, false)

  show1().fire('click')
  assert.equal(f.writes.has(photoPath(w1, 'show')), true)
  f.confirm(w1, 'show')
  await setImmediate()

  // Next waiting photo must not be approvable on an immediate second tap.
  assert.equal(show1().disabled, true)
  show1().fire('click')
  assert.equal(f.writes.has(photoPath(w2, 'show')), false)

  // If the image fails to load, Show stays disabled even after 700 ms.
  grid(screen).querySelector('img').fire('error')
  screen.advance(700)
  screen.tick(700)
  assert.equal(show1().disabled, true)

  // Retrying the image and loading it for 700 ms enables Show.
  screen.button('Retry image').fire('click')
  assert.equal(show1().disabled, true)
  grid(screen).querySelector('img').fire('load')
  assert.equal(show1().disabled, true)
  screen.advance(700)
  screen.tick(700)
  assert.equal(show1().disabled, false)

  // Another owner acts on w2 while w3 waits behind it.
  f.library.set(w2.id, { ...w2, state: 'skipped', version: 2 })
  f.library.set(w3.id, w3)
  screen.tick(3000)
  await setImmediate()
  assert.match(feedback(screen).textContent, /someone else|another owner/i)
  assert.equal(show1().disabled, true)
})

test('Choose file again after reload checks the receipt first and never labels an old receipt with a new file name', async () => {
  const id1 = 'a'.repeat(32)
  const id2 = 'b'.repeat(32)
  const storage = new Map([
    ['hafa-control:photos:owner:uploads', JSON.stringify([
      { id: id1, phase: 'unknown' },
      { id: id2, phase: 'unknown' }
    ])]
  ])
  const receipts = new Map()
  let failChecks = true
  const f = gallery([photo(1), photo(2)], {
    storage,
    receipt(id) {
      if (failChecks) throw Error('offline')
      return receipts.get(id) ?? { received: false }
    }
  })
  const { screen } = f
  await setImmediate()

  failChecks = false
  receipts.set(id1, { photo: photo(1) })
  const [, retryPicker] = uploadPickers(screen)
  const firstChoose = screen.button('Choose file again', uploadRows(screen)[0])
  firstChoose.fire('click')
  await setImmediate()
  assert.equal(retryPicker.clicks ?? 0, 0)
  assert.match(uploadRows(screen)[0].textContent, /Photo 1/)
  assert.match(uploadRows(screen)[0].textContent, /Received · Shown/)

  // Even if the receipt arrives while the picker is open, the new file's name must never be attached.
  const secondChoose = screen.button('Choose file again', uploadRows(screen)[1])
  secondChoose.fire('click')
  await setImmediate()
  assert.equal(retryPicker.clicks, 1)
  receipts.set(id2, { photo: photo(2) })
  pickFiles(screen, [synthFile('different-photo.jpg')], true)
  await setImmediate()
  assert.match(uploadRows(screen)[1].textContent, /Photo 2/)
  assert.match(uploadRows(screen)[1].textContent, /Received · Shown/)
  assert.doesNotMatch(uploadRows(screen)[1].textContent, /different-photo\.jpg/)
  assert.equal(screen.uploads.length, 0)
})

test('uploads-busy and slow-down wait 2, 4, 8, 15 s up to 2 minutes with Waiting for a turn, then pause behind Continue uploads', async () => {
  const f = gallery([])
  const { screen } = f
  await setImmediate()

  pickFiles(screen, [synthFile('one.jpg'), synthFile('two.jpg'), synthFile('three.jpg')])
  await setImmediate()
  assert.equal(screen.uploads.length, 1)

  screen.uploads[0].respond(429, { error: 'uploads-busy' })
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /Waiting for a turn…/)
  assert.equal(screen.uploads.length, 1)

  screen.advance(2000)
  screen.tick(2000)
  await setImmediate()
  assert.equal(screen.uploads.length, 2)
  assert.equal(screen.uploads[1].path, screen.uploads[0].path)

  screen.uploads[1].respond(429, { error: 'slow-down' })
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /Waiting for a turn…/)

  screen.advance(4000)
  screen.tick(4000)
  await setImmediate()
  assert.equal(screen.uploads.length, 3)
  assert.equal(screen.uploads[2].path, screen.uploads[0].path)

  screen.uploads[2].respond(200, { photo: photo(1) })
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /Received · Shown/)

  // Photo 2 starts automatically and keeps receiving uploads-busy for 2 minutes.
  assert.equal(screen.uploads.length, 4)
  const photo2Path = screen.uploads[3].path
  const schedule = [2000, 4000, 8000, 15000, 15000, 15000, 15000, 15000, 15000, 15000]
  for (const waitMs of schedule) {
    screen.uploads.at(-1).respond(429, { error: 'uploads-busy' })
    await setImmediate()
    assert.match(uploadRows(screen)[1].textContent, /Waiting for a turn…/)
    screen.advance(waitMs)
    screen.tick(waitMs)
    await setImmediate()
    assert.equal(screen.uploads.at(-1).path, photo2Path)
  }
  // One more 429 exhausts the 2-minute window and pauses behind Continue uploads.
  screen.uploads.at(-1).respond(429, { error: 'uploads-busy' })
  await setImmediate()
  const continueBtn = screen.button('Continue uploads')
  assert.equal(continueBtn.hidden, false)
  assert.match(uploadRows(screen)[2].textContent, /Ready to send/)

  // One tap on Continue uploads resumes Photo 2 and then sends Photo 3 automatically.
  continueBtn.fire('click')
  await setImmediate()
  assert.equal(screen.uploads.at(-1).path, photo2Path)
  screen.uploads.at(-1).respond(200, { photo: photo(2) })
  await setImmediate()
  assert.equal(screen.uploads.at(-1).file.name, 'three.jpg')
  screen.uploads.at(-1).respond(200, { photo: photo(3) })
  await setImmediate()
  assert.match(uploadRows(screen)[2].textContent, /Received · Shown/)
})

test('Sent again shows beside the photo state and clears when an owner acts', async () => {
  const a = { ...photo(1, 'hidden'), sentAgain: true }
  const f = gallery([a])
  const { screen } = f
  await setImmediate()
  screen.button('Hidden').fire('click')
  grid(screen).children[0].querySelector('button').fire('click')
  const full = screen.main.querySelectorAll('section').find(item => item.className === 'photo-full stack')
  assert.match(full.textContent, /Hidden · Sent again/)
  screen.buttonByKey('change:' + a.id).fire('click')
  f.confirm(a, 'restore')
  await setImmediate()
  assert.doesNotMatch(full.textContent, /Sent again/)
  assert.match(full.textContent, /In today’s rotation/)
})

test('500, 408 and unlisted 503 say Hafa TV had a problem while lost connections keep Connection lost', async () => {
  const f = gallery([])
  const { screen } = f
  await setImmediate()

  pickFiles(screen, [synthFile('a.jpg'), synthFile('b.jpg'), synthFile('c.jpg'), synthFile('d.jpg')])
  await setImmediate()
  screen.uploads[0].respond(500, { error: 'try-again' })
  await setImmediate()
  screen.uploads[1].respond(408, { error: 'request-timeout' })
  await setImmediate()
  screen.uploads[2].respond(503, { error: 'photo-checking' })
  await setImmediate()
  screen.uploads[3].fail('error')
  await setImmediate()

  const rows = uploadRows(screen)
  for (const index of [0, 1, 2]) {
    assert.match(rows[index].textContent, /Hafa TV had a problem\. Try again\./)
    assert.doesNotMatch(rows[index].textContent, /Connection lost/)
  }
  assert.match(rows[3].textContent, /Connection lost/)
})

test('adding photos during a paused batch keeps unsent photos and adds the new ones', async () => {
  const f = gallery([])
  const { screen } = f
  await setImmediate()

  pickFiles(screen, [synthFile('a.jpg'), synthFile('b.jpg'), synthFile('c.jpg')])
  await setImmediate()
  screen.uploads[0].respond(200, { photo: photo(1) })
  await setImmediate()
  screen.uploads[1].fail('error')
  await setImmediate()
  assert.equal(screen.button('Continue uploads').hidden, false)

  pickFiles(screen, [synthFile('d.jpg'), synthFile('e.jpg')])
  await setImmediate()
  assert.equal(screen.uploads.at(-1).file.name, 'c.jpg')
  screen.uploads.at(-1).respond(200, { photo: photo(3) })
  await setImmediate()
  assert.equal(screen.uploads.at(-1).file.name, 'd.jpg')
  screen.uploads.at(-1).respond(200, { photo: photo(4) })
  await setImmediate()
  assert.equal(screen.uploads.at(-1).file.name, 'e.jpg')
  screen.uploads.at(-1).respond(200, { photo: photo(5) })
  await setImmediate()
  assert.deepEqual(uploadRows(screen).map(row => row.querySelector('strong').textContent),
    ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'])
})

test('progress updates modify the active row in place so View photo keeps its button and handles clicks', async () => {
  const p1 = photo(1)
  const f = gallery([p1])
  const { screen } = f
  await setImmediate()

  pickFiles(screen, [synthFile('first.jpg'), synthFile('second.jpg', 2000)])
  await setImmediate()
  screen.uploads[0].respond(200, { photo: p1 })
  await setImmediate()

  const viewButton = screen.button('View photo')
  screen.uploads[1].progress(500, 2000)
  assert.equal(viewButton.isConnected, true)
  assert.equal(screen.button('View photo'), viewButton)
  assert.match(uploadRows(screen)[1].textContent, /Sending 25%/)
  assert.equal(uploadRows(screen)[1].querySelector('progress').value, 500)

  screen.uploads[1].progress(2000, 2000)
  assert.equal(viewButton.isConnected, true)
  assert.equal(screen.button('View photo'), viewButton)
  assert.match(uploadRows(screen)[1].textContent, /Preparing…/)
  assert.equal(uploadRows(screen)[1].querySelector('progress'), undefined)

  viewButton.fire('click')
  await setImmediate()
  assert.equal(screen.location.hash, '#photo=' + p1.id)
})

test('a video over 40 MB is told that videos are not supported', async () => {
  const f = gallery([])
  const { screen } = f
  await setImmediate()

  pickFiles(screen, [
    synthFile('clip.mov', 60 * 1024 * 1024, 'video/quicktime'),
    synthFile('movie.mp4', 50 * 1024 * 1024, ''),
    synthFile('huge.jpg', 50 * 1024 * 1024, 'image/jpeg')
  ])
  await setImmediate()
  assert.equal(screen.uploads.length, 0)
  const rows = uploadRows(screen)
  assert.match(rows[0].textContent, /Videos aren’t supported/)
  assert.match(rows[1].textContent, /Videos aren’t supported/)
  assert.match(rows[2].textContent, /over 40 MB/)
})

// Hours each choice lasts from the fixture's 2:00 PM Guam clock.
const HOURS_UP = { '1h': 1, '4h': 4, midnight: 10, '3d': 72, '7d': 168 }

function tvPage(initial = {}, { role = owner, storage, onPost } = {}) {
  let state = {
    seconds: 8,
    secondsVersion: 1,
    message: null,
    messageVersion: 1,
    published: true,
    serverTime: Date.parse('2026-12-23T04:00:00Z'), // 2:00 PM Guam
    ...initial
  }
  let getError = null
  let heldRead = null
  const viewFor = current => role.role === 'owner'
    ? structuredClone(current)
    : (({ seconds: _s, secondsVersion: _sv, ...rest }) => structuredClone(rest))(current)
  const screen = page('/tv', (path, data) => {
    if (path === '/api/session') return role
    if (path === '/api/tv') {
      return { available: false, state: null, canPause: role.role === 'owner' }
    }
    if (path === '/api/settings') {
      if (getError) return getError
      if (heldRead) {
        const early = viewFor(state)
        return heldRead.then(() => early)
      }
      return viewFor(state)
    }
    if (onPost) {
      const override = onPost(path, data, state)
      if (override !== undefined) return override
    }
    if (path === '/api/settings/speed') {
      state = { ...state, seconds: data.seconds, secondsVersion: state.secondsVersion + 1 }
      return viewFor(state)
    }
    if (path === '/api/settings/message') {
      state = {
        ...state,
        message: { text: data.text.trim(), until: state.serverTime + HOURS_UP[data.expiry] * 3_600_000 },
        messageVersion: state.messageVersion + 1
      }
      return viewFor(state)
    }
    if (path === '/api/settings/message/clear') {
      state = { ...state, message: null, messageVersion: state.messageVersion + 1 }
      return viewFor(state)
    }
    assert.fail(path)
  }, storage)
  return {
    screen,
    getState: () => state,
    setState(patch) { state = { ...state, ...patch } },
    setGetError(error) { getError = error },
    holdReads(promise) { heldRead = promise }
  }
}

test('TV screen shows message first and speed under it for owners, and hides speed and Devices from members', async () => {
  const ownerView = tvPage()
  await setImmediate()
  const ownerNav = ownerView.screen.nav.querySelectorAll('a')
  assert.equal(ownerView.screen.nav.hidden, false)
  assert.deepEqual(ownerNav.filter(a => !a.hidden).map(a => a.pathname), ['/', '/albums', '/tv', '/devices'])
  assert.equal(ownerNav.find(a => a.pathname === '/tv').attributes.get('aria-current'), 'page')
  const headings = ownerView.screen.main.querySelectorAll('h2').map(h => h.textContent)
  assert.deepEqual(headings, ['On the TV', 'Home screen message', 'Slideshow speed'])
  assert.match(ownerView.screen.main.textContent, /8 seconds per photo/)
  assert.match(ownerView.screen.main.textContent, /default pace/)
  assert.match(ownerView.screen.main.textContent, /Leaves at 12:00 AM/)

  const memberView = tvPage({}, { role: { ...tablet, state: 'active' } })
  await setImmediate()
  const memberNav = memberView.screen.nav.querySelectorAll('a')
  assert.equal(memberView.screen.nav.hidden, false)
  assert.deepEqual(memberNav.filter(a => !a.hidden).map(a => a.pathname), ['/', '/tv'])
  assert.deepEqual(memberView.screen.main.querySelectorAll('h2').map(h => h.textContent), ['On the TV', 'Home screen message'])
  assert.equal(memberView.screen.main.querySelector('input'), undefined)
  assert.doesNotMatch(memberView.screen.main.textContent, /seconds per photo/)
})

test('TV expiry preview shows Leaves at 12:00 AM and flags midnight under 15 minutes away without shifting days', async () => {
  // 2026-12-23T13:50:00Z = 2026-12-23 23:50 Guam (10 minutes before midnight tonight).
  const f = tvPage({ serverTime: Date.parse('2026-12-23T13:50:00Z') })
  await setImmediate()
  const preview = f.screen.main.querySelectorAll('p').find(p => p.className?.includes('tv-expiry-preview'))
  assert.equal(preview.textContent, 'Leaves at 12:00 AM (in 10 minutes)')

  f.screen.advance(600)
  f.screen.button('1 hour').fire('click')
  assert.equal(preview.textContent, 'Leaves Thu, Dec 24 at 12:50 AM')

  f.screen.button('3 days').fire('click')
  assert.equal(preview.textContent, 'Leaves Sat, Dec 26 at 11:50 PM')

  f.screen.button('Midnight tonight').fire('click')
  assert.equal(preview.textContent, 'Leaves at 12:00 AM (in 9 minutes)')
})

test('TV message counts emoji as one character, refuses over-limit text without cutting, and renders markup as text', async () => {
  const f = tvPage()
  await setImmediate()
  f.screen.advance(600)
  const textarea = f.screen.main.querySelector('textarea')
  const count = f.screen.main.querySelectorAll('p').find(p => p.className?.includes('tv-count'))

  // 120 emoji is valid (120 code points, 240 UTF-16 units) and not truncated.
  const exact120 = '😀'.repeat(120)
  textarea.value = exact120
  textarea.fire('input')
  assert.equal(count.textContent, '120 / 120')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.screen.calls.at(-1).data.text, exact120)
  assert.equal(textarea.value, '')
  const posted = () => f.screen.calls.filter(c => c.path === '/api/settings/message').length
  assert.equal(posted(), 1)

  // 121 emoji is refused with a clear reason without cutting the draft.
  f.screen.advance(600)
  const over121 = '😀'.repeat(121)
  textarea.value = over121
  textarea.fire('input')
  assert.match(count.textContent, /121 \/ 120/)
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(textarea.value, over121)
  assert.equal(posted(), 1)
  assert.match(f.screen.main.textContent, /too long/i)

  // Spaces-only is refused.
  f.screen.advance(600)
  textarea.value = '   \n  '
  textarea.fire('input')
  assert.equal(count.textContent, '0 / 120')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(posted(), 1)

  // Markup posts and renders as literal textContent.
  f.screen.advance(600)
  const markup = '<b>Dinner</b><script>alert(1)</script>'
  textarea.value = markup
  textarea.fire('input')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  const liveText = f.screen.main.querySelectorAll('p').find(p => p.className === 'tv-live-text')
  assert.equal(liveText.textContent, markup)
  assert.equal(liveText.children.length, 0)
})

test('TV 409 conflict displays current server message and speed while keeping what the user typed', async () => {
  const f = tvPage({ seconds: 8, secondsVersion: 1, message: null, messageVersion: 1 }, {
    onPost(path, data, state) {
      if (path === '/api/settings/message' && data.version === 1) {
        f.setState({
          message: { text: 'Other person message', until: state.serverTime + 7_200_000 },
          messageVersion: 2
        })
        return { status: 409, error: 'settings-changed', current: f.getState() }
      }
      if (path === '/api/settings/speed' && data.version === 1) {
        f.setState({ seconds: 15, secondsVersion: 2 })
        return { status: 409, error: 'settings-changed', current: f.getState() }
      }
    }
  })
  await setImmediate()
  f.screen.advance(600)
  const textarea = f.screen.main.querySelector('textarea')
  textarea.value = 'My unsent draft'
  textarea.fire('input')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(textarea.value, 'My unsent draft')
  assert.match(f.screen.main.textContent, /Other person message/)
  assert.match(f.screen.main.textContent, /Someone else updated the message/)

  // Submitting again uses the refreshed messageVersion 2 and succeeds.
  f.screen.advance(600)
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.screen.calls.at(-1).data.version, 2)
  assert.equal(textarea.value, '')
  assert.match(f.screen.main.textContent, /My unsent draft/)

  // Speed conflict shows server speed 15s and keeps owner's chosen 30s slider value.
  f.screen.advance(600)
  const range = f.screen.main.querySelector('input')
  range.value = '30'
  range.fire('input')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  assert.equal(range.value, '30')
  assert.match(f.screen.main.textContent, /Someone else set the speed to 15 seconds per photo/)
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.at(-1).data.version, 2)
  assert.equal(f.screen.calls.at(-1).data.seconds, 30)
})

test('TV failed publish shows Saved, but not on the TV yet. Still trying. and waits to show Cleared until published', async () => {
  const f = tvPage({
    message: { text: 'Dinner at 6', until: Date.parse('2026-12-23T14:00:00Z') },
    messageVersion: 1
  }, {
    onPost(path) {
      if (path === '/api/settings/message/clear') {
        f.setState({ message: null, messageVersion: 2, published: false })
        return f.getState()
      }
    }
  })
  await setImmediate()
  f.screen.advance(600)
  f.screen.button('Clear').fire('click')
  await setImmediate()
  assert.match(f.screen.main.textContent, /Saved, but not on the TV yet\. Still trying\./)
  assert.doesNotMatch(f.screen.main.textContent, /Cleared\./)
  assert.notEqual(f.screen.notice.textContent, 'Cleared.')

  // Reconcile finishes on server; next poll confirms published: true and now announces Cleared.
  f.setState({ published: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.doesNotMatch(f.screen.main.textContent, /Still trying\./)
  assert.match(f.screen.main.textContent, /Cleared\./)
  assert.equal(f.screen.notice.textContent, 'Cleared.')
})

test('TV drafts survive reload and initial load errors offer Try again', async () => {
  const f = tvPage()
  f.setGetError({ status: 503, error: 'try-again' })
  await setImmediate()
  assert.match(f.screen.main.textContent, /Couldn’t load TV settings/)
  f.setGetError(null)
  f.screen.advance(600)
  f.screen.button('Try again').fire('click')
  await setImmediate()
  f.screen.advance(600)

  const textarea = f.screen.main.querySelector('textarea')
  textarea.value = 'Draft across reload'
  textarea.fire('input')
  f.screen.button('4 hours').fire('click')
  f.screen.button('30s').fire('click')

  const reloaded = tvPage({}, { storage: f.screen.storage })
  await setImmediate()
  assert.equal(reloaded.screen.main.querySelector('textarea').value, 'Draft across reload')
  assert.equal(reloaded.screen.button('4 hours').attributes.get('aria-pressed'), 'true')
  assert.equal(reloaded.screen.main.querySelector('input').value, '30')
})

test('TV Clear preserves an unrelated text draft and an owner downgraded to member loses speed controls', async () => {
  const f = tvPage({
    message: { text: 'Current message', until: Date.parse('2026-12-23T14:00:00Z') },
    messageVersion: 1
  })
  await setImmediate()
  f.screen.advance(600)
  const textarea = f.screen.main.querySelector('textarea')
  textarea.value = 'Keep this draft'
  textarea.fire('input')
  f.screen.button('Clear').fire('click')
  await setImmediate()
  assert.equal(textarea.value, 'Keep this draft')
  assert.match(f.screen.main.textContent, /Cleared\./)

  // Downgrade to member on background poll -> speed section disappears and Devices tab hides.
  const memberOnly = { message: null, messageVersion: 2, published: true, serverTime: f.getState().serverTime }
  f.setState(memberOnly)
  delete f.getState().seconds
  delete f.getState().secondsVersion
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.main.querySelector('input'), undefined)
  assert.deepEqual(f.screen.nav.querySelectorAll('a').filter(a => !a.hidden).map(a => a.pathname), ['/', '/tv'])
})

function type(f, text) {
  const textarea = f.screen.main.querySelector('textarea')
  textarea.value = text
  textarea.fire('input')
  return textarea
}

function line(f, name) {
  return f.screen.main.querySelectorAll('p').find(p => p.className?.split(' ').includes(name))
}

test('TV posts the chosen expiry and shows when the message leaves', async () => {
  const f = tvPage()
  await setImmediate()
  f.screen.advance(600)
  type(f, 'Dinner at 6')
  f.screen.button('4 hours').fire('click')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.deepEqual(f.screen.calls.at(-1).data, { text: 'Dinner at 6', expiry: '4h', version: 1 })
  assert.equal(line(f, 'tv-live-until').textContent, 'Leaves at 6:00 PM')
})

test('TV keeps what is typed or chosen while a save is still sending', async () => {
  const waiting = []
  const f = tvPage({}, {
    onPost: (path, data, state) => new Promise(resolve => waiting.push(() => {
      f.setState(path === '/api/settings/speed'
        ? { seconds: data.seconds, secondsVersion: state.secondsVersion + 1 }
        : { message: { text: data.text, until: state.serverTime + 3_600_000 }, messageVersion: state.messageVersion + 1 })
      resolve(f.getState())
    }))
  })
  await setImmediate()
  f.screen.advance(600)
  const textarea = type(f, 'First')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  type(f, 'Second')
  waiting.shift()()
  await setImmediate()
  assert.equal(line(f, 'tv-live-text').textContent, 'First')
  assert.equal(textarea.value, 'Second')

  f.screen.advance(600)
  f.screen.button('30s').fire('click')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  f.screen.advance(600)
  f.screen.button('8s').fire('click') // the speed it had before this save
  waiting.shift()()
  await setImmediate()
  assert.equal(f.getState().seconds, 30)
  assert.equal(f.screen.main.querySelector('input').value, '8')
  assert.equal(f.screen.button('Save speed').disabled, false)
})

test('TV ignores a read that started before a save', async () => {
  const f = tvPage({
    message: { text: 'Dinner at 6', until: Date.parse('2026-12-23T14:00:00Z') }
  }, {
    onPost() {
      f.setState({ message: null, messageVersion: 2, published: false })
      return f.getState()
    }
  })
  await setImmediate()
  f.screen.advance(600)
  let release
  f.holdReads(new Promise(resolve => { release = resolve }))
  f.screen.tick(3000)
  await setImmediate()
  f.holdReads(null)
  f.screen.button('Clear').fire('click')
  await setImmediate()
  release()
  await setImmediate()
  assert.match(f.screen.main.textContent, /Clearing from the TV/)
  assert.doesNotMatch(f.screen.main.textContent, /Dinner at 6/)

  // Polling carries on after the dropped read.
  f.setState({ published: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.match(f.screen.main.textContent, /Cleared\./)
})

test('TV confirms a waiting save only for that save, and says when a message ran out first', async () => {
  const unpublished = {
    onPost(path, data, state) {
      f.setState(path === '/api/settings/speed'
        ? { seconds: data.seconds, secondsVersion: state.secondsVersion + 1, published: false }
        : { message: { text: data.text, until: state.serverTime + 3_600_000 }, messageVersion: state.messageVersion + 1, published: false })
      return f.getState()
    }
  }
  let f = tvPage({}, unpublished)
  await setImmediate()
  f.screen.advance(600)
  type(f, 'Mine')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  f.screen.advance(600)
  f.screen.button('15s').fire('click')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  assert.equal(line(f, 'tv-current-label').textContent, 'Saved for the TV')
  assert.doesNotMatch(f.screen.main.textContent, /Slideshow speed saved\./)
  const until = f.getState().message.until
  f.setState({ message: { text: 'Theirs', until }, messageVersion: 3, published: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.match(f.screen.main.textContent, /Theirs/)
  assert.doesNotMatch(f.screen.main.textContent, /Message is on the TV\./)
  assert.match(f.screen.main.textContent, /Slideshow speed saved\./)

  f = tvPage({}, unpublished)
  await setImmediate()
  f.screen.advance(600)
  type(f, 'Mine')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  f.setState({ message: null, published: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.doesNotMatch(f.screen.main.textContent, /Message is on the TV\./)
  assert.match(f.screen.main.textContent, /ran out before it reached the TV/)
})

test('TV drops the can’t-reach notice as soon as a save gets through', async () => {
  const f = tvPage()
  await setImmediate()
  f.screen.advance(600)
  f.setGetError({ status: 503, error: 'try-again' })
  f.screen.tick(3000)
  await setImmediate()
  const offline = line(f, 'tv-offline')
  assert.equal(offline.hidden, false)
  type(f, 'Dinner at 6')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(offline.hidden, true)
})

test('TV shows a waiting clear truthfully after a reload', async () => {
  const f = tvPage({ message: null, messageVersion: 2, published: false })
  await setImmediate()
  assert.equal(line(f, 'tv-current-label').textContent, 'Updating the TV')
  assert.doesNotMatch(f.screen.main.textContent, /No message on the TV right now/)
})

test('TV drops “Cleared.” once someone else posts, and a message and its line once it ends', async () => {
  const until = Date.parse('2026-12-23T05:00:00Z')
  const f = tvPage({ message: { text: 'Dinner at 6', until } })
  await setImmediate()
  f.screen.advance(600)
  f.screen.button('Clear').fire('click')
  await setImmediate()
  assert.match(f.screen.main.textContent, /Cleared\./)
  f.setState({ message: { text: 'Theirs', until }, messageVersion: 3 })
  f.screen.tick(3000)
  await setImmediate()
  assert.match(f.screen.main.textContent, /Theirs/)
  assert.doesNotMatch(f.screen.main.textContent, /Cleared\./)

  f.screen.advance(600)
  type(f, 'Mine')
  f.screen.button('1 hour').fire('click')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.match(f.screen.main.textContent, /Message is on the TV\./)
  f.setGetError({ status: 503, error: 'try-again' }) // Even with no server to say so.
  f.screen.advance(3_600_001)
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(line(f, 'tv-current-label').textContent, 'No message on the TV right now.')
  assert.doesNotMatch(f.screen.main.textContent, /Mine|Message is on the TV\./)
})

test('TV recognizes its own post when only the reply was lost, and keeps the draft when the post was lost', async () => {
  for (const next of ['poll', 'post again']) {
    let lose = true
    const f = tvPage({}, {
      onPost(path, data, state) {
        if (data.version !== state.messageVersion) return { status: 409, error: 'settings-changed', current: state }
        if (!lose) return
        lose = false
        f.setState({ message: { text: 'Dinner at 6', until: state.serverTime + 3_600_000 }, messageVersion: 2 })
        throw new TypeError('Load failed')
      }
    })
    await setImmediate()
    f.screen.advance(600)
    const textarea = type(f, '  Dinner   at 6 ')
    f.screen.main.querySelector('form').fire('submit')
    await setImmediate()
    assert.match(f.screen.main.textContent, /may not have been saved/)
    assert.equal(textarea.value, '  Dinner   at 6 ')
    f.screen.advance(600)
    if (next === 'poll') f.screen.tick(3000)
    else f.screen.main.querySelector('form').fire('submit')
    await setImmediate()
    assert.equal(textarea.value, '', next)
    assert.match(f.screen.main.textContent, /Message is on the TV\./)
    assert.doesNotMatch(f.screen.main.textContent, /Someone else|may not have been saved/)
  }

  const f = tvPage({}, { onPost() { throw new TypeError('Load failed') } })
  await setImmediate()
  f.screen.advance(600)
  const textarea = type(f, 'Dinner at 6')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  f.setState({ message: { text: 'Theirs', until: f.getState().serverTime + 3_600_000 }, messageVersion: 2 })
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(textarea.value, 'Dinner at 6')
  assert.doesNotMatch(f.screen.main.textContent, /Message is on the TV\./)
})

test('TV sends one post however many times Post is tapped', async () => {
  const f = tvPage({}, { onPost: () => new Promise(() => {}) })
  await setImmediate()
  f.screen.advance(600)
  type(f, 'Dinner at 6')
  for (let i = 0; i < 3; i++) f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/settings/message').length, 1)
})

const albumId = n => ('a' + n.toString(16).padStart(31, '0'))
const albumPhoto = (index, state = 'shown', { albums = [], plays = state === 'shown', inRotation = plays, fileMissing = false } = {}) => ({
  id: index.toString(16).padStart(32, '0'),
  version: 1,
  state,
  added: Date.UTC(2026, 11, 3) + index * 1000,
  albums: [...albums],
  plays,
  inRotation,
  ...(fileMissing ? { fileMissing: true } : {})
})

function albumsHarness({
  path = '/albums',
  role = owner,
  choice = { mode: 'all', version: 1 },
  albums = [],
  photos = [],
  storage,
  onRequest
} = {}) {
  let currentChoice = structuredClone(choice)
  let currentAlbums = albums.map(a => ({ version: 1, onTv: false, photos: 0, leaves: 0, ...a }))
  let currentPhotos = photos.map(p => structuredClone(p))
  let sessionState = role
  let getError = null
  let heldRead = null

  function recompute() {
    for (const album of currentAlbums) {
      album.photos = currentPhotos.filter(p => (p.state === 'shown' || p.state === 'hidden') && p.albums?.includes(album.id)).length
      album.leaves = currentChoice.mode === 'albums' && album.onTv
        ? currentPhotos.filter(p => p.state === 'shown' && !p.fileMissing &&
            p.albums?.includes(album.id) &&
            !currentAlbums.some(other => other.id !== album.id && other.onTv && p.albums?.includes(other.id))).length
        : 0
    }
    for (const p of currentPhotos) {
      if (p.state === 'shown') {
        p.plays = !p.fileMissing && (currentChoice.mode === 'all' ||
          currentAlbums.some(a => a.onTv && p.albums?.includes(a.id)))
        p.inRotation = p.plays
      } else {
        p.plays = false
        p.inRotation = false
      }
    }
  }
  recompute()

  function albumListPayload() {
    recompute()
    return {
      choice: structuredClone(currentChoice),
      albums: structuredClone(currentAlbums)
    }
  }

  function photosPayload() {
    recompute()
    const byState = s => currentPhotos.filter(p => p.state === s)
    if (sessionState.role !== 'owner') {
      return {
        shown: byState('shown').filter(p => !p.fileMissing).map(({ id, state, version, added, inRotation, onTV = false }) =>
          ({ id, state, version, added, inRotation, onTV }))
      }
    }
    return {
      shown: structuredClone(byState('shown')),
      hidden: structuredClone(byState('hidden')),
      waiting: structuredClone(byState('waiting')),
      skipped: structuredClone(byState('skipped')),
      choice: structuredClone(currentChoice),
      albums: structuredClone(currentAlbums)
    }
  }

  const screen = page(path, (reqPath, data) => {
    if (reqPath === '/api/session') return structuredClone(sessionState)
    if (onRequest) {
      const override = onRequest(reqPath, data, {
        choice: currentChoice, albums: currentAlbums, photos: currentPhotos,
        albumListPayload, photosPayload, recompute,
        setChoice(next) { currentChoice = structuredClone(next) },
        setAlbums(next) { currentAlbums = structuredClone(next) },
        setSession(next) { sessionState = next }
      })
      if (override !== undefined) return override
    }
    if (reqPath === '/api/review' && sessionState.role === 'owner') {
      return { immich: 'not-set-up', paused: null, checking: false, waiting: 0, approving: 0, next: [], recent: [] }
    }
    if (reqPath === '/api/review/skipped' && sessionState.role === 'owner') {
      return { items: [], next: null }
    }
    if (reqPath === '/api/photos') {
      if (getError) return getError
      if (heldRead) {
        const snapshot = photosPayload()
        return heldRead.then(() => snapshot)
      }
      return photosPayload()
    }
    if (reqPath === '/api/albums') {
      if (getError) return getError
      return albumListPayload()
    }
    if (reqPath === '/api/albums/create') {
      const id = albumId(currentAlbums.length + 100)
      currentAlbums.push({ id, name: data.name.trim(), version: 1, onTv: false, photos: 0, leaves: 0 })
      return albumListPayload()
    }
    const renameMatch = /^\/api\/albums\/([0-9a-f]{32})\/rename$/.exec(reqPath)
    if (renameMatch) {
      const target = currentAlbums.find(a => a.id === renameMatch[1])
      if (!target) return { status: 404, error: 'not-found' }
      if (target.version !== data.version) return { status: 409, error: 'album-changed', current: albumListPayload() }
      target.name = data.name.trim()
      target.version += 1
      return albumListPayload()
    }
    const removeMatch = /^\/api\/albums\/([0-9a-f]{32})\/remove$/.exec(reqPath)
    if (removeMatch) {
      const target = currentAlbums.find(a => a.id === removeMatch[1])
      if (!target) return { status: 404, error: 'not-found' }
      if (target.version !== data.version) return { status: 409, error: 'album-changed', current: albumListPayload() }
      if (data.allowEmpty && data.choiceVersion !== currentChoice.version) {
        return { status: 409, error: 'choice-changed', current: albumListPayload() }
      }
      const beforePlaying = currentPhotos.filter(p => p.plays).length
      const nextAlbums = currentAlbums.filter(a => a.id !== target.id)
      const afterPlaying = currentChoice.mode === 'all'
        ? beforePlaying
        : currentPhotos.filter(p => p.state === 'shown' && !p.fileMissing &&
            nextAlbums.some(a => a.onTv && p.albums?.includes(a.id))).length
      if (beforePlaying > 0 && afterPlaying === 0 && !data.allowEmpty) {
        return { status: 409, error: 'nothing-to-show', current: albumListPayload() }
      }
      currentAlbums = nextAlbums
      if (target.onTv) currentChoice.version += 1
      for (const p of currentPhotos) p.albums = (p.albums ?? []).filter(id => id !== target.id)
      return albumListPayload()
    }
    const photosMatch = /^\/api\/albums\/([0-9a-f]{32})\/photos$/.exec(reqPath)
    if (photosMatch) {
      const target = currentAlbums.find(a => a.id === photosMatch[1])
      if (!target) return { status: 404, error: 'not-found' }
      if ((data.add?.length ?? 0) + (data.remove?.length ?? 0) > 200) {
        return { status: 400, error: 'invalid-photo-list' }
      }
      if (data.allowEmpty && data.choiceVersion !== currentChoice.version) {
        return { status: 409, error: 'choice-changed', current: albumListPayload() }
      }
      const beforePlaying = currentPhotos.filter(p => p.plays).length
      const addSet = new Set(data.add ?? [])
      const removeSet = new Set(data.remove ?? [])
      const simulated = currentPhotos.map(p => {
        const list = new Set(p.albums ?? [])
        if (addSet.has(p.id)) list.add(target.id)
        if (removeSet.has(p.id)) list.delete(target.id)
        return { ...p, albums: [...list] }
      })
      const afterPlaying = currentChoice.mode === 'all'
        ? beforePlaying
        : simulated.filter(p => p.state === 'shown' && !p.fileMissing &&
            currentAlbums.some(a => a.onTv && p.albums.includes(a.id))).length
      if (beforePlaying > 0 && afterPlaying === 0 && !data.allowEmpty) {
        return { status: 409, error: 'nothing-to-show', current: albumListPayload() }
      }
      currentPhotos = simulated
      return { ...albumListPayload(), ignored: 0 }
    }
    if (reqPath === '/api/tv-choice') {
      if (data.version !== currentChoice.version) {
        return { status: 409, error: 'choice-changed', current: albumListPayload() }
      }
      const beforePlaying = currentPhotos.filter(p => p.plays).length
      const selected = new Set(data.mode === 'albums' ? data.albums : [])
      const afterPlaying = data.mode === 'all'
        ? currentPhotos.filter(p => p.state === 'shown' && !p.fileMissing).length
        : currentPhotos.filter(p => p.state === 'shown' && !p.fileMissing &&
            currentAlbums.some(a => selected.has(a.id) && p.albums?.includes(a.id))).length
      if (beforePlaying > 0 && afterPlaying === 0 && !data.allowEmpty) {
        return { status: 409, error: 'nothing-to-show', current: albumListPayload() }
      }
      currentChoice = { mode: data.mode, version: currentChoice.version + 1 }
      if (data.mode === 'albums') {
        for (const a of currentAlbums) a.onTv = selected.has(a.id)
      }
      return albumListPayload()
    }
    const photoAction = /^\/api\/photos\/([0-9a-f]{32})\/(hide|restore|show|skip|reconsider|delete)$/.exec(reqPath)
    if (photoAction) {
      const target = currentPhotos.find(p => p.id === photoAction[1])
      if (!target) return { status: 404, error: 'not-found' }
      const nextState = { hide: 'hidden', restore: 'shown', show: 'shown', skip: 'skipped', reconsider: 'waiting', delete: 'deleted' }[photoAction[2]]
      if (nextState === 'deleted') {
        currentPhotos = currentPhotos.filter(p => p.id !== target.id)
        return { id: target.id, state: 'deleted' }
      }
      target.state = nextState
      target.version += 1
      recompute()
      return { id: target.id, state: target.state, version: target.version }
    }
    assert.fail('unexpected request: ' + reqPath)
  }, storage)

  return {
    screen,
    getChoice: () => currentChoice,
    getAlbums: () => currentAlbums,
    getPhotos: () => currentPhotos,
    setChoice(next) { currentChoice = structuredClone(next) },
    setAlbums(next) { currentAlbums = structuredClone(next); recompute() },
    setSession(next) { sessionState = next },
    setGetError(err) { getError = err },
    holdReads(promise) { heldRead = promise }
  }
}

test('What the TV shows draft says Not on the TV yet, survives Back and reload, and ignores stale reads', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }, { id: a2, name: 'Travel' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] }), albumPhoto(2, 'shown', { albums: [a2] })]
  })
  await setImmediate()
  assert.equal(f.screen.buttonByKey('choice-all').attributes.get('aria-pressed'), 'true')
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, true)

  // Switch to Chosen albums and tick Family: unapplied draft says Not on the TV yet.
  f.screen.buttonByKey('choice-albums').fire('click')
  f.screen.buttonByKey('tick:' + a1).fire('click')
  assert.match(f.screen.main.textContent, /Not on the TV yet/)
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, false)

  // Open an album and navigate Back: unapplied draft survives Back.
  f.screen.buttonByKey('open:' + a2).fire('click')
  assert.equal(f.screen.location.hash, '#album=' + a2)
  f.screen.buttonByKey('album-back').fire('click')
  assert.equal(f.screen.buttonByKey('choice-albums').attributes.get('aria-pressed'), 'true')
  assert.equal(f.screen.buttonByKey('tick:' + a1).attributes.get('aria-pressed'), 'true')
  assert.match(f.screen.main.textContent, /Not on the TV yet/)

  // Reload page with same sessionStorage: unapplied draft survives reload.
  const reloaded = albumsHarness({
    albums: [{ id: a1, name: 'Family' }, { id: a2, name: 'Travel' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] }), albumPhoto(2, 'shown', { albums: [a2] })],
    storage: f.screen.storage
  })
  await setImmediate()
  assert.equal(reloaded.screen.buttonByKey('choice-albums').attributes.get('aria-pressed'), 'true')
  assert.equal(reloaded.screen.buttonByKey('tick:' + a1).attributes.get('aria-pressed'), 'true')
  assert.match(reloaded.screen.main.textContent, /Not on the TV yet/)

  // Start an in-flight background read before Apply; Apply wins and stale read is ignored.
  let releaseRead
  reloaded.holdReads(new Promise(resolve => { releaseRead = resolve }))
  reloaded.screen.tick(3000)
  await setImmediate()
  reloaded.holdReads(null)

  reloaded.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  releaseRead()
  await setImmediate()
  assert.equal(reloaded.getChoice().mode, 'albums')
  assert.equal(reloaded.getChoice().version, 2)
  assert.match(reloaded.screen.main.textContent, /Now showing Family\./)
  assert.doesNotMatch(reloaded.screen.main.textContent, /Not on the TV yet/)
})

test('Albums CRUD shows up to 4 thumbnails, remove wording uses leaves, and markup renders as text', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const markupName = '<b>Holiday</b><script>alert(1)</script>'
  const photos = [
    ...Array.from({ length: 6 }, (_, i) => albumPhoto(i + 1, 'shown', { albums: [a1] })),
    albumPhoto(10, 'shown', { albums: [a2] })
  ]
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [
      { id: a1, name: markupName, onTv: true },
      { id: a2, name: 'Quiet Album', onTv: false }
    ],
    photos
  })
  await setImmediate()

  // Each card renders at most 4 /thumb images (never /full), and markup name has no child elements.
  const cards = f.screen.main.querySelectorAll('li').filter(li => li.className === 'album-card')
  assert.equal(cards.length, 2)
  const card1Imgs = cards[0].querySelectorAll('img')
  assert.equal(card1Imgs.length, 4)
  for (const img of card1Imgs) assert.match(img.src, /\/thumb$/)
  const card1Title = cards[0].querySelector('strong')
  assert.equal(card1Title.textContent, markupName)
  assert.equal(card1Title.children.length, 0)

  // Remove album with leaves = 6 includes middle sentence; album with leaves = 0 omits it.
  f.screen.buttonByKey('remove:' + a1).fire('click')
  assert.equal(f.screen.dialog.open, true)
  assert.equal(f.screen.dialog.querySelector('h2').textContent, 'Remove ' + markupName + '?')
  assert.match(f.screen.dialog.textContent, /6 photos leave the TV\. They stay in Hafa TV\./)
  f.screen.button('Cancel', f.screen.dialog).fire('click')

  f.screen.buttonByKey('remove:' + a2).fire('click')
  assert.equal(f.screen.dialog.querySelector('h2').textContent, 'Remove Quiet Album?')
  assert.doesNotMatch(f.screen.dialog.textContent, /leave the TV/)
  assert.match(f.screen.dialog.textContent, /They stay in Hafa TV\./)
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.getAlbums().length, 1)

  // Create and rename album.
  f.screen.buttonByKey('album-create').fire('click')
  const createInput = f.screen.dialog.querySelector('input')
  createInput.value = 'Summer Trip'
  createInput.fire('input')
  f.screen.dialog.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.getAlbums().length, 2)
  const summer = f.getAlbums().find(a => a.name === 'Summer Trip')
  assert.ok(summer)

  f.screen.buttonByKey('rename:' + summer.id).fire('click')
  const renameInput = f.screen.dialog.querySelector('input')
  renameInput.value = 'Winter Trip'
  renameInput.fire('input')
  f.screen.dialog.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.getAlbums().find(a => a.id === summer.id).name, 'Winter Trip')
})

test('choosing photos chunks over 200 changes, reports partial saves on failure, and paginates 1000 photos', async () => {
  const a1 = albumId(1)
  const manyPhotos = Array.from({ length: 1000 }, (_, i) =>
    albumPhoto(i + 1, i === 2 ? 'hidden' : 'shown', { albums: [] }))
  let failSecondBatch = true
  const batchSizes = []
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Big Album' }],
    photos: manyPhotos,
    onRequest(reqPath, data) {
      if (reqPath === '/api/albums/' + a1 + '/photos') {
        batchSizes.push((data.add?.length ?? 0) + (data.remove?.length ?? 0))
        if (batchSizes.length === 2 && failSecondBatch) {
          return { status: 503, error: 'try-again' }
        }
      }
    }
  })
  await setImmediate()

  // Open album and enter Add photos picker.
  f.screen.buttonByKey('open:' + a1).fire('click')
  f.screen.buttonByKey('album-add-photos').fire('click')
  assert.equal(f.screen.location.hash, '#album=' + a1 + '&pick=1')

  // With 1,000 photos, only the first 60 thumbnail images are built initially (never 1,000, never /full).
  const initialImgs = f.screen.main.querySelectorAll('img')
  assert.equal(initialImgs.length, 60)
  for (const img of initialImgs) assert.match(img.src, /\/thumb$/)

  // Hidden filter shows the hidden photo clearly marked Hidden.
  f.screen.buttonByKey('pick-filter:hidden').fire('click')
  assert.match(f.screen.buttonByKey('pick:' + manyPhotos[2].id).textContent, /Hidden/)
  f.screen.buttonByKey('pick-filter:all').fire('click')

  // Load enough pages to select 250 shown photos (4 Show more taps -> 300 visible).
  for (let i = 0; i < 4; i++) f.screen.buttonByKey('pick-show-more').fire('click')
  const shownPhotos = manyPhotos.filter(p => p.state === 'shown')
  for (let i = 0; i < 250; i++) f.screen.buttonByKey('pick:' + shownPhotos[i].id).fire('click')
  assert.match(f.screen.main.textContent, /250 to add/)

  // Save: batch 1 (200) succeeds, batch 2 (50) fails -> reports exact partial save and keeps the 50 unsaved.
  f.screen.buttonByKey('pick-save').fire('click')
  await setImmediate()
  assert.deepEqual(batchSizes, [200, 50])
  assert.match(f.screen.main.textContent, /Saved 200 of 250 changes/)
  assert.match(f.screen.main.textContent, /50 to add/)

  // Retry saves only the remaining 50 and returns to the album view.
  failSecondBatch = false
  f.screen.buttonByKey('pick-save').fire('click')
  await setImmediate()
  assert.deepEqual(batchSizes, [200, 50, 50])
  assert.equal(f.screen.location.hash, '#album=' + a1)
  assert.equal(f.getAlbums()[0].photos, 250)
})

test('nothing-to-show asks, resends with allowEmpty and current version, and asks again when stale', async () => {
  const a1 = albumId(1)
  const aEmpty = albumId(2)
  let staleOnce = true
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Active', onTv: true }, { id: aEmpty, name: 'Empty', onTv: false }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/tv-choice' && data.allowEmpty && staleOnce) {
        staleOnce = false
        h.setChoice({ mode: 'albums', version: 3 })
        return { status: 409, error: 'choice-changed', current: h.albumListPayload() }
      }
      if (reqPath === '/api/albums/' + a1 + '/remove' && data.allowEmpty && staleOnce) {
        staleOnce = false
        h.setChoice({ mode: 'albums', version: h.choice.version + 1 })
        return { status: 409, error: 'choice-changed', current: h.albumListPayload() }
      }
    }
  })
  await setImmediate()

  // 1. Choice -> nothing-to-show -> stale choice-changed -> asks again -> succeeds with version 3.
  f.screen.buttonByKey('tick:' + a1).fire('click')
  f.screen.buttonByKey('tick:' + aEmpty).fire('click')
  f.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /No photos would play\. The TV will show the plain background\. Do it anyway\?/)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await setImmediate()
  // Stale -> asks again with updated version 3.
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /Someone else changed what the TV shows/)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)
  const choiceCalls = f.screen.calls.filter(c => c.path === '/api/tv-choice')
  assert.deepEqual(choiceCalls.map(c => [c.data.version, Boolean(c.data.allowEmpty)]), [
    [2, false], [2, true], [3, false], [3, true]
  ])
  assert.equal(f.getChoice().version, 4)

  // Switch back to Active (version 4 -> 5), then remove Active with stale choiceVersion re-ask.
  f.screen.buttonByKey('tick:' + aEmpty).fire('click')
  f.screen.buttonByKey('tick:' + a1).fire('click')
  f.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.equal(f.getChoice().version, 5)

  staleOnce = true
  f.screen.buttonByKey('remove:' + a1).fire('click')
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /No photos would play/)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /Someone else changed what the TV shows/)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)
  const removeCalls = f.screen.calls.filter(c => c.path === '/api/albums/' + a1 + '/remove')
  assert.deepEqual(removeCalls.map(c => [c.data.allowEmpty ?? false, c.data.choiceVersion]), [
    [false, undefined], [true, 5], [false, undefined], [true, 6]
  ])
  assert.equal(f.getAlbums().some(a => a.id === a1), false)
})

test('Photos page shows album counts, Not in an album filter, Isnt playing badge, single-photo Albums ticks, and restore/upload Add to album notes', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const pPlaying = albumPhoto(1, 'shown', { albums: [a1] })
  const pUnassigned = albumPhoto(2, 'shown', { albums: [] })
  const pHidden = albumPhoto(3, 'hidden', { albums: [] })
  const f = albumsHarness({
    path: '/',
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', onTv: true }, { id: a2, name: 'Holiday', onTv: true }],
    photos: [pPlaying, pUnassigned, pHidden]
  })
  await setImmediate()

  // Counts line matches design note.
  const countLine = f.screen.main.querySelectorAll('p').find(p => p.className === 'photo-count')
  assert.equal(countLine.textContent, '2 photos. The TV is showing Family and Holiday: 1 photo, all in rotation')

  // Unassigned shown photo shows "Isn’t playing" badge.
  const tiles = grid(f.screen).children
  assert.match(tiles[1].textContent, /Isn’t playing/)
  assert.doesNotMatch(tiles[0].textContent, /Isn’t playing/)

  // "Not in an album" filter shows only pUnassigned.
  f.screen.button('Not in an album').fire('click')
  assert.equal(grid(f.screen).children.length, 1)
  assert.equal(countLine.textContent, '1 photo not in an album')

  // Open single photo view -> has inline "Albums" section with ticks.
  grid(f.screen).children[0].querySelector('button').fire('click')
  assert.equal(f.screen.location.hash, '#photo=' + pUnassigned.id)
  assert.match(f.screen.main.textContent, /Isn’t playing/)
  assert.ok(f.screen.buttonByKey('photo-album:' + a1))
  assert.equal(f.screen.buttonByKey('photo-album:' + a1).attributes.get('aria-pressed'), 'false')
  f.screen.buttonByKey('photo-album:' + a1).fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.findLast(c => c.path === '/api/albums/' + a1 + '/photos').data.add[0], pUnassigned.id)
  assert.equal(f.screen.buttonByKey('photo-album:' + a1).attributes.get('aria-pressed'), 'true')
  f.screen.button('Back to photos').fire('click')

  // Restore hidden photo (not in any chosen album) -> shows restore note with "Add to album" button.
  f.screen.button('Hidden').fire('click')
  toggle(f.screen, pHidden).fire('click')
  await setImmediate()
  assert.match(feedback(f.screen).textContent, /Photo restored\. It isn’t playing, because the TV is showing Family and Holiday\./)
  const addBtn = f.screen.button('Add to album', feedback(f.screen))
  addBtn.fire('click')
  assert.equal(f.screen.dialog.open, true)
  f.screen.button('Family', f.screen.dialog).fire('click')
  f.screen.button('Save', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)
  assert.ok(f.getPhotos().find(p => p.id === pHidden.id).albums.includes(a1))

  // Owner upload in albums mode shows "Added. Not playing, because the TV is showing..." with Add to album.
  f.screen.button('Shown').fire('click')
  const pNew = albumPhoto(99, 'shown', { albums: [], plays: false, inRotation: false })
  pickFiles(f.screen, [synthFile('new-shot.jpg')])
  await setImmediate()
  f.getPhotos().push(pNew)
  f.screen.uploads[0].respond(200, { photo: { id: pNew.id, state: 'shown', version: 1 } })
  await setImmediate()
  const row = uploadRows(f.screen)[0]
  assert.match(row.textContent, /Added\. Not playing, because the TV is showing Family and Holiday\./)
  assert.ok(f.screen.button('Add to album', row))
})

test('members see no Albums tab, /albums tells them only owners can change this, and downgrade/removal clear owner controls', async () => {
  const member = { ...tablet, state: 'active' }
  const memberAlbums = albumsHarness({ path: '/albums', role: member })
  await setImmediate()
  assert.deepEqual(memberAlbums.screen.nav.querySelectorAll('a').filter(a => !a.hidden).map(a => a.pathname), ['/', '/tv'])
  assert.match(memberAlbums.screen.main.textContent, /Only owners can manage albums/)
  assert.deepEqual(memberAlbums.screen.calls.map(c => c.path), ['/api/session'])

  // Owner downgraded to member on background poll while on /albums.
  const a1 = albumId(1)
  const downgraded = albumsHarness({
    path: '/albums',
    albums: [{ id: a1, name: 'Family' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })]
  })
  await setImmediate()
  downgraded.setSession(member)
  downgraded.screen.tick(3000)
  await setImmediate()
  assert.match(downgraded.screen.main.textContent, /Only owners can manage albums/)
  assert.deepEqual(downgraded.screen.nav.querySelectorAll('a').filter(a => !a.hidden).map(a => a.pathname), ['/', '/tv'])

  // Device removed mid-way during Apply -> transitions to Device removed.
  const removed = albumsHarness({
    path: '/albums',
    albums: [{ id: a1, name: 'Family' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/tv-choice') {
        h.setSession({ state: 'removed' })
        return { status: 403, error: 'access-denied' }
      }
    }
  })
  await setImmediate()
  removed.screen.buttonByKey('choice-albums').fire('click')
  removed.screen.buttonByKey('tick:' + a1).fire('click')
  removed.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.match(removed.screen.main.textContent, /Device removed/)
})

test('two owners changing choice at once keeps draft on 409, and lost reply never confirms or duplicates', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  let conflictOnce = true
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }, { id: a2, name: 'Holiday' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] }), albumPhoto(2, 'shown', { albums: [a2] })],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/tv-choice' && conflictOnce) {
        conflictOnce = false
        h.setChoice({ mode: 'albums', version: 2 })
        h.albums.find(a => a.id === a2).onTv = true
        return { status: 409, error: 'choice-changed', current: h.albumListPayload() }
      }
    }
  })
  await setImmediate()
  f.screen.buttonByKey('choice-albums').fire('click')
  f.screen.buttonByKey('tick:' + a1).fire('click')
  f.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  // Conflict keeps user's draft tick on Family, refreshes version to 2, and tells user plainly.
  assert.match(f.screen.main.textContent, /Someone else changed what the TV shows/)
  assert.equal(f.screen.buttonByKey('tick:' + a1).attributes.get('aria-pressed'), 'true')
  f.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv-choice').at(-1).data.version, 2)
  assert.equal(f.getChoice().version, 3)

  // Reply that never arrives (network error) keeps draft and shows unconfirmed error; double tap sends once.
  const hanging = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })],
    onRequest(reqPath) {
      if (reqPath === '/api/tv-choice') throw new TypeError('Load failed')
    }
  })
  await setImmediate()
  hanging.screen.buttonByKey('choice-albums').fire('click')
  hanging.screen.buttonByKey('tick:' + a1).fire('click')
  hanging.screen.buttonByKey('choice-apply').fire('click')
  hanging.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.equal(hanging.screen.calls.filter(c => c.path === '/api/tv-choice').length, 1)
  assert.match(hanging.screen.main.textContent, /Couldn’t confirm/)
  assert.equal(hanging.screen.buttonByKey('tick:' + a1).attributes.get('aria-pressed'), 'true')
  assert.equal(hanging.screen.buttonByKey('choice-apply').disabled, false)
})

test('Photos counts handle 150-photo rotation cap and zero playing link, and 50 albums disables New album', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const many = Array.from({ length: 240 }, (_, i) => {
    const inChosen = i < 180
    return albumPhoto(i + 1, 'shown', {
      albums: inChosen ? [a1] : [],
      plays: inChosen,
      inRotation: i < 150
    })
  })
  const over150 = albumsHarness({
    path: '/',
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', onTv: true }, { id: a2, name: 'Holiday', onTv: true }],
    photos: many,
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review' && sessionState.role === 'owner') {
      return { immich: 'not-set-up', paused: null, checking: false, waiting: 0, approving: 0, next: [], recent: [] }
    }
    if (reqPath === '/api/review/skipped' && sessionState.role === 'owner') {
      return { items: [], next: null }
    }
    if (reqPath === '/api/photos') {
        return {
          shown: many,
          hidden: [],
          waiting: [],
          skipped: [],
          choice: h.choice,
          albums: h.albums
        }
      }
    }
  })
  await setImmediate()
  const countLine = over150.screen.main.querySelectorAll('p').find(p => p.className === 'photo-count')
  assert.equal(countLine.textContent, '240 photos. The TV is showing Family and Holiday: 180 photos, 150 in today’s rotation')

  // Zero playing in albums mode shows "No photos are playing" with a link to /albums.
  const emptyPlaying = albumsHarness({
    path: '/',
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Empty', onTv: true }],
    photos: [albumPhoto(1, 'shown', { albums: [] })]
  })
  await setImmediate()
  const emptyCount = emptyPlaying.screen.main.querySelectorAll('p').find(p => p.className === 'photo-count')
  assert.match(emptyCount.textContent, /No photos are playing/)
  const albumsLink = emptyCount.querySelector('a')
  assert.ok(albumsLink)
  assert.equal(albumsLink.href, '/albums')

  // 50 albums disables New album and explains the limit.
  const fifty = Array.from({ length: 50 }, (_, i) => ({ id: albumId(i + 1), name: 'Album ' + (i + 1) }))
  const maxAlbums = albumsHarness({ path: '/albums', albums: fifty, photos: [] })
  await setImmediate()
  assert.equal(maxAlbums.screen.buttonByKey('album-create').disabled, true)
  assert.match(maxAlbums.screen.main.textContent, /50-album limit/)
})

// --- Immich review page tests (p4.06 slice E) ---

const reviewUuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const reviewItem = (n, overrides = {}) => ({
  id: reviewUuid(n),
  state: 'waiting',
  version: 1,
  added: Date.now(),
  taken: Date.UTC(2024, 10, 12, 14, 30),
  reason: null,
  ...overrides
})
const reviewSection = screen => screen.main.querySelectorAll('section').find(el => el.className === 'review-panel stack')
const reviewStageImgs = screen => {
  const slot = reviewSection(screen).querySelectorAll('div').find(el => el.className === 'review-stage-slot')
  return slot ? slot.querySelectorAll('img') : []
}
const reviewPreloadImgs = screen => {
  const host = reviewSection(screen).querySelectorAll('div').find(el => el.className === 'review-preload')
  return host ? host.querySelectorAll('img') : []
}
const reviewAllPreviewImgs = screen => reviewSection(screen).querySelectorAll('img')
  .filter(img => typeof img.src === 'string' && img.src.includes('/api/review/') && img.src.endsWith('/preview'))

function reviewHarness({
  role = owner,
  storage,
  immich = 'ok',
  paused = null,
  checking = false,
  waitingTotal = null,
  approving = 0,
  next = [],
  recent = [],
  skippedPages = [{ items: [], next: null }],
  photos = [albumPhoto(1, 'shown')],
  choice = { mode: 'all', version: 1 },
  albums = [],
  onRequest
} = {}) {
  let sessionState = structuredClone(role)
  let currentImmich = immich
  let currentPaused = paused
  let currentChecking = checking
  let currentApproving = approving
  let waitingList = structuredClone(next)
  let customWaitingTotal = waitingTotal
  let recentList = structuredClone(recent)
  let skippedList = structuredClone(skippedPages)
  let libraryPhotos = structuredClone(photos)
  let currentChoice = structuredClone(choice)
  let currentAlbums = structuredClone(albums)

  const overviewPayload = () => ({
    immich: currentImmich,
    paused: currentPaused,
    checking: currentChecking,
    waiting: customWaitingTotal !== null ? customWaitingTotal : waitingList.length,
    approving: currentApproving,
    next: structuredClone(waitingList.slice(0, 10)),
    recent: structuredClone(recentList.slice(0, 10))
  })

  const photosPayload = () => {
    const byState = state => libraryPhotos.filter(p => p.state === state)
    if (sessionState.role !== 'owner') {
      return { shown: structuredClone(byState('shown')) }
    }
    return {
      shown: structuredClone(byState('shown')),
      hidden: structuredClone(byState('hidden')),
      waiting: structuredClone(byState('waiting')),
      skipped: structuredClone(byState('skipped')),
      choice: structuredClone(currentChoice),
      albums: structuredClone(currentAlbums)
    }
  }

  const screen = page('/', (reqPath, data) => {
    if (reqPath === '/api/session') return structuredClone(sessionState)
    if (onRequest) {
      const override = onRequest(reqPath, data, {
        get waiting() { return waitingList },
        setWaiting(list, total = null) { waitingList = structuredClone(list); customWaitingTotal = total },
        get recent() { return recentList },
        setRecent(list) { recentList = structuredClone(list) },
        setImmich(v) { currentImmich = v },
        setPaused(v) { currentPaused = v },
        setChecking(v) { currentChecking = v },
        setApproving(v) { currentApproving = v },
        setSession(s) { sessionState = structuredClone(s) },
        overviewPayload
      })
      if (override !== undefined) return override
    }
    if (reqPath === '/api/photos') return photosPayload()
    if (reqPath === '/api/review') {
      assert.equal(sessionState.role, 'owner', 'member must never request /api/review')
      return overviewPayload()
    }
    if (reqPath === '/api/review/skipped') {
      assert.equal(sessionState.role, 'owner', 'member must never request /api/review/skipped')
      return structuredClone(skippedList[0] ?? { items: [], next: null })
    }
    if (reqPath.startsWith('/api/review/skipped/')) {
      assert.equal(sessionState.role, 'owner')
      const cursor = reqPath.slice('/api/review/skipped/'.length)
      const idx = skippedList.findIndex(p => p.next === cursor)
      return structuredClone(skippedList[idx + 1] ?? { items: [], next: null })
    }
    if (reqPath === '/api/review/check') {
      currentChecking = currentImmich !== 'not-set-up'
      return { checking: currentChecking }
    }
    const reviewAction = /^\/api\/review\/([0-9a-f-]+)\/(approve|skip|back)$/.exec(reqPath)
    if (reviewAction) {
      const [, id, verb] = reviewAction
      if (verb === 'approve' || verb === 'skip') {
        const idx = waitingList.findIndex(item => item.id === id)
        if (idx === -1) return { status: 404, error: 'not-found' }
        const [item] = waitingList.splice(idx, 1)
        const updated = {
          ...item,
          state: verb === 'approve' ? 'approving' : 'skipped',
          version: item.version + 1,
          reason: null,
          photo: null
        }
        if (verb === 'approve') currentApproving += 1
        recentList = [updated, ...recentList.filter(r => r.id !== id)].slice(0, 10)
        return structuredClone(updated)
      }
      if (verb === 'back') {
        const recentItem = recentList.find(r => r.id === id)
        const skippedItem = skippedList.flatMap(p => p.items).find(s => s.id === id)
        const source = recentItem ?? skippedItem
        if (!source) return { status: 404, error: 'not-found' }
        if (source.state === 'approving' && currentApproving > 0) currentApproving -= 1
        const updated = { ...source, state: 'waiting', version: source.version + 1, reason: null, photo: null }
        recentList = recentList.filter(r => r.id !== id)
        for (const p of skippedList) p.items = p.items.filter(s => s.id !== id)
        waitingList.unshift(updated)
        return structuredClone(updated)
      }
    }
    const photoAction = /^\/api\/photos\/([0-9a-f]{32})\/(hide|restore)$/.exec(reqPath)
    if (photoAction) {
      const [, pid, verb] = photoAction
      const nextState = verb === 'hide' ? 'hidden' : 'shown'
      const target = libraryPhotos.find(p => p.id === pid)
      if (target) {
        target.state = nextState
        target.version += 1
      }
      for (const r of recentList) {
        if (r.photo?.id === pid) {
          r.photo.state = nextState
          r.photo.version += 1
        }
      }
      return { id: pid, state: nextState, version: (data.version ?? 1) + 1 }
    }
    const albumPhotos = /^\/api\/albums\/([0-9a-f]{32})\/photos$/.exec(reqPath)
    if (albumPhotos) {
      const aid = albumPhotos[1]
      for (const pid of data.add ?? []) {
        const target = libraryPhotos.find(p => p.id === pid)
        if (target) target.albums = [...new Set([...(target.albums ?? []), aid])]
        for (const r of recentList) {
          if (r.photo?.id === pid) r.photo.plays = true
        }
      }
      return { choice: currentChoice, albums: currentAlbums, ignored: 0 }
    }
    assert.fail('unexpected request: ' + reqPath)
  }, storage)

  return {
    screen,
    setWaiting(list, total = null) { waitingList = structuredClone(list); customWaitingTotal = total },
    setRecent(list) { recentList = structuredClone(list) },
    setImmich(v) { currentImmich = v },
    setPaused(v) { currentPaused = v },
    setChecking(v) { currentChecking = v },
    setApproving(v) { currentApproving = v },
    setSession(s) { sessionState = structuredClone(s) }
  }
}

test('From Immich tab shows waiting count, formats dates per note, disables Approve until loaded, and blocks double tap', async () => {
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  const items = [
    reviewItem(1, { taken: Date.UTC(2024, 10, 12, 14, 30), added: now }),
    reviewItem(2, { taken: Date.UTC(2024, 10, 13, 8, 0), added: now - day }),
    reviewItem(3, { taken: Date.UTC(2024, 10, 14, 8, 0), added: Date.UTC(2020, 5, 15, 2, 0), reason: 'too-big' })
  ]
  const f = reviewHarness({ next: items, waitingTotal: 200 })
  await setImmediate()

  // Tab badge says "From Immich (200)" beside Waiting and Skipped.
  const immichTab = f.screen.button('From Immich (200)')
  assert.ok(immichTab)
  immichTab.fire('click')

  const caption = () => reviewSection(f.screen).querySelectorAll('p').find(p => p.className === 'review-caption details')
  assert.equal(caption().textContent, 'Taken 12 November 2024 · added today')

  // Approve is aria-disabled before the preview image loads; clicking sends nothing.
  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  assert.equal(skip.attributes.get('aria-disabled'), undefined)
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Preload photo 2 as already loaded BEFORE photo 1 is approved, to prove double tap never decides photo 2.
  const [preload2] = reviewPreloadImgs(f.screen)
  preload2.fire('load')
  reviewStageImgs(f.screen)[0].fire('load')
  assert.equal(approve.attributes.get('aria-disabled'), undefined)

  // First tap approves photo 1 and moves on at once to photo 2.
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1)
  assert.equal(caption().textContent, 'Taken 13 November 2024 · added yesterday')

  // Immediate double tap on Approve or Skip MUST NOT decide photo 2!
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')
  approve.fire('click')
  skip.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1)
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 0)

  // After the 400 ms tap guard clears, photo 2 can be decided.
  f.screen.tick(400)
  assert.equal(approve.attributes.get('aria-disabled'), undefined)
  assert.equal(skip.attributes.get('aria-disabled'), undefined)
  await setImmediate()

  // Move to photo 3 (which has a previous failure reason and an older-year added date).
  skip.fire('click')
  f.screen.tick(400)
  await setImmediate()
  assert.equal(caption().textContent, 'Taken 14 November 2024 · added 15 June 2020')
  assert.match(reviewSection(f.screen).textContent, /Couldn’t prepare it: too big/)
})

test('preloads 2 pictures ahead keeping elements, queues new arrivals behind current photo, and restores on server refusal', async () => {
  const [p1, p2, p3, p4, pNew] = [reviewItem(1), reviewItem(2), reviewItem(3), reviewItem(4), reviewItem(99)]
  let refuseApprove = null
  const f = reviewHarness({
    next: [p1, p2, p3, p4],
    onRequest(reqPath) {
      if (reqPath === '/api/review/' + p1.id + '/approve' && refuseApprove) {
        const res = refuseApprove
        refuseApprove = null
        return res
      }
    }
  })
  await setImmediate()
  f.screen.button('From Immich (4)').fire('click')

  const img1 = reviewStageImgs(f.screen)[0]
  const [img2, img3] = reviewPreloadImgs(f.screen)
  assert.equal(img1.src, '/api/review/' + p1.id + '/preview')
  assert.equal(img2.src, '/api/review/' + p2.id + '/preview')
  assert.equal(img3.src, '/api/review/' + p3.id + '/preview')
  assert.equal(reviewAllPreviewImgs(f.screen).length, 3)

  // A new arrival in Immich arrives on poll: p1 MUST remain on screen with same <img>, pNew queues behind it.
  f.setWaiting([pNew, p1, p2, p3, p4])
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0], img1)
  const preloadsAfterArrival = reviewPreloadImgs(f.screen)
  assert.equal(preloadsAfterArrival.length, 2)
  assert.ok(preloadsAfterArrival.some(img => img.src === '/api/review/' + pNew.id + '/preview'))
  assert.ok(preloadsAfterArrival.includes(img2))

  // Even if 12 brand-new photos push p1 out of the top-10 server window, p1 stays on screen.
  const twelveNew = Array.from({ length: 12 }, (_, i) => reviewItem(500 + i))
  f.setWaiting(twelveNew, 15)
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0], img1)

  // Restore [pNew, p1, p2, p3] and verify moving on reuses the exact preloaded <img> element for pNew.
  f.setWaiting([pNew, p1, p2, p3])
  f.screen.tick(3000)
  await setImmediate()
  const preloadedNewImg = reviewPreloadImgs(f.screen).find(img => img.src === '/api/review/' + pNew.id + '/preview')
  assert.ok(preloadedNewImg)

  // Server refuses Approve on p1 -> p1 moves on immediately, then comes BACK with a plain reason.
  img1.fire('load')
  refuseApprove = { status: 503, error: 'photo-checking' }
  f.screen.buttonByKey('review-approve').fire('click')
  // Immediately moved on to pNew using its exact preloaded element!
  assert.equal(reviewStageImgs(f.screen)[0], preloadedNewImg)
  await setImmediate()
  // Refusal arrived: p1 is back at the front with a plain reason!
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p1.id + '/preview')
  assert.match(reviewSection(f.screen).textContent, /Still updating the TV from an earlier change/)

  // Also test network failure (lost reply) where server did NOT save it -> reads state first, then restores photo with plain reason.
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.tick(700)
  refuseApprove = Promise.reject(new TypeError('Load failed'))
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p1.id + '/preview')
  assert.match(reviewSection(f.screen).textContent, /Couldn’t reach Hafa TV, so that choice wasn’t saved/)
})

test('Just now renders last 10 choices with exact texts, already-had cases, and Add to album dialog', async () => {
  const a1 = albumId(1)
  const pShown = albumPhoto(10, 'shown', { albums: [a1], plays: true, inRotation: true })
  const pOutRot = albumPhoto(11, 'shown', { albums: [a1], plays: true, inRotation: false })
  const pNotPlaying = albumPhoto(12, 'shown', { albums: [], plays: false, inRotation: false })
  const pAlreadyShown = albumPhoto(13, 'shown', { albums: [a1], plays: true, inRotation: true })
  const pAlreadyHidden = albumPhoto(14, 'hidden', { albums: [] })
  const pAlreadyWaiting = albumPhoto(15, 'waiting', { albums: [] })
  const pAlreadySkipped = albumPhoto(16, 'skipped', { albums: [] })

  const firstTen = [
    reviewItem(1, { state: 'approving', version: 2, photo: null }),
    reviewItem(2, { state: 'skipped', version: 2, photo: null }),
    reviewItem(3, { state: 'approved', version: 3, photo: { id: pShown.id, state: 'shown', version: 1, plays: true, inRotation: true } }),
    reviewItem(4, { state: 'approved', version: 3, photo: { id: pOutRot.id, state: 'shown', version: 1, plays: true, inRotation: false } }),
    reviewItem(5, { state: 'approved', version: 3, photo: { id: pNotPlaying.id, state: 'shown', version: 1, plays: false, inRotation: false } }),
    reviewItem(6, { state: 'waiting', version: 3, reason: 'too-big', photo: null }),
    reviewItem(7, { state: 'gone', version: 3, photo: null }),
    reviewItem(8, { state: 'approved', version: 3, photo: null }),
    reviewItem(9, { state: 'approved', version: 3, reason: 'already-had', photo: { id: pAlreadyShown.id, state: 'shown', version: 1, plays: true, inRotation: true } }),
    reviewItem(10, { state: 'approved', version: 3, reason: 'already-had', photo: { id: pAlreadyHidden.id, state: 'hidden', version: 1, plays: false, inRotation: false } }),
    reviewItem(11, { state: 'skipped', version: 2, photo: null }) // 11th must be capped to 10
  ]

  const f = reviewHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', version: 1, onTv: true, photos: 2, leaves: 2 }],
    photos: [pShown, pOutRot, pNotPlaying, pAlreadyShown, pAlreadyHidden, pAlreadyWaiting, pAlreadySkipped],
    recent: firstTen
  })
  await setImmediate()
  f.screen.button('From Immich').fire('click')

  const rows = () => reviewSection(f.screen).querySelectorAll('li').filter(li => li.className === 'review-recent-item')
  assert.equal(rows().length, 10)
  assert.match(rows()[0].textContent, /Getting ready/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(1)).textContent, 'Undo')
  assert.match(rows()[1].textContent, /Skipped/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(2)).textContent, 'Undo')
  assert.match(rows()[2].textContent, /Added/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(3)).textContent, 'Hide')
  assert.match(rows()[3].textContent, /Added, not in today’s rotation/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(4)).textContent, 'Hide')
  assert.match(rows()[4].textContent, /Added\. Not playing, because the TV is showing Family/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(5)).textContent, 'Add to album')
  assert.match(rows()[5].textContent, /Couldn’t prepare it: too big/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(6)), undefined)
  assert.match(rows()[6].textContent, /No longer in Immich, so it wasn’t added/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(7)), undefined)
  assert.match(rows()[7].textContent, /Deleted from Hafa TV/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(8)), undefined)
  assert.match(rows()[8].textContent, /You already have this photo/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(9)), undefined)
  assert.match(rows()[9].textContent, /You already have this photo\. It’s hidden/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(10)).textContent, 'Restore')

  // Clicking "Add to album" opens the shared albums dialog and saves membership.
  f.screen.buttonByKey('recent:' + reviewUuid(5)).fire('click')
  assert.equal(f.screen.dialog.open, true)
  f.screen.button('Family', f.screen.dialog).fire('click')
  f.screen.button('Save', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)
  assert.ok(f.screen.calls.some(c => c.path === '/api/albums/' + a1 + '/photos' && c.data.add[0] === pNotPlaying.id))

  // Clicking Hide on an Added item posts /api/photos/:id/hide; Restore posts /restore; Undo posts /back.
  f.screen.buttonByKey('recent:' + reviewUuid(3)).fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/photos/' + pShown.id + '/hide'))
  f.screen.buttonByKey('recent:' + reviewUuid(10)).fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/photos/' + pAlreadyHidden.id + '/restore'))
  f.screen.buttonByKey('recent:' + reviewUuid(1)).fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/' + reviewUuid(1) + '/back'))

  // Remaining already-had cases: waiting (Open Waiting) and skipped (Open Skipped).
  f.setRecent([
    reviewItem(20, { state: 'approved', version: 3, reason: 'already-had', photo: { id: pAlreadyWaiting.id, state: 'waiting', version: 1, plays: false, inRotation: false } }),
    reviewItem(21, { state: 'approved', version: 3, reason: 'already-had', photo: { id: pAlreadySkipped.id, state: 'skipped', version: 1, plays: false, inRotation: false } })
  ])
  f.screen.tick(3000)
  await setImmediate()
  assert.match(rows()[0].textContent, /You already have this photo\. It’s waiting for an owner/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(20)).textContent, 'Open Waiting')
  assert.match(rows()[1].textContent, /You already have this photo\. It was skipped earlier/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(21)).textContent, 'Open Skipped')

  f.screen.buttonByKey('recent:' + reviewUuid(20)).fire('click')
  assert.equal(f.screen.button('Waiting (1)').attributes.get('aria-pressed'), 'true')
  f.screen.button('From Immich (1)').fire('click')
  f.screen.buttonByKey('recent:' + reviewUuid(21)).fire('click')
  assert.equal(f.screen.button('Skipped').attributes.get('aria-pressed'), 'true')
})

test('Skipped shows From Immich group 60 at a time, replaces broken thumbs with a plain tile, and Bring back returns items', async () => {
  const page1 = Array.from({ length: 60 }, (_, i) => reviewItem(100 + i, { state: 'skipped', version: 2 }))
  const page2 = Array.from({ length: 5 }, (_, i) => reviewItem(200 + i, { state: 'skipped', version: 2 }))
  const cursor = '1798099200000-' + reviewUuid(159)
  const f = reviewHarness({
    skippedPages: [
      { items: page1, next: cursor },
      { items: page2, next: null }
    ]
  })
  await setImmediate()
  f.screen.button('Skipped').fire('click')
  await setImmediate()

  const skippedSection = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  assert.equal(skippedSection.hidden, false)
  assert.equal(skippedSection.querySelector('h2').textContent, 'From Immich')
  const tiles = () => skippedSection.querySelectorAll('article').filter(a => a.className === 'photo-tile review-skipped-tile')
  assert.equal(tiles().length, 60)
  assert.match(tiles()[0].querySelector('img').src, /\/api\/review\/.*\/thumb$/)

  // Broken thumb (Immich no longer has it) becomes a plain tile.
  const firstFrame = tiles()[0].querySelector('div')
  tiles()[0].querySelector('img').fire('error')
  assert.equal(firstFrame.querySelector('img'), undefined)
  assert.ok(firstFrame.querySelectorAll('span').some(s => s.className === 'review-plain-tile'))

  // Show more loads the next page using the cursor and hides when next is null.
  const moreBtn = f.screen.buttonByKey('review-skipped-more')
  assert.equal(moreBtn.hidden, false)
  moreBtn.fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/skipped/' + cursor))
  assert.equal(tiles().length, 65)
  assert.equal(moreBtn.hidden, true)

  // Bring back posts /back, removes the item from Skipped, and refreshes /api/review.
  f.screen.buttonByKey('skipped-back:' + page1[0].id).fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/' + page1[0].id + '/back' && c.data.version === 2))
  assert.equal(tiles().length, 64)
  assert.ok(f.screen.button('From Immich (1)'))
})

test('Empty, 12 getting ready, Check now, every trouble line, and Immich not set up yet render accurately', async () => {
  const f = reviewHarness({ immich: 'not-set-up', approving: 12 })
  await setImmediate()
  f.screen.button('From Immich').fire('click')
  assert.match(reviewSection(f.screen).textContent, /Immich isn’t set up yet\./)
  assert.match(reviewSection(f.screen).textContent, /12 getting ready/)
  assert.equal(f.screen.buttonByKey('review-check-empty').parentElement.hidden, true)

  // Empty queue when configured -> exact empty text + Check now.
  f.setImmich('ok')
  f.screen.tick(3000)
  await setImmediate()
  assert.match(reviewSection(f.screen).textContent, /Nothing to review\. New photos appear here a few minutes after your phone backs them up\./)
  assert.match(reviewSection(f.screen).textContent, /12 getting ready/)
  const checkBtn = f.screen.buttonByKey('review-check-empty')
  assert.equal(checkBtn.disabled, false)
  checkBtn.fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/check'))
  assert.equal(checkBtn.disabled, true)
  assert.equal(checkBtn.textContent, 'Checking…')

  // Every trouble line appears above the queue and ends with "Your choices are saved."
  const cases = [
    ['unreachable', null, 'Can’t reach Immich. Your choices are saved.'],
    ['key-refused', null, 'Immich refused the key. An owner needs to set it again. Your choices are saved.'],
    ['sharing-off', null, 'Immich isn’t sharing photos any more. Your choices are saved.'],
    ['unexpected', null, 'Immich answered in a way Hafa TV doesn’t know. Your choices are saved.'],
    ['ok', 'low-space', 'Hafa TV is low on space. Your choices are saved.'],
    ['ok', 'no-converter', 'Photos can’t be prepared right now. Your choices are saved.']
  ]
  f.setChecking(false)
  for (const [immichState, pausedState, expected] of cases) {
    f.setImmich(immichState)
    f.setPaused(pausedState)
    f.screen.tick(3000)
    await setImmediate()
    const troubleBox = reviewSection(f.screen).querySelectorAll('div').find(d => d.className === 'review-trouble stack')
    assert.equal(troubleBox.hidden, false, immichState + '/' + pausedState)
    assert.equal(troubleBox.textContent, expected)
  }
})

test('picture load error keeps Skip working with retry-later message, and 3s polling stops when hidden and never piles up', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  let heldReview = null
  const f = reviewHarness({
    next: [p1, p2],
    onRequest(reqPath) {
      if (reqPath === '/api/review' && heldReview) return heldReview.promise
    }
  })
  await setImmediate()
  f.screen.button('From Immich (2)').fire('click')

  const reviewCallsBefore = f.screen.calls.filter(c => c.path === '/api/review').length
  reviewStageImgs(f.screen)[0].fire('error')
  await setImmediate()
  // Error triggers a background /api/review check, disables Approve, shows try-again-later text, and keeps Skip working.
  assert.equal(f.screen.calls.filter(c => c.path === '/api/review').length, reviewCallsBefore + 1)
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), 'true')
  assert.equal(f.screen.buttonByKey('review-skip').attributes.get('aria-disabled'), undefined)
  assert.match(reviewSection(f.screen).textContent, /It’ll be tried again later/)

  // Skip still works on a picture that won't load!
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/' + p1.id + '/skip'))
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p2.id + '/preview')

  // Hidden page stops 3s polling completely.
  const countBeforeHide = f.screen.calls.filter(c => c.path === '/api/review').length
  f.screen.document.visibilityState = 'hidden'
  f.screen.event('visibilitychange')
  f.screen.tick(3000)
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/review').length, countBeforeHide)

  // Becoming visible resumes polling, and a hanging /api/review never piles up concurrent requests.
  heldReview = Promise.withResolvers()
  f.screen.document.visibilityState = 'visible'
  f.screen.event('visibilitychange')
  assert.equal(f.screen.calls.filter(c => c.path === '/api/review').length, countBeforeHide + 1)
  f.screen.tick(3000)
  f.screen.event('visibilitychange')
  f.screen.event('online')
  assert.equal(f.screen.calls.filter(c => c.path === '/api/review').length, countBeforeHide + 1)
  heldReview.resolve({ immich: 'ok', paused: null, checking: false, waiting: 1, approving: 0, next: [p2], recent: [] })
  heldReview = null
  await setImmediate()
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/review').length, countBeforeHide + 2)
})

test('two owners deciding at once handles every combination and 409 review-changed with and without current', async () => {
  const items = Array.from({ length: 8 }, (_, i) => reviewItem(i + 1))
  const conflicts = new Map([
    // 1. Both approved (approving) -> move on silently
    [items[0].id + ':approve', { status: 409, error: 'review-changed', current: { ...items[0], state: 'approving', version: 2, photo: null } }],
    // 2. Both approved (approved) -> move on silently
    [items[1].id + ':approve', { status: 409, error: 'review-changed', current: { ...items[1], state: 'approved', version: 3, photo: { id: albumPhoto(50).id, state: 'shown', version: 1, plays: true, inRotation: true } } }],
    // 3. Both skipped -> move on silently
    [items[2].id + ':skip', { status: 409, error: 'review-changed', current: { ...items[2], state: 'skipped', version: 2, photo: null } }],
    // 4. I skipped, other approved (still approving) -> "Someone already approved this photo." + Undo
    [items[3].id + ':skip', { status: 409, error: 'review-changed', current: { ...items[3], state: 'approving', version: 2, photo: null } }],
    // 5. I skipped, other approved (already added) -> "Someone already approved this photo." + Hide
    [items[4].id + ':skip', { status: 409, error: 'review-changed', current: { ...items[4], state: 'approved', version: 3, photo: { id: albumPhoto(51).id, state: 'shown', version: 1, plays: true, inRotation: true } } }],
    // 6. I approved, other skipped -> "Someone already skipped this photo." + Bring back
    [items[5].id + ':approve', { status: 409, error: 'review-changed', current: { ...items[5], state: 'skipped', version: 2, photo: null } }],
    // 7. Still waiting (another copy decided) -> refresh silently
    [items[6].id + ':approve', { status: 409, error: 'review-changed', current: { ...items[6], state: 'waiting', version: 1, photo: null } }],
    // 8. 409 without current -> plain message, no crash
    [items[7].id + ':skip', { status: 409, error: 'review-changed' }]
  ])

  const f = reviewHarness({
    next: items,
    onRequest(reqPath, _data, h) {
      const m = /^\/api\/review\/([0-9a-f-]+)\/(approve|skip)$/.exec(reqPath)
      if (m && conflicts.has(m[1] + ':' + m[2])) {
        h.setWaiting(h.waiting.filter(item => item.id !== m[1]))
        return conflicts.get(m[1] + ':' + m[2])
      }
      if (reqPath === '/api/review/' + items[3].id + '/back') return { ...items[3], state: 'waiting', version: 3, photo: null }
      if (reqPath === '/api/review/' + items[5].id + '/back') return { ...items[5], state: 'waiting', version: 3, photo: null }
    }
  })
  await setImmediate()
  f.screen.button('From Immich (8)').fire('click')

  const banner = () => reviewSection(f.screen).querySelectorAll('div').find(d => d.className === 'review-banner')

  // Case 1: approve + approving -> silent
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)
  f.screen.tick(400)

  // Case 2: approve + approved -> silent
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)
  f.screen.tick(400)

  // Case 3: skip + skipped -> silent
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)
  f.screen.tick(400)

  // Case 4: skip + approving -> "Someone already approved this photo." + Undo
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, false)
  assert.match(banner().textContent, /Someone already approved this photo\./)
  assert.equal(f.screen.buttonByKey('review-banner-action').textContent, 'Undo')
  f.screen.buttonByKey('review-banner-action').fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/' + items[3].id + '/back' && c.data.version === 2))
  f.screen.tick(400)

  // Case 5: skip + approved -> "Someone already approved this photo." + Hide
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.match(banner().textContent, /Someone already approved this photo\./)
  assert.equal(f.screen.buttonByKey('review-banner-action').textContent, 'Hide')
  f.screen.buttonByKey('review-banner-action').fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/photos/' + albumPhoto(51).id + '/hide' && c.data.version === 1))
  f.screen.tick(400)

  // Case 6: approve + skipped -> "Someone already skipped this photo." + Bring back
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.match(banner().textContent, /Someone already skipped this photo\./)
  assert.equal(f.screen.buttonByKey('review-banner-action').textContent, 'Bring back')
  f.screen.buttonByKey('review-banner-action').fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/' + items[5].id + '/back' && c.data.version === 2))
  f.screen.tick(400)

  // Case 7: still waiting (other copy decided) -> silent refresh
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)
  f.screen.tick(400)

  // Case 8: 409 review-changed WITHOUT current -> plain message, no crash
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, false)
  assert.match(banner().textContent, /changed before your choice was saved/)
})

test('Undo racing the worker transitions to Hide when already added, and handles gone or missing current', async () => {
  const addedPhoto = { id: albumPhoto(60).id, state: 'shown', version: 1, plays: true, inRotation: true }
  const r1 = reviewItem(1, { state: 'approving', version: 2, photo: null })
  const r2 = reviewItem(2, { state: 'approving', version: 2, photo: null })
  const r3 = reviewItem(3, { state: 'approving', version: 2, photo: null })
  const f = reviewHarness({
    recent: [r1, r2, r3],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + r1.id + '/back') {
        const current = { ...r1, state: 'approved', version: 3, photo: addedPhoto }
        h.setRecent([current, r2, r3])
        return { status: 409, error: 'review-changed', current }
      }
      if (reqPath === '/api/review/' + r2.id + '/back') {
        const current = { ...r2, state: 'gone', version: 3, photo: null }
        h.setRecent([{ ...r1, state: 'approved', version: 3, photo: addedPhoto }, current, r3])
        return { status: 409, error: 'review-changed', current }
      }
      if (reqPath === '/api/review/' + r3.id + '/back') {
        return { status: 409, error: 'review-changed' }
      }
    }
  })
  await setImmediate()
  f.screen.button('From Immich').fire('click')

  const banner = () => reviewSection(f.screen).querySelectorAll('div').find(d => d.className === 'review-banner')
  const recentRows = () => reviewSection(f.screen).querySelectorAll('li').filter(li => li.className === 'review-recent-item')

  // Worker finished r1 before Undo landed -> reports in that row (not top banner), row button transitions to Hide.
  f.screen.buttonByKey('recent:' + r1.id).fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)
  assert.match(recentRows()[0].textContent, /Already added to Hafa TV\./)
  assert.equal(f.screen.buttonByKey('recent:' + r1.id).textContent, 'Hide')
  f.screen.buttonByKey('recent:' + r1.id).fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/photos/' + addedPhoto.id + '/hide'))

  // Worker found r2 gone -> plain notice in that row and row updates.
  f.screen.buttonByKey('recent:' + r2.id).fire('click')
  await setImmediate()
  assert.match(recentRows()[1].textContent, /No longer in Immich, so it wasn’t added/)

  // 409 without current -> plain notice in that row, no crash.
  f.screen.buttonByKey('recent:' + r3.id).fire('click')
  await setImmediate()
  assert.match(recentRows()[2].textContent, /changed before Undo was saved/)
})

test('members see none of review, device removal mid-review clears screen, Immich hanging leaves Photos usable, and reload preserves tab', async () => {
  // 1. Member sees no From Immich tab and triggers zero /api/review calls.
  const member = { ...tablet, state: 'active' }
  const m = reviewHarness({ role: member })
  await setImmediate()
  assert.equal(m.screen.calls.some(c => c.path.startsWith('/api/review')), false)
  assert.equal(m.screen.main.querySelectorAll('button').some(b => /From Immich/.test(b.textContent)), false)

  // 2. Device removed mid-review transitions to Device removed and clears preview images.
  const p1 = reviewItem(1)
  const removed = reviewHarness({
    next: [p1],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + p1.id + '/approve') {
        h.setSession({ state: 'removed' })
        return { status: 403, error: 'access-denied' }
      }
    }
  })
  await setImmediate()
  removed.screen.button('From Immich (1)').fire('click')
  reviewStageImgs(removed.screen)[0].fire('load')
  removed.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.match(removed.screen.main.textContent, /Device removed/)
  assert.equal(removed.screen.main.querySelector('img'), undefined)

  // 3. Immich hanging (/api/review never resolves): Shown photos still load and work normally.
  const never = new Promise(() => {})
  const hanging = reviewHarness({
    photos: [albumPhoto(1, 'shown'), albumPhoto(2, 'shown')],
    onRequest(reqPath) {
      if (reqPath === '/api/review') return never
    }
  })
  await setImmediate()
  assert.equal(grid(hanging.screen).children.length, 2)
  assert.equal(hanging.screen.calls.filter(c => c.path === '/api/review').length, 1)
  hanging.screen.tick(3000)
  assert.equal(hanging.screen.calls.filter(c => c.path === '/api/review').length, 1)

  // 4. Owner downgraded to member tears down From Immich tab and stops /api/review polling.
  let downgraded = false
  const down = reviewHarness({
    next: [reviewItem(30), reviewItem(31)],
    onRequest(reqPath) {
      if (downgraded && reqPath === '/api/review') return { status: 403, error: 'access-denied' }
    }
  })
  await setImmediate()
  down.screen.button('From Immich (2)').fire('click')
  assert.equal(reviewStageImgs(down.screen).length, 1)
  downgraded = true
  down.setSession(member)
  down.screen.tick(3000)
  await setImmediate()
  assert.equal(down.screen.main.querySelectorAll('button').some(b => /From Immich/.test(b.textContent)), false)
  assert.equal(reviewSection(down.screen), undefined)
  const callsAfterDowngrade = down.screen.calls.filter(c => c.path === '/api/review').length
  down.screen.tick(3000)
  await setImmediate()
  assert.equal(down.screen.calls.filter(c => c.path === '/api/review').length, callsAfterDowngrade)

  // 5. A stale /api/review GET that started before Approve never replaces post-write state (counts or Just now).
  const staleA = reviewItem(40)
  const staleB = reviewItem(41)
  const heldPolls = []
  let interceptReview = false
  const stale = reviewHarness({
    next: [staleA, staleB],
    onRequest(reqPath) {
      if (reqPath === '/api/review' && interceptReview) {
        const d = Promise.withResolvers()
        heldPolls.push(d)
        return d.promise
      }
    }
  })
  await setImmediate()
  stale.screen.button('From Immich (2)').fire('click')
  reviewStageImgs(stale.screen)[0].fire('load')
  interceptReview = true
  stale.screen.tick(3000) // starts in-flight GET #1 before Approve
  stale.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  // Resolve the stale GET #1 (which still had waiting: 2 and empty recent), while follow-up GET #2 is still held.
  heldPolls[0].resolve({ immich: 'ok', paused: null, checking: false, waiting: 2, approving: 0, next: [staleA, staleB], recent: [] })
  await setImmediate()
  assert.equal(reviewStageImgs(stale.screen)[0].src, '/api/review/' + staleB.id + '/preview')
  assert.equal(reviewPreloadImgs(stale.screen).some(img => img.src.includes(staleA.id)), false)
  assert.ok(stale.screen.button('From Immich (1)'))
  assert.match(reviewSection(stale.screen).textContent, /Getting ready/)
  heldPolls[1]?.resolve({ immich: 'ok', paused: null, checking: false, waiting: 1, approving: 1, next: [staleB], recent: [{ ...staleA, state: 'approving', version: 2, photo: null }] })
  await setImmediate()

  // 6. Reload / locked phone restores From Immich tab, first undecided photo, and "12 getting ready".
  const pA = reviewItem(10)
  const pB = reviewItem(11)
  const first = reviewHarness({ next: [pA, pB], approving: 12 })
  await setImmediate()
  first.screen.button('From Immich (2)').fire('click')
  first.screen.event('pagehide')
  const reopened = reviewHarness({ next: [pA, pB], approving: 12, storage: first.screen.storage })
  await setImmediate()
  assert.equal(reopened.screen.button('From Immich (2)').attributes.get('aria-pressed'), 'true')
  assert.equal(reviewStageImgs(reopened.screen)[0].src, '/api/review/' + pA.id + '/preview')
  assert.match(reviewSection(reopened.screen).textContent, /12 getting ready/)
})

test('200 decisions in a row never leak preview pictures and clear all evicted image elements', async () => {
  const twoHundred = Array.from({ length: 200 }, (_, i) => reviewItem(i + 1))
  const f = reviewHarness({ next: twoHundred })
  await setImmediate()
  f.screen.button('From Immich (200)').fire('click')

  const seenImgs = new Set()
  for (let i = 0; i < 200; i++) {
    const stageImgs = reviewStageImgs(f.screen)
    assert.equal(stageImgs.length, 1, 'expected 1 stage img at step ' + i)
    const img = stageImgs[0]
    seenImgs.add(img)
    for (const pre of reviewPreloadImgs(f.screen)) seenImgs.add(pre)
    assert.ok(reviewAllPreviewImgs(f.screen).length <= 3, 'never more than 3 preview imgs in DOM at step ' + i)

    if (i % 2 === 0) {
      img.fire('load')
      f.screen.buttonByKey('review-approve').fire('click')
    } else {
      f.screen.buttonByKey('review-skip').fire('click')
    }
    f.screen.tick(400)
    await setImmediate()
  }

  assert.equal(seenImgs.size, 200)
  assert.equal(reviewAllPreviewImgs(f.screen).length, 0)
  for (const img of seenImgs) {
    assert.equal(img.isConnected, false)
    assert.equal(img.src, '')
  }
  assert.match(reviewSection(f.screen).textContent, /Nothing to review/)
  assert.match(reviewSection(f.screen).textContent, /100 getting ready/)
})

test('after an await, review acts only on the photo the request was for and never clobbers newer screen state', async () => {
  const [p1, p2, p3] = [reviewItem(1), reviewItem(2), reviewItem(3)]
  const pending = new Map()
  const f = reviewHarness({
    next: [p1, p2, p3],
    onRequest(reqPath, _data, h) {
      if (reqPath.endsWith('/approve') || reqPath.endsWith('/skip') || reqPath.endsWith('/back')) {
        const d = Promise.withResolvers()
        pending.set(reqPath, { d, h })
        return d.promise
      }
    }
  })
  await setImmediate()
  f.screen.button('From Immich (3)').fire('click')

  // Approve p1 (held in flight), move to p2, Skip p2 (held in flight), now p3 is on screen.
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.buttonByKey('review-approve').fire('click')
  f.screen.tick(400)
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p2.id + '/preview')
  f.screen.buttonByKey('review-skip').fire('click')
  f.screen.tick(400)
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p3.id + '/preview')

  // p2's Skip resolves for p2 ONLY (p3 remains on screen; Just now gets p2, not p3).
  const skipP2 = pending.get('/api/review/' + p2.id + '/skip')
  skipP2.h.setWaiting([p1, p3])
  skipP2.h.setRecent([{ ...p2, state: 'skipped', version: 2, photo: null }])
  skipP2.d.resolve({ ...p2, state: 'skipped', version: 2, photo: null })
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p3.id + '/preview')
  assert.ok(f.screen.buttonByKey('recent:' + p2.id))
  assert.equal(f.screen.buttonByKey('recent:' + p3.id), undefined)

  // p1's Approve fails with 503 -> brings p1 back (not p3) without affecting p2's saved skip.
  pending.get('/api/review/' + p1.id + '/approve').d.resolve({ status: 503, error: 'photo-checking' })
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p1.id + '/preview')
  assert.ok(f.screen.buttonByKey('recent:' + p2.id))

  // A held banner Undo resolving after a newer conflict banner appeared must not clear the newer banner.
  const [c1, c2] = [reviewItem(50), reviewItem(51)]
  const bannerPending = new Map()
  const b = reviewHarness({
    next: [c1, c2],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + c1.id + '/skip') {
        h.setWaiting([c2])
        return { status: 409, error: 'review-changed', current: { ...c1, state: 'approving', version: 2, photo: null } }
      }
      if (reqPath === '/api/review/' + c1.id + '/back') {
        const d = Promise.withResolvers()
        bannerPending.set('back1', d)
        return d.promise
      }
      if (reqPath === '/api/review/' + c2.id + '/approve') {
        h.setWaiting([])
        return { status: 409, error: 'review-changed', current: { ...c2, state: 'skipped', version: 2, photo: null } }
      }
    }
  })
  await setImmediate()
  b.screen.button('From Immich (2)').fire('click')
  b.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  // Click Undo in c1's banner (held open).
  b.screen.buttonByKey('review-banner-action').fire('click')
  // Meanwhile approve c2, which produces c2's newer banner ("Someone already skipped this photo.").
  b.screen.tick(400)
  reviewStageImgs(b.screen)[0].fire('load')
  b.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  const bannerEl = reviewSection(b.screen).querySelectorAll('div').find(d => d.className === 'review-banner')
  assert.match(bannerEl.textContent, /Someone already skipped this photo\./)
  // Now c1's old banner Undo finishes -> must NOT clear c2's newer banner!
  bannerPending.get('back1').resolve({ ...c1, state: 'waiting', version: 3, photo: null })
  await setImmediate()
  assert.equal(bannerEl.hidden, false)
  assert.match(bannerEl.textContent, /Someone already skipped this photo\./)
})

test('3-second polls with unchanged data never rebuild buttons, lists, or tiles and keep keyboard focus', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  const r1 = reviewItem(10, { state: 'approving', version: 2, photo: null })
  const r2 = reviewItem(11, { state: 'skipped', version: 2, photo: null })
  const s1 = reviewItem(20, { state: 'skipped', version: 2 })
  const f = reviewHarness({
    next: [p1, p2],
    approving: 1,
    recent: [r1, r2],
    skippedPages: [{ items: [s1], next: null }]
  })
  await setImmediate()
  f.screen.button('From Immich (2)').fire('click')

  const skipBtn = f.screen.buttonByKey('review-skip')
  const approveBtn = f.screen.buttonByKey('review-approve')
  const checkBtn = f.screen.buttonByKey('review-check-footer')
  assert.ok(checkBtn)
  const stageImg = reviewStageImgs(f.screen)[0]
  const recentBtn1 = f.screen.buttonByKey('recent:' + r1.id)
  const recentLi1 = reviewSection(f.screen).querySelectorAll('li').find(li => li.className === 'review-recent-item')
  const recentImg1 = recentLi1.querySelector('img')
  recentBtn1.focus()
  assert.equal(f.screen.document.activeElement, recentBtn1)

  for (let i = 0; i < 3; i++) {
    f.screen.tick(3000)
    await setImmediate()
  }
  assert.equal(f.screen.buttonByKey('review-skip'), skipBtn)
  assert.equal(f.screen.buttonByKey('review-approve'), approveBtn)
  assert.equal(f.screen.buttonByKey('review-check-footer'), checkBtn)
  assert.equal(reviewStageImgs(f.screen)[0], stageImg)
  assert.equal(f.screen.buttonByKey('recent:' + r1.id), recentBtn1)
  assert.equal(reviewSection(f.screen).querySelectorAll('li').find(li => li.className === 'review-recent-item'), recentLi1)
  assert.equal(recentLi1.querySelector('img'), recentImg1)
  assert.equal(f.screen.document.activeElement, recentBtn1)

  // Also check Skipped tab keeps tile and Bring back button elements intact across refresh.
  f.screen.button('Skipped').fire('click')
  await setImmediate()
  const backBtn = f.screen.buttonByKey('skipped-back:' + s1.id)
  backBtn.focus()
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.buttonByKey('skipped-back:' + s1.id), backBtn)
  assert.equal(f.screen.document.activeElement, backBtn)
})

test('review never claims success from a tap before the server replies', async () => {
  const only = reviewItem(1)
  let approveDeferred = null
  const f = reviewHarness({
    next: [only],
    approving: 0,
    recent: [],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + only.id + '/approve') {
        approveDeferred = { d: Promise.withResolvers(), h }
        return approveDeferred.d.promise
      }
    }
  })
  await setImmediate()
  f.screen.button('From Immich (1)').fire('click')
  reviewStageImgs(f.screen)[0].fire('load')

  // Tap Approve on the only photo; server has NOT replied yet.
  f.screen.buttonByKey('review-approve').fire('click')
  assert.doesNotMatch(reviewSection(f.screen).textContent, /1 getting ready/)
  assert.doesNotMatch(reviewSection(f.screen).textContent, /Getting ready/)
  assert.doesNotMatch(reviewSection(f.screen).textContent, /Nothing to review/)
  assert.match(reviewSection(f.screen).textContent, /Saving…/)

  // Only after the server confirms 200 OK do the confirmed counts, Just now, and empty state appear.
  const confirmed = { ...only, state: 'approving', version: 2, photo: null }
  approveDeferred.h.setWaiting([])
  approveDeferred.h.setApproving(1)
  approveDeferred.h.setRecent([confirmed])
  approveDeferred.d.resolve(confirmed)
  await setImmediate()
  assert.match(reviewSection(f.screen).textContent, /1 getting ready/)
  assert.match(reviewSection(f.screen).textContent, /Getting ready/)
  assert.match(reviewSection(f.screen).textContent, /Nothing to review/)
})

test('after a lost reply, review reads state again first and never says not saved or blames someone else when the server saved it', async () => {
  const [p1, p2, p3] = [reviewItem(1), reviewItem(2), reviewItem(3)]
  let offlineReads = false
  const f = reviewHarness({
    next: [p1, p2, p3],
    onRequest(reqPath, _data, h) {
      // p1: server DID save our Approve, but the HTTP reply was lost!
      if (reqPath === '/api/review/' + p1.id + '/approve') {
        h.setWaiting([p2, p3])
        h.setApproving(1)
        h.setRecent([{ ...p1, state: 'approving', version: 2, photo: null }])
        throw new TypeError('Load failed')
      }
      // p2: server did NOT save our Approve, reply lost -> re-read sees p2 still waiting.
      if (reqPath === '/api/review/' + p2.id + '/approve') {
        throw new TypeError('Load failed')
      }
      // p3: server DID save our Skip, but device stays offline on re-read too, then reconnects on next poll.
      if (reqPath === '/api/review/' + p3.id + '/skip') {
        h.setWaiting([p2])
        h.setRecent([
          { ...p3, state: 'skipped', version: 2, photo: null },
          { ...p1, state: 'approving', version: 2, photo: null }
        ])
        offlineReads = true
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/review' && offlineReads) {
        throw new TypeError('Load failed')
      }
      // Undo on p1: server DID undo it, but the reply was lost!
      if (reqPath === '/api/review/' + p1.id + '/back') {
        h.setApproving(0)
        h.setRecent([{ ...p3, state: 'skipped', version: 2, photo: null }])
        h.setWaiting([{ ...p1, state: 'waiting', version: 3, photo: null }, p2])
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  f.screen.button('From Immich (3)').fire('click')
  const banner = () => reviewSection(f.screen).querySelectorAll('div').find(d => d.className === 'review-banner')

  // 1. p1 saved on server, reply lost -> reads /api/review first, confirms saved, NO error, NO blame, stays on p2.
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)
  assert.doesNotMatch(reviewSection(f.screen).textContent, /wasn’t saved|Someone already/)
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p2.id + '/preview')
  assert.match(reviewSection(f.screen).textContent, /1 getting ready/)
  assert.ok(f.screen.buttonByKey('recent:' + p1.id))

  // 2. p2 NOT saved on server, reply lost -> reads /api/review first, sees p2 still waiting, restores p2 plainly.
  f.screen.tick(400)
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p2.id + '/preview')
  assert.match(banner().textContent, /wasn’t saved/)

  // Skip p2 normally after the 700 ms post-load unsolicited guard clears.
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.tick(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p3.id + '/preview')

  // 3. p3 saved on server, BOTH POST and immediate re-read offline -> says "may not have been saved" (NOT "wasn't saved").
  f.screen.tick(400)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.match(banner().textContent, /may not have been saved/)
  assert.doesNotMatch(banner().textContent, /wasn’t saved/)
  // Connection returns on next poll -> clears uncertain banner once it sees p3 saved in recent!
  offlineReads = false
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(banner().hidden, true)

  // 4. Undo p1 saved on server, reply lost -> reads /api/review first, sees p1 back in waiting, notifies without error.
  f.screen.buttonByKey('recent:' + p1.id).fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)
  assert.equal(f.screen.notice.textContent, 'Moved back to From Immich.')
  assert.equal(f.screen.buttonByKey('recent:' + p1.id), undefined)
})

test('rework 1 (#1): slow picker save for Alpha keeps Beta picker, picks, and buttons untouched and reports failure by album name after Back', async () => {
  const alpha = albumId(1)
  const beta = albumId(2)
  const photos = Array.from({ length: 6 }, (_, i) => albumPhoto(i + 1, 'shown', { albums: [] }))
  let releaseAlpha
  let failAlpha = false
  const f = albumsHarness({
    albums: [{ id: alpha, name: 'Alpha' }, { id: beta, name: 'Beta' }],
    photos,
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/albums/' + alpha + '/photos') {
        return new Promise((resolve, reject) => {
          releaseAlpha = () => {
            if (failAlpha) {
              resolve({ status: 503, error: 'try-again' })
              return
            }
            for (const id of data.add) {
              const p = h.photos.find(item => item.id === id)
              if (p && !p.albums.includes(alpha)) p.albums.push(alpha)
            }
            resolve({ ...h.albumListPayload(), ignored: 0 })
          }
        })
      }
    }
  })
  await setImmediate()

  // Open Alpha picker, select photo 1, start slow save.
  f.screen.buttonByKey('open:' + alpha).fire('click')
  f.screen.buttonByKey('album-add-photos').fire('click')
  f.screen.buttonByKey('pick:' + photos[0].id).fire('click')
  f.screen.buttonByKey('pick-save').fire('click')
  assert.equal(f.screen.buttonByKey('pick-save').textContent, 'Saving…')

  // Navigate Back twice to overview, then open Beta picker and select 5 photos.
  f.screen.history.back()
  f.screen.history.back()
  assert.equal(f.screen.location.hash, '')
  f.screen.buttonByKey('open:' + beta).fire('click')
  f.screen.buttonByKey('album-add-photos').fire('click')
  assert.equal(f.screen.location.hash, '#album=' + beta + '&pick=1')
  assert.equal(f.screen.buttonByKey('pick-save').textContent, 'Save changes')
  for (let i = 1; i <= 5; i++) f.screen.buttonByKey('pick:' + photos[i].id).fire('click')
  assert.match(f.screen.main.textContent, /5 to add/)
  assert.equal(f.screen.buttonByKey('pick-save').disabled, false)

  // Alpha's slow save finishes: Beta stays open with all 5 unsaved picks intact, and Alpha is announced by name.
  releaseAlpha()
  await setImmediate()
  assert.equal(f.screen.location.hash, '#album=' + beta + '&pick=1')
  assert.match(f.screen.main.textContent, /5 to add/)
  for (let i = 1; i <= 5; i++) {
    assert.equal(f.screen.buttonByKey('pick:' + photos[i].id).attributes.get('aria-pressed'), 'true')
  }
  assert.match(f.screen.notice.textContent, /Updated Alpha\./)

  // Failed save on Alpha after Back announces the failure with Alpha's name.
  failAlpha = true
  f.screen.history.back()
  f.screen.history.back()
  f.screen.buttonByKey('open:' + alpha).fire('click')
  f.screen.buttonByKey('album-add-photos').fire('click')
  f.screen.buttonByKey('pick:' + photos[1].id).fire('click')
  f.screen.buttonByKey('pick-save').fire('click')
  f.screen.history.back()
  f.screen.history.back()
  releaseAlpha()
  await setImmediate()
  assert.match(f.screen.notice.textContent, /Alpha:/)
})

test('rework 1 (#2): playing lines and Playing on the TV come from refreshed plays, never from the tap', async () => {
  const xmas = albumId(1)
  const hiddenOnly = albumId(2)
  const pShown = albumPhoto(1, 'shown', { albums: [xmas] })
  const pHidden = albumPhoto(2, 'hidden', { albums: [hiddenOnly] })
  const f = albumsHarness({
    choice: { mode: 'all', version: 1 },
    albums: [{ id: xmas, name: 'Christmas' }, { id: hiddenOnly, name: 'Hidden Only' }],
    photos: [pShown, pHidden]
  })
  await setImmediate()

  // Apply Hidden Only (0 playing photos) with allowEmpty -> must NOT say "Now showing Hidden Only."
  f.screen.buttonByKey('choice-albums').fire('click')
  f.screen.buttonByKey('tick:' + hiddenOnly).fire('click')
  f.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await setImmediate()
  assert.doesNotMatch(f.screen.main.textContent, /Now showing Hidden Only/)
  assert.match(f.screen.main.textContent, /No photos are playing\. The TV is showing the plain background\./)
  assert.doesNotMatch(f.screen.main.textContent, /On TV/)

  // Open Hidden Only detail -> must NOT say "Playing on the TV".
  f.screen.buttonByKey('open:' + hiddenOnly).fire('click')
  assert.doesNotMatch(f.screen.main.textContent, /Playing on the TV/)
  f.screen.buttonByKey('album-back').fire('click')

  // Apply Christmas (has 1 shown photo) -> says "Now showing Christmas." and detail says "Playing on the TV".
  f.screen.buttonByKey('tick:' + hiddenOnly).fire('click')
  f.screen.buttonByKey('tick:' + xmas).fire('click')
  f.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.match(f.screen.main.textContent, /Now showing Christmas\./)
  f.screen.buttonByKey('open:' + xmas).fire('click')
  assert.match(f.screen.main.textContent, /Playing on the TV/)

  // Hide Christmas's only photo on server -> next 3 s poll drops "Playing on the TV" and "Now showing Christmas."
  f.getPhotos().find(p => p.id === pShown.id).state = 'hidden'
  f.screen.tick(3000)
  await setImmediate()
  assert.doesNotMatch(f.screen.main.textContent, /Playing on the TV/)
  f.screen.buttonByKey('album-back').fire('click')
  assert.doesNotMatch(f.screen.main.textContent, /Now showing Christmas/)
  assert.match(f.screen.main.textContent, /No photos are playing\. The TV is showing the plain background\./)
})

test('rework 1 (#3): album tick lists update rows in place on tick and 3 s refresh without resetting scrollTop', async () => {
  const albums = Array.from({ length: 20 }, (_, i) => ({ id: albumId(i + 1), name: 'Album ' + (i + 1) }))
  const p1 = albumPhoto(1, 'shown', { albums: [albums[0].id] })

  // 1. /albums overview tick list
  const f = albumsHarness({ albums, photos: [p1] })
  await setImmediate()
  f.screen.buttonByKey('choice-albums').fire('click')
  const tickBtn = f.screen.buttonByKey('tick:' + albums[10].id)
  const tickList = tickBtn.parentElement
  tickList.scrollTop = 240
  tickBtn.fire('click')
  assert.equal(f.screen.buttonByKey('tick:' + albums[10].id), tickBtn)
  assert.equal(tickBtn.parentElement, tickList)
  assert.equal(tickList.scrollTop, 240)
  assert.equal(tickBtn.attributes.get('aria-pressed'), 'true')

  // 3 s poll keeps the same list node, button node, and scrollTop.
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.buttonByKey('tick:' + albums[10].id), tickBtn)
  assert.equal(tickList.scrollTop, 240)

  // 2. Single photo view album tick list on /
  const pf = albumsHarness({ path: '/', albums, photos: [p1] })
  await setImmediate()
  grid(pf.screen).children[0].querySelector('button').fire('click')
  const photoTick = pf.screen.buttonByKey('photo-album:' + albums[10].id)
  const photoTickList = photoTick.parentElement
  photoTickList.scrollTop = 180
  photoTick.fire('click')
  await setImmediate()
  assert.equal(pf.screen.buttonByKey('photo-album:' + albums[10].id), photoTick)
  assert.equal(photoTick.parentElement, photoTickList)
  assert.equal(photoTickList.scrollTop, 180)
  assert.equal(photoTick.attributes.get('aria-pressed'), 'true')

  pf.screen.tick(3000)
  await setImmediate()
  assert.equal(pf.screen.buttonByKey('photo-album:' + albums[10].id), photoTick)
  assert.equal(photoTickList.scrollTop, 180)
})

test('rework 1 (#4): 3 s refresh preserves focus in Albums list, detail, and picker, and restores by data-control when data changes', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const p1 = albumPhoto(1, 'shown', { albums: [a1] })
  const p2 = albumPhoto(2, 'shown', { albums: [] })
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }, { id: a2, name: 'Travel' }],
    photos: [p1, p2]
  })
  await setImmediate()

  // Overview: focus stays on exact same button across unchanged 3 s poll.
  const openA1 = f.screen.buttonByKey('open:' + a1)
  openA1.focus()
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.document.activeElement, openA1)

  // Overview: when server renames a2, rebuild restores focus by data-control to open:a1.
  f.getAlbums().find(a => a.id === a2).name = 'Trips'
  f.getAlbums().find(a => a.id === a2).version += 1
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.document.activeElement.dataset.control, 'open:' + a1)

  // Detail: focus stays across unchanged poll and restores on change.
  f.screen.buttonByKey('open:' + a1).fire('click')
  const rmP1 = f.screen.buttonByKey('album-remove-photo:' + p1.id)
  rmP1.focus()
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.document.activeElement, rmP1)
  f.getPhotos().find(p => p.id === p2.id).albums.push(a1)
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.document.activeElement.dataset.control, 'album-remove-photo:' + p1.id)

  // Picker: focus stays across unchanged poll and restores on library change.
  f.screen.buttonByKey('album-add-photos').fire('click')
  const pickP1 = f.screen.buttonByKey('pick:' + p1.id)
  pickP1.focus()
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.document.activeElement, pickP1)
  f.getPhotos().push(albumPhoto(3, 'shown', { albums: [] }))
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.document.activeElement.dataset.control, 'pick:' + p1.id)
})

test('rework 1 (#5): closing a dialog restores focus by data-control with preventScroll or nearest neighbor when removed', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const a3 = albumId(3)
  const f = albumsHarness({
    albums: [{ id: a1, name: 'First' }, { id: a2, name: 'Second' }, { id: a3, name: 'Third' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })]
  })
  await setImmediate()

  // Open Rename on a2; background poll renames a1 so the list rebuilds and detaches original opener.
  const renameBtn = f.screen.buttonByKey('rename:' + a2)
  renameBtn.fire('click')
  assert.equal(f.screen.dialog.open, true)
  f.getAlbums().find(a => a.id === a1).name = 'First Renamed'
  f.getAlbums().find(a => a.id === a1).version += 1
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(renameBtn.isConnected, false)

  // Closing the dialog finds the rebuilt rename:a2 button and focuses it with preventScroll: true.
  f.screen.button('Cancel', f.screen.dialog).fire('click')
  assert.equal(f.screen.document.activeElement.dataset.control, 'rename:' + a2)
  assert.equal(f.screen.document.activeElement.lastFocusOptions?.preventScroll, true)

  // Removing a2 focuses neighbor open:a3 with preventScroll: true, never h1.
  f.screen.buttonByKey('remove:' + a2).fire('click')
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.document.activeElement.dataset.control, 'open:' + a3)
  assert.equal(f.screen.document.activeElement.lastFocusOptions?.preventScroll, true)
})

test('rework 1 (#6): lost reply reconciles saved state across rename, TV choice, picker batches, and Add to album without blaming others', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const p1 = albumPhoto(1, 'shown', { albums: [a1] })
  const p2 = albumPhoto(2, 'shown', { albums: [] })

  // 1. Rename lost reply where server DID commit -> re-read confirms saved, never blames someone else.
  let loseRename = true
  const rf = albumsHarness({
    albums: [{ id: a1, name: 'Old Name' }],
    photos: [p1],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/albums/' + a1 + '/rename' && loseRename) {
        loseRename = false
        const target = h.albums.find(a => a.id === a1)
        target.name = data.name.trim()
        target.version += 1
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  rf.screen.buttonByKey('rename:' + a1).fire('click')
  const renameInput = rf.screen.dialog.querySelector('input')
  renameInput.value = 'New Name'
  renameInput.fire('input')
  rf.screen.dialog.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(rf.screen.dialog.open, false)
  assert.equal(rf.screen.notice.textContent, 'Album renamed.')
  assert.doesNotMatch(rf.screen.main.textContent, /Someone else/)

  // 2. TV choice lost reply where server DID commit -> re-read confirms saved, clears draft & error.
  let loseChoice = true
  const cf = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/tv-choice' && loseChoice) {
        loseChoice = false
        h.setChoice({ mode: data.mode, version: h.choice.version + 1 })
        h.albums.find(a => a.id === a1).onTv = true
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  cf.screen.buttonByKey('choice-albums').fire('click')
  cf.screen.buttonByKey('tick:' + a1).fire('click')
  cf.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.match(cf.screen.main.textContent, /Now showing Family\./)
  assert.doesNotMatch(cf.screen.main.textContent, /Someone else|Couldn’t confirm/)

  // 3. Picker batch lost reply with both add and remove -> server committed both, re-read prunes both directions and finishes.
  let losePick = true
  const pf = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1, p2],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/albums/' + a1 + '/photos' && losePick) {
        losePick = false
        for (const id of data.add) h.photos.find(p => p.id === id).albums.push(a1)
        for (const id of data.remove) {
          const item = h.photos.find(p => p.id === id)
          item.albums = item.albums.filter(x => x !== a1)
        }
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  pf.screen.buttonByKey('open:' + a1).fire('click')
  pf.screen.buttonByKey('album-add-photos').fire('click')
  pf.screen.buttonByKey('pick:' + p1.id).fire('click') // remove p1
  pf.screen.buttonByKey('pick:' + p2.id).fire('click') // add p2
  pf.screen.buttonByKey('pick-save').fire('click')
  await setImmediate()
  assert.equal(pf.screen.location.hash, '#album=' + a1)
  assert.equal(pf.screen.notice.textContent, 'Album updated.')
  assert.doesNotMatch(pf.screen.main.textContent, /not saved/)

  // 4. Picker lost reply when offline (re-read also fails) says "Couldn't confirm", not "not saved", and poll prunes both directions.
  let failReads = false
  const offlinePick = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1, p2],
    onRequest(reqPath) {
      if (reqPath === '/api/albums/' + a1 + '/photos') throw new TypeError('Load failed')
      if (reqPath === '/api/photos' && failReads) throw new TypeError('Load failed')
    }
  })
  await setImmediate()
  offlinePick.screen.buttonByKey('open:' + a1).fire('click')
  offlinePick.screen.buttonByKey('album-add-photos').fire('click')
  offlinePick.screen.buttonByKey('pick:' + p1.id).fire('click')
  offlinePick.screen.buttonByKey('pick:' + p2.id).fire('click')
  failReads = true
  offlinePick.screen.buttonByKey('pick-save').fire('click')
  await setImmediate()
  assert.match(offlinePick.screen.main.textContent, /Couldn’t confirm/)
  assert.doesNotMatch(offlinePick.screen.main.textContent, /not saved/)
  // Now server actually has both changes and connection comes back -> 3 s poll prunes both add and remove drafts.
  offlinePick.getPhotos().find(p => p.id === p1.id).albums = []
  offlinePick.getPhotos().find(p => p.id === p2.id).albums = [a1]
  failReads = false
  offlinePick.screen.tick(3000)
  await setImmediate()
  assert.equal(offlinePick.screen.buttonByKey('pick-save').disabled, true)
  assert.match(offlinePick.screen.main.textContent, /Tap photos to include/)

  // 5. Add to album dialog lost reply where server DID commit -> re-read confirms and closes dialog.
  let loseAdd = true
  const af = albumsHarness({
    path: '/',
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', onTv: true }, { id: a2, name: 'Holiday', onTv: false }],
    photos: [p1, { ...p2, state: 'hidden' }],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/albums/' + a1 + '/photos' && loseAdd) {
        loseAdd = false
        for (const id of data.add) h.photos.find(p => p.id === id).albums.push(a1)
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  af.screen.button('Hidden').fire('click')
  toggle(af.screen, p2).fire('click')
  await setImmediate()
  af.screen.button('Add to album', feedback(af.screen)).fire('click')
  af.screen.button('Family', af.screen.dialog).fire('click')
  af.screen.button('Save', af.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(af.screen.dialog.open, false)
  assert.equal(af.screen.notice.textContent, 'Albums updated.')
})

test('rework 1 (#7): old TV-choice draft stores baseVersion, warns with new choice on poll or reload, and blocks Apply until reviewed', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const photos = [albumPhoto(1, 'shown', { albums: [a1] }), albumPhoto(2, 'shown', { albums: [a2] })]
  const f = albumsHarness({
    choice: { mode: 'all', version: 1 },
    albums: [{ id: a1, name: 'Family' }, { id: a2, name: 'Travel' }],
    photos
  })
  await setImmediate()

  // Owner drafts Family on version 1.
  f.screen.buttonByKey('choice-albums').fire('click')
  f.screen.buttonByKey('tick:' + a1).fire('click')
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, false)

  // Another owner changes TV to Travel (version 2); 3 s poll arrives.
  f.setChoice({ mode: 'albums', version: 2 })
  f.getAlbums().find(a => a.id === a2).onTv = true
  f.screen.tick(3000)
  await setImmediate()

  // Apply MUST be disabled, new choice Travel MUST be shown, and Keep my draft must be offered.
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, true)
  assert.match(f.screen.main.textContent, /Someone else changed what the TV shows to Travel/)
  assert.equal(f.screen.buttonByKey('choice-keep-draft').hidden, false)

  // Reloading with the stale storage draft ALSO blocks Apply until reviewed.
  const reloaded = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', onTv: false }, { id: a2, name: 'Travel', onTv: true }],
    photos,
    storage: f.screen.storage
  })
  await setImmediate()
  assert.equal(reloaded.screen.buttonByKey('choice-apply').disabled, true)
  assert.match(reloaded.screen.main.textContent, /Someone else changed what the TV shows to Travel/)

  // Tapping Keep my draft acknowledges the change, re-enables Apply, and posts version 2.
  reloaded.screen.buttonByKey('choice-keep-draft').fire('click')
  assert.equal(reloaded.screen.buttonByKey('choice-apply').disabled, false)
  reloaded.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.equal(reloaded.screen.calls.filter(c => c.path === '/api/tv-choice').at(-1).data.version, 2)
  assert.equal(reloaded.getChoice().version, 3)
})

test('rework 1 (#8): Cancel and Escape are blocked while Do it anyway or Remove album is sending and button shows working state', async () => {
  const a1 = albumId(1)
  const aEmpty = albumId(2)
  let releaseChoice
  let releaseRemove
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Active', onTv: true }, { id: aEmpty, name: 'Empty', onTv: false }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/tv-choice' && data.allowEmpty) {
        return new Promise(resolve => {
          releaseChoice = () => {
            h.setChoice({ mode: 'albums', version: h.choice.version + 1 })
            h.albums.find(a => a.id === a1).onTv = false
            h.albums.find(a => a.id === aEmpty).onTv = true
            resolve(h.albumListPayload())
          }
        })
      }
      if (reqPath === '/api/albums/' + aEmpty + '/remove') {
        return new Promise(resolve => {
          releaseRemove = () => {
            h.setAlbums(h.albums.filter(a => a.id !== aEmpty))
            resolve(h.albumListPayload())
          }
        })
      }
    }
  })
  await setImmediate()

  // 1. Do it anyway: while sending, Cancel is disabled, Escape does not close, proceed says Applying…
  f.screen.buttonByKey('tick:' + a1).fire('click')
  f.screen.buttonByKey('tick:' + aEmpty).fire('click')
  f.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  const cancelBtn = f.screen.button('Cancel', f.screen.dialog)
  const proceedBtn = f.screen.button('Do it anyway', f.screen.dialog)
  proceedBtn.fire('click')
  assert.equal(cancelBtn.disabled, true)
  assert.equal(proceedBtn.disabled, true)
  assert.equal(proceedBtn.textContent, 'Applying…')
  cancelBtn.fire('click')
  f.screen.dialog.fire('cancel')
  assert.equal(f.screen.dialog.open, true)
  releaseChoice()
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)

  // 2. Remove album: while sending, Cancel is disabled, Escape does not close, button says Removing…
  f.screen.buttonByKey('remove:' + aEmpty).fire('click')
  const rmCancel = f.screen.button('Cancel', f.screen.dialog)
  const rmConfirm = f.screen.button('Remove album', f.screen.dialog)
  rmConfirm.fire('click')
  assert.equal(rmCancel.disabled, true)
  assert.equal(rmConfirm.disabled, true)
  assert.equal(rmConfirm.textContent, 'Removing…')
  rmCancel.fire('click')
  f.screen.dialog.fire('cancel')
  assert.equal(f.screen.dialog.open, true)
  releaseRemove()
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)
})

test('rework 1 (#9): 3 s photo poll does not rebuild upload rows when their text has not changed', async () => {
  const a1 = albumId(1)
  const pNew = albumPhoto(99, 'shown', { albums: [], plays: false, inRotation: false })
  const f = albumsHarness({
    path: '/',
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', onTv: true }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })]
  })
  await setImmediate()

  pickFiles(f.screen, [synthFile('stay-put.jpg')])
  await setImmediate()
  f.getPhotos().push(pNew)
  f.screen.uploads[0].respond(200, { photo: { id: pNew.id, state: 'shown', version: 1 } })
  await setImmediate()

  const row = uploadRows(f.screen)[0]
  const addBtn = f.screen.button('Add to album', row)
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(uploadRows(f.screen)[0], row)
  assert.equal(f.screen.button('Add to album', uploadRows(f.screen)[0]), addBtn)
  assert.equal(addBtn.isConnected, true)
})

test('rework 1 (#10): stale choice-changed after allowEmpty retries without allowEmpty first and skips re-asking when safe', async () => {
  const a1 = albumId(1)
  const p1 = albumPhoto(1, 'shown', { albums: [a1] })
  let staleFlip = true
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Active', onTv: true }],
    photos: [p1],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/albums/' + a1 + '/remove' && data.allowEmpty && staleFlip) {
        staleFlip = false
        // Another owner switched the TV to All photos, so removing Active no longer empties the TV.
        h.setChoice({ mode: 'all', version: 3 })
        return { status: 409, error: 'choice-changed', current: h.albumListPayload() }
      }
    }
  })
  await setImmediate()

  f.screen.buttonByKey('remove:' + a1).fire('click')
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await setImmediate()

  // Probed without allowEmpty, succeeded immediately, modal closed without re-asking!
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.getAlbums().length, 0)
  const calls = f.screen.calls.filter(c => c.path === '/api/albums/' + a1 + '/remove')
  assert.deepEqual(calls.map(c => Boolean(c.data.allowEmpty)), [false, true, false])
})

test('rework 1 (#11): photo filed into an album by someone else under Not in an album is marked In an album with accurate count', async () => {
  const a1 = albumId(1)
  const p1 = albumPhoto(1, 'shown', { albums: [] })
  const p2 = albumPhoto(2, 'shown', { albums: [] })
  const f = albumsHarness({
    path: '/',
    choice: { mode: 'all', version: 1 },
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1, p2]
  })
  await setImmediate()

  f.screen.button('Not in an album').fire('click')
  const countLine = f.screen.main.querySelectorAll('p').find(p => p.className === 'photo-count')
  assert.equal(countLine.textContent, '2 photos not in an album')

  // Another owner files p1 into Family -> 3 s poll marks tile 1 "In an album" and updates count to 1.
  f.getPhotos().find(p => p.id === p1.id).albums.push(a1)
  f.screen.tick(3000)
  await setImmediate()
  const tile1 = grid(f.screen).children[0]
  assert.equal(tile1.classes.has('photo-moved'), true)
  assert.match(tile1.textContent, /In an album/)
  assert.equal(countLine.textContent, '1 photo not in an album')

  // File p2 as well -> count says 0 photos not in an album while moved tiles remain visible.
  f.getPhotos().find(p => p.id === p2.id).albums.push(a1)
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(countLine.textContent, '0 photos not in an album')
})

test('rework 1 (#12): Back from an album restores overview scroll position', async () => {
  const albums = Array.from({ length: 30 }, (_, i) => ({ id: albumId(i + 1), name: 'Album ' + (i + 1) }))
  const f = albumsHarness({ albums, photos: [] })
  await setImmediate()

  f.screen.scroll(1250)
  assert.equal(f.screen.scrollY, 1250)
  f.screen.buttonByKey('open:' + albums[24].id).fire('click')
  assert.equal(f.screen.scrollY, 0)

  f.screen.buttonByKey('album-back').fire('click')
  assert.equal(f.screen.scrollY, 1250)
  assert.equal(f.screen.document.activeElement.dataset.control, 'open:' + albums[24].id)
})

test('rework 1 (#13): an upload hidden later uses its current Hidden state instead of saying because the TV is showing', async () => {
  const a1 = albumId(1)
  const pNew = albumPhoto(77, 'shown', { albums: [], plays: false, inRotation: false })
  const f = albumsHarness({
    path: '/',
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', onTv: true }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })]
  })
  await setImmediate()

  pickFiles(f.screen, [synthFile('later-hidden.jpg')])
  await setImmediate()
  f.getPhotos().push(pNew)
  f.screen.uploads[0].respond(200, { photo: { id: pNew.id, state: 'shown', version: 1 } })
  await setImmediate()
  assert.match(uploadRows(f.screen)[0].textContent, /Added\. Not playing, because the TV is showing Family\./)

  // Now hide the uploaded photo on server and let 3 s poll run.
  f.getPhotos().find(p => p.id === pNew.id).state = 'hidden'
  f.screen.tick(3000)
  await setImmediate()
  const rowText = uploadRows(f.screen)[0].textContent
  assert.match(rowText, /Received · Hidden/)
  assert.doesNotMatch(rowText, /because the TV is showing/)
  assert.equal(uploadRows(f.screen)[0].querySelectorAll('button').some(b => b.textContent === 'Add to album'), false)
})

test('rework 1 (#14): cancelling the empty question in Add to album reports what was already saved', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const aOther = albumId(3)
  const pTarget = albumPhoto(2, 'hidden', { albums: [a2], plays: false })
  const f = albumsHarness({
    path: '/',
    choice: { mode: 'albums', version: 2 },
    albums: [
      { id: a1, name: 'Archive', onTv: false },
      { id: a2, name: 'Featured', onTv: false },
      { id: aOther, name: 'Other', onTv: true }
    ],
    photos: [pTarget]
  })
  await setImmediate()

  // Restore pTarget (in Featured, while TV is showing Other) -> offers Add to album.
  f.screen.button('Hidden').fire('click')
  toggle(f.screen, pTarget).fire('click')
  await setImmediate()
  const addBtn = f.screen.button('Add to album', feedback(f.screen))
  // Open Add to album: pTarget is currently in Featured.
  addBtn.fire('click')
  assert.equal(f.screen.dialog.open, true)
  // Meanwhile TV switches to Featured (so pTarget is now the sole playing photo).
  f.getAlbums().find(a => a.id === aOther).onTv = false
  f.getAlbums().find(a => a.id === a2).onTv = true
  f.setChoice({ mode: 'albums', version: 3 })
  // Owner adds Archive and removes Featured, then taps Save.
  f.screen.button('Archive', f.screen.dialog).fire('click')
  f.screen.button('Featured', f.screen.dialog).fire('click')
  f.screen.button('Save', f.screen.dialog).fire('click')
  await setImmediate()
  // Add to Archive succeeded, removing from Featured triggered empty confirmation.
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /No photos would play/)
  f.screen.button('Cancel', f.screen.dialog).fire('click')
  await setImmediate()
  assert.match(feedback(f.screen).textContent, /Added to Archive\./)
  assert.match(feedback(f.screen).textContent, /Kept in Featured/)
})

test('rework 1 (#15): single copy of empty confirmation and album-name list, and no dead ternary check', () => {
  const controlSrc = readFileSync(new URL('./public/control.js', import.meta.url), 'utf8')
  assert.doesNotMatch(albumsScript, /function albumFormatNames\b/)
  assert.doesNotMatch(albumsScript, /function openEmptyConfirm\b/)
  assert.doesNotMatch(controlSrc, /node\('p', ''\)\.append \?/)
})

test('rework 1 (#16): photo picker places change summary, Cancel, and Save changes in a sticky bottom footer clear of the home bar', async () => {
  const a1 = albumId(1)
  const photos = Array.from({ length: 12 }, (_, i) => albumPhoto(i + 1, 'shown', { albums: [] }))
  const f = albumsHarness({ albums: [{ id: a1, name: 'Phone Album' }], photos })
  await setImmediate()

  f.screen.buttonByKey('open:' + a1).fire('click')
  f.screen.buttonByKey('album-add-photos').fire('click')
  f.screen.buttonByKey('pick:' + photos[0].id).fire('click')
  f.screen.buttonByKey('pick:' + photos[1].id).fire('click')

  const picker = f.screen.main.querySelectorAll('section').find(s => s.className?.includes('album-picker'))
  const footer = picker.lastChild
  assert.equal(footer.className, 'album-picker-footer')
  assert.match(footer.textContent, /2 to add/)
  assert.ok(f.screen.buttonByKey('pick-cancel'))
  assert.equal(footer.contains(f.screen.buttonByKey('pick-cancel')), true)
  assert.equal(footer.contains(f.screen.buttonByKey('pick-save')), true)

  const css = readFileSync(new URL('./public/control.css', import.meta.url), 'utf8')
  assert.match(css, /\.album-picker-footer\s*\{[^}]*position:\s*sticky/s)
  assert.match(css, /\.album-picker-footer\s*\{[^}]*env\(safe-area-inset-bottom/s)
})

// --- Photo review rework 1 regression tests (items 1–10) ---

test('review rework 1 (#1): tap never lands on a different photo, poll never swaps viewed photo, 700 ms post-load unsolicited guard, and 5 failed Skips return in one step', async () => {
  const [p1, p2, p3, p4, p5, p6] = Array.from({ length: 6 }, (_, i) => reviewItem(i + 1))
  const f = reviewHarness({ next: [p1, p2, p3] })
  await setImmediate()
  f.screen.button('From Immich (3)').fire('click')

  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')
  reviewStageImgs(f.screen)[0].fire('load')

  // Real order: finger goes down on #1 (even when 70 total photos are waiting!) -> poll sees another owner decided #1 -> finger lifts (click).
  const olderTen = Array.from({ length: 10 }, (_, i) => reviewItem(100 + i, { added: Date.UTC(2024, 10, 10 - i) }))
  const newest = reviewItem(1, { added: Date.UTC(2024, 10, 20) })
  const fBig = reviewHarness({ next: [newest, ...olderTen.slice(0, 9)], waitingTotal: 70 })
  await setImmediate()
  fBig.screen.button('From Immich (70)').fire('click')
  reviewStageImgs(fBig.screen)[0].fire('load')
  fBig.screen.buttonByKey('review-approve').fire('pointerdown')
  fBig.setWaiting(olderTen, 69)
  fBig.screen.tick(3000)
  await setImmediate()
  assert.equal(reviewStageImgs(fBig.screen)[0].src, '/api/review/' + newest.id + '/preview')
  assert.ok(fBig.screen.buttonByKey('review-next-photo'))
  fBig.screen.buttonByKey('review-approve').fire('click')
  assert.equal(fBig.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Real order: finger goes down on #1 -> poll sees another owner decided #1 -> finger lifts (click).
  approve.fire('pointerdown')
  f.setWaiting([p2, p3])
  f.screen.tick(3000)
  await setImmediate()
  // #1 MUST still be on screen (never swapped out by a poll), both buttons off, Next photo offered.
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p1.id + '/preview')
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')
  assert.match(reviewSection(f.screen).textContent, /Someone else already chose this one/)
  const nextBtn = f.screen.buttonByKey('review-next-photo')
  assert.ok(nextBtn)
  // Finger lifts: click MUST be ignored and send zero approve/skip requests.
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve') || c.path.endsWith('/skip')).length, 0)

  // Clicking "Next photo" advances cleanly to #2.
  nextBtn.fire('click')
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p2.id + '/preview')
  f.screen.tick(400)

  // Real order: pointerdown/keydown on #2, then an unsolicited refusal returns #1 before click -> click ignored AND 700 ms post-load guard holds.
  const held = new Map()
  const g = reviewHarness({
    next: [p1, p2, p3, p4, p5, p6],
    onRequest(reqPath) {
      if (reqPath.endsWith('/skip')) {
        const d = Promise.withResolvers()
        held.set(reqPath, d)
        return d.promise
      }
    }
  })
  await setImmediate()
  g.screen.button('From Immich (6)').fire('click')
  const gApprove = g.screen.buttonByKey('review-approve')
  const gSkip = g.screen.buttonByKey('review-skip')
  reviewStageImgs(g.screen)[0].fire('load')
  reviewPreloadImgs(g.screen)[0].fire('load')

  // Skip #1 (held in flight); #2 is now on screen.
  gSkip.fire('click')
  g.screen.tick(400)
  assert.equal(reviewStageImgs(g.screen)[0].src, '/api/review/' + p2.id + '/preview')

  // Finger goes down (and keydown Enter) on #2, THEN #1's Skip is refused bringing #1 back.
  gApprove.fire('pointerdown')
  held.get('/api/review/' + p1.id + '/skip').resolve({ status: 503, error: 'photo-checking' })
  await setImmediate()
  assert.equal(reviewStageImgs(g.screen)[0].src, '/api/review/' + p1.id + '/preview')
  // Finger lifts after swap: click MUST NOT approve #1!
  gApprove.fire('click')
  assert.equal(g.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Unsolicited guard: stays off BEFORE image load, stays off at 400 ms, unlocks at 700 ms AFTER image load.
  assert.equal(gApprove.attributes.get('aria-disabled'), 'true')
  assert.equal(gSkip.attributes.get('aria-disabled'), 'true')
  g.screen.tick(700) // 700 ms timer MUST NOT have been armed before image load!
  assert.equal(gApprove.attributes.get('aria-disabled'), 'true')
  assert.equal(gSkip.attributes.get('aria-disabled'), 'true')
  reviewStageImgs(g.screen)[0].fire('load')
  g.screen.tick(400) // 400 ms timer is NOT the unsolicited guard -> still locked!
  assert.equal(gApprove.attributes.get('aria-disabled'), 'true')
  gApprove.fire('click')
  assert.equal(g.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)
  g.screen.tick(700) // 700 ms after load -> now unlocked!
  assert.equal(gApprove.attributes.get('aria-disabled'), undefined)
  assert.equal(gSkip.attributes.get('aria-disabled'), undefined)

  // Keydown on #1 -> swap via refusal -> click ignored (prove keydown binding too).
  gSkip.fire('click')
  g.screen.tick(400)
  gApprove.fire('keydown', { key: 'Enter' })
  held.get('/api/review/' + p1.id + '/skip').resolve({ status: 503, error: 'photo-checking' })
  await setImmediate()
  reviewStageImgs(g.screen)[0].fire('load')
  g.screen.tick(700)
  gApprove.fire('click')
  assert.equal(g.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Five Skips on a hanging connection fail -> must NOT flick past one by one; bring back as ONE step with ONE message.
  held.clear()
  for (let i = 0; i < 5; i++) {
    gSkip.fire('click')
    g.screen.tick(400)
  }
  assert.equal(reviewStageImgs(g.screen)[0].src, '/api/review/' + p6.id + '/preview')
  // Fail the first 4 skips while the 5th is still pending: screen MUST stay on #6 (no flicking!).
  for (const item of [p1, p2, p3, p4]) {
    held.get('/api/review/' + item.id + '/skip').resolve({ status: 503, error: 'photo-checking' })
    await setImmediate()
    assert.equal(reviewStageImgs(g.screen)[0].src, '/api/review/' + p6.id + '/preview')
  }
  // 5th fails -> all 5 return in one step in original order (#1 on screen) with one message.
  held.get('/api/review/' + p5.id + '/skip').resolve({ status: 503, error: 'photo-checking' })
  await setImmediate()
  assert.equal(reviewStageImgs(g.screen)[0].src, '/api/review/' + p1.id + '/preview')
  assert.match(reviewSection(g.screen).textContent, /5 choices weren’t saved\. Returned to the queue\./)
})

test('review rework 1 (#2): recoverLostBack never claims Moved back when nothing was undone (worker finished, banner Undo, beyond 60 skipped)', async () => {
  // Case A: Undo in Just now after worker finished approving, reply lost -> uses handleBackConflict text, NEVER "Moved back".
  const p1 = reviewItem(1, { state: 'approving', version: 2, photo: null })
  const addedPhoto = { id: albumPhoto(80).id, state: 'shown', version: 1, plays: true, inRotation: true }
  const a = reviewHarness({
    recent: [p1],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + p1.id + '/back') {
        h.setRecent([{ ...p1, state: 'approved', version: 3, photo: addedPhoto }])
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  a.screen.button('From Immich').fire('click')
  a.screen.buttonByKey('recent:' + p1.id).fire('click')
  await setImmediate()
  assert.notEqual(a.screen.notice.textContent, 'Moved back to From Immich.')
  const rowsA = reviewSection(a.screen).querySelectorAll('li').filter(li => li.className === 'review-recent-item')
  assert.match(rowsA[0].textContent, /Already added to Hafa TV\./)
  assert.equal(a.screen.buttonByKey('recent:' + p1.id).textContent, 'Hide')

  // Case B: Undo in "Someone already approved" banner, request lost before reaching server -> "Couldn’t confirm that. Check Skipped."
  const [b1, b2] = [reviewItem(10), reviewItem(11)]
  const b = reviewHarness({
    next: [b1, b2],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + b1.id + '/skip') {
        h.setWaiting([b2])
        h.setApproving(1)
        return { status: 409, error: 'review-changed', current: { ...b1, state: 'approving', version: 2, photo: null } }
      }
      if (reqPath === '/api/review/' + b1.id + '/back') {
        // Request lost before reaching server; b1 is NOT in fresh.next or this device's recent.
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  b.screen.button('From Immich (2)').fire('click')
  b.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  b.screen.buttonByKey('review-banner-action').fire('click')
  await setImmediate()
  assert.notEqual(b.screen.notice.textContent, 'Moved back to From Immich.')
  const bannerB = reviewSection(b.screen).querySelectorAll('div').find(d => d.className === 'review-banner')
  assert.match(bannerB.textContent, /Couldn’t confirm that\. Check Skipped\./)

  // Case C: Bring back beyond the first 60 skipped, request lost before reaching server -> "Couldn’t confirm that. Check Skipped." AND keeps tile.
  const page1 = Array.from({ length: 60 }, (_, i) => reviewItem(100 + i, { state: 'skipped', version: 2 }))
  const page2 = Array.from({ length: 5 }, (_, i) => reviewItem(200 + i, { state: 'skipped', version: 2 }))
  const target = page2[4]
  const cursor = '1798099200000-' + reviewUuid(159)
  const c = reviewHarness({
    skippedPages: [{ items: page1, next: cursor }, { items: page2, next: null }],
    onRequest(reqPath) {
      if (reqPath === '/api/review/' + target.id + '/back') {
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  c.screen.button('Skipped').fire('click')
  await setImmediate()
  c.screen.buttonByKey('review-skipped-more').fire('click')
  await setImmediate()
  const skippedSec = c.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  assert.equal(skippedSec.querySelectorAll('article').length, 65)
  c.screen.buttonByKey('skipped-back:' + target.id).fire('click')
  await setImmediate()
  assert.notEqual(c.screen.notice.textContent, 'Moved back to From Immich.')
  assert.match(skippedSec.textContent, /Couldn’t confirm that\. Check Skipped\./)
  assert.equal(skippedSec.querySelectorAll('article').length, 65)
  assert.ok(c.screen.buttonByKey('skipped-back:' + target.id))
})

test('review rework 1 (#3): phone layout wrapper isolates sticky actions from Just now, moves Check now after Just now, and toggles review-immich-active', async () => {
  const f = reviewHarness({
    next: [reviewItem(1), reviewItem(2)],
    recent: [reviewItem(3, { state: 'skipped', version: 2 })]
  })
  await setImmediate()
  assert.equal(f.screen.document.body.classes.has('review-immich-active'), false)

  f.screen.button('From Immich (2)').fire('click')
  assert.equal(f.screen.document.body.classes.has('review-immich-active'), true)

  const section = reviewSection(f.screen)
  const viewport = section.querySelectorAll('div').find(d => d.className.includes('review-viewport'))
  const recent = section.querySelectorAll('section').find(s => s.classes.has('review-recent'))
  const footerCheck = f.screen.buttonByKey('review-check-footer')
  assert.ok(viewport)
  assert.ok(recent)
  assert.ok(footerCheck)
  // Sticky actions live inside viewport, and Just now lives OUTSIDE viewport so buttons never cover Just now.
  assert.equal(viewport.contains(f.screen.buttonByKey('review-skip')), true)
  assert.equal(viewport.contains(f.screen.buttonByKey('review-approve')), true)
  assert.equal(viewport.contains(recent), false)
  // Check now sits after Just now when the queue is active.
  const children = section.children
  assert.ok(children.indexOf(recent) < children.indexOf(footerCheck.parentElement))
  assert.equal(footerCheck.parentElement.hidden, false)

  // Leaving From Immich removes the body class so normal Photos heading returns.
  f.screen.button('Skipped').fire('click')
  assert.equal(f.screen.document.body.classes.has('review-immich-active'), false)

  const css = readFileSync(new URL('./public/control.css', import.meta.url), 'utf8')
  const controlSrc = readFileSync(new URL('./public/control.js', import.meta.url), 'utf8')
  assert.match(controlSrc, /heading photo-header/)
  assert.match(css, /body\.review-immich-active\s+\.photo-header/)
  assert.match(css, /\.review-actions\s*\{[^}]*position:\s*sticky/s)
  assert.match(css, /max-height:\s*460px/)
})

test('review rework 1 (#4): conflict banner includes that photo’s thumbnail and clears on state change or next decision', async () => {
  const [p1, p2, p3] = [reviewItem(1), reviewItem(2), reviewItem(3)]
  const f = reviewHarness({
    next: [p1, p2, p3],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + p1.id + '/skip') {
        h.setWaiting([p2, p3])
        h.setApproving(1)
        return { status: 409, error: 'review-changed', current: { ...p1, state: 'approving', version: 2, photo: null } }
      }
      if (reqPath === '/api/review/' + p2.id + '/approve') {
        h.setWaiting([p3])
        return { status: 409, error: 'review-changed', current: { ...p2, state: 'skipped', version: 2, photo: null } }
      }
    }
  })
  await setImmediate()
  f.screen.button('From Immich (3)').fire('click')

  const banner = () => reviewSection(f.screen).querySelectorAll('div').find(d => d.className === 'review-banner')
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, false)
  const thumb = banner().querySelector('img')
  assert.ok(thumb)
  assert.equal(thumb.src, '/api/review/' + p1.id + '/thumb')

  // State of p1 changes on poll (approving drops 1 -> 0): banner clears automatically.
  f.setApproving(0)
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(banner().hidden, true)

  // Next conflict banner for p2 clears on the next decision (p3 skip).
  f.screen.tick(400)
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, false)
  assert.equal(banner().querySelector('img').src, '/api/review/' + p2.id + '/thumb')
  f.screen.tick(400)
  f.screen.buttonByKey('review-skip').fire('click')
  assert.equal(banner().hidden, true)
})

test('review rework 1 (#5): failed preview retries every 30 s while visible, on immich ok, and when a failed preload reaches the front', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  const f = reviewHarness({ next: [p1, p2], immich: 'unreachable' })
  await setImmediate()
  f.screen.button('From Immich (2)').fire('click')

  // Fail both #1 (on stage) and #2 (preloaded).
  const firstImg1 = reviewStageImgs(f.screen)[0]
  const firstImg2 = reviewPreloadImgs(f.screen)[0]
  firstImg1.fire('error')
  firstImg2.fire('error')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen).length, 0)

  // While hidden, 30 s timer MUST NOT retry.
  f.screen.document.visibilityState = 'hidden'
  f.screen.event('visibilitychange')
  f.screen.tick(30000)
  assert.equal(reviewStageImgs(f.screen).length, 0)

  // Visible again: after 30 s, retries failed stage picture with a fresh <img>.
  f.screen.document.visibilityState = 'visible'
  f.screen.event('visibilitychange')
  f.screen.tick(30000)
  assert.equal(reviewStageImgs(f.screen).length, 1)
  const retriedImg1 = reviewStageImgs(f.screen)[0]
  assert.notEqual(retriedImg1, firstImg1)
  assert.equal(retriedImg1.src, '/api/review/' + p1.id + '/preview')

  // Fail #1 again, then bring immich back to 'ok' on poll -> retries immediately.
  retriedImg1.fire('error')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen).length, 0)
  f.setImmich('ok')
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen).length, 1)
  assert.notEqual(reviewStageImgs(f.screen)[0], retriedImg1)

  // Fail preloaded #2 again, then skip #1 -> #2 reaches the front and retries once automatically!
  const preload2 = reviewPreloadImgs(f.screen)[0]
  preload2.fire('error')
  await setImmediate()
  f.screen.buttonByKey('review-skip').fire('click')
  assert.equal(reviewStageImgs(f.screen).length, 1)
  assert.notEqual(reviewStageImgs(f.screen)[0], preload2)
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p2.id + '/preview')
})

test('review rework 1 (#6): slow connection drops stale re-check, clears wasnt-saved once recent shows photo decided, and says You instead of Someone on own 409', async () => {
  // Part A: late-arriving approval after lost reply -> poll sees it in recent, clears "wasn’t saved" and removes photo from queue.
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  let loseP1 = true
  const f = reviewHarness({
    next: [p1, p2],
    onRequest(reqPath) {
      if (reqPath === '/api/review/' + p1.id + '/approve' && loseP1) {
        loseP1 = false
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  f.screen.button('From Immich (2)').fire('click')
  reviewStageImgs(f.screen)[0].fire('load')
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  const banner = () => reviewSection(f.screen).querySelectorAll('div').find(d => d.className === 'review-banner')
  assert.match(banner().textContent, /wasn’t saved/)
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p1.id + '/preview')

  // Slow POST arrives late on server: next poll returns p1 in recent (version 2) and removed from next.
  f.setWaiting([p2])
  f.setApproving(1)
  f.setRecent([{ ...p1, state: 'approving', version: 2, photo: null }])
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(banner().hidden, true)
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p2.id + '/preview')

  // Part B: slow Approve lands late on server, user taps Skip before poll -> 409 says "You already approved" (NOT "Someone").
  const [q1, q2] = [reviewItem(20), reviewItem(21)]
  let q1Lost = true
  const g = reviewHarness({
    next: [q1, q2],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + q1.id + '/approve' && q1Lost) {
        q1Lost = false
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/review/' + q1.id + '/skip') {
        h.setWaiting([q2])
        h.setApproving(1)
        const current = { ...q1, state: 'approving', version: 2, photo: null }
        h.setRecent([current])
        return { status: 409, error: 'review-changed', current }
      }
    }
  })
  await setImmediate()
  g.screen.button('From Immich (2)').fire('click')
  reviewStageImgs(g.screen)[0].fire('load')
  g.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  reviewStageImgs(g.screen)[0].fire('load')
  g.screen.tick(700)
  g.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  const bannerG = reviewSection(g.screen).querySelectorAll('div').find(d => d.className === 'review-banner')
  assert.match(bannerG.textContent, /You already approved this photo\./)
  assert.doesNotMatch(bannerG.textContent, /Someone/)
})

test('review rework 1 (#6c): slow lost-reply re-check is dropped when writeEpoch changes before it finishes', async () => {
  const [r1, r2] = [reviewItem(30), reviewItem(31)]
  const recheck = Promise.withResolvers()
  let interceptRecheck = false
  let failR1 = true
  const h = reviewHarness({
    next: [r1, r2],
    onRequest(reqPath, _data, state) {
      if (reqPath === '/api/review/' + r1.id + '/skip' && failR1) {
        failR1 = false
        interceptRecheck = true
        // Server actually saved r1, but our re-check will resolve late with a stale snapshot!
        state.setWaiting([r2])
        state.setRecent([{ ...r1, state: 'skipped', version: 2, photo: null }])
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/review' && interceptRecheck) {
        interceptRecheck = false
        return recheck.promise
      }
    }
  })
  await setImmediate()
  h.screen.button('From Immich (2)').fire('click')
  h.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  // User skips r2 successfully -> writeEpoch increments.
  h.screen.tick(400)
  h.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  // Stale re-check resolves saying r1 is still waiting -> MUST be dropped (no "wasn’t saved", r1 not put back on screen).
  recheck.resolve({ immich: 'ok', paused: null, checking: false, waiting: 2, approving: 0, next: [r1, r2], recent: [] })
  await setImmediate()
  const banner = reviewSection(h.screen).querySelectorAll('div').find(d => d.className === 'review-banner')
  assert.equal(banner.hidden, true)
  assert.equal(reviewStageImgs(h.screen).length, 0)
})

test('review rework 1 (#7): failed Undo or Hide in Just now reports in that row, not in the top banner', async () => {
  const r1 = reviewItem(1, { state: 'skipped', version: 2, photo: null })
  const pShown = { id: albumPhoto(70).id, state: 'shown', version: 1, plays: true, inRotation: true }
  const r2 = reviewItem(2, { state: 'approved', version: 3, photo: pShown })
  const f = reviewHarness({
    next: [reviewItem(3)],
    recent: [r1, r2],
    onRequest(reqPath) {
      if (reqPath === '/api/review/' + r1.id + '/back') return { status: 503, error: 'photo-checking' }
      if (reqPath === '/api/photos/' + pShown.id + '/hide') return { status: 503, error: 'photo-checking' }
    }
  })
  await setImmediate()
  f.screen.button('From Immich (1)').fire('click')

  const banner = reviewSection(f.screen).querySelectorAll('div').find(d => d.className === 'review-banner')
  const rows = () => reviewSection(f.screen).querySelectorAll('li').filter(li => li.className === 'review-recent-item')

  f.screen.buttonByKey('recent:' + r1.id).fire('click')
  await setImmediate()
  assert.equal(banner.hidden, true)
  assert.match(rows()[0].textContent, /Still updating the TV/)

  f.screen.buttonByKey('recent:' + r2.id).fire('click')
  await setImmediate()
  assert.equal(banner.hidden, true)
  assert.match(rows()[1].textContent, /Still updating the TV/)
})

test('review rework 1 (#8): keyboard focus never drops to body after Skip, Approve, Undo, or last photo', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  const r1 = reviewItem(10, { state: 'skipped', version: 2 })
  const r2 = reviewItem(11, { state: 'skipped', version: 2 })
  const f = reviewHarness({ next: [p1, p2], recent: [r1, r2] })
  await setImmediate()
  f.screen.button('From Immich (2)').fire('click')

  const skip = f.screen.buttonByKey('review-skip')
  const approve = f.screen.buttonByKey('review-approve')
  reviewStageImgs(f.screen)[0].fire('load')
  reviewPreloadImgs(f.screen)[0].fire('load')

  // Focus Skip -> click -> focus MUST stay on Skip (aria-disabled, not disabled).
  skip.focus()
  skip.fire('click')
  assert.equal(f.screen.document.activeElement, skip)
  assert.equal(skip.disabled, undefined)
  assert.equal(skip.attributes.get('aria-disabled'), 'true')
  await setImmediate()
  f.screen.tick(400)

  // Focus Approve on the LAST photo -> click -> card hides, focus moves sensibly (NOT document.body).
  approve.focus()
  approve.fire('click')
  assert.notEqual(f.screen.document.activeElement, f.screen.document.body)
  assert.notEqual(f.screen.document.activeElement, null)
  await setImmediate()

  // Focus Undo on first Just now row -> click -> row disappears, focus moves to remaining row's Undo button.
  const undo1 = f.screen.buttonByKey('recent:' + r1.id)
  undo1.focus()
  undo1.fire('click')
  await setImmediate()
  assert.equal(f.screen.document.activeElement, f.screen.buttonByKey('recent:' + r2.id))
})

test('review rework 1 (#9): failed small thumbs in Just now and Skipped retry when tab opens and when immich returns to ok', async () => {
  const r1 = reviewItem(1, { state: 'skipped', version: 2 })
  const s1 = reviewItem(2, { state: 'skipped', version: 2 })
  const f = reviewHarness({
    immich: 'unreachable',
    recent: [r1],
    skippedPages: [{ items: [s1], next: null }]
  })
  await setImmediate()
  f.screen.button('From Immich').fire('click')

  const recentRow = () => reviewSection(f.screen).querySelectorAll('li').find(li => li.className === 'review-recent-item')
  const origRecentImg = recentRow().querySelector('img')
  origRecentImg.fire('error')
  assert.equal(recentRow().querySelector('img'), undefined)

  // Switching to Skipped and failing its thumb, then switching back to From Immich retries Just now's failed thumb!
  f.screen.button('Skipped').fire('click')
  await setImmediate()
  const skippedSec = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  const firstTile = () => skippedSec.querySelectorAll('article')[0]
  const origSkippedImg = firstTile().querySelector('img')
  origSkippedImg.fire('error')
  assert.equal(firstTile().querySelector('img'), undefined)

  f.screen.button('From Immich').fire('click')
  assert.ok(recentRow().querySelector('img'))
  assert.notEqual(recentRow().querySelector('img'), origRecentImg)

  // Returning to Skipped retries Skipped's failed thumb!
  f.screen.button('Skipped').fire('click')
  await setImmediate()
  assert.ok(firstTile().querySelector('img'))
  assert.notEqual(firstTile().querySelector('img'), origSkippedImg)

  // Fail both again, then bring immich back to ok -> both retry!
  firstTile().querySelector('img').fire('error')
  f.screen.button('From Immich').fire('click')
  recentRow().querySelector('img').fire('error')
  assert.equal(recentRow().querySelector('img'), undefined)
  f.setImmich('ok')
  f.screen.tick(3000)
  await setImmediate()
  assert.ok(recentRow().querySelector('img'))
  f.screen.button('Skipped').fire('click')
  await setImmediate()
  assert.ok(firstTile().querySelector('img'))
})

test('review rework 1 (#10): leaving Skipped preserves pages opened with Show more and merges new skipped items at the top', async () => {
  const page1 = Array.from({ length: 60 }, (_, i) => reviewItem(100 + i, { state: 'skipped', version: 2 }))
  const page2 = Array.from({ length: 5 }, (_, i) => reviewItem(200 + i, { state: 'skipped', version: 2 }))
  const newlySkipped = reviewItem(999, { state: 'skipped', version: 2 })
  const cursor = '1798099200000-' + reviewUuid(159)
  let returnNewHead = false
  const f = reviewHarness({
    skippedPages: [{ items: page1, next: cursor }, { items: page2, next: null }],
    onRequest(reqPath) {
      if (reqPath === '/api/review/skipped' && returnNewHead) {
        return { items: [newlySkipped, ...page1.slice(0, 59)], next: cursor }
      }
    }
  })
  await setImmediate()
  f.screen.button('Skipped').fire('click')
  await setImmediate()
  f.screen.buttonByKey('review-skipped-more').fire('click')
  await setImmediate()
  const skippedSec = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  assert.equal(skippedSec.querySelectorAll('article').length, 65)

  // Leave Skipped, a new photo is skipped, return to Skipped -> page 2 MUST stay loaded (66 total)!
  f.screen.button('From Immich').fire('click')
  returnNewHead = true
  f.screen.button('Skipped').fire('click')
  await setImmediate()
  assert.equal(skippedSec.querySelectorAll('article').length, 66)
  assert.ok(f.screen.buttonByKey('skipped-back:' + newlySkipped.id))
  assert.ok(f.screen.buttonByKey('skipped-back:' + page2[4].id))
})

function tvActionsPage({
  role = owner,
  tvAvailable = true,
  tvState = {},
  stateAge = 0,
  canPause = role.role === 'owner',
  storage,
  onTvRequest
} = {}) {
  let settings = {
    seconds: 8,
    secondsVersion: 1,
    message: null,
    messageVersion: 1,
    published: true,
    serverTime: Date.parse('2026-12-23T04:00:00Z')
  }
  let available = tvAvailable
  let age = stateAge
  let pauseCapable = canPause
  let state = {
    reading: { on: 'hafaTV', app: null, age: 100 },
    live: true,
    busy: false,
    actions: ['return', 'YouTube', 'Disney+', 'Netflix', 'Hulu', 'Peacock'],
    pause: null,
    last: null,
    ...tvState
  }
  let ticketCounter = 0
  const nextId = () => (++ticketCounter).toString(16).padStart(32, '0')
  const screen = page('/tv', (path, data) => {
    if (path === '/api/session') return role
    if (path === '/api/settings') {
      return role.role === 'owner'
        ? structuredClone(settings)
        : (({ seconds: _s, secondsVersion: _sv, ...rest }) => structuredClone(rest))(settings)
    }
    if (path === '/api/settings/message') {
      settings = { ...settings, message: { text: data.text.trim(), until: settings.serverTime + 3_600_000 }, messageVersion: settings.messageVersion + 1 }
      return structuredClone(settings)
    }
    if (path === '/api/settings/speed') {
      settings = { ...settings, seconds: data.seconds, secondsVersion: settings.secondsVersion + 1 }
      return structuredClone(settings)
    }
    if (onTvRequest) {
      const override = onTvRequest(path, data, { state, available, age, nextId })
      if (override !== undefined) return override
    }
    if (path === '/api/tv') {
      return available
        ? { available: true, stateAge: age, canPause: pauseCapable, state: structuredClone(state) }
        : { available: false, state: null, canPause: pauseCapable }
    }
    if (path === '/api/tv/open' || path === '/api/tv/return') {
      const what = path === '/api/tv/return' ? 'return' : data.app
      const id = nextId()
      const question = !(state.reading.on === 'hafaTV' && state.live)
      return { ticket: { id, what, question, on: state.reading.on, app: state.reading.app, left: 15_000 } }
    }
    if (path === '/api/tv/go') {
      const result = { id: data.ticket, what: 'YouTube', outcome: 'working', pauseEnded: false, age: 0 }
      state.last = result
      state.busy = true
      return { result }
    }
    if (path === '/api/tv/pause') {
      state.pause = { left: data.minutes * 60_000 }
      return { pause: structuredClone(state.pause) }
    }
    if (path === '/api/tv/resume') {
      state.pause = null
      return { pause: null }
    }
    assert.fail('unexpected request: ' + path)
  }, storage)
  return {
    screen,
    getState: () => state,
    setTv(patch) { state = { ...state, ...patch } },
    setAvailable(flag) { available = flag },
    setAge(ms) { age = ms },
    setCanPause(flag) { pauseCapable = flag }
  }
}

test('TV page shows every section 7 on-now, can’t-act, empty, stale and unavailable text while speed and message keep working', async () => {
  const cases = [
    [{ reading: { on: 'hafaTV', app: null, age: 100 }, live: true, busy: false }, 'Hafa TV is on.'],
    [{ reading: { on: 'app', app: 'Netflix', age: 100 }, live: false, busy: false }, 'Netflix is on.'],
    [{ reading: { on: 'web', app: null, age: 100 }, live: false, busy: false }, "Hafa TV or Jellyfin is on. The TV can't say which."],
    [{ reading: { on: 'vizioHome', app: null, age: 100 }, live: false, busy: false }, 'The TV is on its own home screen.'],
    [{ reading: { on: 'unknown', app: null, age: 100 }, live: false, busy: false }, "The TV is on. We can't tell what's showing."],
    [{ reading: { on: 'off', app: null, age: 100 }, live: false, busy: false }, 'The TV is off. Turn it on with the TV remote.'],
    [{ reading: { on: 'otherInput', app: null, age: 100 }, live: false, busy: false }, 'The TV is on another input. Switch it back with the TV remote.'],
    [{ reading: { on: 'unreachable', app: null, age: null }, live: false, busy: false }, "Can't reach the TV. Trying again."],
    [{ reading: { on: 'needsPairing', app: null, age: null }, live: false, busy: false }, "The TV needs pairing again. That's done on the Mac mini."],
    [{ reading: { on: 'hafaTV', app: null, age: 100 }, live: true, busy: true }, 'The TV is busy. Try again in a few seconds.'],
    [{ reading: { on: 'hafaTV', app: null, age: 5_001 }, live: true, busy: false }, "Can't tell what's on right now."]
  ]
  const f = tvActionsPage()
  await setImmediate()
  assert.match(f.screen.main.textContent, /Open Jellyfin with the TV remote\./)
  assert.ok(f.screen.buttonByKey('tv-return'))
  assert.equal(f.screen.buttonByKey('tv-return').textContent, 'Back to Hafa TV')

  for (const [patch, expected] of cases) {
    f.setTv(patch)
    f.screen.tick(1000)
    await setImmediate()
    const onNow = f.screen.main.querySelectorAll('p').find(p => p.className === 'tv-on-now')
    assert.equal(onNow.textContent, expected)
  }

  // Empty actions shows the exact section 11 / brief message.
  f.setTv({ reading: { on: 'hafaTV', app: null, age: 100 }, live: true, busy: false, actions: [] })
  f.screen.tick(1000)
  await setImmediate()
  assert.match(f.screen.main.textContent, /No TV actions are ready yet\. Use the TV remote\./)

  // Old state (> 5 s old) or unavailable TV service shows exact notice while speed and message still work!
  f.setTv({ actions: ['return', 'YouTube'] })
  f.setAge(0)
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(5_001)
  f.setAvailable(false)
  f.screen.tick(1000)
  await setImmediate()
  const onNow = f.screen.main.querySelectorAll('p').find(p => p.className === 'tv-on-now')
  assert.equal(onNow.textContent, "The TV service isn't answering. Photos and messages still work.")

  const textarea = f.screen.main.querySelector('textarea')
  textarea.value = 'Dinner at 6'
  textarea.fire('input')
  f.screen.advance(600)
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.match(f.screen.main.textContent, /Dinner at 6/)
  f.screen.advance(600)
  f.screen.button('30s').fire('click')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  assert.match(f.screen.main.textContent, /30 seconds per photo/)
})

test('TV page renders every refusal word and every outcome word including pauseEnded suffix', async () => {
  const refusals = [
    ['busy', 'The TV is busy. Try again in a few seconds.', { busy: true }],
    ['off', 'The TV is off. Turn it on with the TV remote.', { reading: { on: 'off', app: null, age: 10 }, busy: false }],
    ['otherInput', 'The TV is on another input. Switch it back with the TV remote.', { reading: { on: 'otherInput', app: null, age: 10 }, busy: false }],
    ['unreachable', "Can't reach the TV. Trying again.", { reading: { on: 'unreachable', app: null, age: null }, busy: false }],
    ['needsPairing', "The TV needs pairing again. That's done on the Mac mini.", { reading: { on: 'needsPairing', app: null, age: null }, busy: false }],
    ['alreadyOpen', 'Already open.', { reading: { on: 'app', app: 'YouTube', age: 10 }, live: false, busy: false }],
    ['notListed', "That action isn't ready yet. Use the TV remote.", { reading: { on: 'hafaTV', app: null, age: 10 }, actions: ['return', 'Netflix'], busy: false }],
    ['tooSoon', 'Wait a moment and try again.', { reading: { on: 'hafaTV', app: null, age: 10 }, actions: ['return', 'YouTube'], busy: false }],
    ['failed', "Couldn't send it. Nothing was sent.", { reading: { on: 'hafaTV', app: null, age: 10 }, actions: ['return', 'YouTube'], busy: false }]
  ]
  let mode = null
  const f = tvActionsPage({
    onTvRequest(path, data) {
      if (path === '/api/tv/open' && mode?.kind === 'refuse') {
        f.setTv(mode.afterState)
        return { refused: mode.why }
      }
      if (path === '/api/tv/open' && mode?.kind === 'outcome') {
        return { ticket: { id: mode.id, what: mode.what, question: false, on: 'hafaTV', app: null, left: 15_000 } }
      }
      if (path === '/api/tv/return' && mode?.kind === 'outcome') {
        return { ticket: { id: mode.id, what: 'return', question: false, on: 'hafaTV', app: null, left: 15_000 } }
      }
      if (path === '/api/tv/go' && mode?.kind === 'outcome') {
        if (mode.afterState) f.setTv(mode.afterState)
        return {
          result: {
            id: data.ticket,
            what: mode.outcome === 'mayHaveSent' ? null : mode.what,
            outcome: mode.outcome,
            pauseEnded: mode.pauseEnded,
            age: 10
          }
        }
      }
    }
  })
  await setImmediate()
  const feedbackEl = () => f.screen.main.querySelectorAll('p').find(p => p.className?.includes('tv-action-feedback'))

  for (const [why, expected, afterState] of refusals) {
    f.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, actions: ['return', 'YouTube', 'Netflix'] })
    f.screen.tick(1000)
    await setImmediate()
    f.screen.advance(600)
    mode = { kind: 'refuse', why, afterState }
    f.screen.buttonByKey('tv-app:YouTube').fire('click')
    await setImmediate()
    assert.equal(feedbackEl().textContent, expected, why)
  }

  const outcomes = [
    ['YouTube', 'opened', false, 'YouTube is open.', { reading: { on: 'app', app: 'YouTube', age: 10 }, live: false, busy: false }],
    ['return', 'alreadyLive', false, 'Hafa TV is on.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false }],
    ['return', 'throughHome', false, 'Going through Vizio Home. Hafa TV opens next.', { reading: { on: 'vizioHome', app: null, age: 10 }, live: false, busy: false }],
    ['YouTube', 'unconfirmed', false, 'Sent to the TV, not confirmed. Look at the TV before trying again.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: { id: (103).toString(16).padStart(32, '0'), what: 'YouTube', outcome: 'unconfirmed', pauseEnded: false, age: 10 } }],
    ['YouTube', 'changed', false, 'The TV changed first. Nothing was sent.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['YouTube', 'expired', false, 'That question ran out. Nothing was sent.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['YouTube', 'notSent', false, "Couldn't send it. Nothing was sent.", { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['YouTube', 'busy', false, 'The TV is busy. Try again in a few seconds.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: true, last: null }],
    ['YouTube', 'mayHaveSent', false, 'This may have been sent. Look at the TV before trying again.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['return', 'changed', true, 'The TV changed first. Nothing was sent. The pause is over.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['return', 'notSent', true, "Couldn't send it. Nothing was sent. The pause is over.", { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }]
  ]
  for (let i = 0; i < outcomes.length; i++) {
    const [what, outcome, pauseEnded, expected, afterState] = outcomes[i]
    f.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, actions: ['return', 'YouTube', 'Netflix'], last: null })
    f.screen.tick(1000)
    await setImmediate()
    f.screen.advance(600)
    mode = { kind: 'outcome', id: (i + 100).toString(16).padStart(32, '0'), what, outcome, pauseEnded, afterState }
    const btn = what === 'return' ? f.screen.buttonByKey('tv-return') : f.screen.buttonByKey('tv-app:' + what)
    btn.fire('click')
    await setImmediate()
    assert.equal(feedbackEl().textContent, expected, `${what}:${outcome}:${pauseEnded}`)
  }
})

test('TV question disables Switch 2 s early; Cancel, Back, Escape, reload and pagehide throw ticket away; no Cancel after go', async () => {
  const f = tvActionsPage({
    tvState: { reading: { on: 'app', app: 'Netflix', age: 100 }, live: false }
  })
  await setImmediate()

  // 1. Tap YouTube -> question opens with exact wording, Switch goes off at 13,000 ms (2 s before 15 s).
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /Someone may be watching\. Switch the TV to YouTube, whatever is on now\?/)
  assert.match(f.screen.dialog.textContent, /On now: Netflix/)
  const switchBtn = f.screen.button('Switch', f.screen.dialog)
  assert.equal(switchBtn.disabled, false)
  assert.equal(switchBtn.hidden, false)

  f.screen.advance(13_000)
  f.screen.tick(13_000)
  assert.equal(switchBtn.disabled, true)
  assert.equal(switchBtn.hidden, true)
  assert.match(f.screen.dialog.textContent, /That question ran out\. Nothing was sent\./)
  switchBtn.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/go').length, 0)
  f.screen.button('Cancel', f.screen.dialog).fire('click')
  assert.equal(f.screen.dialog.open, false)
  f.screen.tick(1000)
  await setImmediate()

  // 2. Back discards the ticket.
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  assert.equal(f.screen.location.hash, '#confirm')
  f.screen.history.back()
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/go').length, 0)

  // 3. Escape (dialog cancel) discards the ticket.
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  f.screen.dialog.fire('cancel')
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/go').length, 0)

  // 4. Reload / pagehide discards the ticket (not saved to sessionStorage).
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  f.screen.event('pagehide')
  assert.equal(f.screen.dialog.open, false)
  const reloaded = tvActionsPage({
    tvState: { reading: { on: 'app', app: 'Netflix', age: 100 }, live: false },
    storage: f.screen.storage
  })
  await setImmediate()
  assert.equal(Boolean(reloaded.screen.dialog.open), false)
  assert.equal(reloaded.screen.calls.filter(c => c.path === '/api/tv/go').length, 0)

  // 5. Tapping Switch closes the dialog (no Cancel after go) and waits for daemon confirmation before saying opened.
  reloaded.screen.advance(600)
  reloaded.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  reloaded.screen.advance(600)
  reloaded.screen.button('Switch', reloaded.screen.dialog).fire('click')
  assert.equal(Boolean(reloaded.screen.dialog.open), false)
  assert.equal(reloaded.screen.main.querySelectorAll('button').some(b => b.textContent === 'Cancel'), false)
  await setImmediate()
  assert.match(reloaded.screen.main.textContent, /Opening YouTube…/)
  assert.doesNotMatch(reloaded.screen.main.textContent, /YouTube is open\./)

  reloaded.setTv({
    busy: false,
    reading: { on: 'app', app: 'YouTube', age: 10 },
    last: { ...reloaded.getState().last, outcome: 'opened', age: 10 }
  })
  reloaded.screen.tick(1000)
  await setImmediate()
  assert.match(reloaded.screen.main.textContent, /YouTube is open\./)
})

test('TV lost replies cut after and before send never send twice and never blame someone else', async () => {
  // Case A: reply cut AFTER go reached the daemon -> reads result by ID from state with 0 retries of go!
  let goCallsA = 0
  let savedIdA = null
  const a = tvActionsPage({
    onTvRequest(path, data, { state }) {
      if (path === '/api/tv/go') {
        goCallsA += 1
        savedIdA = data.ticket
        state.reading = { on: 'app', app: 'YouTube', age: 10 }
        state.live = false
        state.last = { id: data.ticket, what: 'YouTube', outcome: 'opened', pauseEnded: false, age: 10 }
        state.busy = false
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  a.screen.advance(600)
  a.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(goCallsA, 1)
  assert.ok(savedIdA)
  assert.match(a.screen.main.textContent, /YouTube is open\./)
  assert.doesNotMatch(a.screen.main.textContent, /someone else/i)
  assert.equal(a.screen.calls.filter(c => c.path === '/api/tv/open').length, 1)
  assert.equal(a.screen.calls.filter(c => c.path === '/api/tv/go').length, 1)

  // Case B: reply cut BEFORE go reached the daemon -> checks state, then checks once with same ticket ID (at most 1 send).
  let goCallsB = 0
  let sendsB = 0
  const b = tvActionsPage({
    onTvRequest(path, data, { state }) {
      if (path === '/api/tv/go') {
        goCallsB += 1
        if (goCallsB === 1) throw new TypeError('Load failed') // cut before reaching server
        sendsB += 1
        const result = { id: data.ticket, what: 'YouTube', outcome: 'opened', pauseEnded: false, age: 0 }
        state.reading = { on: 'app', app: 'YouTube', age: 0 }
        state.live = false
        state.last = result
        return { result }
      }
    }
  })
  await setImmediate()
  b.screen.advance(600)
  b.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(sendsB, 1)
  assert.equal(b.screen.calls.filter(c => c.path === '/api/tv/open').length, 1)
  assert.equal(b.screen.calls.filter(c => c.path === '/api/tv/go').length, 2)
  assert.match(b.screen.main.textContent, /YouTube is open\./)
  assert.doesNotMatch(b.screen.main.textContent, /someone else/i)

  // Case C: reply cut during ask -> nothing was sent, never calls go.
  const c = tvActionsPage({
    onTvRequest(path) {
      if (path === '/api/tv/open') throw new TypeError('Load failed')
    }
  })
  await setImmediate()
  c.screen.advance(600)
  c.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.match(c.screen.main.textContent, /Couldn't reach Hafa TV\. Nothing was sent\./)
  assert.equal(c.screen.calls.filter(call => call.path === '/api/tv/go').length, 0)
})

test('TV page avoids the four mistakes and long-press races, and handles reload at working and unconfirmed', async () => {
  // 1. Acting after an await: if page stops while ask (question: false) is in flight, NEVER call go!
  const askDeferred = Promise.withResolvers()
  const f1 = tvActionsPage({
    onTvRequest(path) {
      if (path === '/api/tv/open') return askDeferred.promise
    }
  })
  await setImmediate()
  f1.screen.advance(600)
  f1.screen.buttonByKey('tv-app:YouTube').fire('click')
  f1.screen.event('pagehide')
  askDeferred.resolve({ ticket: { id: 'a'.repeat(32), what: 'YouTube', question: false, on: 'hafaTV', app: null, left: 15_000 } })
  await setImmediate()
  assert.equal(f1.screen.calls.filter(c => c.path === '/api/tv/go').length, 0)

  // 2. 1-second polling preserves DOM buttons, focus, and scroll without rebuilding.
  const f2 = tvActionsPage()
  await setImmediate()
  f2.screen.advance(600)
  const ytBtn = f2.screen.buttonByKey('tv-app:YouTube')
  const nfBtn = f2.screen.buttonByKey('tv-app:Netflix')
  ytBtn.focus()
  f2.screen.scroll(420)
  for (let i = 0; i < 3; i++) {
    f2.screen.tick(1000)
    await setImmediate()
  }
  assert.equal(f2.screen.buttonByKey('tv-app:YouTube'), ytBtn)
  assert.equal(f2.screen.document.activeElement, ytBtn)
  assert.equal(f2.screen.scrollY, 420)

  // 3. Long press: pointerdown on YouTube, click lands on Netflix -> ignored (0 open calls)!
  ytBtn.fire('pointerdown')
  nfBtn.fire('click')
  await setImmediate()
  assert.equal(f2.screen.calls.filter(c => c.path === '/api/tv/open').length, 0)

  // 4. Reload during working shows TV busy on-now (does NOT claim another action as yours); reload during unconfirmed shows unconfirmed.
  const workId = 'b'.repeat(32)
  const f3 = tvActionsPage({
    tvState: {
      busy: true,
      last: { id: workId, what: 'Disney+', outcome: 'working', pauseEnded: false, age: 500 }
    }
  })
  await setImmediate()
  assert.match(f3.screen.main.textContent, /The TV is busy\. Try again in a few seconds\./)
  assert.doesNotMatch(f3.screen.main.textContent, /Opening Disney\+…/)
  f3.setTv({
    busy: false,
    reading: { on: 'app', app: 'Disney+', age: 10 },
    last: { id: workId, what: 'Disney+', outcome: 'opened', pauseEnded: false, age: 1500 }
  })
  f3.screen.tick(1000)
  await setImmediate()
  assert.match(f3.screen.main.textContent, /Disney\+ is on\./)
  assert.doesNotMatch(f3.screen.main.textContent, /Disney\+ is open\./)

  const unconfId = 'c'.repeat(32)
  const f4 = tvActionsPage({
    tvState: {
      last: { id: unconfId, what: 'Hulu', outcome: 'unconfirmed', pauseEnded: false, age: 120_000 }
    }
  })
  await setImmediate()
  assert.match(f4.screen.main.textContent, /Sent to the TV, not confirmed\. Look at the TV before trying again\./)

  // 5. A stale pre-go cached state right after go returns working does NOT wipe working,
  //    and once opened settles, turning the TV off clears the stale "opened" line.
  let stalePolls = 1
  const f5 = tvActionsPage({
    onTvRequest(path, data, { state }) {
      if (path === '/api/tv' && stalePolls > 0 && state.last) {
        stalePolls -= 1
        return {
          available: true, stateAge: 200, canPause: true,
          state: { ...structuredClone(state), busy: false, last: null }
        }
      }
    }
  })
  await setImmediate()
  f5.screen.advance(600)
  f5.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.match(f5.screen.main.textContent, /Opening YouTube…/)
  f5.setTv({
    busy: false,
    reading: { on: 'app', app: 'YouTube', age: 20 },
    last: { ...f5.getState().last, outcome: 'opened', age: 20 }
  })
  f5.screen.tick(1000)
  await setImmediate()
  assert.match(f5.screen.main.textContent, /YouTube is open\./)
  f5.setTv({ reading: { on: 'off', app: null, age: 20 } })
  f5.screen.tick(1000)
  await setImmediate()
  assert.doesNotMatch(f5.screen.main.textContent, /YouTube is open\./)
})

test('TV pause controls are owner-only, show 42 minutes wording, resume cleanly, and hide on downgrade to member', async () => {
  const ownerPage = tvActionsPage({
    tvState: { pause: { left: 42 * 60_000 } }
  })
  await setImmediate()
  assert.match(ownerPage.screen.main.textContent, /Hafa TV won't come back by itself for 42 minutes\./)
  assert.ok(ownerPage.screen.buttonByKey('tv-pause:15'))
  assert.ok(ownerPage.screen.buttonByKey('tv-pause:240'))
  assert.equal(ownerPage.screen.buttonByKey('tv-resume').hidden, false)

  // Resume clears pause after server confirms.
  ownerPage.screen.advance(600)
  ownerPage.screen.buttonByKey('tv-resume').fire('click')
  await setImmediate()
  assert.equal(ownerPage.screen.calls.filter(c => c.path === '/api/tv/resume').length, 1)
  assert.equal(ownerPage.screen.buttonByKey('tv-resume').hidden, true)
  assert.doesNotMatch(ownerPage.screen.main.textContent, /won't come back/)

  // Pause for 15 min sets pause after server confirms.
  ownerPage.screen.advance(600)
  ownerPage.screen.buttonByKey('tv-pause:15').fire('click')
  await setImmediate()
  assert.deepEqual(ownerPage.screen.calls.findLast(c => c.path === '/api/tv/pause').data, { minutes: 15 })
  assert.match(ownerPage.screen.main.textContent, /Hafa TV won't come back by itself for 15 minutes\./)

  // Downgrade owner to member via /api/tv -> pause controls disappear immediately.
  ownerPage.setCanPause(false)
  ownerPage.screen.tick(1000)
  await setImmediate()
  assert.equal(ownerPage.screen.buttonByKey('tv-pause:15'), undefined)
  assert.equal(ownerPage.screen.buttonByKey('tv-resume'), undefined)

  // Member sees pause status when paused, but never sees pause or resume buttons.
  const memberPage = tvActionsPage({
    role: { ...tablet, state: 'active' },
    tvState: { pause: { left: 42 * 60_000 } }
  })
  await setImmediate()
  assert.match(memberPage.screen.main.textContent, /Hafa TV won't come back by itself for 42 minutes\./)
  assert.equal(memberPage.screen.buttonByKey('tv-pause:15'), undefined)
  assert.equal(memberPage.screen.buttonByKey('tv-resume'), undefined)
})

test('TV rework 1 (Rule A, #1, #2, #12): 600 ms stability guard on all buttons, movement vs scroll, double-tap & dialog guard, and Enter repeat block', async () => {
  const f = tvActionsPage({
    tvState: { reading: { on: 'app', app: 'Netflix', age: 50 }, live: false }
  })
  await setImmediate()

  const yt = f.screen.buttonByKey('tv-app:YouTube')
  const peacock = f.screen.buttonByKey('tv-app:Peacock')
  const ret = f.screen.buttonByKey('tv-return')
  const pause15 = f.screen.buttonByKey('tv-pause:15')
  const postBtn = f.screen.button('Post')

  // Rule A never greys buttons out for the 600 ms stability window.
  assert.equal(Boolean(yt.disabled), false)
  assert.equal(yt.getAttribute('aria-disabled'), null)

  // Press starting before 600 ms (550 ms) is ignored even if held past 600 ms!
  f.screen.advance(550)
  yt.fire('pointerdown')
  f.screen.advance(200) // now 750 ms total, but press started at 550 ms!
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 0)

  // Press starting while button is disabled (aria-disabled), held across an action settling + 700 ms, then released MUST NOT fire!
  f.setTv({ busy: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(yt.getAttribute('aria-disabled'), 'true')
  yt.fire('pointerdown')
  f.setTv({ busy: false })
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(700)
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 0)

  // User scrolling does NOT reset the 600 ms timer.
  f.screen.scroll(250)
  yt._rect = { left: 10, top: 100 - 250, width: 100, height: 48 }
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  f.screen.scroll(400)
  yt._rect = { left: 10, top: 100 - 400, width: 100, height: 48 }
  yt.fire('pointerdown')
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 1)
  assert.equal(f.screen.dialog.open, true)

  // #2: Double tap within 550 ms on Switch after dialog opens MUST NOT send /api/tv/go.
  const switchBtn = f.screen.button('Switch', f.screen.dialog)
  const cancelBtn = f.screen.button('Cancel', f.screen.dialog)
  f.screen.advance(100)
  switchBtn.fire('pointerdown')
  switchBtn.fire('click')
  f.screen.advance(450) // 550 ms total since dialog opened
  switchBtn.fire('pointerdown')
  switchBtn.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/go').length, 0)

  // After 600 ms, Cancel works, and closing dialog resets 600 ms for ALL buttons behind it (#1).
  f.screen.advance(50) // 600 ms since dialog opened
  cancelBtn.fire('pointerdown')
  cancelBtn.fire('click')
  assert.equal(f.screen.dialog.open, false)

  f.screen.advance(500) // < 600 ms since dialog closed -> pause button behind dialog MUST ignore tap!
  pause15.fire('pointerdown')
  pause15.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/pause').length, 0)

  // Button moving on screen (not from scroll) resets its 600 ms timer.
  f.screen.advance(200) // 700 ms since dialog closed (ready)
  peacock._rect = { left: 10, top: 300 - 400, width: 100, height: 48 }
  f.screen.tick(1000) // triggers syncAll at pos 300
  await setImmediate()
  f.screen.advance(600)
  peacock._rect = { left: 10, top: 340 - 400, width: 100, height: 48 } // moved down 40 px!
  peacock.fire('pointerdown')
  peacock.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 1)

  // #12: Holding Enter (repeat: true) NEVER sends extra actions.
  f.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false })
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  const opensBefore = f.screen.calls.filter(c => c.path === '/api/tv/open').length
  ret.fire('keydown', { key: 'Enter', repeat: false })
  ret.fire('click')
  for (let i = 0; i < 14; i++) {
    const prevented = ret.fire('keydown', { key: 'Enter', repeat: true })
    assert.equal(prevented, true)
    ret.fire('click')
  }
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/return').length, 1)
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, opensBefore)

  // Message Post button also obeys Rule A (ignored < 600 ms after settle, accepted at 600 ms).
  const textarea = f.screen.main.querySelector('textarea')
  textarea.value = 'Hello TV'
  textarea.fire('input')
  f.screen.advance(200)
  postBtn.fire('pointerdown')
  postBtn.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/settings/message').length, 0)
  f.screen.advance(600)
  postBtn.fire('pointerdown')
  postBtn.fire('click')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/settings/message').length, 1)
})

test('TV rework 1 (#3): two lost go replies clear busy state so all buttons come back without reload', async () => {
  let goFails = 2
  const f = tvActionsPage({
    onTvRequest(path) {
      if (path === '/api/tv/go' && goFails > 0) {
        goFails -= 1
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  f.screen.advance(600)
  const yt = f.screen.buttonByKey('tv-app:YouTube')
  const nf = f.screen.buttonByKey('tv-app:Netflix')
  yt.fire('click')
  await setImmediate()
  assert.equal(goFails, 0)
  assert.match(f.screen.main.textContent, /This may have been sent\. Look at the TV before trying again\./)
  assert.equal(yt.getAttribute('aria-disabled'), null)
  assert.equal(nf.getAttribute('aria-disabled'), null)

  // After 600 ms, buttons work again without reloading!
  f.screen.advance(600)
  nf.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open' && c.data.app === 'Netflix').length, 1)
})

test('TV rework 1 (Rule B, #4): contradicting state clears old messages immediately and non-unconfirmed messages expire at 8 s', async () => {
  let mode = null
  const f = tvActionsPage({
    onTvRequest(path, data) {
      if (path === '/api/tv/return' && mode === 'alreadyLive') {
        return { ticket: { id: '1'.repeat(32), what: 'return', question: false, on: 'hafaTV', app: null, left: 15_000 } }
      }
      if (path === '/api/tv/go' && mode === 'alreadyLive') {
        return { result: { id: data.ticket, what: 'return', outcome: 'alreadyLive', pauseEnded: false, age: 0 } }
      }
      if (path === '/api/tv/open' && mode === 'off') {
        f.setTv({ reading: { on: 'off', app: null, age: 10 }, live: false, busy: false })
        return { refused: 'off' }
      }
      if (path === '/api/tv/open' && mode === 'unavail') {
        return { status: 503, error: 'tv-unavailable' }
      }
      if (path === '/api/tv/open' && mode === 'tooSoon') {
        return { refused: 'tooSoon' }
      }
    }
  })
  await setImmediate()
  const feedbackEl = () => f.screen.main.querySelectorAll('p').find(p => p.className?.includes('tv-action-feedback'))

  // 1. "Hafa TV is on." from alreadyLive cleared when Netflix comes on.
  mode = 'alreadyLive'
  f.screen.advance(600)
  f.screen.buttonByKey('tv-return').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Hafa TV is on.')
  f.setTv({ reading: { on: 'app', app: 'Netflix', age: 10 }, live: false })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, '')

  // 2. "The TV is off..." from refusal cleared when Hafa TV comes on.
  f.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true })
  f.screen.tick(1000)
  await setImmediate()
  mode = 'off'
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'The TV is off. Turn it on with the TV remote.')
  f.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, '')

  // 3. "The TV service isn't answering..." cleared as soon as /api/tv answers available: true.
  mode = 'unavail'
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, "The TV service isn't answering. Photos and messages still work.")
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, '')

  // 4. Non-contradicted refusal leaves automatically after 8 s.
  mode = 'tooSoon'
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Wait a moment and try again.')
  f.screen.advance(7999)
  assert.equal(feedbackEl().textContent, 'Wait a moment and try again.')
  f.screen.advance(1)
  f.screen.tick(8000)
  assert.equal(feedbackEl().textContent, '')
})

test('TV rework 1 (#5): old unconfirmed never replaces a new refusal from this phone 40 ms later', async () => {
  const oldUnconfirmed = { id: 'e'.repeat(32), what: 'Hulu', outcome: 'unconfirmed', pauseEnded: false, age: 60_000 }
  const f = tvActionsPage({
    tvState: { last: oldUnconfirmed },
    onTvRequest(path) {
      if (path === '/api/tv/open') return { refused: 'tooSoon' }
    }
  })
  await setImmediate()
  const feedbackEl = () => f.screen.main.querySelectorAll('p').find(p => p.className?.includes('tv-action-feedback'))
  assert.equal(feedbackEl().textContent, 'Sent to the TV, not confirmed. Look at the TV before trying again.')

  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Wait a moment and try again.')

  // 40 ms later a poll returns the same old unconfirmed -> refusal MUST win!
  f.screen.advance(40)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Wait a moment and try again.')

  // After 8 s total, the refusal leaves by itself and the superseded old unconfirmed does not return.
  f.screen.advance(7960)
  f.screen.tick(7960)
  assert.equal(feedbackEl().textContent, '')
})

test('TV rework 1 (#6): another person’s working, opened, or failed result is never shown as yours; only unconfirmed and on-now show', async () => {
  const f = tvActionsPage({
    onTvRequest(path) {
      if (path === '/api/tv/open') return { refused: 'busy' }
    }
  })
  await setImmediate()
  const feedbackEl = () => f.screen.main.querySelectorAll('p').find(p => p.className?.includes('tv-action-feedback'))
  const onNowEl = () => f.screen.main.querySelectorAll('p').find(p => p.className === 'tv-on-now')

  // This phone gets busy; meanwhile another phone starts YouTube (working).
  f.screen.advance(600)
  f.setTv({ busy: true, last: { id: '2'.repeat(32), what: 'YouTube', outcome: 'working', pauseEnded: false, age: 10 } })
  f.screen.buttonByKey('tv-app:Netflix').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'The TV is busy. Try again in a few seconds.')
  assert.doesNotMatch(f.screen.main.textContent, /Opening YouTube…/)

  // Other phone's action fails with notSent -> idle phone MUST NOT show "Couldn't send it".
  f.setTv({ busy: false, last: { id: '2'.repeat(32), what: 'YouTube', outcome: 'notSent', pauseEnded: false, age: 20 } })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, '')

  // Other phone opens YouTube -> shows only "YouTube is on." in on-now, NOT "YouTube is open." in feedback.
  f.setTv({ reading: { on: 'app', app: 'YouTube', age: 10 }, live: false, busy: false, last: { id: '3'.repeat(32), what: 'YouTube', outcome: 'opened', pauseEnded: false, age: 20 } })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(onNowEl().textContent, 'YouTube is on.')
  assert.equal(feedbackEl().textContent, '')

  // Other phone ends unconfirmed -> DOES show unconfirmed!
  f.screen.advance(100)
  f.setTv({ last: { id: '4'.repeat(32), what: 'Disney+', outcome: 'unconfirmed', pauseEnded: false, age: 10 } })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Sent to the TV, not confirmed. Look at the TV before trying again.')
})

test('TV rework 1 (#7): slow /api/tv reply counts stateAge and reading age from when request was sent', async () => {
  let held = null
  const f = tvActionsPage({
    onTvRequest(path) {
      if (path === '/api/tv' && held) {
        const p = held
        held = null
        return p
      }
    }
  })
  await setImmediate()
  const onNowEl = () => f.screen.main.querySelectorAll('p').find(p => p.className === 'tv-on-now')
  assert.equal(onNowEl().textContent, 'Hafa TV is on.')

  // Poll sent, then 4500 ms pass before reply with stateAge 600 arrives -> total 5100 ms > 5000 ms -> unavailable!
  const d1 = Promise.withResolvers()
  held = d1.promise
  f.screen.tick(1000)
  f.screen.advance(4500)
  d1.resolve({
    available: true, stateAge: 600, canPause: true,
    state: { reading: { on: 'hafaTV', app: null, age: 700 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: null, last: null }
  })
  await setImmediate()
  assert.equal(onNowEl().textContent, "The TV service isn't answering. Photos and messages still work.")

  // Poll sent, then 4200 ms pass before reply with stateAge 0 and reading.age 1000 arrives -> reading age 5200 > 5000 -> stale!
  const d2 = Promise.withResolvers()
  held = d2.promise
  f.screen.tick(1000)
  f.screen.advance(4200)
  d2.resolve({
    available: true, stateAge: 0, canPause: true,
    state: { reading: { on: 'hafaTV', app: null, age: 1000 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: null, last: null }
  })
  await setImmediate()
  assert.equal(onNowEl().textContent, "Can't tell what's on right now.")
})

test('TV rework 1 (#8): old poll started before pause, resume, or go is dropped on the page', async () => {
  let holdPoll = null
  const f = tvActionsPage({
    onTvRequest(path) {
      if (path === '/api/tv' && holdPoll) {
        const p = holdPoll
        holdPoll = null
        return p
      }
    }
  })
  await setImmediate()

  // 1. Start slow poll capturing unpaused state, then Pause 1 hour succeeds, then old poll resolves -> pause stays!
  const prePausePoll = Promise.withResolvers()
  holdPoll = prePausePoll.promise
  f.screen.tick(1000)
  f.screen.advance(600)
  f.screen.buttonByKey('tv-pause:60').fire('click')
  await setImmediate()
  assert.match(f.screen.main.textContent, /60 minutes\./)
  prePausePoll.resolve({
    available: true, stateAge: 0, canPause: true,
    state: { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: null, last: null }
  })
  await setImmediate()
  assert.match(f.screen.main.textContent, /60 minutes\./)

  // 2. Start slow poll capturing paused state, then Resume succeeds, then old poll resolves -> stays unpaused!
  const preResumePoll = Promise.withResolvers()
  holdPoll = preResumePoll.promise
  f.screen.tick(1000)
  f.screen.advance(600)
  f.screen.buttonByKey('tv-resume').fire('click')
  await setImmediate()
  assert.doesNotMatch(f.screen.main.textContent, /won't come back/)
  preResumePoll.resolve({
    available: true, stateAge: 0, canPause: true,
    state: { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: { left: 3_600_000 }, last: null }
  })
  await setImmediate()
  assert.doesNotMatch(f.screen.main.textContent, /won't come back/)

  // 3. Start slow poll capturing pre-go state, then go returns working, then old poll resolves -> stays working!
  const preGoPoll = Promise.withResolvers()
  holdPoll = preGoPoll.promise
  f.screen.tick(1000)
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.match(f.screen.main.textContent, /Opening YouTube…/)
  preGoPoll.resolve({
    available: true, stateAge: 0, canPause: true,
    state: { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: null, last: null }
  })
  await setImmediate()
  assert.match(f.screen.main.textContent, /Opening YouTube…/)
})

test('TV rework 1 (#9): Switch goes off 2 s before expiry counted from when ask was sent', async () => {
  let askDeferred = null
  const f = tvActionsPage({
    tvState: { reading: { on: 'app', app: 'Netflix', age: 10 }, live: false },
    onTvRequest(path) {
      if (path === '/api/tv/open' && askDeferred) {
        const p = askDeferred.promise
        askDeferred = null
        return p
      }
    }
  })
  await setImmediate()

  // Slow ask takes 5000 ms, returns left: 15000 -> Switch MUST go off after 8000 ms (13 s from ask send)!
  const d1 = Promise.withResolvers()
  askDeferred = d1
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  f.screen.advance(5_000)
  d1.resolve({ ticket: { id: '5'.repeat(32), what: 'YouTube', question: true, on: 'app', app: 'Netflix', left: 15_000 } })
  await setImmediate()
  const switchBtn = f.screen.button('Switch', f.screen.dialog)
  assert.equal(switchBtn.hidden, false)
  f.screen.advance(8_000)
  f.screen.tick(8_000)
  assert.equal(switchBtn.hidden, true)
  assert.equal(switchBtn.disabled, true)
  f.screen.advance(600)
  f.screen.button('Cancel', f.screen.dialog).fire('click')

  // Ask taking 13500 ms with left: 15000 -> Switch is ALREADY expired on arrival!
  const d2 = Promise.withResolvers()
  askDeferred = d2
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  f.screen.advance(13_500)
  d2.resolve({ ticket: { id: '6'.repeat(32), what: 'YouTube', question: true, on: 'app', app: 'Netflix', left: 15_000 } })
  await setImmediate()
  const expiredSwitch = f.screen.button('Switch', f.screen.dialog)
  assert.equal(expiredSwitch.hidden, true)
  assert.equal(expiredSwitch.disabled, true)
})

test('TV rework 1 (#10, #13): 503 slow-down says TV is busy, and server-down leaves out Photos and messages still work', async () => {
  let errMode = null
  const f = tvActionsPage({
    onTvRequest(path) {
      if (path === '/api/tv/open' && errMode === '503-slow') return { status: 503, error: 'slow-down' }
      if (path === '/api/tv/open' && errMode === '429-slow') return { status: 429, error: 'slow-down' }
      if (path === '/api/tv' && errMode === 'server-down') throw new TypeError('Load failed')
    }
  })
  await setImmediate()
  const feedbackEl = () => f.screen.main.querySelectorAll('p').find(p => p.className?.includes('tv-action-feedback'))
  const onNowEl = () => f.screen.main.querySelectorAll('p').find(p => p.className === 'tv-on-now')

  errMode = '503-slow'
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'The TV is busy. Try again in a few seconds.')

  errMode = '429-slow'
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Wait a minute and try again.')

  // #13: Control server down -> leaves out "Photos and messages still work".
  errMode = 'server-down'
  f.screen.advance(6_000)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(onNowEl().textContent, "The TV service isn't answering.")
  assert.doesNotMatch(onNowEl().textContent, /Photos and messages still work/)
})

test('TV rework 1 (#11, #15): aria-disabled preserves focus on actions, pause, old reading & unavailable, focus moves to Cancel on Switch timeout, and Cancel pops history', async () => {
  let askHold = null
  const f = tvActionsPage({
    tvState: { pause: { left: 15 * 60_000 } },
    onTvRequest(path) {
      if (path === '/api/tv/open' && askHold) {
        const p = askHold.promise
        askHold = null
        return p
      }
    }
  })
  await setImmediate()
  const yt = f.screen.buttonByKey('tv-app:YouTube')
  const pause15 = f.screen.buttonByKey('tv-pause:15')
  const resume = f.screen.buttonByKey('tv-resume')

  // 1. Focus stays on YouTube (aria-disabled, not disabled) during in-flight action.
  yt.focus()
  const dAsk = Promise.withResolvers()
  askHold = dAsk
  f.screen.advance(600)
  yt.fire('click')
  assert.equal(yt.getAttribute('aria-disabled'), 'true')
  assert.equal(Boolean(yt.disabled), false)
  assert.equal(f.screen.document.activeElement, yt)
  dAsk.resolve({ refused: 'tooSoon' })
  await setImmediate()
  assert.equal(yt.getAttribute('aria-disabled'), null)
  assert.equal(f.screen.document.activeElement, yt)

  // 2. Focus stays on pause button during pause, and moves off Resume to 15 min when Resume hides.
  resume.focus()
  f.screen.advance(600)
  resume.fire('click')
  await setImmediate()
  assert.equal(resume.hidden, true)
  assert.equal(f.screen.document.activeElement, pause15)

  // 3. Stale reading and transient unavailable keep elements mounted with aria-disabled and preserve focus.
  yt.focus()
  f.setTv({ reading: { on: 'hafaTV', app: null, age: 6_000 } })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(yt.getAttribute('aria-disabled'), 'true')
  assert.equal(Boolean(yt.disabled), false)
  assert.equal(yt.isConnected, true)
  assert.equal(f.screen.document.activeElement, yt)

  f.setAvailable(false)
  f.screen.advance(6_000)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(yt.getAttribute('aria-disabled'), 'true')
  assert.equal(yt.isConnected, true)
  assert.equal(f.screen.document.activeElement, yt)

  // 4. Switch timeout moves focus to Cancel; Cancel, Escape, and Switch pop history (#15).
  f.setAvailable(true)
  f.setTv({ reading: { on: 'app', app: 'Netflix', age: 10 }, live: false })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(f.screen.history.length, 1)

  f.screen.advance(600)
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.history.length, 2)
  assert.equal(f.screen.location.hash, '#confirm')
  const switchBtn = f.screen.button('Switch', f.screen.dialog)
  const cancelBtn = f.screen.button('Cancel', f.screen.dialog)
  switchBtn.focus()
  assert.equal(f.screen.document.activeElement, switchBtn)
  f.screen.advance(13_000)
  f.screen.tick(13_000)
  assert.equal(switchBtn.hidden, true)
  assert.equal(f.screen.document.activeElement, cancelBtn)
  f.screen.advance(600)
  cancelBtn.fire('click')
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.screen.history.length, 1)
  assert.equal(f.screen.location.hash, '')

  // Escape also pops history cleanly.
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.history.length, 2)
  f.screen.dialog.fire('cancel')
  assert.equal(f.screen.history.length, 1)
  assert.equal(f.screen.location.hash, '')

  // Switch also pops history cleanly.
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.history.length, 2)
  f.screen.advance(600)
  f.screen.button('Switch', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.history.length, 1)
  assert.equal(f.screen.location.hash, '')
})

test('TV rework 1 (#16, #17): status line writes once after YouTube closes, and working without daemon record says may have been sent', async () => {
  // #16: After YouTube opens and then closes, tvFeedback is cleared once and NOT rewritten on subsequent 1 s polls.
  const f1 = tvActionsPage()
  await setImmediate()
  const feedbackEl = f1.screen.main.querySelectorAll('p').find(p => p.className?.includes('tv-action-feedback'))
  f1.screen.advance(600)
  f1.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  f1.setTv({
    busy: false,
    reading: { on: 'app', app: 'YouTube', age: 10 },
    live: false,
    last: { ...f1.getState().last, outcome: 'opened', age: 10 }
  })
  f1.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl.textContent, 'YouTube is open.')

  // YouTube closes -> feedback clears in ONE write, then 5 more polls do ZERO writes!
  f1.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true })
  f1.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl.textContent, '')
  const writesAfterClose = feedbackEl.textWrites
  for (let i = 0; i < 5; i++) {
    f1.screen.tick(1000)
    await setImmediate()
  }
  assert.equal(feedbackEl.textContent, '')
  assert.equal(feedbackEl.textWrites, writesAfterClose)

  // #17: go said working, service goes away and comes back with last: null -> says "This may have been sent..." and buttons return.
  const f2 = tvActionsPage()
  await setImmediate()
  const yt = f2.screen.buttonByKey('tv-app:YouTube')
  f2.screen.advance(600)
  yt.fire('click')
  await setImmediate()
  assert.match(f2.screen.main.textContent, /Opening YouTube…/)
  assert.equal(yt.getAttribute('aria-disabled'), 'true')

  f2.setAvailable(false)
  f2.screen.tick(1000)
  await setImmediate()

  f2.setAvailable(true)
  f2.setTv({ busy: false, last: null })
  f2.screen.advance(1000)
  f2.screen.tick(1000)
  await setImmediate()
  assert.match(f2.screen.main.textContent, /This may have been sent\. Look at the TV before trying again\./)
  assert.equal(yt.getAttribute('aria-disabled'), null)
  f2.screen.advance(600)
  yt.fire('click')
  await setImmediate()
  assert.equal(f2.screen.calls.filter(c => c.path === '/api/tv/open').length, 2)
})
