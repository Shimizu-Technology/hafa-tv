import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const albumsScript = readFileSync(new URL('./public/albums.js', import.meta.url), 'utf8')
const qrScript = readFileSync(new URL('./public/qr.js', import.meta.url), 'utf8')
const tvScript = readFileSync(new URL('./public/tv-page.js', import.meta.url), 'utf8')
const uploadScript = readFileSync(new URL('./public/upload-page.js', import.meta.url), 'utf8')
const script = albumsScript.replace('export function', 'function') +
  qrScript.replace(/\bexport\s+(?=const|function)/g, '') +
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
  function addWindowEvent(name, callback) {
    const list = windowEvents.get(name) ?? []
    list.push(callback)
    windowEvents.set(name, list)
  }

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
    getAttribute(name) { return this.attributes.get(name) ?? null }
    removeAttribute(name) { this.attributes.delete(name) }
    addEventListener(name, callback) {
      const list = this.events.get(name) ?? []
      list.push(callback)
      this.events.set(name, list)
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
    scrollIntoView(options) { this.scrolledTo = options }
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
    addEventListener: addWindowEvent,
    get activeElement() { return focused?.isConnected ? focused : body },
    querySelector: selector => ({ main, nav, dialog, '#notice': notice, '#reload': reload })[selector],
    createElement: tag => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag)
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
      for (const fn of windowEvents.get('hashchange') ?? []) fn()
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
    document, location, history, navigator: {}, AbortSignal, TextEncoder, performance: { now: () => elapsed },
    crypto: { randomUUID }, XMLHttpRequest, queueMicrotask,
    window: {
      get scrollY() { return scrollY },
      scrollTo(_x, y) { scrollY = y },
      addEventListener: addWindowEvent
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
    event: (name, detail = {}) => {
      let prevented = false
      let stopped = false
      const payload = {
        ...detail,
        preventDefault() {
          prevented = true
          detail?.preventDefault?.()
        },
        stopPropagation() {
          detail?.stopPropagation?.()
        },
        stopImmediatePropagation() {
          stopped = true
          detail?.stopImmediatePropagation?.()
        }
      }
      for (const callback of windowEvents.get(name) ?? []) {
        if (stopped) break
        callback(payload)
      }
      return prevented
    },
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
    if (path === '/api/join-preview') return { state: 'open', name: null }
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

test('a quick second tap in the same place never presses a different button', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()
  function tap(control, x = 100, y = 100, detail = 1) {
    let stopped = false
    const stop = () => { stopped = true }
    p.event('click', { target: { closest: () => control }, clientX: x, clientY: y, detail,
      preventDefault: stop, stopImmediatePropagation: stop })
    return !stopped
  }
  const [back, restore, hide] = ['back', 'restore', 'hide']
  assert.equal(tap(back), true)
  p.advance(250)
  assert.equal(tap(restore), false, 'another button appeared under the finger')
  p.advance(400)
  assert.equal(tap(restore, 120, 110), false, 'still inside 700 ms of the tap that counted')
  p.advance(450)
  assert.equal(tap(restore), true, 'ignored taps do not restart the 700 ms wait')
  p.advance(100)
  assert.equal(tap(restore), true, 'the same button may be pressed again')
  assert.equal(tap(hide, 100, 141), true, 'two photos can be tapped quickly')
  assert.equal(tap(back, 100, 141, 0), true, 'a keyboard press works')
  assert.equal(tap(null, 100, 141), true, 'only buttons and links count')

  let prevented = 0
  const press = (repeat, key = 'Enter', control = hide) => p.event('keydown', {
    repeat, key, target: { closest: () => control }, preventDefault() { prevented++ } })
  press(false)
  press(true, 'ArrowDown')
  press(true, 'Enter', null)
  assert.equal(prevented, 0)
  press(true)
  assert.equal(prevented, 1, 'holding Enter presses a button once')
})

test('after an owner invite the next one is for a member', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner :
    path === '/api/invites' ? { id: 'invite', secret } : overview())
  await setImmediate()
  const select = p.main.querySelector('select')
  select.value = 'owner'
  select.fire('change')
  for (let i = 0; i < 2; i++) {
    if (i > 0) p.advance(600)
    p.button('Create invite link').parentElement.fire('submit')
    await setImmediate()
    await setImmediate()
  }
  assert.deepEqual(p.calls.filter(call => call.path === '/api/invites').map(call => call.data.role), ['owner', 'member'])
  assert.match(p.main.textContent, /Members can use Hafa TV/)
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
    const input = p.main.querySelectorAll('input').find(el => el.readOnly)
    assert.equal(input.value, 'https://example.test/join#' + secret)
    assert.ok(p.main.querySelector('svg'), outcome)
    assert.doesNotMatch(p.main.textContent, /This link can’t be shown again/)
    invites = []
    p.advance(3000)
    p.tick(3000)
    await setImmediate()
    assert.equal(p.main.querySelectorAll('input').find(el => el.readOnly), undefined, outcome)
    assert.equal(p.main.querySelector('svg'), undefined, outcome)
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

  const show1 = () => screen.main.querySelectorAll('[data-control]').find(el => el.dataset.control.startsWith('review:show:'))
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
  assert.deepEqual(headings, ['Home screen message', 'Slideshow speed'])
  assert.match(ownerView.screen.main.textContent, /8 seconds per photo/)
  assert.match(ownerView.screen.main.textContent, /default pace/)
  assert.match(ownerView.screen.main.textContent, /Leaves at 12:00 AM/)

  const memberView = tvPage({}, { role: { ...tablet, state: 'active' } })
  await setImmediate()
  const memberNav = memberView.screen.nav.querySelectorAll('a')
  assert.equal(memberView.screen.nav.hidden, false)
  assert.deepEqual(memberNav.filter(a => !a.hidden).map(a => a.pathname), ['/', '/tv'])
  assert.deepEqual(memberView.screen.main.querySelectorAll('h2').map(h => h.textContent), ['Home screen message'])
  assert.equal(memberView.screen.main.querySelector('input'), undefined)
  assert.doesNotMatch(memberView.screen.main.textContent, /seconds per photo/)
})

test('TV expiry preview shows Leaves at 12:00 AM and flags midnight under 15 minutes away without shifting days', async () => {
  // 2026-12-23T13:50:00Z = 2026-12-23 23:50 Guam (10 minutes before midnight tonight).
  const f = tvPage({ serverTime: Date.parse('2026-12-23T13:50:00Z') })
  await setImmediate()
  const preview = f.screen.main.querySelectorAll('p').find(p => p.className?.includes('tv-expiry-preview'))
  assert.equal(preview.textContent, 'Leaves at 12:00 AM (in 10 minutes)')

  f.screen.button('1 hour').fire('click')
  assert.equal(preview.textContent, 'Leaves Thu, Dec 24 at 12:50 AM')

  f.screen.button('3 days').fire('click')
  assert.equal(preview.textContent, 'Leaves Sat, Dec 26 at 11:50 PM')

  f.screen.button('Midnight tonight').fire('click')
  assert.equal(preview.textContent, 'Leaves at 12:00 AM (in 10 minutes)')
})

test('TV message counts emoji as one character, refuses over-limit text without cutting, and renders markup as text', async () => {
  const f = tvPage()
  await setImmediate()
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
  textarea.value = '   \n  '
  textarea.fire('input')
  assert.equal(count.textContent, '0 / 120')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(posted(), 1)

  // Markup posts and renders as literal textContent.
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
  const textarea = f.screen.main.querySelector('textarea')
  textarea.value = 'My unsent draft'
  textarea.fire('input')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(textarea.value, 'My unsent draft')
  assert.match(f.screen.main.textContent, /Other person message/)
  assert.match(f.screen.main.textContent, /Someone else updated the message/)

  // Submitting again uses the refreshed messageVersion 2 and succeeds.
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.screen.calls.at(-1).data.version, 2)
  assert.equal(textarea.value, '')
  assert.match(f.screen.main.textContent, /My unsent draft/)

  // Speed conflict shows server speed 15s and keeps owner's chosen 30s slider value.
  const range = f.screen.main.querySelector('input')
  range.value = '30'
  range.fire('input')
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  assert.equal(range.value, '30')
  assert.match(f.screen.main.textContent, /Someone else set the speed to 15 seconds per photo/)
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
  f.screen.button('Try again').fire('click')
  await setImmediate()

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
  const textarea = type(f, 'First')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  type(f, 'Second')
  waiting.shift()()
  await setImmediate()
  assert.equal(line(f, 'tv-live-text').textContent, 'First')
  assert.equal(textarea.value, 'Second')

  f.screen.button('30s').fire('click')
  f.screen.button('Save speed').fire('click')
  await setImmediate()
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
  type(f, 'Mine')
  f.screen.main.querySelector('form').fire('submit')
  await setImmediate()
  f.screen.button('15s').fire('click')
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
  f.screen.button('Clear').fire('click')
  await setImmediate()
  assert.match(f.screen.main.textContent, /Cleared\./)
  f.setState({ message: { text: 'Theirs', until }, messageVersion: 3 })
  f.screen.tick(3000)
  await setImmediate()
  assert.match(f.screen.main.textContent, /Theirs/)
  assert.doesNotMatch(f.screen.main.textContent, /Cleared\./)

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
    const textarea = type(f, '  Dinner   at 6 ')
    f.screen.main.querySelector('form').fire('submit')
    await setImmediate()
    assert.match(f.screen.main.textContent, /may not have been saved/)
    assert.equal(textarea.value, '  Dinner   at 6 ')
    if (next === 'poll') f.screen.tick(3000)
    else f.screen.main.querySelector('form').fire('submit')
    await setImmediate()
    assert.equal(textarea.value, '', next)
    assert.match(f.screen.main.textContent, /Message is on the TV\./)
    assert.doesNotMatch(f.screen.main.textContent, /Someone else|may not have been saved/)
  }

  const f = tvPage({}, { onPost() { throw new TypeError('Load failed') } })
  await setImmediate()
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

test('rework 2 (#1): dropped connection during Apply with an in-flight poll clears refreshing so future 3 s polls recover', async () => {
  const a1 = albumId(1)
  const p1 = albumPhoto(1, 'shown', { albums: [a1] })
  let offline = false
  let releaseOldPoll = null
  let photosReads = 0
  const f = albumsHarness({
    choice: { mode: 'all', version: 1 },
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/photos') {
        photosReads++
        if (photosReads === 2) {
          // Hold the first 3 s background poll so it is in flight when Apply fails.
          const snapshot = h.photosPayload()
          return new Promise(resolve => { releaseOldPoll = () => resolve(snapshot) })
        }
        if (offline) throw new TypeError('Load failed')
      }
      if (reqPath === '/api/tv-choice' && offline) {
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()

  // Start background poll (remains in flight).
  f.screen.tick(3000)
  await setImmediate()
  assert.ok(releaseOldPoll)

  // Network drops during Apply; Apply and its re-check both fail while old poll is still in flight.
  offline = true
  f.screen.buttonByKey('choice-albums').fire('click')
  f.screen.buttonByKey('tick:' + a1).fire('click')
  f.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.match(f.screen.main.textContent, /Can’t reach Hafa TV/)

  // Old superseded poll finally finishes; network recovers.
  releaseOldPoll()
  await setImmediate()
  offline = false
  const readsBeforeRecover = photosReads
  f.getAlbums()[0].name = 'Recovered Family'
  f.getAlbums()[0].version += 1

  // Next 3 s poll must actually run (not be stuck behind view.refreshing === true) and recover the page!
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(photosReads, readsBeforeRecover + 1)
  assert.doesNotMatch(f.screen.main.textContent, /Can’t reach Hafa TV/)
  assert.match(f.screen.main.textContent, /Recovered Family/)
})

test('rework 2 (#2): changing album.leaves on another album change triggers rebuild and updates Remove dialog in overview and detail', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const p1 = albumPhoto(1, 'shown', { albums: [a1, a2] })
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [
      { id: a1, name: 'Shared A', onTv: true },
      { id: a2, name: 'Shared B', onTv: true }
    ],
    photos: [p1]
  })
  await setImmediate()

  // Initially p1 is in both on-TV albums, so Shared A has leaves === 0.
  f.screen.buttonByKey('remove:' + a1).fire('click')
  assert.doesNotMatch(f.screen.dialog.textContent, /leaves the TV/)
  f.screen.button('Cancel', f.screen.dialog).fire('click')

  // Another owner removes p1 from Shared B: Shared A's id/name/version/photos/onTv/thumbs are unchanged, ONLY leaves changes 0 -> 1.
  f.getPhotos()[0].albums = [a1]
  f.screen.tick(3000)
  await setImmediate()
  f.screen.buttonByKey('remove:' + a1).fire('click')
  assert.match(f.screen.dialog.textContent, /1 photo leaves the TV\. They stay in Hafa TV\./)
  f.screen.button('Cancel', f.screen.dialog).fire('click')

  // Same inside album detail: another owner adds p1 back to on-TV Shared B so Shared A leaves drops 1 -> 0.
  f.screen.buttonByKey('open:' + a1).fire('click')
  f.getPhotos()[0].albums = [a1, a2]
  f.screen.tick(3000)
  await setImmediate()
  f.screen.buttonByKey('detail-remove').fire('click')
  assert.doesNotMatch(f.screen.dialog.textContent, /leaves the TV/)
  f.screen.button('Cancel', f.screen.dialog).fire('click')
})

test('rework 2 (#3): failed read after Apply says nothing about what is playing while offline', async () => {
  const xmas = albumId(1)
  const family = albumId(2)
  const pShown = albumPhoto(1, 'shown', { albums: [family] })
  const pHidden = albumPhoto(2, 'hidden', { albums: [xmas] })
  let failPhotosAfterApply = false
  const f = albumsHarness({
    choice: { mode: 'all', version: 1 },
    albums: [{ id: xmas, name: 'Christmas' }, { id: family, name: 'Family' }],
    photos: [pShown, pHidden],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/tv-choice' && data.allowEmpty) {
        failPhotosAfterApply = true
        h.setChoice({ mode: 'albums', version: 2 })
        h.albums.find(a => a.id === xmas).onTv = true
        return h.albumListPayload()
      }
      if (reqPath === '/api/photos' && failPhotosAfterApply) {
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()

  // Apply Christmas (0 playing photos); POST succeeds with allowEmpty, then follow-up GET /api/photos fails.
  f.screen.buttonByKey('choice-albums').fire('click')
  f.screen.buttonByKey('tick:' + xmas).fire('click')
  f.screen.buttonByKey('choice-apply').fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await setImmediate()

  // Must NOT claim "Showing Christmas." or "Now showing Christmas." or "On TV" while offline!
  const feedbackLine = f.screen.main.querySelectorAll('p').find(p => p.className?.includes('album-choice-feedback'))
  assert.equal(feedbackLine.textContent, '')
  assert.doesNotMatch(f.screen.main.textContent, /Showing Christmas|Now showing Christmas|On TV/)
  assert.match(f.screen.main.textContent, /Can’t reach Hafa TV/)

  // When connection returns and poll succeeds, true refreshed status appears.
  failPhotosAfterApply = false
  f.screen.tick(3000)
  await setImmediate()
  assert.match(feedbackLine.textContent, /No photos are playing\. The TV is showing the plain background\./)
})

test('rework 2 (#4): removing an on-TV album yourself keeps a fresh draft valid, and ticking a stale draft never enables Apply without Keep my draft', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const a3 = albumId(3)
  const a4 = albumId(4)
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [
      { id: a1, name: 'Alpha', onTv: true },
      { id: a2, name: 'Beta', onTv: true },
      { id: a3, name: 'Gamma', onTv: false },
      { id: a4, name: 'Delta', onTv: false }
    ],
    photos: [
      albumPhoto(1, 'shown', { albums: [a1] }),
      albumPhoto(2, 'shown', { albums: [a2] }),
      albumPhoto(3, 'shown', { albums: [a3] })
    ]
  })
  await setImmediate()

  // Draft ticks Gamma (baseVersion: 2), then owner removes on-TV Alpha themselves (choice version 2 -> 3).
  f.screen.buttonByKey('tick:' + a3).fire('click')
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, false)
  f.screen.buttonByKey('remove:' + a1).fire('click')
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  await setImmediate()

  // Own removal must NOT claim "Someone else changed what the TV shows" and Apply stays enabled.
  assert.doesNotMatch(f.screen.main.textContent, /Someone else changed what the TV shows/)
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, false)
  assert.equal(f.screen.buttonByKey('choice-keep-draft').hidden, true)

  // Now someone else changes TV choice (version 3 -> 4): draft becomes stale and Apply disables.
  f.setChoice({ mode: 'albums', version: 4 })
  f.getAlbums().find(a => a.id === a4).onTv = true
  f.screen.tick(3000)
  await setImmediate()
  assert.match(f.screen.main.textContent, /Someone else changed what the TV shows/)
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, true)

  // Ticking another album or toggling mode on a stale draft must NOT enable Apply without Keep my draft or Reset!
  f.screen.buttonByKey('tick:' + a4).fire('click')
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, true)
  assert.equal(f.screen.buttonByKey('choice-keep-draft').hidden, false)
  f.screen.buttonByKey('choice-all').fire('click')
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, true)
  assert.equal(f.screen.buttonByKey('choice-keep-draft').hidden, false)

  // Only Keep my draft enables Apply.
  f.screen.buttonByKey('choice-keep-draft').fire('click')
  assert.equal(f.screen.buttonByKey('choice-apply').disabled, false)
})

test('rework 2 (#5): Escape keydown is blocked while a dialog request is in flight', async () => {
  const a1 = albumId(1)
  let releaseRemove
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/albums/' + a1 + '/remove') {
        return new Promise(resolve => {
          releaseRemove = () => {
            h.setAlbums([])
            resolve(h.albumListPayload())
          }
        })
      }
    }
  })
  await setImmediate()

  f.screen.buttonByKey('remove:' + a1).fire('click')
  assert.equal(f.screen.dialog.open, true)
  // Before sending, Escape keydown is not blocked.
  assert.equal(f.screen.dialog.fire('keydown', { key: 'Escape' }), false)

  // While sending, Escape keydown is prevented on both dialog and document (blocking Chrome's 2nd Escape).
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  assert.equal(f.screen.dialog.fire('keydown', { key: 'Escape' }), true)
  assert.equal(f.screen.event('keydown', { key: 'Escape' }), true)
  assert.equal(f.screen.dialog.open, true)

  releaseRemove()
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)
})

test('final rework (#1): pointerdown guard blocks clicks that lift on a different button, allows redraws of same control+label, and blocks Hide->Undo', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()
  const makeBtn = (key, label) => ({ dataset: key ? { control: key } : {}, textContent: label })
  function press(downBtn, upBtn, { x = 100, y = 100, detail = 1 } = {}) {
    if (downBtn !== undefined) {
      p.event('pointerdown', { isPrimary: true, pointerType: 'touch', target: { closest: () => downBtn } })
    }
    let stopped = false
    const stop = () => { stopped = true }
    p.event('click', {
      target: { closest: () => upBtn },
      clientX: x, clientY: y, detail,
      preventDefault: stop, stopImmediatePropagation: stop
    })
    return !stopped
  }

  // Finger goes down on photo 1's Remove, list redraws, finger lifts on photo 2's Remove -> blocked!
  const rm1 = makeBtn('album-remove-photo:p1', 'Remove')
  const rm2 = makeBtn('album-remove-photo:p2', 'Remove')
  assert.equal(press(rm1, rm2), false, 'finger lifting on a different button after redraw must be ignored')

  // Normal slow press where list redraws with a new element for the SAME action + item + label -> allowed!
  p.advance(800)
  const rm1Redrawn = makeBtn('album-remove-photo:p1', 'Remove')
  assert.equal(press(rm1, rm1Redrawn), true, 'same data-control and label after redraw must still work')

  // Fair second press within 700ms after a redraw recreated the SAME button -> allowed!
  p.advance(200)
  const rm1RedrawnAgain = makeBtn('album-remove-photo:p1', 'Remove')
  assert.equal(press(rm1RedrawnAgain, rm1RedrawnAgain), true, 'redraw must not block a fair second press on the same button')

  // Hide and Undo share data-control="change:p1" but have different labels -> Hide then Undo is blocked!
  p.advance(800)
  const hideBtn = makeBtn('change:p1', 'Hide')
  const undoBtn = makeBtn('change:p1', 'Undo')
  assert.equal(press(hideBtn, hideBtn), true)
  p.advance(150)
  assert.equal(press(undoBtn, undoBtn), false, 'Hide then Undo within 700ms must stay two different buttons')

  // Finger goes down on Hide, redraw changes it to Undo before lift -> blocked!
  p.advance(800)
  assert.equal(press(hideBtn, undoBtn), false, 'pointerdown on Hide lifting on Undo must be blocked')

  // Keyboard click (detail === 0) ignores pointerdown mismatch.
  assert.equal(press(rm1, rm2, { detail: 0 }), true, 'keyboard click (detail 0) is never blocked')
})

test('final rework (#3): lost reply of a 250-photo picker save with Refresh during re-check recovers cleanly instead of sticking on Saving', async () => {
  const a1 = albumId(1)
  const photos = Array.from({ length: 250 }, (_, i) => albumPhoto(i + 1, 'shown', { albums: [] }))
  let postCount = 0
  let staleGetResolvers = []
  let interceptReads = false
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Big' }],
    photos,
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/albums/' + a1 + '/photos') {
        postCount++
        if (postCount === 1) {
          for (const id of data.add) {
            const p = h.photos.find(x => x.id === id)
            if (p) p.albums = [a1]
          }
          return h.albumListPayload()
        }
        interceptReads = true
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/photos' && interceptReads) {
        const d = Promise.withResolvers()
        staleGetResolvers.push({ resolve: () => d.resolve(h.photosPayload()) })
        return d.promise
      }
    }
  })
  await setImmediate()

  f.screen.buttonByKey('open:' + a1).fire('click')
  f.screen.buttonByKey('album-add-photos').fire('click')
  for (let i = 0; i < 4; i++) {
    const more = f.screen.buttonByKey('pick-show-more')
    if (more) more.fire('click')
  }
  for (const p of photos) {
    f.screen.buttonByKey('pick:' + p.id).fire('click')
  }

  f.screen.buttonByKey('pick-save').fire('click')
  await setImmediate()
  await setImmediate()
  assert.equal(f.screen.buttonByKey('pick-save').textContent, 'Saving…')
  assert.equal(staleGetResolvers.length, 1)

  f.screen.buttonByKey('albums-refresh').fire('click')
  assert.equal(staleGetResolvers.length, 2)

  interceptReads = false
  staleGetResolvers[0].resolve()
  await setImmediate()
  staleGetResolvers[1].resolve()
  await setImmediate()
  await setImmediate()
  await setImmediate()

  assert.equal(f.screen.buttonByKey('pick-save').textContent, 'Save changes')
  assert.equal(f.screen.buttonByKey('pick-save').disabled, false)
  assert.equal(f.screen.buttonByKey('pick-cancel').disabled, false)
  assert.match(f.screen.main.textContent, /Saved 200 of 250 changes/)

  // Exhausting all stale retries still returns unconfirmed and clears pickBusy.
  postCount = 1
  staleGetResolvers = []
  interceptReads = true
  f.screen.buttonByKey('pick-save').fire('click')
  await setImmediate()
  assert.equal(f.screen.buttonByKey('pick-save').textContent, 'Saving…')
  for (let attempt = 0; attempt < 4; attempt++) {
    const prevLen = staleGetResolvers.length
    f.screen.buttonByKey('albums-refresh').fire('click')
    staleGetResolvers[prevLen - 1].resolve()
    await setImmediate()
    staleGetResolvers[prevLen].resolve()
    await setImmediate()
    if (f.screen.buttonByKey('pick-save').textContent === 'Save changes') break
  }
  await setImmediate()
  assert.equal(f.screen.buttonByKey('pick-save').textContent, 'Save changes')
  assert.equal(f.screen.buttonByKey('pick-save').disabled, false)
  assert.equal(f.screen.buttonByKey('pick-cancel').disabled, false)
  assert.match(f.screen.main.textContent, /Couldn’t confirm/)
})

test('final rework (#4): reconcileLostSingle does not treat a stale read as success and reports unconfirmed when removal did not save', async () => {
  const a1 = albumId(1)
  const p1 = albumPhoto(1, 'shown', { albums: [a1] })
  const p2 = albumPhoto(2, 'shown', { albums: [a1] })
  let interceptReads = false
  let pendingReads = []
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1, p2],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/albums/' + a1 + '/photos') {
        interceptReads = true
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/photos' && interceptReads) {
        const d = Promise.withResolvers()
        pendingReads.push({ resolve: () => d.resolve(h.photosPayload()) })
        return d.promise
      }
    }
  })
  await setImmediate()

  f.screen.buttonByKey('open:' + a1).fire('click')
  f.screen.buttonByKey('album-remove-photo:' + p1.id).fire('click')
  await setImmediate()
  assert.equal(pendingReads.length, 1)

  f.screen.buttonByKey('albums-refresh').fire('click')
  assert.equal(pendingReads.length, 2)

  interceptReads = false
  pendingReads[0].resolve()
  await setImmediate()
  pendingReads[1].resolve()
  await setImmediate()
  await setImmediate()

  assert.ok(f.screen.buttonByKey('album-remove-photo:' + p1.id))
  assert.equal(f.screen.buttonByKey('album-remove-photo:' + p1.id).disabled, false)
  assert.match(f.screen.main.textContent, /Couldn’t confirm whether that photo was removed/)

  pendingReads = []
  interceptReads = true
  f.screen.buttonByKey('album-remove-photo:' + p1.id).fire('click')
  await setImmediate()
  for (let attempt = 0; attempt < 4; attempt++) {
    const prevLen = pendingReads.length
    f.screen.buttonByKey('albums-refresh').fire('click')
    pendingReads[prevLen - 1].resolve()
    await setImmediate()
    pendingReads[prevLen].resolve()
    await setImmediate()
    if (!f.screen.buttonByKey('album-remove-photo:' + p1.id).disabled) break
  }
  await setImmediate()
  assert.equal(f.screen.buttonByKey('album-remove-photo:' + p1.id).disabled, false)
  assert.match(f.screen.main.textContent, /Couldn’t confirm whether that photo was removed/)
})

test('final rework (#5): held Enter and Space repeat keydowns are both prevented on buttons', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()
  const btn = { tag: 'button' }
  const fire = (key, repeat, targetBtn = btn) => p.event('keydown', {
    key, repeat, target: { closest: () => targetBtn }
  })
  assert.equal(fire('Enter', false), false)
  assert.equal(fire('Enter', true), true, 'held Enter must be prevented on a button')
  assert.equal(fire(' ', false), false)
  assert.equal(fire(' ', true), true, 'held Space must be prevented on a button')
  assert.equal(fire(' ', true, null), false, 'held Space outside a button is not prevented')
})

test('guard addition (#1): taps are timed with event.timeStamp instead of handler runtime', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()
  const btnA = { dataset: { control: 'skip:a' }, textContent: 'Skip' }
  const btnB = { dataset: { control: 'skip:b' }, textContent: 'Skip' }
  function tap(control, timeStamp) {
    let stopped = false
    const stop = () => { stopped = true }
    p.event('pointerdown', { isPrimary: true, target: { closest: () => control }, clientX: 100, clientY: 100, timeStamp })
    p.event('click', { target: { closest: () => control }, clientX: 100, clientY: 100, detail: 1, timeStamp,
      preventDefault: stop, stopImmediatePropagation: stop })
    return !stopped
  }
  p.advance(1000)
  assert.equal(tap(btnA, 1000), true)
  // Handler runs 720 ms later on performance.now(), but event.timeStamp is only 690 ms after tap 1!
  p.advance(720)
  assert.equal(tap(btnB, 1690), false, 'a 690 ms event.timeStamp gap must be ignored even if the handler ran past 700 ms')
  // A fresh sequence with an event.timeStamp gap of exactly 700 ms counts.
  assert.equal(tap(btnA, 3000), true)
  assert.equal(tap(btnB, 3700), true)
})

test('guard addition (#2): ignored taps do not restart the 700 ms wait; 600 ms pacing gets through while 2/3/6 quick taps act once', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()
  const btn = n => ({ dataset: { control: 'skip:' + n }, textContent: 'Skip' })
  function tap(control, timeStamp) {
    let stopped = false
    const stop = () => { stopped = true }
    p.event('pointerdown', { isPrimary: true, target: { closest: () => control }, clientX: 100, clientY: 100, timeStamp })
    p.event('click', { target: { closest: () => control }, clientX: 100, clientY: 100, detail: 1, timeStamp,
      preventDefault: stop, stopImmediatePropagation: stop })
    return !stopped
  }

  // Deliberate 600 ms pacing across 5 taps on changing Skip buttons: taps 1, 3, and 5 must count (not just tap 1!).
  let photo = 1
  const actedAt = []
  for (let i = 0; i < 5; i++) {
    const t = 1000 + i * 600
    if (tap(btn(photo), t)) {
      actedAt.push(i + 1)
      photo++
    }
  }
  assert.deepEqual(actedAt, [1, 3, 5], '600 ms steady pacing must let deliberate taps through instead of starving after tap 1')

  // Double, triple, and six quick taps (even 160 ms apart, spanning > 700 ms) must still act only once each!
  for (const [base, count, step] of [[10_000, 2, 120], [20_000, 3, 120], [30_000, 6, 160]]) {
    let acted = 0
    for (let i = 0; i < count; i++) {
      if (tap(btn('burst-' + base + '-' + acted), base + i * step)) acted++
    }
    assert.equal(acted, 1, `${count} quick taps (${step} ms apart) must act once`)
  }
})

test('guard addition (#3): taps on a disabled button count as earlier taps so a late reply never lets a tap hit an unseen photo', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()
  const skip1 = { dataset: { control: 'review:skip:p1' }, textContent: 'Skip', disabled: false }
  const skip2 = { dataset: { control: 'review:skip:p2' }, textContent: 'Skip', disabled: false }
  function tapAt(control, timeStamp) {
    p.event('pointerdown', { isPrimary: true, target: { closest: () => control }, clientX: 100, clientY: 100, timeStamp })
    p.event('pointerup', { isPrimary: true, target: { closest: () => control }, clientX: 100, clientY: 100, timeStamp: timeStamp + 10 })
    if (control.disabled) return false // Real browsers never fire click on a disabled <button>.
    let stopped = false
    const stop = () => { stopped = true }
    p.event('click', { target: { closest: () => control }, clientX: 100, clientY: 100, detail: 1, timeStamp: timeStamp + 10,
      preventDefault: stop, stopImmediatePropagation: stop })
    return !stopped
  }

  // t=1000: tap Skip on photo 1 -> acts; button becomes disabled while reply is 900 ms late.
  assert.equal(tapAt(skip1, 1000), true)
  skip1.disabled = true
  // t=1300 and t=1600: user keeps tapping disabled Skip every 300 ms.
  assert.equal(tapAt(skip1, 1300), false)
  assert.equal(tapAt(skip1, 1600), false)
  // t=1900: reply lands after 900 ms, photo 2 appears; next 300 ms tap MUST NOT skip unseen photo 2!
  assert.equal(tapAt(skip2, 1900), false, 'tap 300 ms after disabled-button tap must not skip unseen photo 2')
  // t=2200 (still < 700 ms after 1610): still blocked; after a deliberate pause (>= 400 ms after ignored tap and >= 700 ms after 1610): allowed.
  assert.equal(tapAt(skip2, 2200), false)
  assert.equal(tapAt(skip2, 2650), true)
})

test('guard addition (#4): double clicking Create invite link with Owner chosen creates only one owner invite', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner :
    path === '/api/invites' ? { id: 'invite', secret } : overview())
  await setImmediate()
  const select = p.main.querySelector('select')
  select.value = 'owner'
  select.fire('change')
  const createBtn = p.button('Create invite link')
  const form = createBtn.parentElement

  async function clickCreate(timeStamp, detail = 1) {
    let stopped = false
    const stop = () => { stopped = true }
    p.event('pointerdown', { isPrimary: true, pointerType: 'mouse', button: 0, target: { closest: () => createBtn }, clientX: 120, clientY: 200, timeStamp })
    p.event('click', { target: { closest: () => createBtn }, clientX: 120, clientY: 200, detail, timeStamp,
      preventDefault: stop, stopImmediatePropagation: stop })
    if (!stopped) form.fire('submit')
    await setImmediate()
    await setImmediate()
  }

  await clickCreate(1000, 1)
  await clickCreate(1200, 2)
  assert.deepEqual(
    p.calls.filter(c => c.path === '/api/invites').map(c => c.data.role),
    ['owner'],
    'double click on Create invite link must create only one invite'
  )
  // After 700 ms, a deliberate second click works and creates a member invite.
  p.advance(800)
  await clickCreate(1800, 1)
  assert.deepEqual(
    p.calls.filter(c => c.path === '/api/invites').map(c => c.data.role),
    ['owner', 'member']
  )
})

test('guard addition (#5): double tapping Add photos opens the file picker only once', async () => {
  const f = gallery([photo(1, 'shown')])
  await setImmediate()
  const addBtn = f.screen.button('Add photos')
  const picker = f.screen.main.querySelector('input')
  assert.equal(picker.type, 'file')

  function tapAdd(timeStamp) {
    let stopped = false
    const stop = () => { stopped = true }
    f.screen.event('pointerdown', { isPrimary: true, pointerType: 'touch', target: { closest: () => addBtn }, clientX: 250, clientY: 80, timeStamp })
    f.screen.event('click', { target: { closest: () => addBtn }, clientX: 250, clientY: 80, detail: 1, timeStamp,
      preventDefault: stop, stopImmediatePropagation: stop })
    if (!stopped) addBtn.fire('click')
  }

  tapAdd(1000)
  tapAdd(1200)
  assert.equal(picker.clicks, 1, 'double tap on Add photos must open the file picker only once')

  // After 700 ms, tapping Add photos again opens it normally.
  tapAdd(1800)
  assert.equal(picker.clicks, 2)
})

test('share panel draws one inline SVG QR code with accessible label and exact mailto:/sms: links', async () => {
  const trickySecret = "tok'en&1#2"
  const trickyName = "Pat's & Sam's #1"
  let invites = []
  const p = page('/devices', (path, data) => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview({ invites })
    if (path === '/api/invites') {
      const created = { id: 'inv-1', role: data.role, expires: invitation.expires, name: data.name ?? null, secret: trickySecret }
      invites = [{ id: created.id, role: created.role, expires: created.expires, name: created.name }]
      return created
    }
    assert.fail(path)
  })
  await setImmediate()

  const nameInput = p.main.querySelectorAll('input').find(el => !el.readOnly)
  nameInput.value = trickyName
  nameInput.fire('input')
  const select = p.main.querySelector('select')
  select.value = 'owner'
  select.fire('change')
  p.button('Create invite link').focus()
  p.main.querySelector('form').fire('submit')
  await setImmediate()
  await setImmediate()

  // Inline SVG QR code: single path, white rect, black path, accessible name, no <img>
  const svg = p.main.querySelector('svg')
  assert.ok(svg, 'QR SVG rendered')
  assert.equal(svg.getAttribute('role'), 'img')
  assert.equal(svg.scrolledTo?.block, 'nearest', 'a small window scrolls to the code')
  assert.equal(svg.getAttribute('aria-label'), 'QR code for the invite link')
  assert.equal(p.main.querySelectorAll('img').length, 0)
  const paths = svg.querySelectorAll('path')
  const rects = svg.querySelectorAll('rect')
  assert.equal(paths.length, 1)
  assert.equal(rects.length, 1)
  assert.equal(rects[0].getAttribute('fill'), '#ffffff')
  assert.equal(paths[0].getAttribute('fill'), '#000000')
  assert.ok(paths[0].getAttribute('d').length > 20)

  // Invite link input remains available and read-only
  const linkInput = p.main.querySelectorAll('input').find(el => el.readOnly)
  const expectedUrl = 'https://example.test/join#' + trickySecret
  assert.equal(linkInput.value, expectedUrl)

  // Exact mailto: and sms: links with apostrophe, &, and # encoded via encodeURIComponent
  const expectedSubject = 'Join Hafa TV — ' + trickyName
  const expectedBody = 'Open this on the home Wi-Fi, then press Ask to join:\n' + expectedUrl +
    '\nIt works once and lasts 24 hours. Keep using the same browser.'
  const links = p.main.querySelectorAll('a')
  const emailLink = links.find(a => a.textContent === 'Email')
  const smsLink = links.find(a => a.textContent === 'Text message')
  assert.ok(emailLink)
  assert.ok(smsLink)
  assert.equal(emailLink.href, 'mailto:?subject=' + encodeURIComponent(expectedSubject) + '&body=' + encodeURIComponent(expectedBody))
  assert.equal(smsLink.href, 'sms:?&body=' + encodeURIComponent(expectedBody))
  assert.ok(emailLink.href.includes('%26') && emailLink.href.includes('%23') && emailLink.href.includes("'"))
  assert.ok(smsLink.href.includes('%26') && smsLink.href.includes('%23') && smsLink.href.includes("'"))
  assert.ok(p.button('Copy link'))

  // Open invites list shows "Name · Role"
  assert.match(p.main.textContent, /Pat's & Sam's #1 · Owner/)
  // Invite secret is never stored in sessionStorage
  for (const value of p.storage.values()) {
    assert.equal(String(value).includes(trickySecret), false)
  }
})

test('QR code and invite link disappear after approval, cancel, expiry, replacement, and leaving the page', async () => {
  let invites = []
  let waitingList = []
  let nextNum = 0
  const p = page('/devices', (path, data) => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview({ invites, waiting: waitingList })
    if (path === '/api/invites') {
      const n = ++nextNum
      const item = { id: 'inv-' + n, role: data.role, expires: invitation.expires, name: data.name ?? null }
      invites = [item, ...invites]
      return { ...item, secret: 'synthetic-secret-' + n }
    }
    if (path === '/api/invites/cancel') {
      invites = invites.filter(item => item.id !== data.id)
      return {}
    }
    if (path === '/api/joins/confirm') {
      waitingList = []
      invites = []
      return { id: 'new-dev' }
    }
    assert.fail(path)
  })
  await setImmediate()
  const form = () => p.main.querySelector('form')
  const qr = () => p.main.querySelector('svg')
  const linkInput = () => p.main.querySelectorAll('input').find(el => el.readOnly)

  // 1. Approval removes QR and link
  form().fire('submit')
  await setImmediate()
  await setImmediate()
  assert.ok(qr())
  assert.equal(linkInput().value, 'https://example.test/join#synthetic-secret-1')
  waitingList = [{ id: 'w1', name: "Pat's phone", role: 'member', code: '1234' }]
  p.advance(3000)
  p.tick(3000)
  await setImmediate()
  p.buttonByKey('review:w1').fire('click')
  p.button('Codes match', p.dialog).fire('click')
  await setImmediate()
  await setImmediate()
  assert.equal(qr(), undefined, 'QR removed after approval')
  assert.equal(linkInput(), undefined, 'link removed after approval')

  // 2. Cancel removes QR and link immediately
  p.advance(600)
  form().fire('submit')
  await setImmediate()
  await setImmediate()
  assert.ok(qr())
  p.buttonByKey('cancel:inv-2').fire('click')
  p.dialog.querySelector('form').fire('submit')
  await setImmediate()
  await setImmediate()
  assert.equal(qr(), undefined, 'QR removed after cancel')
  assert.equal(linkInput(), undefined, 'link removed after cancel')

  // 3. Expiry removes QR and link on refresh
  p.advance(600)
  form().fire('submit')
  await setImmediate()
  await setImmediate()
  assert.ok(qr())
  invites = []
  p.advance(3000)
  p.tick(3000)
  await setImmediate()
  assert.equal(qr(), undefined, 'QR removed after expiry')
  assert.equal(linkInput(), undefined, 'link removed after expiry')

  // 4. Replacement by a new invite replaces the QR code and link
  p.advance(600)
  form().fire('submit')
  await setImmediate()
  await setImmediate()
  const firstPath = qr().querySelector('path').getAttribute('d')
  assert.equal(linkInput().value, 'https://example.test/join#synthetic-secret-4')
  p.advance(600)
  form().fire('submit')
  await setImmediate()
  await setImmediate()
  const secondPath = qr().querySelector('path').getAttribute('d')
  assert.notEqual(secondPath, firstPath, 'replacement invite draws a new QR path')
  assert.equal(linkInput().value, 'https://example.test/join#synthetic-secret-5')
  assert.equal(p.main.querySelectorAll('svg').length, 1)

  // 5. Leaving the page (pagehide + persisted pageshow) clears QR and link
  p.event('pagehide')
  assert.equal(qr(), undefined, 'QR removed on pagehide')
  assert.equal(linkInput(), undefined, 'link removed on pagehide')
  p.event('pageshow', { persisted: true })
  await setImmediate()
  await setImmediate()
  assert.equal(qr(), undefined, 'QR does not return after persisted pageshow')
  assert.equal(linkInput(), undefined, 'link does not return after persisted pageshow')
})

test('Create invite link holds button until reply and ignores double presses for 600 ms after reply', async () => {
  let pendingReply = Promise.withResolvers()
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview()
    if (path === '/api/invites') return pendingReply.promise
    assert.fail(path)
  })
  await setImmediate()
  const select = p.main.querySelector('select')
  select.value = 'owner'
  select.fire('change')
  const createBtn = p.button('Create invite link')
  const form = createBtn.parentElement

  // Press 1: starts request and disables button
  form.fire('submit')
  assert.equal(createBtn.disabled, true, 'button held disabled while request is in flight')
  // Press 2 while request is still in flight (after 900 ms slow reply wait)
  p.advance(900)
  form.fire('submit')
  assert.equal(p.calls.filter(c => c.path === '/api/invites').length, 1)

  // Reply arrives at t = 900
  pendingReply.resolve({ id: 'inv-1', role: 'owner', expires: invitation.expires, name: null, secret })
  await setImmediate()
  await setImmediate()
  assert.equal(createBtn.disabled, false)
  assert.equal(select.value, 'member')

  // Presses within 600 ms after the reply (even after a slow 900 ms reply!) are ignored
  p.advance(200)
  form.fire('submit')
  p.advance(399)
  form.fire('submit')
  await setImmediate()
  assert.deepEqual(p.calls.filter(c => c.path === '/api/invites').map(c => c.data.role), ['owner'])

  // At 600 ms after the reply, a deliberate press creates the next invite
  p.advance(1)
  pendingReply = Promise.withResolvers()
  pendingReply.resolve({ id: 'inv-2', role: 'member', expires: invitation.expires, name: null, secret: 'second' })
  form.fire('submit')
  await setImmediate()
  await setImmediate()
  assert.deepEqual(p.calls.filter(c => c.path === '/api/invites').map(c => c.data.role), ['owner', 'member'])
})

test('join page pre-fills the invite name, allows editing, and shows browser-only bookmark guidance', async () => {
  const p = page('/join#named-secret', path => {
    if (path === '/api/session') return { state: 'signed-out' }
    if (path === '/api/join-preview') return { state: 'open', name: "Pat's phone" }
    if (path === '/api/join-cookie') return {}
    if (path === '/api/join') return { state: 'waiting', code: '2468' }
    assert.fail(path)
  })
  await setImmediate()
  await setImmediate()
  assert.match(p.main.textContent, /This works in this browser only\. Bookmark the page after you're approved\./)
  const input = p.main.querySelector('input')
  assert.equal(input.value, "Pat's phone")

  // Recipient can change the pre-filled name before submitting
  input.value = "Pat's work phone"
  input.fire('input')
  p.main.querySelector('form').fire('submit')
  await setImmediate()
  assert.deepEqual(p.calls.at(-1), { path: '/api/join', data: { secret: 'named-secret', name: "Pat's work phone" } })
})

test('join page does not overwrite what the person already typed when join-preview arrives late', async () => {
  const preview = Promise.withResolvers()
  const p = page('/join#late-secret', path => {
    if (path === '/api/session') return { state: 'signed-out' }
    if (path === '/api/join-preview') return preview.promise
    assert.fail(path)
  })
  await setImmediate()
  const input = p.main.querySelector('input')
  input.value = 'Custom device'
  input.fire('input')
  preview.resolve({ state: 'open', name: "Pat's phone" })
  await setImmediate()
  assert.equal(input.value, 'Custom device')
})

test('join page keeps the name box empty if the person typed and then cleared it', async () => {
  const preview = Promise.withResolvers()
  const p = page('/join#late-secret', path => {
    if (path === '/api/session') return { state: 'signed-out' }
    if (path === '/api/join-preview') return preview.promise
    assert.fail(path)
  })
  await setImmediate()
  const input = p.main.querySelector('input')
  input.value = 'x'
  input.fire('input')
  input.value = ''
  input.fire('input')
  preview.resolve({ state: 'open', name: "Pat's phone" })
  await setImmediate()
  assert.equal(input.value, '')
})

test('join page says at once that a link is finished, and stays usable if the check itself fails', async () => {
  for (const [reply, title] of [
    [{ state: 'cancelled', name: null }, 'Invite cancelled'],
    [{ state: 'used', name: null }, 'Invite already used'],
    [{ state: 'expired', name: null }, 'Invite expired'],
    [{ error: 'invalid-invite' }, 'Invite link unavailable'],
    [{ error: 'slow-down' }, 'Join Hafa TV']
  ]) {
    const p = page('/join#some-secret', path => {
      if (path === '/api/session') return { state: 'signed-out' }
      if (path === '/api/join-preview') return reply
      assert.fail(path)
    })
    await setImmediate()
    await setImmediate()
    assert.equal(p.main.querySelector('h1').textContent, title)
    assert.equal(p.main.querySelector('form') === undefined, title !== 'Join Hafa TV')
    assert.equal(p.location.hash, title === 'Join Hafa TV' ? '#some-secret' : '')
  }
})

test('a finished invite disappears on time even when the server cannot be reached', async () => {
  const life = 24 * 60 * 60 * 1000
  let reachable = true
  let invites = []
  const p = page('/devices', (path, data) => {
    if (path === '/api/session') return owner
    if (!reachable) return { error: 'try-again' }
    if (path === '/api/devices') return overview({ invites })
    if (path === '/api/invites') {
      // Further ahead than an invite can last, as when this device's clock is wrong.
      const item = { id: 'inv', role: data.role, expires: Date.now() + 10 * life, name: null }
      invites = [item]
      return { ...item, secret }
    }
    assert.fail(path)
  })
  await setImmediate()
  p.button('Create invite link').focus()
  p.main.querySelector('form').fire('submit')
  await setImmediate()
  await setImmediate()
  assert.ok(p.main.querySelector('svg'))
  reachable = false
  p.tick(3000)
  await setImmediate()
  assert.ok(p.main.querySelector('svg'), 'one failed refresh does not remove it')
  p.tick(life)
  assert.equal(p.main.querySelector('svg'), undefined)
  assert.equal(p.main.querySelectorAll('input').find(el => el.readOnly), undefined)
  assert.equal(p.document.activeElement.textContent, 'Refresh', 'focus moves off the removed link')
})

test('member cannot open Devices or see the invite form', async () => {
  const member = { id: 'member', name: 'Test tablet', role: 'member', state: 'active' }
  const p = page('/devices', path => {
    if (path === '/api/session') return member
    if (path === '/api/photos') return { shown: [], choice: { mode: 'all' } }
    assert.fail(path)
  })
  await setImmediate()
  await setImmediate()
  assert.equal(p.location.pathname, '/')
  assert.equal(p.main.querySelector('h1').textContent, 'Photos')
  assert.equal(p.nav.querySelectorAll('a').find(a => a.pathname === '/devices').hidden, true)
  assert.equal(p.calls.some(c => c.path === '/api/invites'), false)
})
