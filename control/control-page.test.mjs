import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import { chmodSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { parseManifest, serializeNowStatus } from '../published-manifest.mjs'
import { fakeFar, fakeGames, largestState, player } from './games.fixture.mjs'
import { farAnswer } from '../games/control-link.mjs'
import { ask as askServer, configuration, hafaTv, makeFolders, oldLibrary, person, tvService } from './photo-library.fixture.mjs'
import { photoChanges as photoChangesAlone } from './public/photo-changes.js'
import { accessLine, can, familyRights, withRight } from './public/rights.js'
import { startControl } from './server.mjs'

// All the page's files as one script, the way the browser puts them together.
const pageFile = name => readFileSync(new URL('./public/' + name + '.js', import.meta.url), 'utf8')
  .replace(/^import [^']+'[^']+'\n/gm, '').replace(/^export (?=const|function|async)/gm, '')
const pageStyle = name => readFileSync(new URL('./public/' + name + '.css', import.meta.url), 'utf8')
const albumsScript = pageFile('albums')
const reviewScript = pageFile('rights') + pageFile('dates') + pageFile('review')
const script = [
  'rights', 'dates', 'people', 'parts', 'live', 'screen-settings', 'settings-page', 'tv-now', 'photos-page', 'people-page', 'entry', 'tap-guard', 'tv-shared', 'albums', 'albums-look', 'far-evening', 'games-page', 'game-photos', 'photo-date', 'photo-changes', 'photo-select', 'photo-grid', 'photo-icons', 'photo-list', 'photo-viewer', 'check-page', 'qr', 'review', 'remote', 'show-now', 'played-page', 'tv-page', 'upload-pictures', 'dropped-photos', 'upload-page', 'away', 'updates', 'control'
].map(pageFile).join('\n')
const owner = { id: 'owner', name: 'Test owner', role: 'owner', state: 'active' }
const tablet = { id: 'tablet', name: 'Test tablet', role: 'member', rights: ['tv-apps'], lastSeen: 0 }
const waiting = { ...tablet, id: 'waiting', code: '0123' }
const invitation = { id: 'invite', role: 'member', expires: 1_800_000_000_000 }
const secret = 'synthetic-invite'
const repeatWaits = [600, 2500, 7000]
const overview = (overrides = {}) => ({ devices: [owner, tablet], invites: [], waiting: [], ...overrides })

function page(path, respond, storage = new Map(), env = {}) {
  let focused
  const location = new URL(path, 'https://example.test')
  let scrollY = 0
  let elapsed = 0
  const timers = new Map()
  const calls = []
  let late = null
  let access = null // What the server says this device may do, with every answer.
  const windowEvents = new Map()
  function addWindowEvent(name, callback) {
    const list = windowEvents.get(name) ?? []
    list.push(callback)
    windowEvents.set(name, list)
  }
  function removeWindowEvent(name, callback) {
    const list = windowEvents.get(name)
    if (!list) return
    windowEvents.set(name, list.filter(fn => fn !== callback))
  }

  class Element {
    constructor(tag, text = '') {
      this.tag = tag
      this.text = text
      // Every element in one place would hide the review page's photo behind its own buttons.
      if (env.rects || location.pathname === '/games') {
        this.getBoundingClientRect = () => this._rect
          ? { ...this._rect }
          : { left: 10, top: 10 - scrollY, width: 100, height: 48 }
      }
    }
    children = []
    dataset = {}
    style = { setProperty(name, value) { this[name] = value } }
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
    after(...elements) {
      const parent = this.parentElement
      const index = parent.children.indexOf(this) + 1
      for (const element of elements) element.parentElement = parent
      parent.children.splice(index, 0, ...elements)
    }
    append(...children) {
      for (const child of children) {
        child.parentElement?.children.splice(child.parentElement.children.indexOf(child), 1)
        child.parentElement = this
        this.children.push(child)
      }
    }
    insertBefore(child, before) {
      if (child.parentElement) child.remove()
      child.parentElement = this
      const index = before ? this.children.indexOf(before) : -1
      if (index === -1) this.children.push(child)
      else this.children.splice(index, 0, child)
    }
    replaceChildren(...children) {
      for (const child of this.children) child.parentElement = null
      this.children = []
      this.append(...children)
    }
    remove() {
      if (!this.parentElement) return
      this.parentElement.children = this.parentElement.children.filter(child => child !== this)
      this.parentElement = null
    }
    contains(element) { return element === this || this.children.some(child => child.contains(element)) }
    closest(tag) { return tag.split(', ').includes(this.tag) ? this : this.parentElement?.closest(tag) ?? null }
    querySelectorAll(selector) {
      const match = element => selector === element.tag || (selector === '[data-control]' && element.dataset.control) ||
        (selector[0] === '.' && element.className?.split(' ').includes(selector.slice(1)))
      return this.children.flatMap(child => [...(match(child) ? [child] : []), ...child.querySelectorAll(selector)])
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] }
    getAttribute(name) { return this.attributes.get(name) ?? null }
    setAttribute(name, value) { this.attributes.set(name, value) }
    removeAttribute(name) {
      this.attributes.delete(name)
      if (name === 'src' && this.src) this.src = '' // As in a real page.
    }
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
    scrollIntoView(options) { this.scrolledTo = options }
    showModal() { this.open = true }
    close() { this.open = false }
    reportValidity() { return Boolean(this.value) }
  }

  const body = new Element('body')
  const main = new Element('main')
  const nav = new Element('nav')
  if (env.nav) nav.getBoundingClientRect = env.nav
  const dialog = new Element('dialog')
  const notice = new Element('div')
  const reload = new Element('button')
  main.append(new Element('h1', 'Connecting to Hafa TV'), reload)
  body.append(nav, main, notice, dialog)
  const document = {
    body, visibilityState: 'visible',
    addEventListener: addWindowEvent,
    removeEventListener: removeWindowEvent,
    get activeElement() { return focused?.isConnected ? focused : body },
    querySelector: selector => ({ main, nav, dialog, '#notice': notice, '#reload': reload, 'meta[name="hafa-page"]': env.page && { content: env.page } })[selector],
    querySelectorAll: selector => body.querySelectorAll(selector),
    createElement: tag => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag)
  }
  const entries = [{ state: null, url: location.href }]
  const history = {
    get length() { return entries.length },
    get state() { return entries.at(-1).state },
    replaceState(state, _title, path) {
      location.href = new URL(path ?? location.href, location).href
      entries[entries.length - 1] = { state, url: location.href }
    },
    pushState(state, _title, path) {
      location.href = new URL(path, location).href
      entries.push({ state, url: location.href })
    },
    // As in a browser: popstate always, hashchange only when just the part after # differs. With env.lateBack it takes
    // a moment, as in a browser too: until then the address and the state are the old ones.
    back() {
      if (env.lateBack) void setImmediate().then(goBack)
      else goBack()
    }
  }
  function goBack() {
    const from = new URL(entries.pop().url)
    location.href = entries.at(-1).url
    for (const fn of windowEvents.get('popstate') ?? []) fn({ state: history.state })
    if (from.pathname !== location.pathname || from.hash === location.hash) return
    for (const fn of windowEvents.get('hashchange') ?? []) fn({ newURL: location.href })
  }
  // Most tests need to know what happens when a change gets no answer at all. For them a lost change stays
  // lost, and its repeats take no time. With env.repeats the test sees each repeat itself.
  const lost = new Map()
  const uploads = []
  const lists = [] // Each answer to /api/photos: 'first' without a mark, then 'same' or a 'whole' new one.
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
    getResponseHeader(name) { return this.answers?.[name] ?? null }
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
        respond: (status, response, answers = {}) => {
          this.status = status
          this.response = response
          this.answers = answers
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
    timers.set(key, { callback, ms, interval, due: elapsed + ms })
    return key
  }
  const win = {
    get scrollY() { return scrollY },
    get innerWidth() { return env.viewport?.width ?? 0 },
    get innerHeight() { return env.viewport?.height ?? 0 },
    ...(env.visualViewport ? { visualViewport: env.visualViewport } : {}),
    // Nothing moves unless a test asks for it, so the next photo of the viewer is there at once.
    matchMedia: query => ({ matches: query.includes('min-width') ? Boolean(env.laptop) : query.includes('reduced-motion') && !env.motion, addEventListener() {}, removeEventListener() {} }),
    scrollTo(x, y) { scrollY = y ?? x.top },
    scrollBy(x, y) { scrollY = Math.max(0, scrollY + y) },
    ...(env.matchMedia ? { matchMedia: env.matchMedia } : {}),
    addEventListener: addWindowEvent,
    removeEventListener: removeWindowEvent
  }
  const world = {
    document, location, history, navigator: env.navigator ?? {}, AbortSignal, TextEncoder, performance: { now: () => elapsed },
    crypto: { randomUUID, subtle: webcrypto.subtle }, XMLHttpRequest, queueMicrotask,
    ...(env.createImageBitmap ? { createImageBitmap: env.createImageBitmap } : {}),
    ...(env.IntersectionObserver ? { IntersectionObserver: env.IntersectionObserver } : {}),
    window: win,
    sessionStorage: new Proxy({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    }, { // Its keys are the saved ones, as in a real page.
      ownKeys: target => [...Reflect.ownKeys(target), ...storage.keys()],
      getOwnPropertyDescriptor: (target, key) => storage.has(key)
        ? { value: storage.get(key), enumerable: true, configurable: true } : { ...Reflect.getOwnPropertyDescriptor(target, key), enumerable: false }
    }),
    localStorage: {
      getItem: key => storage.get('kept:' + key) ?? null,
      setItem: (key, value) => storage.set('kept:' + key, value),
      removeItem: key => storage.delete('kept:' + key)
    },
    setTimeout: (callback, ms) => !env.repeats && repeatWaits.includes(ms) ? queueMicrotask(callback) : timer(callback, ms),
    setInterval: (callback, ms) => timer(callback, ms, true),
    URL: env.URL ?? URL, clearTimeout: key => timers.delete(key), clearInterval: key => timers.delete(key),
    requestAnimationFrame: callback => timer(callback, 16), cancelAnimationFrame: key => timers.delete(key),
    fetch: async (path, options) => {
      const data = options.body && JSON.parse(options.body)
      const number = options.headers?.['Hafa-Change']
      if (data !== undefined) assert.match(number, /^[0-9a-f]{32}$/, 'a change without a number: ' + path)
      if (lost.has(number)) throw lost.get(number)
      // A house that isn't set up for family off island, unless a test is about that.
      const isFar = path.startsWith('/api/games/far')
      if (!isFar || env.far) calls.push({ path, data })
      let result
      try { result = isFar ? await (env.far?.(path, data) ?? { phase: 'off', msLeft: null }) : await respond(path, data, number) } catch (error) {
        if (number && !env.repeats) lost.set(number, error)
        throw error
      }
      if (path === '/api/session' && !result.error) access = result.state === 'active' ? accessLine(result) : null
      const line = late ?? (result.error === 'access-denied' ? result.access ?? null : access)
      late = null
      const status = result.status ?? (result.error ? 500 : 200)
      const answer = { headers: { get: name => name === 'Hafa-Access' ? line : name === 'Hafa-Page' ? line && (env.serverPage ?? null) : name === 'Retry-After' ? result.retryAfter ?? null : null }, ok: status < 400, status, json: async () => structuredClone(result), text: async () => JSON.stringify(result) }
      if (path !== '/api/photos' || status !== 200 || !Array.isArray(result.shown) || env.oldServer) return answer
      // As the real one: a mark for the whole list but not for what's on the TV, and no list for who has that one.
      const mark = JSON.stringify([line, { ...result, shown: result.shown.map(({ onTV, ...photo }) => photo) }])
      const same = options.headers?.['If-None-Match'] === mark
      lists.push(same ? 'same' : options.headers?.['If-None-Match'] ? 'whole' : 'first')
      const more = { ETag: mark, 'Hafa-On-TV': result.shown.filter(photo => photo.onTV).map(photo => photo.id).join(' ') }
      const unread = async () => { throw new TypeError('there is no body') }
      return { ...answer, headers: { get: name => more[name] ?? answer.headers.get(name) }, ...(same && { ok: false, status: 304, json: unread, text: unread }) }
    }
  }
  // One at a time is easier to follow. Tests about sending two at once ask for it.
  runInNewContext(env.twoAtOnce ? script : script.replace('MOST_LANES = 2', 'MOST_LANES = 1'), world)
  return {
    world, // The page's own functions, for a part another screen will use.
    document, main, nav, dialog, notice,
    get strip() { return body.children.find(item => item.className === 'strip') },
    get links() { return nav.querySelectorAll('a').filter(link => !link.hidden).map(link => link.href) },
    // A tap on a tab, or on any other link to a screen.
    tab(path) {
      const link = [...nav.querySelectorAll('a'), ...main.querySelectorAll('a')].find(item => item.href === path && !item.hidden) ??
        (['/devices', '/settings'].includes(path) && { closest: tag => tag.includes('a') ? { href: path } : null }) // They're behind the initial.
      assert.ok(link, 'no way to ' + path)
      this.event('click', { target: link })
    },
    calls, lists, uploads, location, storage, history,
    setAccess(role, ...rights) { access = accessLine({ role, rights }) },
    // The next answer was made before the rights changed.
    lateAccess(role, ...rights) { late = accessLine({ role, rights }) },
    get scrollY() { return scrollY },
    get now() { return elapsed },
    scroll(y) { scrollY = y },
    advance(ms) { elapsed += ms },
    // The same, and the buttons of To check come in when they should. Longer timers wait for tick().
    dwell(ms) {
      elapsed += ms
      for (const [key, job] of [...timers]) {
        if (job.interval || job.ms > 450 || job.due > elapsed) continue
        timers.delete(key)
        job.callback()
      }
    },
    // Let time go by and run each timer when it's due, in order.
    async pass(ms) {
      const end = elapsed + ms
      for (;;) {
        const next = [...timers].filter(([, job]) => job.due <= end).sort((a, b) => a[1].due - b[1].due)[0]
        if (!next) break
        const [key, job] = next
        elapsed = Math.max(elapsed, job.due)
        if (job.interval) job.due += job.ms
        else timers.delete(key)
        job.callback()
        await setImmediate()
      }
      elapsed = end
    },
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
    // On the screen, or over it, or in the sheet: one photo over the whole screen, and the line about photos being sent.
    buttonByKey: key => [main, ...body.children.filter(item => ![main, nav, dialog, notice].includes(item)), dialog]
      .flatMap(part => [...(part.dataset.control ? [part] : []), ...part.querySelectorAll('[data-control]')]).find(item => item.dataset.control === key)
  }
}

// People: the sheet for a new invite, an open invite in the list, and a control in the sheet.
const inSheet = (p, key) => p.dialog.querySelectorAll('[data-control]').find(item => item.dataset.control === key)
const inviteForm = p => {
  p.buttonByKey('invite-open').fire('click')
  return p.dialog.firstChild
}
const openInvite = (p, id = invitation.id) => p.buttonByKey('open-invite:' + id)
const linkIn = p => p.dialog.open ? p.dialog.querySelectorAll('input').find(input => input.readOnly)?.value : undefined
const qrIn = p => p.dialog.open ? p.dialog.querySelectorAll('svg').find(item => item.getAttribute('role') === 'img') : undefined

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
  assert.equal(p.main.querySelector('h1').textContent, 'Show this code')
  assert.equal(p.notice.textContent, 'Waiting for them to let you in.')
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
  p.button('Let in').fire('click')
  assert.equal(p.dialog.querySelector('form').fire('submit'), true)
  assert.equal(p.button('Same code, let in').type, 'button')
  assert.equal(attempts, 0)
  p.button('Same code, let in').fire('click')
  await setImmediate()
  assert.equal(attempts, 1)
  assert.equal(p.dialog.open, true)
  assert.match(p.dialog.textContent, /Can’t reach Hafa TV\. Check that you’re on home Wi-Fi\. This may not have gone through\./)
  p.button('Same code, let in').fire('click')
  await setImmediate()
  assert.equal(attempts, 2)
  assert.equal(p.dialog.open, false)
  assert.equal(p.notice.textContent, 'Somebody already let them in.')
  assert.equal(p.buttonByKey('review:waiting'), undefined)
})

test('successful writes stay successful if the refresh fails, and the page looks again by itself', async () => {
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
  p.buttonByKey('person:tablet').fire('click')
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
  assert.match(p.strip.textContent, /Couldn’t refresh People/)
  failRefresh = false
  p.tick(3000)
  await setImmediate()
  assert.equal(p.strip.textContent, '', 'it looks again by itself')
  assert.equal(p.document.activeElement, rename)
  assert.match(p.main.textContent, /New name/)
  assert.equal(p.calls.filter(call => call.path === '/api/devices/rename').length, 1)
})

const statusLine = p => p.main.querySelectorAll('p').find(line => line.role === 'status')

test('a page that opened before the saved sign-in was ready signs in by itself', async () => {
  let state = 'signed-out'
  let asked = 0
  const open = () => {
    asked = 0
    return page('/devices', path => {
      if (path === '/api/devices') return overview()
      assert.equal(path, '/api/session')
      asked++
      return state === 'active' ? owner : { state }
    })
  }
  const heading = p => p.main.querySelector('h1').textContent
  const settle = async () => { for (let i = 0; i < 4; i++) await setImmediate() }

  let p = open()
  await settle()
  assert.equal(heading(p), 'Hafa TV')
  state = 'active'
  await p.pass(1000)
  await settle()
  assert.equal(heading(p), 'People')

  // Nor does a slow check that began before the first timer use up the last one.
  const early = Promise.withResolvers()
  let count = 0
  p = page('/devices', path => {
    if (path === '/api/devices') return overview()
    return ++count === 2 ? early.promise : count < 3 ? { state: 'signed-out' } : owner
  })
  await settle()
  p.button('Check again').fire('click')
  await p.pass(9000)
  assert.equal(count, 2)
  early.resolve({ state: 'signed-out' })
  await settle()
  await p.pass(4000)
  await settle()
  assert.equal(heading(p), 'People')

  // Somebody who really is signed out isn't asked about for ever.
  state = 'signed-out'
  p = open()
  await settle()
  await p.pass(60_000)
  await settle()
  assert.equal(asked, 3)
  p.button('Check again').fire('click')
  await settle()
  assert.equal(asked, 4)
  assert.match(p.main.textContent, /isn’t signed in here/)
  assert.equal(statusLine(p).hidden, false)

  // A slow first check doesn't use up the second one, and a tap meanwhile still gets an answer.
  const slow = Promise.withResolvers()
  let turns = 0
  p = page('/devices', path => {
    if (path === '/api/devices') return overview()
    return ++turns === 2 ? slow.promise : turns < 3 ? { state: 'signed-out' } : owner
  })
  await settle()
  await p.pass(9000)
  p.button('Check again').fire('click')
  assert.equal(turns, 2)
  assert.ok(p.button('Checking…'))
  slow.resolve({ state: 'signed-out' })
  await settle()
  assert.match(p.main.textContent, /isn’t signed in here/)
  await p.pass(4000)
  await settle()
  assert.equal(heading(p), 'People')

  // Coming back to the page looks again.
  state = 'signed-out'
  p = open()
  await settle()
  state = 'active'
  p.event('visibilitychange')
  await settle()
  assert.equal(heading(p), 'People')

  // A page that was left doesn't.
  state = 'signed-out'
  p = open()
  await settle()
  p.event('pagehide')
  await p.pass(60_000)
  p.event('visibilitychange')
  await settle()
  assert.equal(asked, 1)
})

test('the signed-out screen checks again on coming back, not on leaving, and only complains after a tap', async () => {
  const settle = async () => { for (let i = 0; i < 4; i++) await setImmediate() }
  let answer = () => ({ state: 'signed-out' })
  let asked = 0
  const p = page('/devices', path => {
    if (path === '/api/devices') return overview()
    assert.equal(path, '/api/session')
    asked++
    return answer()
  })
  await settle()
  assert.equal(asked, 1)
  await p.pass(999)
  assert.equal(asked, 1)
  answer = () => { throw new TypeError('offline') }
  await p.pass(1)
  await settle()
  const line = statusLine(p)
  assert.equal(asked, 2)
  assert.equal(line.textContent, '') // Its own checks fail quietly.
  p.button('Check again').fire('click')
  await settle()
  assert.equal(asked, 3)
  assert.notEqual(line.textContent, '')

  p.document.visibilityState = 'hidden'
  p.event('visibilitychange')
  await settle()
  assert.equal(asked, 3)
  answer = () => owner
  p.document.visibilityState = 'visible'
  p.event('visibilitychange')
  await settle()
  assert.equal(p.main.querySelector('h1').textContent, 'People')

  // Signed in: neither coming back nor the old timers ask again.
  const before = asked
  p.event('visibilitychange')
  await p.pass(60_000)
  await settle()
  assert.equal(p.calls.filter(call => call.path === '/api/session').length, before)
})

test('a read that drops is tried again quietly', async () => {
  let drops = 0
  let reads = 0
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') {
      reads++
      if (drops-- > 0) throw TypeError('Load failed')
      return overview()
    }
    assert.fail(path)
  })
  const settle = async () => {
    await setImmediate()
    await p.pass(1300)
    await setImmediate()
  }
  const failed = () => /Couldn’t refresh People/.test(p.strip.textContent)
  await setImmediate()
  drops = 2
  reads = 0
  p.event('visibilitychange')
  await settle()
  assert.equal(reads, 3)
  assert.equal(failed(), false)
  drops = 3
  p.event('visibilitychange')
  await settle()
  assert.equal(reads, 6)
  assert.equal(failed(), true, 'three in a row are a real problem')

  drops = 2
  reads = 0
  p.event('visibilitychange')
  await setImmediate()
  p.event('pagehide')
  await settle()
  assert.equal(reads, 1, 'a page that was left asks no more')
})

const bodyText = p => p.document.body.textContent
const settled = async () => { for (let i = 0; i < 6; i++) await setImmediate() }

test('a change that gets no answer is sent again with its number, and the page says so meanwhile', async () => {
  const numbers = []
  let answer
  const p = page('/devices', (path, data, number) => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview({ invites: [invitation] })
    assert.equal(path, '/api/invites/cancel')
    assert.deepEqual(data, { id: invitation.id })
    numbers.push(number)
    return answer(numbers.length)
  }, new Map(), { repeats: true })
  await settled()
  const cancel = async () => {
    numbers.length = 0
    openInvite(p).fire('click')
    p.dialog.querySelector('form').fire('submit')
    await settled()
  }

  // The third try gets through.
  answer = tries => { if (tries < 3) throw TypeError('Load failed'); return {} }
  await cancel()
  assert.equal(numbers.length, 1)
  assert.match(p.dialog.textContent, /Trying again…/, 'in the dialog, not behind it')
  assert.equal(p.dialog.firstChild.tag, 'form')
  await p.pass(600)
  await settled()
  assert.equal(numbers.length, 2)
  p.button('Back').fire('click')
  assert.doesNotMatch(p.dialog.textContent, /Trying again…/)
  assert.match(bodyText(p), /Trying again…/, 'still said after the question is closed')
  await p.pass(2500)
  await settled()
  assert.equal(numbers.length, 3)
  assert.equal(new Set(numbers).size, 1)
  assert.doesNotMatch(bodyText(p), /Trying again…/)
  assert.equal(p.notice.textContent, 'Invite cancelled.')
  const [before] = numbers

  // A time-out is no answer either. An answer of any other kind is final.
  answer = tries => { if (tries === 1) throw new DOMException('Too slow', 'TimeoutError'); return tries === 2 ? { status: 408, error: 'request-timeout' } : { status: 503, error: 'photo-checking' } }
  await cancel()
  await p.pass(3100)
  await settled()
  assert.equal(numbers.length, 3)
  assert.notEqual(numbers[0], before, 'another change has another number')
  assert.match(p.dialog.textContent, /Still updating the TV/)
  answer = () => ({ status: 409, error: 'cancelled' })
  p.dialog.querySelector('form').fire('submit')
  await settled()
  await p.pass(3100)
  assert.equal(numbers.length, 4)
  assert.equal(p.dialog.open, false)
  assert.equal(p.notice.textContent, 'Invite cancelled.', 'it is what they asked for')
})

test('after four tries, some ten seconds, the page says what is true, and says so when Hafa TV is back', async () => {
  for (const [navigator, words] of [
    [{ onLine: true }, /Can’t reach Hafa TV\. Check that you’re on home Wi-Fi\. This may not have gone through\./],
    [{ onLine: false }, /No connection\. Check the Wi-Fi\. This may not have gone through\./]
  ]) {
    let down = false
    let tries = 0
    const p = page('/devices', path => {
      if (path.includes('cancel')) tries++
      if (down) throw TypeError('Load failed')
      return path === '/api/session' ? owner : path === '/api/devices' ? overview({ invites: [invitation] }) : {}
    }, new Map(), { repeats: true, navigator })
    await settled()
    down = true
    openInvite(p).fire('click')
    p.dialog.querySelector('form').fire('submit')
    await settled()
    if (navigator.onLine) {
      await p.pass(10_000)
      assert.equal(tries, 3)
      assert.match(bodyText(p), /Trying again…/, 'a restart of the page takes less than this')
    }
    await p.pass(30_000)
    await settled()
    assert.equal(tries, 4)
    assert.match(p.dialog.textContent, words)
    assert.doesNotMatch(bodyText(p), /Trying again…/)
    down = false
    await p.pass(3000)
    await settled()
    assert.match(p.dialog.textContent, /Hafa TV is back\. Check what’s shown here first, then try again\./)
    assert.equal(p.dialog.querySelectorAll('p').find(line => line.role === 'status').classes.has('inline-error'), false)
    p.dialog.querySelector('form').fire('submit')
    await settled()
    assert.equal(p.dialog.open, false)
  }
})

test('a phone without a connection sends the change as soon as it is back', async () => {
  const navigator = { onLine: false }
  let tries = 0
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview({ invites: [invitation] })
    if (path !== '/api/invites/cancel') return {}
    tries++
    if (!navigator.onLine) throw TypeError('Load failed')
    return {}
  }, new Map(), { repeats: true, navigator })
  await settled()
  openInvite(p).fire('click')
  p.dialog.querySelector('form').fire('submit')
  await settled()
  await p.pass(4000)
  assert.equal(tries, 1)
  navigator.onLine = true
  p.event('online')
  await settled()
  assert.equal(tries, 2)
  assert.equal(p.notice.textContent, 'Invite cancelled.')
})

test('asking again for an invite that got no answer asks for the same one', async () => {
  let asked
  let down = true
  const p = page('/devices', (path, data, number) => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview()
    asked = [data.name, number]
    if (down) throw TypeError('Load failed')
    return { ...invitation, secret, name: data.name }
  }, new Map(), { repeats: true })
  await settled()
  let form = inviteForm(p)
  const create = async () => {
    form.fire('submit')
    await settled()
    await p.pass(11_000)
    await settled()
    return asked
  }
  const first = await create()
  assert.deepEqual(await create(), first)
  form.querySelector('input').value = 'Test tablet'
  const named = await create()
  assert.equal(named[0], 'Test tablet')
  assert.notEqual(named[1], first[1])
  down = false
  assert.deepEqual(await create(), named)
  form = inviteForm(p)
  const next = await create()
  assert.equal(next[0], undefined)
  assert.equal(new Set([first[1], named[1], next[1]]).size, 3)
})

test('an invite that is gone is never given again', async () => {
  for (const who of ['this phone', 'this phone, but the list is old', 'this phone, but nobody heard', 'another phone']) {
    let down = true
    let deaf = false
    let old = false
    let invites = []
    const answers = new Map() // Like the server: the same number gets the same answer.
    const p = page('/devices', (path, data, number) => {
      if (path === '/api/session') return owner
      if (path === '/api/devices') return old ? { error: 'try-again' } : overview({ invites })
      if (path === '/api/invites/cancel') {
        invites = []
        if (deaf) throw TypeError('Load failed')
        return {}
      }
      if (path !== '/api/invites') return {}
      if (!answers.has(number)) {
        const id = 'invite-' + answers.size
        answers.set(number, { ...invitation, id, secret })
        invites = [{ ...invitation, id }]
      }
      if (down) throw TypeError('Load failed')
      return answers.get(number)
    }, new Map(), { repeats: true })
    const wait = async ms => { await settled(); await p.pass(ms); await settled() }
    const create = async () => { inviteForm(p).fire('submit'); await wait(11_000) }
    await settled()
    await create()
    p.dialog.fire('cancel')
    openInvite(p, 'invite-0').fire('click')
    assert.match(p.dialog.textContent, /This link can’t be shown again/, who)
    p.dialog.fire('cancel')
    down = false
    if (who === 'another phone') {
      invites = []
      await wait(3000)
    } else {
      deaf = who.endsWith('heard')
      old = who.endsWith('old')
      openInvite(p, 'invite-0').fire('click')
      p.dialog.querySelector('form').fire('submit')
      await wait(deaf ? 11_000 : 0)
      if (deaf) p.button('Back').fire('click')
    }
    await create()
    assert.equal(answers.size, 2, who)
    assert.equal(invites.length, 1, who)
    assert.ok(linkIn(p).includes(secret), 'the link is there: ' + who)
  }
})

test('a change that fails after its question was closed is still said', async () => {
  let down = false
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview({ devices: [owner, tablet] })
    assert.equal(path, '/api/devices/remove')
    if (down) throw TypeError('Load failed')
    return {}
  }, new Map(), { repeats: true })
  await settled()
  down = true
  p.buttonByKey('person:tablet').fire('click')
  p.buttonByKey('remove:tablet').fire('click')
  p.dialog.querySelector('form').fire('submit')
  await settled()
  await p.pass(600)
  p.button('Back').fire('click')
  assert.equal(p.dialog.open, false)
  await p.pass(9500)
  await settled()
  assert.equal(p.notice.textContent, 'Can’t reach Hafa TV. Check that you’re on home Wi-Fi. This may not have gone through.')
})

test('Devices is up to date as soon as you come back to it', async () => {
  let devices = [owner, tablet]
  const p = page('/devices', path => path === '/api/session' ? owner : overview({ devices }))
  await settled()
  const asked = p.calls.length
  p.document.visibilityState = 'hidden'
  p.event('visibilitychange')
  devices = [owner]
  await p.pass(9000)
  assert.equal(p.calls.length, asked, 'it rests while nobody looks')
  assert.ok(p.buttonByKey('person:tablet'))
  p.document.visibilityState = 'visible'
  p.event('visibilitychange')
  await settled()
  assert.equal(p.buttonByKey('person:tablet'), undefined)
  devices = [owner, tablet]
  p.event('online')
  await settled()
  assert.ok(p.buttonByKey('person:tablet'))
})

test('New album can be cancelled while it is on its way, and says how it ended', async () => {
  for (const [answer, words] of [
    [w => w.resolve({ choice: { mode: 'all', version: 1 }, created: albumId(1), albums: [{ id: albumId(1), name: 'Beach', version: 1, onTv: false, photos: 0, leaves: 0 }] }), 'Album created.'],
    [w => w.reject(TypeError('Load failed')), 'Couldn’t confirm whether this album was created. Try again.'],
    [w => w.resolve({ status: 429, error: 'slow-down' }), 'Wait a minute and try again.']
  ]) {
    const write = Promise.withResolvers()
    const f = albumsHarness({ onRequest: path => path === '/api/albums/create' ? write.promise : undefined })
    await setImmediate()
    f.screen.button('New album').fire('click')
    f.screen.dialog.querySelector('input').value = 'Beach'
    f.screen.dialog.querySelector('form').fire('submit')
    await setImmediate()
    const cancel = f.screen.button('Cancel', f.screen.dialog)
    assert.ok(!cancel.disabled)
    if (words === 'Album created.') f.screen.dialog.fire('cancel') // Escape
    else cancel.fire('click')
    assert.equal(f.screen.dialog.open, false)
    answer(write)
    await settled()
    assert.equal(f.screen.dialog.open, false)
    assert.equal(f.screen.notice.textContent, words)
    assert.equal(f.screen.location.hash, '', 'somebody who left it isn’t taken into it')
  }
})

test('a page that could not open goes on by itself when Hafa TV is back', async () => {
  let down = true
  const p = page('/devices', path => {
    if (down) throw TypeError('Load failed')
    return path === '/api/session' ? owner : overview()
  })
  await settled()
  await p.pass(1300)
  await settled()
  const title = () => p.main.querySelector('h1').textContent
  assert.equal(title(), 'Couldn’t load Hafa TV')
  assert.match(p.main.textContent, /Can’t reach Hafa TV\. Check that you’re on home Wi-Fi\. This page keeps trying\./)
  const heading = p.main.querySelector('h1')
  await p.pass(9000)
  await settled()
  assert.equal(p.main.querySelector('h1'), heading, 'its own tries leave the screen alone')
  down = false
  await p.pass(3000)
  await settled()
  assert.equal(title(), 'People')
  const sessions = p.calls.filter(call => call.path === '/api/session').length
  await p.pass(9000)
  assert.equal(p.calls.filter(call => call.path === '/api/session').length, sessions)
})

test('every request of the page goes through one place, so every change can be repeated', () => {
  const files = readdirSync(new URL('./public/', import.meta.url)).filter(name => name.endsWith('.js'))
  const uses = pattern => files.flatMap(name =>
    [...readFileSync(new URL('./public/' + name, import.meta.url), 'utf8').matchAll(pattern)].map(() => name))
  assert.deepEqual(uses(/\bfetch\s*\(/g), ['control.js'], 'send changes with api(path, data)')
  assert.deepEqual(uses(/\bask\(path/g), Array(5).fill('control.js'), 'only api() and sendOnce() may use ask(), and read(), which changes nothing')
  assert.deepEqual(uses(/\bsendOnce\(/g), ['show-now.js', 'tv-page.js'], 'only for the keys of the TV remote')
  assert.deepEqual(uses(/\bXMLHttpRequest\b/g), ['upload-page.js'], 'only for sending photos, which have receipts')
  assert.deepEqual(uses(/\b(?:sendBeacon|WebSocket|EventSource)\b|<form[^>]+action/g), [])
  assert.doesNotMatch(files.map(name => readFileSync(new URL('./public/' + name, import.meta.url), 'utf8')).join(''), /Couldn’t connect/)
})

test('opening the page and its photos also survives a drop, but a time limit is final', async () => {
  const drops = { '/api/session': 2, '/api/photos': 2 }
  const reads = { '/api/session': 0, '/api/photos': 0 }
  const p = page('/photos', path => {
    assert.ok(path in reads, path)
    reads[path]++
    if (drops[path]-- > 0) throw TypeError('Load failed')
    return path === '/api/session' ? owner : { shown: [], hidden: [] }
  })
  for (let i = 0; i < 2; i++) { await setImmediate(); await p.pass(1300); await setImmediate() }
  assert.deepEqual(reads, { '/api/session': 3, '/api/photos': 3 })
  assert.doesNotMatch(p.main.textContent, /Couldn’t load Hafa TV/)

  let asked = 0
  const slow = page('/photos', () => { asked++; throw new DOMException('Too slow', 'TimeoutError') })
  await setImmediate()
  await slow.pass(1300)
  await setImmediate()
  assert.equal(asked, 1)
  assert.match(slow.main.textContent, /Couldn’t load Hafa TV/)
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
  // Remote keys lie next to each other and never change places.
  const [up, ok, power] = [{ dataset: { steady: '' } }, { dataset: { steady: '' } }, { dataset: {} }]
  p.advance(800)
  assert.equal(tap(up), true)
  p.advance(100)
  assert.equal(tap(ok, 100, 120), true, 'quick taps on two keys of the remote both count')
  p.advance(100)
  assert.equal(tap(power), false, 'but not on a button that came there')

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
    path === '/api/invites' ? { ...invitation, secret } : overview({ invites: [invitation] }))
  await setImmediate()
  for (let i = 0; i < 2; i++) {
    const form = inviteForm(p)
    assert.equal(inSheet(p, 'segment:member').getAttribute('aria-pressed'), 'true')
    if (i === 0) inSheet(p, 'segment:owner').fire('click')
    form.fire('submit')
    await setImmediate()
    await setImmediate()
    p.dialog.fire('cancel')
  }
  assert.deepEqual(p.calls.filter(call => call.path === '/api/invites').map(call => call.data.role), ['owner', 'member'])
})

test('a late list cannot replace a newer response', async () => {
  const older = Promise.withResolvers()
  let reads = 0
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path !== '/api/devices') return {}
    if (++reads === 1) return overview({ invites: [invitation] })
    return reads === 2 ? older.promise : overview({ devices: [owner, { ...tablet, name: 'Newest name' }] })
  })
  await setImmediate()
  p.tick(3000)
  openInvite(p).fire('click')
  p.dialog.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(reads, 3, 'a change looks again even while a look is out')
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
  p.buttonByKey('person:tablet').fire('click')
  p.buttonByKey('rename:tablet').fire('click')
  p.dialog.querySelector('form').fire('submit')
  p.button('Back').fire('click')
  p.buttonByKey('person-back').fire('click')
  p.buttonByKey('person:owner').fire('click')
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
  assert.equal(p.buttonByKey('remove:owner').hidden, true)
  assert.match(p.main.textContent, /Nobody else can manage/)
})

test('refresh takes away the link of a used or expired invite, and an open one can still be replaced', async () => {
  let invites = [invitation]
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview({ invites })
    if (path === '/api/invites') return { ...invitation, secret }
    assert.fail(path)
  })
  await setImmediate()
  openInvite(p).fire('click')
  assert.match(p.dialog.textContent, /This link can’t be shown again.*cancel this invite and make a new one/)
  p.dialog.fire('cancel')
  for (const outcome of ['used', 'expired']) {
    invites = [invitation]
    inviteForm(p).fire('submit')
    await setImmediate()
    await setImmediate()
    assert.equal(linkIn(p), 'https://example.test/join#' + secret)
    assert.ok(qrIn(p), outcome)
    // The link is still there from the list.
    p.dialog.fire('cancel')
    openInvite(p).fire('click')
    assert.equal(linkIn(p), 'https://example.test/join#' + secret)
    invites = []
    p.advance(3000)
    p.tick(3000)
    await setImmediate()
    assert.equal(p.dialog.open, false, outcome)
    assert.equal(p.notice.textContent, 'That invite is finished.')
    assert.equal(p.document.activeElement.textContent, 'People')
    assert.doesNotMatch(p.main.textContent, /Open invites/, outcome)
  }
})

test('somebody who asks while their link is on the screen is told there, with the way to their code', async () => {
  let asking = []
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/invites') return { ...invitation, secret }
    if (path === '/api/joins/confirm') return { id: 'new' }
    return overview({ invites: [invitation], waiting: asking })
  })
  await setImmediate()
  inviteForm(p).fire('submit')
  await setImmediate()
  await setImmediate()
  asking = [waiting]
  p.tick(3000)
  await setImmediate()
  assert.ok(p.dialog.contains(p.notice))
  assert.equal(toastWords(p), 'Test tablet wants to join.')
  assert.ok(qrIn(p), 'nothing moved')
  p.button('Check the code', p.notice).click()
  assert.match(p.dialog.textContent, /Is this the code on that phone\?0123/)
  assert.equal(p.notice.textContent, '')
  p.button('Same code, let in', p.dialog).click()
  await setImmediate()
  assert.equal(p.notice.textContent, 'Test tablet is in.')
  // It's in the list as well, on top, and nobody is told twice.
  assert.match(p.main.textContent, /Test tablet wants to joinIs the code on that phone 0123\?Let in/)
  openInvite(p).fire('click')
  p.tick(3000)
  await setImmediate()
  assert.notEqual(p.notice.textContent, 'Test tablet wants to join.')
})

const photo = (index, state = 'shown') => ({
  id: index.toString(16).padStart(32, '0'), version: 1, state,
  added: Date.UTC(2026, 11, 3), inRotation: state === 'shown'
})
const photoPath = (item, action) => '/api/photos/' + item.id + '/' + action
const toggle = (screen, item) => screen.buttonByKey('change:' + item.id)
// The photos on the page. In the library every tile is one button.
function grid(screen) {
  const wall = screen.main.querySelectorAll('div').find(item => item.className === 'photo-wall')
  if (!wall) return screen.main.querySelectorAll('div').find(item => item.className === 'photo-grid')
  return {
    get children() { return wall.querySelectorAll('button').filter(item => item.className === 'photo-square') },
    get textContent() { return wall.textContent },
    fire: (name, detail) => wall.fire(name, detail),
    querySelector: selector => wall.querySelector(selector),
    querySelectorAll: selector => wall.querySelectorAll(selector)
  }
}
// Choosing photos for an album: the second grid of its page, and the bar that shows.
const pickGrid = screen => screen.main.querySelectorAll('div').filter(item => item.className === 'photo-wall').at(-1)
const pickBar = screen => screen.main.querySelectorAll('section').find(item => item.className === 'photo-select-bar' && !item.hidden)
const viewerOf = screen => screen.document.body.children.find(item => item.className === 'viewer')
// A tap on a photo in the library: it opens over the whole screen.
function openPhoto(screen, item) {
  const tile = screen.buttonByKey('open-photo:' + item.id)
  assert.ok(tile, 'missing photo ' + item.id)
  tile.fire('click')
  return viewerOf(screen)
}
const closePhoto = screen => screen.buttonByKey('viewer-back').fire('click')
// The library shows other photos: 'all', 'unassigned', 'hidden', 'skipped' or 'deleted'.
function filterTo(screen, name) {
  screen.buttonByKey('photo-filter').fire('click')
  inSheet(screen, 'photo-filter:' + name).fire('click')
}
// The “…” of a photo, which opens the photo first if it isn't open yet.
function openMore(screen, { id }) {
  if (screen.location.hash !== '#photo=' + id) {
    if (viewerOf(screen)) closePhoto(screen)
    openPhoto(screen, { id })
  }
  screen.buttonByKey('photo-menu:' + id).fire('click')
}
function openGamePhotos(screen) {
  screen.buttonByKey('photo-filter').fire('click')
  inSheet(screen, 'game-photos').fire('click')
}
// Skipped is one of the library's filters. To check has its own address.
async function openSkipped(screen) {
  if (screen.location.pathname !== '/photos') screen.tab('/photos')
  await setImmediate()
  if (screen.buttonByKey('photo-filter').textContent !== 'Skipped') filterTo(screen, 'skipped')
}
async function openCheck(screen) {
  screen.tab('/check')
  await setImmediate()
}
// "3 of 14" in the title: how many are left to check, with the one on the stage.
const leftToCheck = screen => {
  const words = screen.main.querySelectorAll('p').find(item => item.className === 'check-place').textContent
  const [, number, total] = /^([\d,]+) of ([\d,]+)$/.exec(words) ?? []
  return words === '1 photo' ? 1 : total ? Number(total.replaceAll(',', '')) - Number(number.replaceAll(',', '')) + 1 : 0
}
// What's said about a choice, and its one button.
const saidWords = screen => screen.notice.classes.has('sr-only') ? '' : screen.notice.textContent
const saidButton = screen => saidWords(screen) ? screen.notice.querySelectorAll('button')[0] : undefined
const saidOf = screen => ({
  get textContent() { return saidWords(screen) },
  get hidden() { return !saidWords(screen) },
  querySelector: name => screen.notice.querySelectorAll(name)[0],
  querySelectorAll: name => screen.notice.querySelectorAll(name)
})
const checkText = screen => reviewSection(screen).textContent + '\n' + saidWords(screen) + '\n' + screen.strip.textContent
const photoCountText = screen => screen.main.querySelectorAll('p').find(item => item.className === 'photo-count').textContent
// What the page says about the photos: the message above the tabs, or the line there while something stays wrong.
const feedback = screen => screen.notice.textContent && !screen.notice.classes.has('sr-only') ? screen.notice : screen.strip
const toastWords = screen => screen.notice.children.find(item => item.className === 'toast-words')?.textContent ?? ''

function gallery(items, { role = owner, storage, receipt, path: address = '/photos', env } = {}) {
  let listError
  const writes = new Map()
  const library = new Map(items.map(item => [item.id, item]))
  const screen = page(address, (path, data) => {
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
      if (listError instanceof Error) throw listError
      if (listError) return listError
      const byState = state => [...library.values()].filter(item => item.state === state)
      const shown = byState('shown')
      return role.role === 'owner'
        ? { shown, hidden: byState('hidden'), waiting: byState('waiting'), skipped: byState('skipped') }
        : { shown }
    }
    assert.ok(data, path)
    const write = Promise.withResolvers()
    if (path.startsWith('/api/photos/many/')) {
      assert.equal(data.photos.length, 1)
      writes.set(photoPath(data.photos[0], path.slice('/api/photos/many/'.length)), write)
      return write.promise.then(value => value.error ? value
        : value.failed ? { changed: [], already: [], failed: [value.failed] } : { changed: [value], already: [], failed: [] })
    }
    writes.set(path, write)
    return write.promise
  }, storage, env)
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

test('hiding goes on to the next photo, keeps every photo in its place, and Undo works while the list can’t be read', async () => {
  const [a, b, c] = [photo(1), photo(2), photo(3)]
  const f = gallery([c, b, a])
  const { screen } = f
  await setImmediate()
  const original = [...grid(screen).children]
  screen.scroll(740)
  openPhoto(screen, b)
  toggle(screen, b).focus()
  toggle(screen, b).fire('click')
  assert.deepEqual([...f.writes.keys()], [photoPath(b, 'hide')])
  assert.equal(toggle(screen, b).textContent, 'Hiding…')
  toggle(screen, b).fire('click')
  assert.equal(f.writes.size, 1, 'one change at a time')
  f.listError({ status: 503, error: 'try-again' })
  f.confirm(b, 'hide')
  await setImmediate()
  // On to the next one, which has its own buttons, with the way back in the toast.
  assert.equal(screen.location.hash, '#photo=' + a.id)
  assert.equal(toggle(screen, b), undefined)
  assert.equal(toggle(screen, a).textContent, 'Hide')
  assert.equal(screen.document.activeElement, toggle(screen, a))
  assert.equal(toastWords(screen), 'Photo hidden.')
  assert.equal(screen.strip.textContent, 'Can’t reach Hafa TV. Trying again…')
  assert.deepEqual(grid(screen).children, original)
  assert.ok(original[1].classes.has('photo-dim'))
  assert.match(original[1].attributes.get('aria-label'), /added December 3, hidden/)
  screen.button('Undo').fire('click')
  assert.deepEqual(screen.calls.at(-1).data.photos, [{ id: b.id, version: 2 }])
  f.confirm(b, 'restore')
  await setImmediate()
  assert.equal(screen.location.hash, '#photo=' + b.id, 'Undo goes back to that photo')
  assert.equal(toggle(screen, b).textContent, 'Hide')
  assert.equal(original[1].classes.has('photo-dim'), false)
  f.listError(null)
  screen.tick(3000)
  await setImmediate()
  assert.equal(screen.strip.textContent, '')
  closePhoto(screen)
  assert.equal(viewerOf(screen), undefined)
  assert.equal(screen.scrollY, 740, 'closing lands on the same place')
  assert.equal(screen.document.activeElement, original[1])
  assert.deepEqual(grid(screen).children, original)
})

test('a photo that left the list keeps its place until the list is opened again', async () => {
  const [a, b, c] = [photo(1, 'hidden'), photo(2, 'hidden'), photo(3, 'hidden')]
  const f = gallery([c, b, a])
  const { screen } = f
  await setImmediate()
  filterTo(screen, 'hidden')
  const original = [...grid(screen).children]
  assert.equal(original.length, 3)
  f.library.set(b.id, { ...b, state: 'shown', version: 2 })
  f.library.delete(a.id)
  screen.tick(3000)
  await setImmediate()
  assert.deepEqual(grid(screen).children, original)
  assert.ok(original[1].querySelector('img'), 'brought back by somebody else, and still a photo')
  assert.equal(original[2].querySelector('img'), undefined, 'gone')
  assert.equal(original[2].attributes.get('aria-hidden'), 'true')
  screen.tab('/')
  screen.tab('/photos')
  await setImmediate()
  filterTo(screen, 'hidden')
  assert.deepEqual(screen.main.querySelectorAll('[data-control]').map(item => item.dataset.control).filter(key => key.startsWith('open-photo:')), ['open-photo:' + c.id])
})

test('a stale hide shows the server state, and rate limiting gives a visible refusal', async () => {
  const a = photo(1)
  const f = gallery([photo(2), a])
  const { screen } = f
  await setImmediate()
  const original = grid(screen).children[1]
  openPhoto(screen, a)
  toggle(screen, a).fire('click')
  const current = { ...a, version: 2, state: 'hidden', inRotation: false }
  f.library.set(a.id, current)
  f.refuse(a, 'hide', { failed: current })
  await setImmediate()
  assert.equal(toastWords(screen), 'Couldn’t hide the photo. It’s hidden now.')
  assert.equal(grid(screen).children[1], original)
  assert.ok(original.classes.has('photo-dim'))
  assert.match(viewerOf(screen).textContent, /Hidden from the TV/)
  toggle(screen, a).focus()
  toggle(screen, a).fire('click')
  f.refuse(a, 'restore', { status: 429, error: 'slow-down' })
  await setImmediate()
  assert.equal(toastWords(screen), 'Wait a minute and try again.')
  assert.equal(toggle(screen, a).textContent, 'Bring back')
  assert.equal(screen.document.activeElement, toggle(screen, a))
  toggle(screen, a).fire('click')
  assert.deepEqual(screen.calls.at(-1).data.photos, [{ id: a.id, version: 2 }])
  f.confirm(a, 'restore')
  await setImmediate()
  assert.equal(original.classes.has('photo-dim'), false)
  assert.match(toastWords(screen), /Photo brought back\./)
})

test('a delete that ends while another photo’s question is open leaves that question alone', async () => {
  const a = photo(1)
  const b = { ...photo(2), fileMissing: true }
  const f = gallery([a, b, photo(3)])
  const { screen } = f
  await setImmediate()
  assert.equal(viewerOf(screen), undefined, 'nothing to delete with before a photo is open')
  const viewer = openPhoto(screen, a)
  screen.buttonByKey('photo-menu:' + a.id).fire('click')
  inSheet(screen, 'menu-delete:' + a.id).fire('click')
  screen.button('Delete', screen.dialog).fire('click')
  screen.button('Close', screen.dialog).fire('click')
  assert.equal(screen.dialog.open, false)
  screen.buttonByKey('viewer-after').fire('click')
  assert.equal(screen.location.hash, '#photo=' + b.id)
  assert.match(viewer.textContent, /The file of this photo is missing/)
  f.confirm(a, 'delete', 'deleted')
  await setImmediate()
  assert.equal(screen.location.hash, '#photo=' + b.id, 'the photo somebody went on to stays')
  screen.buttonByKey('delete:' + b.id).fire('click')
  const question = screen.dialog.firstChild
  f.listError({ status: 503, error: 'try-again' })
  screen.tick(3000)
  await setImmediate()
  assert.equal(screen.dialog.firstChild, question)
  assert.equal(screen.dialog.open, true)
  screen.button('Delete', screen.dialog).fire('click')
  f.confirm(b, 'delete', 'deleted')
  await setImmediate()
  assert.equal(screen.dialog.open, false)
  assert.equal(screen.location.hash, '#photo=' + photo(3).id, 'and then the next one')
})

test('pictures that fail try again, and Back and reload restore the filter and the place', async () => {
  const a = photo(1, 'hidden')
  const b = photo(2, 'hidden')
  const f = gallery([b, a])
  const { screen } = f
  await setImmediate()
  assert.equal(photoCountText(screen), '2 photos, 2 hidden')
  filterTo(screen, 'hidden')
  assert.equal(photoCountText(screen), '2 photos')
  const tile = grid(screen).children[1]
  const image = tile.querySelector('img')
  const { src } = image
  image.src = ''
  image.fire('error')
  assert.ok(tile.classes.has('photo-broken'))
  await screen.pass(2000)
  assert.equal(image.src, src, 'by itself')
  image.src = ''
  image.fire('error')
  screen.event('online')
  assert.equal(image.src, src, 'and at once when the connection is back')
  image.fire('load')
  assert.equal(tile.classes.has('photo-broken'), false)
  screen.scroll(825)
  const viewer = openPhoto(screen, a)
  assert.equal(screen.main.inert, true, 'the page behind it is out of reach')
  const full = viewer.querySelectorAll('img').find(item => item.className === 'viewer-full')
  full.fire('error')
  await screen.pass(2500)
  full.src = ''
  full.fire('error')
  screen.buttonByKey('viewer-again').fire('click')
  assert.equal(full.src, '/api/photos/' + a.id + '/full')
  screen.history.back()
  assert.equal(viewerOf(screen), undefined)
  assert.equal(screen.main.inert, false)
  assert.equal(screen.scrollY, 825)
  screen.event('pagehide')
  const reloaded = gallery([b, a], { storage: screen.storage }).screen
  await setImmediate()
  assert.equal(reloaded.scrollY, 825)
  assert.equal(photoCountText(reloaded), '2 photos')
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
  const nothing = () => screen.main.querySelectorAll('div').find(item => item.className === 'photo-nothing')
  assert.equal(nothing().hidden, true)
  f.library.delete(a.id)
  screen.tick(3000)
  await setImmediate()
  assert.equal(grid(screen).children.length, 0)
  assert.equal(nothing().hidden, false)
  assert.match(nothing().textContent, /No photos yet/)
  f.library.set(photo(2).id, photo(2))
  screen.tick(3000)
  await setImmediate()
  assert.ok(grid(screen).querySelector('img'))
  assert.equal(nothing().hidden, true)
})

test('after someone else changes a photo and changes it back, the next tap uses the new version', async () => {
  const a = photo(1)
  const f = gallery([a, photo(2)])
  const { screen } = f
  await setImmediate()
  openPhoto(screen, a)
  f.library.set(a.id, { ...a, version: 3 })
  screen.tick(3000)
  await setImmediate()
  toggle(screen, a).fire('click')
  assert.equal(screen.calls.at(-1).data.photos[0].version, 3)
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

test('a phone without a connection says so on Photos and on To check', async () => {
  const navigator = {}
  let down = false
  const p = page('/photos', path => {
    if (down) throw TypeError('Load failed')
    if (path === '/api/session') return owner
    if (path === '/api/review') return { immich: 'ok', paused: null, checking: false, waiting: 0, approving: 0, next: [], recent: [] }
    if (path === '/api/review/skipped') return { items: [], next: null }
    return { shown: [photo(1)], hidden: [], waiting: [], skipped: [] }
  }, new Map(), { navigator })
  await settled()
  p.tab('/check')
  await settled()
  for (const [onLine, words] of [[false, 'No connection. Check the Wi-Fi.'], [true, 'Can’t reach Hafa TV. Trying again…']]) {
    navigator.onLine = onLine
    down = true
    for (const path of ['/photos', '/check']) {
      p.tab(path)
      await p.pass(16_000)
      await settled()
      assert.equal(p.strip.textContent, words)
    }
  }
  down = false
  await p.pass(16_000)
  await settled()
  assert.equal(p.strip.textContent, '')
})

test('a hide without an answer says it may not have gone through, and trying again is the same change', async () => {
  const a = photo(1)
  const f = gallery([a, photo(2)])
  const { screen } = f
  await setImmediate()
  openPhoto(screen, a)
  toggle(screen, a).fire('click')
  f.listError({ status: 503, error: 'try-again' })
  f.writes.get(photoPath(a, 'hide')).reject(TypeError('Load failed'))
  await settled()
  assert.match(toastWords(screen), /This may not have gone through\. Try again\./)
  assert.equal(screen.location.hash, '#photo=' + a.id, 'nobody is taken on to the next photo')
  assert.equal(toggle(screen, a).textContent, 'Hide')
})

test('a hidden photo stays in its place, and can be brought back there long after Undo went', async () => {
  const a = photo(1)
  const f = gallery([photo(2), a])
  const { screen } = f
  await setImmediate()
  openPhoto(screen, a)
  toggle(screen, a).fire('click')
  f.confirm(a, 'hide')
  await setImmediate()
  assert.ok(screen.button('Undo', screen.notice))
  await screen.pass(600_000)
  assert.equal(screen.notice.querySelectorAll('button').length, 0)
  closePhoto(screen)
  assert.equal(grid(screen).children.length, 2)
  openPhoto(screen, a)
  assert.equal(toggle(screen, a).textContent, 'Bring back')
  toggle(screen, a).fire('click')
  assert.equal(f.writes.size, 2)
  f.confirm(a, 'restore')
  await setImmediate()
  assert.match(toastWords(screen), /Photo brought back\./)
})

const uploadPickers = screen => screen.document.body.children.filter(input => input.type === 'file')
const sendingStrip = screen => screen.buttonByKey('sending')
// Each sent photo has its line in the list that the strip opens.
function sendingList(screen) {
  const open = () => screen.dialog.querySelectorAll('div').find(item => item.className === 'stack upload-results-panel')
  if (!open()) sendingStrip(screen).fire('click')
  return open()
}
const uploadRows = screen => sendingList(screen).querySelectorAll('li').filter(item => item.className === 'upload-result')
// A tap on a link, wherever it is.
async function goTo(screen, href) {
  screen.event('click', { target: { closest: tag => tag.split(', ').includes('a') ? { href } : null } })
  await settled()
  screen.advance(600)
}
async function until(ready) {
  for (let turn = 0; turn < 200 && !ready(); turn++) await delay(5)
  assert.ok(ready())
}
// Until it has nothing more to try by itself.
async function goOn(screen) {
  for (const ms of [3000, 6000, 12000, 30000]) screen.tick(ms)
  await settled()
}
const synthFile = (name, size = 1000, type = 'image/jpeg') => ({ name, size, type })

function pickFiles(screen, files, retry = false) {
  const picker = uploadPickers(screen)[retry ? 1 : 0]
  assert.ok(picker, 'missing file picker')
  picker.files = files
  picker.fire('change')
}

test('a photo somebody sent can go on the TV once it has been on the screen for 450 ms, not after an error, and changes by others are said', async () => {
  const [w1, w2, w3] = [photo(1, 'waiting'), photo(2, 'waiting'), photo(3, 'waiting')]
  const f = gallery([w1, w2], { path: '/check' })
  const { screen } = f
  await setImmediate()
  assert.equal(leftToCheck(screen), 2)

  const show = screen.buttonByKey('review-approve')
  const picture = () => reviewStageImgs(screen)[0]
  const isOff = () => show.attributes.get('aria-disabled') === 'true'
  assert.equal(picture().src, photoPath(w1, 'full'))
  assert.equal(isOff(), true)
  show.fire('click')
  assert.equal(f.writes.size, 0)

  picture().fire('load')
  screen.dwell(449)
  show.fire('click')
  assert.equal(f.writes.size, 0)
  screen.dwell(1)
  assert.equal(isOff(), false)
  show.fire('click')
  assert.equal(f.writes.has(photoPath(w1, 'show')), true)

  // The next one is there at once, and can't go on the TV with an immediate second tap.
  assert.equal(picture().src, photoPath(w2, 'full'))
  show.fire('click')
  assert.equal(f.writes.has(photoPath(w2, 'show')), false)
  f.confirm(w1, 'show')
  await setImmediate()
  assert.equal(leftToCheck(screen), 1)

  // A picture that doesn't load keeps it off, also after 450 ms.
  picture().fire('error')
  screen.dwell(450)
  assert.equal(isOff(), true)
  show.fire('click')
  assert.equal(f.writes.has(photoPath(w2, 'show')), false)

  // Loaded after another try, and seen for 450 ms, it works again.
  screen.buttonByKey('review-retry-picture').fire('click')
  assert.equal(isOff(), true)
  picture().fire('load')
  show.fire('click')
  assert.equal(f.writes.has(photoPath(w2, 'show')), false)
  screen.dwell(450)

  // Another owner acts on w2 while w3 waits behind it. w2 stays, says so, and can't be decided any more.
  f.library.set(w2.id, { ...w2, state: 'skipped', version: 2 })
  f.library.set(w3.id, w3)
  screen.tick(3000)
  await setImmediate()
  assert.equal(picture().src, photoPath(w2, 'full'))
  assert.match(reviewSection(screen).textContent, /Someone else already skipped this photo/)
  show.fire('click')
  assert.equal(f.writes.has(photoPath(w2, 'show')), false)
  screen.buttonByKey('review-next-photo').fire('click')
  assert.equal(picture().src, photoPath(w3, 'full'))
  assert.equal(isOff(), true)
})

test('after the page was gone nobody has to guess: one button chooses the same photos again, and it opens within the tap', async () => {
  const rows = ['a', 'b', 'c'].map(letter => ({ id: letter.repeat(32), phase: 'unknown', size: 1000 }))
  const storage = new Map([['hafa-control:photos:owner:uploads', JSON.stringify(rows)]])
  const { screen } = gallery([photo(1)], { storage, receipt: id => id === rows[0].id ? { photo: photo(1) } : { received: false } })
  await settled()
  assert.equal(sendingStrip(screen).textContent, '1 of 3 are in · Choose them again')
  assert.equal(uploadRows(screen).length, 1, 'a photo nobody can name has no line')
  assert.match(sendingList(screen).textContent, /1 of 3 are in\.Choose the same photos again, and we’ll skip the ones that are there\./)
  screen.button('Choose the photos again').fire('click')
  assert.equal(uploadPickers(screen)[0].clicks, 1)
})

test('receipt checks distinguish confirmed missing from unreachable, and the kept list has no names in it', async () => {
  const storage = new Map()
  let failChecks = true
  const { screen } = gallery([], { storage, receipt() {
    if (failChecks) throw Error('offline')
    return { received: false }
  } })
  await setImmediate()
  pickFiles(screen, [synthFile('first.jpg'), synthFile('second.jpg')])
  await setImmediate()
  screen.uploads[0].fail('error')
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /Hafa TV couldn’t tell if this photo arrived\. Look in Photos, or add it again\./)
  screen.button('Check if it arrived', uploadRows(screen)[0]).fire('click')
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /Hafa TV couldn’t tell if this photo arrived\. Look in Photos, or add it again\./)
  assert.ok(screen.button('Try again', uploadRows(screen)[0]))
  failChecks = false
  screen.button('Check if it arrived', uploadRows(screen)[0]).fire('click')
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /This photo didn’t arrive\. Try again\./)
  assert.equal(uploadRows(screen)[0].querySelectorAll('button').some(b => b.textContent === 'Check if it arrived'), false)
  assert.doesNotMatch([...storage].join(), /first\.jpg|second\.jpg/)
})

test('failed list check shows slow notice while upload progress moved in the last 20 seconds and returns to normal', async () => {
  const f = gallery([photo(1)])
  const { screen } = f
  await setImmediate()

  pickFiles(screen, [synthFile('slow.jpg', 2000)])
  await setImmediate()
  assert.equal(screen.uploads.length, 1)

  // No progress has moved yet (including a 0-byte event), so a failed list check still reports unreachable.
  screen.uploads[0].progress(0, 2000)
  f.listError(Error('offline'))
  screen.tick(3000)
  await setImmediate()
  assert.equal(feedback(screen).textContent, 'Can’t reach Hafa TV. Trying again…')

  // Once progress moves, the notice switches to the slow-connection message.
  screen.uploads[0].progress(500, 2000)
  assert.equal(feedback(screen).textContent, 'Your connection is slow. Still sending…')

  // Still slow just under 20 seconds later; a duplicate non-advancing progress event does not extend the window.
  screen.advance(19_000)
  screen.uploads[0].progress(500, 2000)
  screen.tick(3000)
  await setImmediate()
  assert.equal(feedback(screen).textContent, 'Your connection is slow. Still sending…')

  // At 20 seconds with no progress, it returns to Can't reach Hafa TV.
  screen.advance(1_000)
  screen.tick(20_000)
  assert.equal(feedback(screen).textContent, 'Can’t reach Hafa TV. Trying again…')

  // Progress moving again restores the slow notice; a successful list check clears it.
  screen.uploads[0].progress(1000, 2000)
  assert.equal(feedback(screen).textContent, 'Your connection is slow. Still sending…')
  f.listError(null)
  screen.tick(3000)
  await setImmediate()
  assert.equal(feedback(screen).textContent, '')

  // If the list fails again while sending and then the upload finishes, it stops saying Still sending.
  f.listError(Error('offline'))
  screen.tick(3000)
  await setImmediate()
  assert.equal(feedback(screen).textContent, 'Your connection is slow. Still sending…')
  screen.uploads[0].respond(200, { photo: photo(2) })
  await setImmediate()
  assert.equal(screen.strip.textContent, 'Can’t reach Hafa TV. Trying again…')
  assert.equal(toastWords(screen), 'Photo added.')

  // When the list recovers, the notice clears completely.
  f.listError(null)
  screen.tick(3000)
  await setImmediate()
  assert.equal(screen.strip.textContent, '')
})

test('an upload that keeps moving is never cut, and one that stops is given up after 90 seconds', async () => {
  const f = gallery([])
  const { screen } = f
  await setImmediate()
  pickFiles(screen, [synthFile('slow.jpg', 2000)])
  await setImmediate()
  const [upload] = screen.uploads

  // Far longer than the limit in all, with a long silence before each step.
  for (const loaded of [400, 800, 1200]) {
    await screen.pass(80_000)
    upload.progress(loaded, 2000)
  }
  assert.equal(upload.aborted, false)
  assert.match(uploadRows(screen)[0].textContent, /Sending 60%/)

  // Reports that say nothing new don't count as moving.
  await screen.pass(50_000)
  upload.progress(1200, 2000)
  await screen.pass(39_000)
  assert.equal(upload.aborted, false)
  await screen.pass(1_000)
  assert.equal(upload.aborted, true)
  assert.match(uploadRows(screen)[0].textContent, /Hafa TV couldn’t tell if this photo arrived\. Look in Photos, or add it again\./)
  assert.ok(screen.button('Try again', uploadRows(screen)[0]))
})

test('a phone waking up lets waiting progress arrive before giving an upload up', async () => {
  const { screen } = gallery([])
  await setImmediate()
  pickFiles(screen, [synthFile('locked.jpg', 2000), synthFile('gone.jpg', 2000)])
  await setImmediate()
  const [upload] = screen.uploads
  upload.progress(400, 2000)
  // Asleep for ten minutes: the timer runs first, then the progress that was waiting.
  screen.advance(600_000)
  screen.tick(90_000)
  await setImmediate()
  assert.equal(upload.aborted, false)
  upload.progress(1600, 2000)
  await screen.pass(60_000)
  assert.equal(upload.aborted, false)
  upload.respond(200, { photo: photo(1) })
  await setImmediate()

  // Nothing was waiting: it's given up half a minute after waking.
  const second = screen.uploads[1]
  screen.advance(600_000)
  screen.tick(90_000)
  await setImmediate()
  assert.equal(second.aborted, false)
  await screen.pass(30_000)
  assert.equal(second.aborted, true)
})

test('a photo that is being prepared gets two minutes, then its receipt is checked', async () => {
  let receipt = { received: false }
  const { screen } = gallery([], { receipt: () => receipt })
  await setImmediate()
  pickFiles(screen, [synthFile('one.jpg', 2000), synthFile('two.jpg', 2000)])
  await setImmediate()
  const [first] = screen.uploads
  first.progress(1000, 2000)
  first.progress(2000, 2000)
  await screen.pass(119_000)
  assert.equal(first.aborted, false)
  assert.match(uploadRows(screen)[0].textContent, /Preparing…/)
  receipt = { photo: photo(1) }
  await screen.pass(1_000)
  await setImmediate()
  assert.equal(first.aborted, true)
  assert.match(uploadRows(screen)[0].textContent, /Added/)
  assert.equal(screen.uploads.length, 2, 'the next photo goes on')

  // Leaving the page stops the one being sent.
  screen.event('pagehide')
  assert.equal(screen.uploads[1].aborted, true)
})

test('retry after a stall reuses the upload id and saves one photo when the first upload had arrived', async () => {
  const receipts = new Map()
  const saved = []
  const f = gallery([], {
    receipt(id) { return receipts.get(id) ?? { received: false } }
  })
  const { screen } = f
  await setImmediate()

  // Case 1: First upload stalls on the client, but had in fact arrived on the server before Retry.
  pickFiles(screen, [synthFile('first-arrived.jpg', 2000)])
  await setImmediate()
  assert.equal(screen.uploads.length, 1)
  const firstId = screen.uploads[0].path.slice('/api/photos/upload/'.length)

  screen.advance(90_000)
  screen.tick(90_000)
  await setImmediate()
  assert.equal(screen.uploads[0].aborted, true)
  assert.match(uploadRows(screen)[0].textContent, /Hafa TV couldn’t tell if this photo arrived\. Look in Photos, or add it again\./)

  const savedFirst = photo(1)
  saved.push(savedFirst)
  receipts.set(firstId, { photo: savedFirst })

  screen.button('Try again', uploadRows(screen)[0]).fire('click')
  await setImmediate()
  assert.equal(screen.uploads.length, 1, 'must not re-upload once the receipt confirms arrival')
  assert.equal(saved.length, 1)
  assert.match(uploadRows(screen)[0].textContent, /Added/)

  // Case 2: Stall -> Check if it arrived says missing -> first upload then arrives -> Retry still saves only one photo.
  pickFiles(screen, [synthFile('late-arrival.jpg', 2000)])
  await setImmediate()
  assert.equal(screen.uploads.length, 2)
  const secondId = screen.uploads[1].path.slice('/api/photos/upload/'.length)

  screen.advance(90_000)
  screen.tick(90_000)
  await setImmediate()
  assert.equal(screen.uploads[1].aborted, true)

  screen.button('Check if it arrived', uploadRows(screen)[0]).fire('click')
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /This photo didn’t arrive\. Try again\./)

  const savedSecond = photo(2)
  saved.push(savedSecond)
  receipts.set(secondId, { photo: savedSecond })

  screen.button('Try again', uploadRows(screen)[0]).fire('click')
  await setImmediate()
  assert.equal(screen.uploads.length, 2, 'Retry checks the receipt again even after an earlier missing result')
  assert.equal(saved.length, 2)
  assert.match(uploadRows(screen)[0].textContent, /Added/)

  // Case 3: Stall -> did not arrive -> Retry reuses the exact same upload id so server idempotency applies.
  pickFiles(screen, [synthFile('resend-same-id.jpg', 2000)])
  await setImmediate()
  assert.equal(screen.uploads.length, 3)
  const thirdPath = screen.uploads[2].path

  screen.advance(90_000)
  screen.tick(90_000)
  await setImmediate()
  assert.equal(screen.uploads[2].aborted, true)

  screen.button('Try again', uploadRows(screen)[0]).fire('click')
  await setImmediate()
  assert.equal(screen.uploads.length, 4)
  assert.equal(screen.uploads[3].path, thirdPath)
  screen.uploads[3].respond(200, { photo: photo(3) })
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /Added/)
})

test('photos chosen again are recognised: those that are in aren’t sent, and the others take the place of the lost ones', async () => {
  const storage = new Map()
  const file = (name, text) => new File([text], name, { type: 'image/jpeg' })
  const files = () => [file('a.jpg', 'aaaa'), file('b.jpg', 'bbbb'), file('c.jpg', 'cccc'), file('d.jpg', 'dddd')]
  const received = new Map()
  const receipt = id => received.get(id) ?? { received: false }
  const before = gallery([], { storage, receipt })
  await settled()
  pickFiles(before.screen, files())
  await settled()
  for (const index of [0, 1]) {
    received.set(before.screen.uploads[index].path.split('/').at(-1), { photo: photo(index + 1) })
    before.screen.uploads[index].respond(200, { photo: photo(index + 1) })
    await settled()
  }
  await until(() => JSON.parse(storage.get('hafa-control:photos:owner:uploads')).filter(row => row.mark && row.phase === 'received').length === 2)

  // The tab is gone, and another one knows what was on its way.
  for (const key of [...storage.keys()]) if (!key.startsWith('kept:')) storage.delete(key)
  // Somebody deletes the second one meanwhile.
  received.set([...received.keys()][1], { photo: { ...photo(2), state: 'deleted' } })
  const { screen } = gallery([photo(1)], { storage, receipt, path: '/photos' })
  await settled()
  assert.equal(sendingStrip(screen).textContent, '1 of 4 are in · Choose them again')
  // Another photo with the same name and size as one that's in is another photo.
  pickFiles(screen, [...files(), file('a.jpg', 'AAAA')])
  await until(() => screen.uploads.length)
  const names = []
  for (let index = 0; index < 4; index++) {
    names.push(screen.uploads[index].file.name + (await screen.uploads[index].file.text()))
    screen.uploads[index].respond(200, { photo: photo(index + 11) })
    await settled()
  }
  assert.deepEqual(names, ['b.jpgbbbb', 'c.jpgcccc', 'd.jpgdddd', 'a.jpgAAAA'])
  assert.equal(screen.uploads.length, 4)
  assert.equal(sendingStrip(screen).textContent, 'All 5 photos are in')
  sendingList(screen)
  screen.button('Done').fire('click')
  assert.equal(sendingStrip(screen).hidden, true)
  assert.equal([...storage.keys()].some(key => key.endsWith('uploads')), false)
})

test('after a reload a photo that had failed is among those to choose again', async () => {
  const rows = [
    { id: 'a'.repeat(32), phase: 'received', size: 5, called: '1', receipt: { photo: { id: photo(1).id, state: 'shown' } } },
    { id: 'b'.repeat(32), phase: 'failed', error: 'server-error', size: 1000 },
    { id: 'c'.repeat(32), phase: 'failed', error: 'body-too-large', size: 1000 }
  ]
  const { screen } = gallery([photo(1)], { storage: new Map([['hafa-control:photos:owner:uploads', JSON.stringify(rows)]]),
    receipt: id => id[0] === 'a' ? { photo: photo(1) } : { received: false } })
  await settled()
  assert.equal(sendingStrip(screen).textContent, '1 of 3 are in · Choose them again')
  assert.deepEqual(uploadRows(screen).map(row => row.dataset.state), ['problem', 'done'])
})

test('a phone that let go of a photo’s file asks for it again, and the others go on', async () => {
  const { screen } = gallery([])
  await settled()
  const lostFile = { ...synthFile('gone.jpg'), slice: () => ({ arrayBuffer: async () => { throw Error('NotReadableError') } }) }
  pickFiles(screen, [lostFile, synthFile('fine.jpg')])
  await settled()
  screen.uploads[0].fail('error')
  await settled()
  screen.tick(3000)
  await settled()
  assert.equal(screen.uploads.length, 2)
  screen.uploads[1].respond(200, { photo: photo(1) })
  await settled()
  screen.tick(3000)
  await settled()
  assert.equal(screen.uploads.length, 2)
  assert.equal(sendingStrip(screen).textContent, '1 of 2 are in · Choose them again')
})

test('after a cut connection it goes on by itself, asks first what arrived, and gives up on one photo after four times', async () => {
  let online = true
  const received = new Map()
  const { screen } = gallery([], { receipt(id) {
    if (!online) throw Error('offline')
    return received.get(id) ?? { received: false }
  } })
  await settled()
  pickFiles(screen, [synthFile('one.jpg'), synthFile('two.jpg'), synthFile('bad.jpg')])
  await settled()
  received.set(screen.uploads[0].path.split('/').at(-1), { photo: photo(1) }) // It arrived. Only the answer got lost.
  online = false
  screen.uploads[0].fail('error')
  await settled()
  assert.equal(sendingStrip(screen).textContent, 'Trying again soon · 0 of 3 are in')
  screen.tick(3000)
  await settled()
  assert.equal(screen.uploads.length, 2)
  screen.uploads[1].fail('error')
  await settled()
  online = true
  screen.event('online')
  await settled()
  assert.equal(screen.uploads.length, 3)
  screen.uploads[2].fail('error') // The last one never gets through.
  await settled()
  const last = screen.uploads[2].path
  for (let next = 3, turn = 0; turn < 12; turn++) {
    screen.advance(50_000)
    await goOn(screen)
    const upload = screen.uploads[next]
    if (!upload) break
    next++
    if (upload.path === last) upload.fail('error')
    else upload.respond(200, { photo: photo(2) })
    await settled()
  }
  assert.equal(screen.uploads.filter(({ path }) => path === last).length, 4)
  assert.equal(sendingStrip(screen).textContent, '2 of 3 are in · 1 couldn’t be sent')
  screen.button('Try again', uploadRows(screen)[0]).fire('click')
  await settled()
  screen.uploads.at(-1).respond(200, { photo: photo(3) })
  await settled()
  assert.equal(sendingStrip(screen).textContent, 'All 3 photos are in')
})

test('photos chosen while receipts are being checked are sent afterwards', async () => {
  const held = Promise.withResolvers()
  let checks = 0
  const storage = new Map([['hafa-control:photos:owner:uploads', JSON.stringify([{ id: 'a'.repeat(32), phase: 'unknown' }])]])
  const { screen } = gallery([], {
    storage,
    receipt() {
      if (checks++ === 0) throw Error('offline')
      return held.promise
    }
  })
  await setImmediate()
  screen.event('online')
  await setImmediate()
  pickFiles(screen, [synthFile('new-1.jpg'), synthFile('new-2.jpg')])
  await setImmediate()
  assert.equal(screen.uploads.length, 0)
  held.resolve({ received: false })
  await setImmediate()
  await setImmediate()
  assert.equal(screen.uploads.length, 1)
  assert.equal(screen.uploads[0].file.name, 'new-1.jpg')
  assert.match(uploadRows(screen)[1].textContent, /Photo 3/)
  assert.equal(sendingStrip(screen).textContent, '0 of 3 are in', 'the lost one still counts')
})

test('one unreachable receipt check stops the rest', async () => {
  let checks = 0
  const rows = ['a', 'b', 'c'].map(letter => ({ id: letter.repeat(32), phase: 'unknown' }))
  const storage = new Map([['hafa-control:photos:owner:uploads', JSON.stringify(rows)]])
  const { screen } = gallery([], { storage, receipt() { checks++; throw Error('offline') } })
  await setImmediate()
  assert.equal(checks, 1)
  assert.equal(sendingStrip(screen).textContent, 'Trying again soon · 0 of 3 are in')
})

test('uploads-busy and slow-down wait 2, 4, 8, 15 s up to 2 minutes with Waiting to send, then pause behind Continue sending', async () => {
  const f = gallery([])
  const { screen } = f
  await setImmediate()

  pickFiles(screen, [synthFile('one.jpg'), synthFile('two.jpg'), synthFile('three.jpg')])
  await setImmediate()
  assert.equal(screen.uploads.length, 1)

  screen.uploads[0].respond(429, { error: 'uploads-busy' })
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /Waiting to send…/)
  assert.equal(screen.uploads.length, 1)

  screen.advance(2000)
  screen.tick(2000)
  await setImmediate()
  assert.equal(screen.uploads.length, 2)
  assert.equal(screen.uploads[1].path, screen.uploads[0].path)

  screen.uploads[1].respond(429, { error: 'slow-down' })
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /Waiting to send…/)

  screen.advance(4000)
  screen.tick(4000)
  await setImmediate()
  assert.equal(screen.uploads.length, 3)
  assert.equal(screen.uploads[2].path, screen.uploads[0].path)

  screen.uploads[2].respond(200, { photo: photo(1) })
  await setImmediate()
  assert.match(uploadRows(screen)[0].textContent, /Added/)

  // Photo 2 starts automatically and keeps receiving uploads-busy for 2 minutes.
  assert.equal(screen.uploads.length, 4)
  const photo2Path = screen.uploads[3].path
  const schedule = [2000, 4000, 8000, 15000, 15000, 15000, 15000, 15000, 15000, 15000]
  for (const waitMs of schedule) {
    screen.uploads.at(-1).respond(429, { error: 'uploads-busy' })
    await setImmediate()
    assert.match(uploadRows(screen)[1].textContent, /Waiting to send…/)
    screen.advance(waitMs)
    screen.tick(waitMs)
    await setImmediate()
    assert.equal(screen.uploads.at(-1).path, photo2Path)
  }
  // One more 429 exhausts the 2-minute window and pauses behind Continue sending.
  screen.uploads.at(-1).respond(429, { error: 'uploads-busy' })
  await setImmediate()
  sendingList(screen)
  const continueBtn = screen.button('Continue sending')
  assert.equal(continueBtn.hidden, false)
  assert.match(uploadRows(screen)[2].textContent, /Not sent yet/)

  // One tap on Continue sending resumes Photo 2 and then sends Photo 3 automatically.
  continueBtn.fire('click')
  await setImmediate()
  assert.equal(screen.uploads.at(-1).path, photo2Path)
  screen.uploads.at(-1).respond(200, { photo: photo(2) })
  await setImmediate()
  assert.equal(screen.uploads.at(-1).file.name, 'three.jpg')
  screen.uploads.at(-1).respond(200, { photo: photo(3) })
  await setImmediate()
  assert.match(uploadRows(screen)[2].textContent, /Added/)
})

test('Sent again shows beside the photo state and clears when an owner acts', async () => {
  const a = { ...photo(1, 'hidden'), sentAgain: true }
  const f = gallery([a])
  const { screen } = f
  await setImmediate()
  const viewer = openPhoto(screen, a)
  assert.match(viewer.textContent, /Hidden from the TV · Sent again/)
  toggle(screen, a).fire('click')
  f.confirm(a, 'restore')
  await setImmediate()
  assert.doesNotMatch(viewer.textContent, /Sent again/)
  assert.match(viewer.textContent, /Plays on the TV/)
})

test('500, 408 and unlisted 503 say Hafa TV had a problem while a lost connection says it couldn’t tell', async () => {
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
  assert.equal(screen.uploads.length, 3, 'after three in a row the others wait for a moment')
  screen.tick(3000)
  await setImmediate()
  screen.uploads[3].fail('error')
  await setImmediate()

  const rows = uploadRows(screen)
  for (const index of [0, 1, 2]) {
    assert.match(rows[index].textContent, /Hafa TV had a problem\. Try again\./)
    assert.doesNotMatch(rows[index].textContent, /couldn’t tell if this photo arrived/)
  }
  assert.match(rows[3].textContent, /couldn’t tell if this photo arrived/)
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
  sendingList(screen)
  assert.equal(screen.button('Try all again').hidden, false)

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
    ['Photo 2', 'Photo 1', 'Photo 3', 'Photo 4', 'Photo 5'], 'the one with a problem comes first')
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

  sendingList(screen)
  const viewButton = screen.button('View photo')
  screen.uploads[1].progress(500, 2000)
  assert.equal(viewButton.isConnected, true)
  assert.equal(screen.button('View photo'), viewButton)
  assert.match(uploadRows(screen)[1].textContent, /Sending 25%/)

  screen.uploads[1].progress(2000, 2000)
  assert.equal(viewButton.isConnected, true)
  assert.equal(screen.button('View photo'), viewButton)
  assert.match(uploadRows(screen)[1].textContent, /Preparing…/)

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
  assert.match(rows[0].textContent, /That’s a video/)
  assert.match(rows[1].textContent, /That’s a video/)
  assert.match(rows[2].textContent, /too big to send/)
})

// Hours each choice lasts from the fixture's 2:00 PM Guam clock.
const nowOnTv = (more = {}) => ({ photos: [], age: null, plays: { mode: 'all', count: 2, albums: [] }, seconds: 8, ...more })

const HOURS_UP = { '1h': 1, '4h': 4, midnight: 10, '3d': 72, '7d': 168 }

function tvPage(initial = {}, { role = owner, storage, onPost, path: address = '/' } = {}) {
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
    : (({ seconds: _s, secondsVersion: _sv, dates: _d, datesVersion: _dv, ...rest }) => structuredClone(rest))(current)
  const screen = page(address, (path, data) => {
    if (path === '/api/session') return role
    if (path === '/api/tv') {
      return { available: false, state: null }
    }
    if (path === '/api/now') return nowOnTv()
    if (path === '/api/photos') return { shown: [], hidden: [], waiting: [], skipped: [], albums: [], choice: { mode: 'all', version: 1 } }
    if (path === '/api/review') return { immich: 'not-set-up' }
    if (path === '/api/devices') return overview()
    if (path === '/api/settings') {
      if (getError) return getError
      if (heldRead) {
        const early = viewFor(state)
        return heldRead.then(() => early)
      }
      return viewFor(state)
    }
    if (onPost && data !== undefined) {
      const override = onPost(path, data, state)
      if (override !== undefined) return override
    }
    if (path === '/api/settings/dates') {
      state = { ...state, dates: data.dates, datesVersion: state.datesVersion + 1 }
      return viewFor(state)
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
  // Each setting is in a sheet of its own. What was open once keeps its lines and fields, so tests can still read them.
  const sheets = new Set()
  const parts = () => [screen.main, screen.strip, ...sheets]
  return {
    screen,
    // The message is on TV, the others are in Settings.
    async open(name) {
      const path = name === 'message' ? '/' : '/settings'
      if (screen.location.pathname !== path) {
        await goTo(screen, path)
      }
      const row = screen.buttonByKey({ message: 'open-message', theme: 'open-theme', speed: 'open-speed' }[name])
      assert.ok(row && !row.hidden, 'no way to ' + name)
      row.fire('click')
      sheets.add(screen.dialog.firstChild)
      await setImmediate()
      screen.advance(600)
    },
    all: {
      get textContent() { return parts().map(part => part.textContent).join(' ') },
      querySelectorAll: selector => parts().flatMap(part => part.querySelectorAll(selector)),
      querySelector(selector) { return this.querySelectorAll(selector)[0] }
    },
    getState: () => state,
    setState(patch) { state = { ...state, ...patch } },
    setGetError(error) { getError = error },
    holdReads(promise) { heldRead = promise }
  }
}

test('TV opens a sheet for the message and Settings one for the theme and the speed, and the older TV right has only the message', async () => {
  const ownerView = tvPage({ theme: 'auto', themeVersion: 1 })
  await setImmediate()
  assert.equal(ownerView.screen.nav.hidden, false)
  assert.deepEqual(ownerView.screen.links, ['/', '/photos'])
  assert.equal(ownerView.screen.nav.querySelectorAll('a').find(a => a.href === '/').attributes.get('aria-current'), 'page')
  for (const [name, title, text] of [
    ['message', 'Message on the TV', /Leaves at 12:00 AM/],
    ['theme', 'Theme', /Christmas is up from December 1 to 26, New Year from December 30 to January 2/],
    ['speed', 'New photo every', /8 seconds per photo.*default pace/]
  ]) {
    await ownerView.open(name)
    assert.equal(ownerView.screen.dialog.querySelector('h2').textContent, title)
    assert.equal(ownerView.screen.document.activeElement.textContent, title, 'a screen reader hears what opened')
    assert.match(ownerView.screen.dialog.textContent, text)
  }

  const memberView = tvPage({}, { role: { ...tablet, state: 'active' } })
  await setImmediate()
  assert.equal(memberView.screen.nav.hidden, false)
  assert.deepEqual(memberView.screen.links, ['/', '/photos'])
  assert.deepEqual(memberView.screen.main.querySelectorAll('[data-control]').map(item => item.dataset.control)
    .filter(key => key.startsWith('open-')), ['open-message', 'open-apps'])
  await memberView.open('message')
  assert.equal(memberView.screen.dialog.querySelector('input'), undefined)
  assert.doesNotMatch(memberView.screen.main.textContent, /seconds per photo/)
})

test('TV expiry preview shows Leaves at 12:00 AM and flags midnight under 15 minutes away without shifting days', async () => {
  // 2026-12-23T13:50:00Z = 2026-12-23 23:50 Guam (10 minutes before midnight tonight).
  const f = tvPage({ serverTime: Date.parse('2026-12-23T13:50:00Z') })
  await setImmediate()
  await f.open('message')
  const preview = f.all.querySelectorAll('p').find(p => p.className?.includes('tv-expiry-preview'))
  assert.equal(preview.textContent, 'Leaves at 12:00 AM (in 10 minutes)')

  f.screen.button('1 hour').fire('click')
  assert.equal(preview.textContent, 'Leaves Thursday, December 24 at 12:50 AM')

  f.screen.button('3 days').fire('click')
  assert.equal(preview.textContent, 'Leaves Saturday, December 26 at 11:50 PM')

  f.screen.button('Midnight tonight').fire('click')
  assert.equal(preview.textContent, 'Leaves at 12:00 AM (in 9 minutes)')
})

test('TV message counts emoji as one character, refuses over-limit text without cutting, and renders markup as text', async () => {
  const f = tvPage()
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  const textarea = f.all.querySelector('textarea')
  const count = f.all.querySelectorAll('p').find(p => p.className?.includes('tv-count'))

  // 120 emoji is valid (120 code points, 240 UTF-16 units) and not truncated.
  const exact120 = '😀'.repeat(120)
  textarea.value = exact120
  textarea.fire('input')
  assert.equal(count.textContent, '120 / 120')
  f.all.querySelector('form').fire('submit')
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
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(textarea.value, over121)
  assert.equal(posted(), 1)
  assert.match(f.all.textContent, /too long/i)

  // Spaces-only is refused.
  f.screen.advance(600)
  textarea.value = '   \n  '
  textarea.fire('input')
  assert.equal(count.textContent, '0 / 120')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(posted(), 1)

  // Markup posts and renders as literal textContent.
  f.screen.advance(600)
  const markup = '<b>Dinner</b><script>alert(1)</script>'
  textarea.value = markup
  textarea.fire('input')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  const liveText = f.all.querySelectorAll('p').find(p => p.className === 'tv-live-text')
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
  await f.open('message')
  const textarea = f.all.querySelector('textarea')
  textarea.value = 'My unsent draft'
  textarea.fire('input')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(textarea.value, 'My unsent draft')
  assert.match(f.all.textContent, /Other person message/)
  assert.match(f.all.textContent, /Someone else updated the message/)

  // Submitting again uses the refreshed messageVersion 2 and succeeds.
  f.screen.advance(600)
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.screen.calls.at(-1).data.version, 2)
  assert.equal(textarea.value, '')
  assert.match(f.all.textContent, /My unsent draft/)

  // Speed conflict shows server speed 15s and keeps owner's chosen 30s slider value.
  f.screen.advance(600)
  await f.open('speed')
  const range = f.all.querySelector('input')
  range.value = '30'
  range.fire('input')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  assert.equal(range.value, '30')
  assert.match(f.all.textContent, /Someone else set the speed to 15 seconds per photo/)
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
  await f.open('message')
  f.screen.button('Clear').fire('click')
  await setImmediate()
  assert.match(f.all.textContent, /Saved, but not on the TV yet\. Still trying\./)
  assert.doesNotMatch(f.all.textContent, /Cleared\./)
  assert.notEqual(f.screen.notice.textContent, 'Cleared.')

  // Reconcile finishes on server; next poll confirms published: true and now announces Cleared.
  f.setState({ published: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.doesNotMatch(f.all.textContent, /Still trying\./)
  assert.match(f.all.textContent, /Cleared\./)
  assert.equal(f.screen.notice.textContent, 'Cleared.')
})

test('TV drafts survive reload and initial load errors offer Try again', async () => {
  const f = tvPage()
  f.setGetError({ status: 503, error: 'try-again' })
  await setImmediate()
  await f.open('message')
  assert.match(f.all.textContent, /Couldn’t load TV settings/)
  f.setGetError(null)
  f.screen.advance(600)
  f.screen.button('Try again').fire('click')
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')

  const textarea = f.all.querySelector('textarea')
  textarea.value = 'Draft across reload'
  textarea.fire('input')
  f.screen.button('4 hours').fire('click')
  await f.open('speed')
  const typed = f.screen.dialog.querySelector('input')
  typed.value = '30'
  typed.fire('input')

  const reloaded = tvPage({}, { storage: f.screen.storage })
  await setImmediate()
  await reloaded.open('message')
  assert.equal(reloaded.screen.dialog.querySelector('textarea').value, 'Draft across reload')
  assert.equal(reloaded.screen.button('4 hours').attributes.get('aria-pressed'), 'true')
  await reloaded.open('speed')
  assert.equal(reloaded.screen.dialog.querySelector('input').value, '8', 'a speed that wasn’t saved isn’t the one that’s set')
})

test('TV Clear preserves an unrelated text draft and an owner downgraded to member loses speed controls', async () => {
  const f = tvPage({
    message: { text: 'Current message', until: Date.parse('2026-12-23T14:00:00Z') },
    messageVersion: 1
  })
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  const textarea = f.all.querySelector('textarea')
  textarea.value = 'Keep this draft'
  textarea.fire('input')
  f.screen.button('Clear').fire('click')
  await setImmediate()
  assert.equal(textarea.value, 'Keep this draft')
  assert.match(f.all.textContent, /Cleared\./)

  // An owner turns them into a member with only the older TV right: the speed goes.
  f.screen.setAccess('member', 'tv-apps')
  const memberOnly = { message: null, messageVersion: 2, published: true, serverTime: f.getState().serverTime }
  f.setState(memberOnly)
  delete f.getState().seconds
  delete f.getState().secondsVersion
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.buttonByKey('open-speed'), undefined)
  assert.equal(f.screen.dialog.open, true, 'the message stays open')
  assert.deepEqual(f.screen.links, ['/', '/photos'])
})

function type(f, text) {
  const textarea = f.all.querySelector('textarea')
  textarea.value = text
  textarea.fire('input')
  return textarea
}

function line(f, name) {
  return f.all.querySelectorAll('p').find(p => p.className?.split(' ').includes(name))
}

test('TV posts the chosen expiry and shows when the message leaves', async () => {
  const f = tvPage()
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  type(f, 'Dinner at 6')
  f.screen.button('4 hours').fire('click')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  assert.deepEqual(f.screen.calls.at(-1).data, { text: 'Dinner at 6', expiry: '4h', version: 1 })
  assert.equal(line(f, 'tv-live-until').textContent, 'Leaves at 6:00 PM')
})

function slideTo(f, seconds) {
  const range = f.screen.dialog.querySelector('input')
  range.value = String(seconds)
  range.fire('input')
}

test('a second speed tapped while the first is being saved is saved right after it, and what’s shown is what’s set', async () => {
  const waiting = []
  const f = tvPage({}, { onPost: (path, data, state) => new Promise(resolve => waiting.push(reply => {
    if (!reply) f.setState({ seconds: data.seconds, secondsVersion: state.secondsVersion + 1 })
    resolve(reply ?? f.getState())
  })) })
  const answer = async reply => { waiting.shift()(reply); await settle() }
  const sent = () => f.screen.calls.filter(call => call.path === '/api/settings/speed').map(call => call.data.seconds)
  const shown = () => f.screen.dialog.querySelector('input').value
  const note = () => line(f, 'tv-speed-note').textContent
  await setImmediate()
  f.screen.advance(600)
  await f.open('speed')
  f.screen.button('30s').fire('click')
  f.screen.advance(600)
  f.screen.button('60s').fire('click')
  await settle()
  assert.deepEqual([sent(), shown()], [[30], '60'])
  assert.match(note(), / Saving…$/)
  await answer()
  assert.deepEqual([sent(), shown(), f.screen.dialog.open], [[30, 60], '60', true])
  assert.match(note(), / Saving…$/)
  assert.equal(toastWords(f.screen), '', 'not a word about the one that’s over')
  await answer()
  assert.deepEqual([f.getState().seconds, f.screen.dialog.open, toastWords(f.screen)], [60, false, 'Slideshow speed saved.'])

  // The one that’s being saved, tapped twice, is saved once.
  f.screen.advance(600)
  await f.open('speed')
  for (let i = 0; i < 2; i++) {
    f.screen.button('15s').fire('click')
    f.screen.advance(600)
  }
  await answer()
  assert.deepEqual([sent(), f.screen.dialog.open, waiting.length], [[30, 60, 15], false, 0])

  // When it can’t be saved the sheet says so. The next time it opens with the speed that’s set.
  await f.open('speed')
  f.screen.button('30s').fire('click')
  f.screen.advance(600)
  f.screen.button('60s').fire('click')
  await answer({ status: 503, error: 'try-again' })
  assert.deepEqual([sent().length, shown(), waiting.length], [4, '60', 0], 'nothing goes on by itself after that')
  assert.match(note(), / Not saved yet\.$/)
  f.screen.dialog.fire('cancel')
  f.screen.advance(600)
  await f.open('speed')
  assert.equal(shown(), '15')
  assert.doesNotMatch(note(), /Not saved|Saving/)
})

test('a speed that somebody else set while another one was on its way counts as the one tapped last', async () => {
  for (const [last, theirs, open] of [['60s', 60, false], ['60s', 15, true], [null, 15, true]]) {
    const answer = Promise.withResolvers()
    const f = tvPage({}, { onPost: () => answer.promise })
    await setImmediate()
    f.screen.advance(600)
    await f.open('speed')
    for (const name of ['30s', last]) {
      if (name) f.screen.button(name).fire('click')
      f.screen.advance(600)
    }
    f.setState({ seconds: theirs, secondsVersion: 2 })
    answer.resolve({ status: 409, error: 'settings-changed', current: f.getState() })
    await settle()
    assert.equal(f.screen.dialog.open, open)
    assert.equal(f.screen.calls.filter(call => call.path === '/api/settings/speed').length, 1)
    if (!open) assert.equal(toastWords(f.screen), 'Slideshow speed saved.')
    else {
      assert.match(f.screen.dialog.textContent, new RegExp('Tap Save speed to use ' + (last ? 60 : 30) + ' seconds per photo instead'))
      assert.equal(f.screen.button('Save speed').disabled, false, 'it can be tapped')
    }
  }
})

test('a queued speed never replaces one that somebody else has set in between', async () => {
  const answers = []
  const f = tvPage({}, { onPost: (path, data) => new Promise(resolve => answers.push({ data, resolve })) })
  await setImmediate()
  f.screen.advance(600)
  await f.open('speed')
  for (const name of ['30s', '60s']) {
    f.screen.button(name).fire('click')
    f.screen.advance(600)
  }
  f.setState({ seconds: 30, secondsVersion: 2 })
  const ours = f.getState()
  f.setState({ seconds: 15, secondsVersion: 3 })
  f.screen.tick(3000) // The page hears of the 15 before the answer about its 30.
  await settle()
  answers[0].resolve(ours)
  await settle()
  assert.deepEqual(answers[1].data, { seconds: 60, version: 2 }, 'the server sees that it doesn’t know the 15')
  answers[1].resolve({ status: 409, error: 'settings-changed', current: f.getState() })
  await settle()
  assert.match(f.screen.dialog.textContent, /Someone else set the speed to 15 seconds per photo\. Tap Save speed to use 60 seconds per photo instead\./)
  assert.equal(f.screen.button('Save speed').disabled, false)
})

test('a sheet that was opened again during a save stays open when that save is done', async () => {
  const save = { speed: 'tv-speed:30', theme: 'tv-theme:none', message: null }
  for (const name of Object.keys(save)) {
    const answer = Promise.withResolvers()
    const f = tvPage({ theme: 'auto', themeVersion: 1 }, { onPost: () => answer.promise })
    await setImmediate()
    f.screen.advance(600)
    await f.open(name)
    if (name === 'message') {
      type(f, 'Dinner at 6')
      f.screen.dialog.querySelector('form').fire('submit')
    } else f.screen.buttonByKey(save[name]).fire('click')
    f.screen.dialog.fire('cancel')
    assert.equal(f.screen.dialog.open, false)
    f.screen.advance(600)
    await f.open(name)
    f.setState(name === 'speed' ? { seconds: 30, secondsVersion: 2 } : name === 'theme' ? { theme: 'none', themeVersion: 2 }
      : { message: { text: 'Dinner at 6', until: f.getState().serverTime + 3_600_000 }, messageVersion: 2 })
    answer.resolve(f.getState())
    await settle()
    assert.equal(f.screen.dialog.open, true, name)
    assert.match(f.screen.dialog.textContent, /saved\.|on the TV\./)
  }

  const answer = Promise.withResolvers()
  const f = homePage({ path: '/settings', on: address => address === '/api/tv/pause' ? answer.promise : undefined })
  await f.start()
  await f.tap(f.key('open-pause'))
  await f.tap(f.key('tv-pause:15'))
  f.p.dialog.fire('cancel')
  await f.tap(f.key('open-pause'))
  answer.resolve({ pause: { left: 900_000 } })
  await settle()
  assert.equal(f.p.dialog.open, true, 'pause')
  assert.equal(toastWords(f.p), 'The TV can stay in its own menu for 15 minutes.')
})

test('the speed sheet never says “saved” about another speed, nor on opening what an earlier save said', async () => {
  const answers = [Promise.withResolvers(), Promise.withResolvers()]
  let count = 0
  const f = tvPage({}, { onPost: () => answers[count++].promise })
  await setImmediate()
  f.screen.advance(600)
  await f.open('speed')
  f.screen.button('30s').fire('click')
  slideTo(f, 40)
  f.setState({ seconds: 30, secondsVersion: 2 })
  answers[0].resolve(f.getState())
  await settle()
  assert.match(f.screen.dialog.textContent, /Not saved yet\./)
  assert.doesNotMatch(f.screen.dialog.textContent, /Slideshow speed saved/)

  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  answers[1].resolve({ status: 503, error: 'try-again' })
  await settle()
  assert.match(f.screen.dialog.textContent, /Something went wrong/)
  f.screen.dialog.fire('cancel')
  f.screen.advance(600)
  await f.open('speed')
  assert.equal(f.screen.dialog.querySelector('input').value, '30')
  assert.doesNotMatch(f.screen.dialog.textContent, /Something went wrong/)
})

test('a theme or a speed that somebody else chose at the same time is chosen, so its sheet closes', async () => {
  for (const [name, choice, theirs] of [['theme', 'tv-theme:none', { theme: 'none', themeVersion: 2 }], ['speed', 'tv-speed:30', { seconds: 30, secondsVersion: 2 }]]) {
    const f = tvPage({ theme: 'auto', themeVersion: 1 }, { onPost() {
      f.setState(theirs)
      return { status: 409, error: 'settings-changed', current: f.getState() }
    } })
    await setImmediate()
    await f.open(name)
    f.screen.buttonByKey(choice).fire('click')
    await settle()
    assert.equal(f.screen.dialog.open, false, name)
    assert.match(toastWords(f.screen), /saved\.$/)
  }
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
  await f.open('message')
  const textarea = type(f, 'First')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  type(f, 'Second')
  waiting.shift()()
  await setImmediate()
  assert.equal(line(f, 'tv-live-text').textContent, 'First')
  assert.equal(textarea.value, 'Second')

  f.screen.advance(600)
  await f.open('speed')
  f.screen.button('30s').fire('click')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  await f.open('speed')
  slideTo(f, 8) // the speed it had before this save
  assert.match(line(f, 'tv-speed-note').textContent, /Not saved yet\.$/)
  waiting.shift()()
  await setImmediate()
  assert.equal(f.getState().seconds, 30)
  assert.equal(f.all.querySelector('input').value, '8')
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
  await f.open('message')
  let release
  f.holdReads(new Promise(resolve => { release = resolve }))
  f.screen.tick(3000)
  await setImmediate()
  f.holdReads(null)
  f.screen.button('Clear').fire('click')
  await setImmediate()
  release()
  await setImmediate()
  assert.match(f.all.textContent, /Clearing from the TV/)
  assert.doesNotMatch(f.all.textContent, /Dinner at 6/)

  // Polling carries on after the dropped read.
  f.setState({ published: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.match(f.all.textContent, /Cleared\./)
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
  await f.open('message')
  type(f, 'Mine')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  await f.open('speed')
  f.screen.button('15s').fire('click')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  assert.equal(line(f, 'tv-current-label').textContent, 'Saved for the TV')
  assert.doesNotMatch(f.all.textContent, /Slideshow speed saved\./)
  const until = f.getState().message.until
  f.setState({ message: { text: 'Theirs', until }, messageVersion: 3, published: true })
  f.screen.tick(1000)
  await setImmediate()
  await goTo(f.screen, '/')
  assert.match(f.all.textContent, /Theirs/)
  assert.doesNotMatch(f.all.textContent, /Message is on the TV\./)
  assert.match(f.all.textContent, /Slideshow speed saved\./)

  f = tvPage({}, unpublished)
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  type(f, 'Mine')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  f.setState({ message: null, published: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.doesNotMatch(f.all.textContent, /Message is on the TV\./)
  assert.match(f.all.textContent, /ran out before it reached the TV/)
})

test('TV drops the can’t-reach notice as soon as a save gets through', async () => {
  const f = tvPage()
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  f.setGetError({ status: 503, error: 'try-again' })
  f.screen.tick(3000)
  await setImmediate()
  const offline = line(f, 'tv-notice')
  assert.equal(offline.textContent, 'Can’t reach Hafa TV. Trying again…')
  assert.equal(f.screen.strip.textContent, offline.textContent, 'and on the page under it')
  type(f, 'Dinner at 6')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(offline.hidden, true)
  assert.equal(f.screen.strip.textContent, '')
})

test('TV shows a waiting clear truthfully after a reload', async () => {
  const f = tvPage({ message: null, messageVersion: 2, published: false })
  await setImmediate()
  await f.open('message')
  assert.equal(line(f, 'tv-current-label').textContent, 'Updating the TV')
  assert.doesNotMatch(f.all.textContent, /No message on the TV right now/)
})

test('TV drops “Cleared.” once someone else posts, and a message and its line once it ends', async () => {
  const until = Date.parse('2026-12-23T05:00:00Z')
  const f = tvPage({ message: { text: 'Dinner at 6', until } })
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  f.screen.button('Clear').fire('click')
  await setImmediate()
  assert.match(f.all.textContent, /Cleared\./)
  f.setState({ message: { text: 'Theirs', until }, messageVersion: 3 })
  f.screen.tick(3000)
  await setImmediate()
  assert.match(f.all.textContent, /Theirs/)
  assert.doesNotMatch(f.all.textContent, /Cleared\./)

  f.screen.advance(600)
  type(f, 'Mine')
  f.screen.button('1 hour').fire('click')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  assert.match(f.all.textContent, /Message is on the TV\./)
  await f.open('message') // It closed when it was saved.
  f.setGetError({ status: 503, error: 'try-again' }) // Even with no server to say so.
  f.screen.advance(3_600_001)
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(line(f, 'tv-current-label').textContent, 'No message on the TV right now.')
  assert.doesNotMatch(f.all.textContent, /Mine|Message is on the TV\./)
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
    await f.open('message')
    const textarea = type(f, '  Dinner   at 6 ')
    f.all.querySelector('form').fire('submit')
    await setImmediate()
    assert.match(f.all.textContent, /may not have been saved/)
    assert.equal(textarea.value, '  Dinner   at 6 ')
    f.screen.advance(600)
    if (next === 'poll') f.screen.tick(3000)
    else f.all.querySelector('form').fire('submit')
    await setImmediate()
    assert.equal(textarea.value, '', next)
    assert.match(f.all.textContent, /Message is on the TV\./)
    assert.doesNotMatch(f.all.textContent, /Someone else|may not have been saved/)
  }

  const f = tvPage({}, { onPost() { throw new TypeError('Load failed') } })
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  const textarea = type(f, 'Dinner at 6')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  const line = () => f.all.querySelectorAll('p').find(item => /Hafa TV\b.*(?:Wi-Fi|back)/.test(item.textContent) && !item.hidden)
  assert.equal(line().textContent,
    'Can’t reach Hafa TV. Check that you’re on home Wi-Fi. This may not have been saved. Check what’s shown here, then try again.')
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(line().textContent, 'Hafa TV is back. Check what’s shown here first, then try again.')
  assert.equal(line().classes.has('inline-error'), false)
  f.screen.advance(600)
  type(f, '')
  f.all.querySelector('form').fire('submit')
  const typeFirst = f.all.querySelectorAll('p').find(item => item.textContent === 'Type a message before posting.')
  assert.ok(typeFirst.classes.has('inline-error'))
  type(f, 'Dinner at 6')
  f.setState({ message: { text: 'Theirs', until: f.getState().serverTime + 3_600_000 }, messageVersion: 2 })
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(textarea.value, 'Dinner at 6')
  assert.doesNotMatch(f.all.textContent, /Message is on the TV\./)
})

test('TV says a change is done, and nothing else, when only its answer got lost', async () => {
  for (const [kind, done] of [['speed', 'Slideshow speed saved.'], ['clear', 'Cleared.'], ['post', 'Message is on the TV.']]) {
    const lost = Promise.withResolvers()
    const f = tvPage(kind === 'clear' ? { message: { text: 'Dinner at 6', until: Date.parse('2026-12-23T14:00:00Z') } } : {},
      { onPost: () => lost.promise })
    await setImmediate()
    f.screen.advance(600)
    await f.open('message')
    if (kind === 'speed') {
      await f.open('speed')
      f.screen.button('15s').fire('click')
      f.screen.advance(600)
      f.screen.button('Save speed').fire('click')
      f.setState({ seconds: 15, secondsVersion: 2 })
    } else if (kind === 'clear') {
      f.screen.button('Clear').fire('click')
      f.setState({ message: null, messageVersion: 2 })
    } else {
      type(f, 'Dinner at 6')
      f.all.querySelector('form').fire('submit')
      f.setState({ message: { text: 'Dinner at 6', until: f.getState().serverTime + 3_600_000 }, messageVersion: 2 })
    }
    await setImmediate()
    f.screen.tick(3000) // The page sees the change before it gives up on the answer.
    await setImmediate()
    lost.reject(new TypeError('Load failed'))
    await settled()
    f.screen.tick(3000)
    await settled()
    assert.ok(f.all.textContent.includes(done), kind)
    assert.doesNotMatch(f.all.textContent, /may not have been saved|Hafa TV is back/, kind)
  }
})

test('coming back never replaces a newer line on the TV page', async () => {
  const f = tvPage({}, { onPost() { throw new TypeError('Load failed') } })
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  type(f, 'Dinner at 6')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  assert.match(f.all.textContent, /Can’t reach Hafa TV/)
  f.screen.advance(600)
  type(f, '')
  f.all.querySelector('form').fire('submit')
  f.screen.tick(3000)
  await setImmediate()
  const line = f.all.querySelectorAll('p').find(item => item.textContent === 'Type a message before posting.')
  assert.ok(line)
  assert.ok(line.classes.has('inline-error'))
  assert.doesNotMatch(f.all.textContent, /Hafa TV is back/)
})

test('a late theme reply never takes away a speed chosen since, whichever reply comes first', async () => {
  for (const conflict of [false, true]) for (const themeFirst of [true, false]) {
    const theme = Promise.withResolvers(), speed = Promise.withResolvers()
    const f = tvPage({ theme: 'auto', themeVersion: 1 }, {
      onPost: path => path === '/api/settings/theme' ? theme.promise : path === '/api/settings/speed' ? speed.promise : undefined
    })
    const tap = name => { f.screen.advance(600); f.screen.button(name).fire('click') }
    const tapTheme = name => f.screen.dialog.querySelectorAll('[data-control]').find(item => item.dataset.control === 'tv-theme:' + name).fire('click')
    const chosen = () => f.screen.dialog.querySelector('input').value
    await setImmediate()
    await f.open('theme')
    tapTheme('christmas')
    f.setState({ theme: 'christmas', themeVersion: 2 })
    const themeReply = conflict ? { status: 409, error: 'settings-changed', current: f.getState() } : f.getState()
    await f.open('speed')
    tap('30s')
    tap('Save speed')
    slideTo(f, 8)
    f.setState({ seconds: 30, secondsVersion: 2 })
    const replies = [() => theme.resolve(themeReply), () => speed.resolve(f.getState())]
    for (const reply of themeFirst ? replies : replies.reverse()) {
      reply()
      await setImmediate()
      assert.equal(chosen(), '8')
    }
    f.screen.tick(3000)
    await setImmediate()
    assert.equal(chosen(), '8')
    assert.equal(f.screen.button('Save speed').disabled, false, 'and it can still be saved over the 30')
  }

  // The reply to the speed itself settles the choice, so a later change elsewhere shows.
  const g = tvPage()
  await setImmediate()
  await g.open('speed')
  g.screen.button('30s').fire('click')
  g.screen.advance(600)
  g.screen.button('Save speed').fire('click')
  await setImmediate()
  await g.open('speed') // It closed when it was saved.
  g.setState({ seconds: 15, secondsVersion: 3 })
  g.screen.tick(3000)
  await setImmediate()
  assert.equal(g.screen.dialog.querySelector('input').value, '15')
})

test('a speed set on another device while ours is being saved is shown and never saved over', async () => {
  const ours = Promise.withResolvers()
  const f = tvPage({}, { onPost: path => path === '/api/settings/speed' ? ours.promise : undefined })
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  await f.open('speed')
  f.screen.button('30s').fire('click')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  f.setState({ seconds: 30, secondsVersion: 2 })
  const reply = f.getState()
  f.setState({ seconds: 15, secondsVersion: 3 })
  f.screen.tick(3000)
  await setImmediate()
  ours.resolve(reply)
  await setImmediate()
  const settled = () => {
    assert.equal(f.all.querySelector('input').value, '15')
    assert.equal(f.screen.button('Save speed').disabled, true)
    assert.doesNotMatch(f.all.textContent, /Slideshow speed saved/)
  }
  settled()
  f.screen.tick(3000)
  await setImmediate()
  settled()
})

test('a speed save that fails after the speed panel is gone is no problem', async () => {
  const lost = Promise.withResolvers()
  const f = tvPage({}, { onPost: path => path === '/api/settings/speed' ? lost.promise : undefined })
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  await f.open('speed')
  f.screen.button('15s').fire('click')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.at(-1).path, '/api/settings/speed')
  f.setState({ seconds: undefined, secondsVersion: undefined })
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.dialog.open, false, 'the sheet is gone')
  lost.reject(new TypeError('Load failed'))
  await setImmediate()
  await f.open('message')
  assert.equal(f.screen.button('Post').disabled, false)
})

test('an older message going up leaves the hint about an empty box alone', async () => {
  const f = tvPage({}, {
    onPost(path, data, state) {
      f.setState({ message: { text: data.text, until: state.serverTime + 3_600_000 }, messageVersion: 2, published: false })
      return f.getState()
    }
  })
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  type(f, 'Dinner at 6')
  f.all.querySelector('form').fire('submit')
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  f.all.querySelector('form').fire('submit')
  assert.match(f.all.textContent, /Type a message before posting\./)
  f.setState({ published: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.match(f.all.textContent, /Message is on the TV\./)
  assert.match(f.all.textContent, /Type a message before posting\./)
})

test('the speed line changes once the connection is back', async () => {
  const f = tvPage({}, { onPost() { throw new TypeError('Load failed') } })
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  await f.open('speed')
  f.screen.button('15s').fire('click')
  f.screen.advance(600)
  f.screen.button('Save speed').fire('click')
  await settled()
  const line = text => f.all.querySelectorAll('p').find(item => item.textContent === text)
  assert.ok(line('Can’t reach Hafa TV. Check that you’re on home Wi-Fi. This may not have been saved. Check what’s shown here, then try again.'))
  f.screen.tick(3000)
  await setImmediate()
  const back = line('Hafa TV is back. Check what’s shown here first, then try again.')
  assert.equal(back?.classes.has('inline-error'), false)
})

test('TV sends one post however many times Post is tapped', async () => {
  const f = tvPage({}, { onPost: () => new Promise(() => {}) })
  await setImmediate()
  f.screen.advance(600)
  await f.open('message')
  type(f, 'Dinner at 6')
  for (let i = 0; i < 3; i++) f.all.querySelector('form').fire('submit')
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
      const shown = byState('shown').filter(p => !p.fileMissing).map(({ id, state, version, added, inRotation, onTV = false, albums = [] }) =>
        ({ id, state, version, added, inRotation, onTV, albums }))
      return {
        shown,
        albums: currentAlbums.map(({ id, name, onTv }) => ({ id, name, onTv: onTv && currentChoice.mode === 'albums', photos: shown.filter(p => p.albums.includes(id)).length }))
          .filter(album => album.photos)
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
      return { ...albumListPayload(), created: id }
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
      const before = currentPhotos
      currentPhotos = simulated
      const has = photo => photo.albums?.includes(target.id)
      const changed = [...addSet, ...removeSet].filter(id => has(before.find(p => p.id === id)) !== has(currentPhotos.find(p => p.id === id)))
      return { ...albumListPayload(), ignored: 0, changed }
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
    const many = /^\/api\/photos\/many\/(hide|restore)$/.exec(reqPath)
    if (many) {
      const changed = []
      for (const { id } of data.photos) {
        const target = currentPhotos.find(p => p.id === id)
        target.state = many[1] === 'hide' ? 'hidden' : 'shown'
        target.version += 1
        changed.push({ id, state: target.state, version: target.version })
      }
      return { changed, already: [], failed: [] }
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

// The line under “Play everything”, whether an album's tick is on, and the “…” of an open album.
const playsLine = screen => screen.buttonByKey('play-everything').querySelectorAll('span').find(item => item.className === 'details').textContent
const isTicked = (screen, id) => screen.buttonByKey('tick:' + id).attributes.get('aria-pressed') === 'true'
const everythingIsOn = screen => screen.buttonByKey('play-everything').attributes.get('aria-checked') === 'true'
const choiceCalls = screen => screen.calls.filter(call => call.path === '/api/tv-choice').map(call => call.data)
function albumMore(screen, what, id) {
  if (id && !screen.location.hash) screen.buttonByKey('open:' + id).fire('click')
  screen.buttonByKey('album-more').fire('click')
  inSheet(screen, 'album-' + what).fire('click')
}

test('one tap changes what the TV plays, one more undoes it, and a look from before doesn’t bring the old choice back', async () => {
  const [a1, a2] = [albumId(1), albumId(2)]
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }, { id: a2, name: 'Travel' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] }), albumPhoto(2, 'shown', { albums: [a2] })]
  })
  const { screen } = f
  await setImmediate()
  assert.equal(everythingIsOn(screen), true)
  assert.equal(isTicked(screen, a1), false, 'a tick would say that only this one plays')
  assert.match(screen.buttonByKey('tick:' + a1).attributes.get('aria-label'), /^Play only Family on the TV$/)

  // A look at the server starts just before the tap, and its answer comes after it.
  let release
  f.holdReads(new Promise(resolve => { release = resolve }))
  screen.tick(3000)
  await setImmediate()
  f.holdReads(null)
  screen.buttonByKey('tick:' + a1).fire('click')
  await setImmediate()
  release()
  await setImmediate()
  assert.deepEqual([f.getChoice().mode, f.getAlbums().map(album => album.onTv)], ['albums', [true, false]])
  assert.deepEqual([everythingIsOn(screen), isTicked(screen, a1), isTicked(screen, a2)], [false, true, false])
  for (const [id, label] of [[a1, 'Playing Family on the TV'], [a2, 'Play Travel on the TV']]) {
    const tick = screen.buttonByKey('tick:' + id)
    assert.equal(tick.getAttribute('aria-label'), label)
    assert.ok(label.startsWith(tick.textContent + ' '), 'whoever says what they read there taps it')
  }
  assert.equal(playsLine(screen), 'Only these albums play: 1 photo')
  assert.equal(toastWords(screen), 'The TV plays only Family.')

  screen.button('Undo', screen.notice).fire('click')
  await setImmediate()
  assert.equal(f.getChoice().mode, 'all')
  assert.deepEqual([everythingIsOn(screen), isTicked(screen, a1)], [true, false])
  assert.equal(toastWords(screen), 'The TV plays every photo.')

  // The switch: off plays the albums that were ticked last, on plays everything.
  screen.buttonByKey('play-everything').fire('click')
  await setImmediate()
  assert.deepEqual([f.getChoice().mode, everythingIsOn(screen), isTicked(screen, a1)], ['albums', false, true])
  screen.buttonByKey('play-everything').fire('click')
  await setImmediate()
  assert.equal(f.getChoice().mode, 'all')
  assert.equal(choiceCalls(screen).some(({ allowEmpty }) => allowEmpty), false)
})

test('two quick taps on Undo undo the tick once: what an Undo says has no Undo of its own', async () => {
  const [a1, a2] = [albumId(1), albumId(2)]
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }, { id: a2, name: 'Travel' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] }), albumPhoto(2, 'shown', { albums: [a2] })]
  })
  const { screen } = f
  await setImmediate()
  screen.buttonByKey('tick:' + a1).fire('click')
  await setImmediate()
  screen.button('Undo', screen.notice).fire('click')
  await setImmediate()
  assert.equal(toastWords(screen), 'The TV plays every photo.')
  assert.equal(screen.notice.querySelectorAll('button').length, 0, 'the second tap finds nothing there')
  assert.equal(f.getChoice().mode, 'all')
  // The next tick is a change of its own, with Undo.
  screen.buttonByKey('tick:' + a2).fire('click')
  await setImmediate()
  assert.equal(toastWords(screen), 'The TV plays only Travel.')
  assert.ok(screen.button('Undo', screen.notice))
})

test('turning off “Play everything” with nothing ticked asks which album, and never empties the TV', async () => {
  const [a1, a2, a3] = [albumId(1), albumId(2), albumId(3)]
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Empty' }, { id: a2, name: 'Travel' }, { id: a3, name: 'All hidden' }],
    photos: [albumPhoto(2, 'shown', { albums: [a2] }), albumPhoto(3, 'hidden', { albums: [a3] })]
  })
  const { screen } = f
  await setImmediate()
  screen.buttonByKey('play-everything').fire('click')
  assert.match(screen.dialog.textContent, /Which album should play\?/)
  assert.deepEqual(screen.dialog.querySelectorAll('[data-control]').map(item => item.dataset.control), ['play-only:' + a2], 'only what can play')
  screen.button('Cancel', screen.dialog).fire('click')
  assert.deepEqual([choiceCalls(screen).length, everythingIsOn(screen)], [0, true])
  screen.buttonByKey('play-everything').fire('click')
  inSheet(screen, 'play-only:' + a2).fire('click')
  await setImmediate()
  assert.deepEqual(choiceCalls(screen), [{ version: 1, mode: 'albums', albums: [a2] }])
  assert.equal(isTicked(screen, a2), true)
  assert.equal(screen.dialog.open, false)
})

test('ticks in quick succession go one after the other, and one Undo takes back all of them', async () => {
  const ids = [1, 2, 3].map(albumId)
  const writes = []
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: ids.map((id, index) => ({ id, name: 'Album ' + (index + 1), onTv: index === 0 })),
    photos: ids.map((id, index) => albumPhoto(index + 1, 'shown', { albums: [id] })),
    onRequest(path) {
      if (path !== '/api/tv-choice' || writes.length) return
      const write = Promise.withResolvers()
      writes.push(write)
      return write.promise
    }
  })
  const { screen } = f
  await setImmediate()
  screen.buttonByKey('tick:' + ids[1]).fire('click')
  screen.buttonByKey('tick:' + ids[2]).fire('click')
  assert.equal(isTicked(screen, ids[2]), true, 'it shows what was tapped')
  assert.equal(screen.buttonByKey('tick:' + ids[2]).attributes.get('aria-busy'), 'true')
  assert.equal(choiceCalls(screen).length, 1)
  f.setAlbums(f.getAlbums().map(album => ({ ...album, onTv: album.id !== ids[2] })))
  f.setChoice({ mode: 'albums', version: 3 })
  writes[0].resolve({ choice: f.getChoice(), albums: structuredClone(f.getAlbums()) })
  await settled()
  assert.deepEqual(choiceCalls(screen), [
    { version: 2, mode: 'albums', albums: [ids[0], ids[1]] }, { version: 3, mode: 'albums', albums: ids }
  ])
  assert.equal(toastWords(screen), 'The TV plays only Album 1, Album 2 and Album 3.')
  screen.button('Undo', screen.notice).fire('click')
  await settled()
  assert.deepEqual(f.getAlbums().map(album => album.onTv), [true, false, false])
})

test('Albums CRUD shows up to 3 thumbnails, remove says what leaves the TV and what stays, and markup renders as text', async () => {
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

  // Each cover renders at most 3 /thumb images (never /full), and markup name has no child elements.
  const covers = f.screen.main.querySelectorAll('li').filter(li => li.className === 'album-cover')
  assert.equal(covers.length, 2)
  const pictures = covers[0].querySelectorAll('img')
  assert.equal(pictures.length, 3)
  for (const img of pictures) assert.match(img.src, /\/thumb$/)
  const name = covers[0].querySelector('strong')
  assert.equal(name.textContent, markupName)
  assert.equal(name.children.length, 0)
  assert.match(covers[0].textContent, /6 photos/)

  // Removing an album says that its photos stay, and how many stop playing if any do.
  albumMore(f.screen, 'remove', a1)
  assert.equal(f.screen.dialog.open, true)
  assert.equal(f.screen.dialog.querySelector('h2').textContent, 'Remove ' + markupName + '?')
  assert.match(f.screen.dialog.textContent, /Its 6 photos stay in the library\. 6 photos stop playing on the TV\./)
  f.screen.button('Cancel', f.screen.dialog).fire('click')
  f.screen.buttonByKey('album-back').fire('click')

  albumMore(f.screen, 'remove', a2)
  assert.equal(f.screen.dialog.querySelector('h2').textContent, 'Remove Quiet Album?')
  assert.match(f.screen.dialog.textContent, /Its photo stays in the library\./)
  assert.doesNotMatch(f.screen.dialog.textContent, /stops? playing/)
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.getAlbums().length, 1)
  assert.equal(f.screen.location.hash, '', 'back at all albums')
  assert.equal(toastWords(f.screen), 'Album removed. The photos stay in the library.')

  // A new album opens, because its photos come next.
  f.screen.buttonByKey('album-create').fire('click')
  const createInput = f.screen.dialog.querySelector('input')
  createInput.value = 'Summer Trip'
  createInput.fire('input')
  f.screen.dialog.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.getAlbums().length, 2)
  const summer = f.getAlbums().find(a => a.name === 'Summer Trip')
  assert.ok(summer)
  assert.equal(f.screen.location.hash, '#album=' + summer.id)
  assert.match(f.screen.main.textContent, /No photos in this album yet/)
  assert.ok(f.screen.buttonByKey('album-empty-add'))

  albumMore(f.screen, 'rename')
  const renameInput = f.screen.dialog.querySelector('input')
  assert.equal(renameInput.value, 'Summer Trip')
  renameInput.value = 'Winter Trip'
  renameInput.fire('input')
  f.screen.dialog.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.getAlbums().find(a => a.id === summer.id).name, 'Winter Trip')
  assert.equal(f.screen.main.querySelector('h1').textContent, 'Winter Trip')
})

test('a cover says when an album is empty or nothing in it can play, and a photo that was turned stands upright on it', async () => {
  const [a1, a2, a3] = [albumId(1), albumId(2), albumId(3)]
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Empty' }, { id: a2, name: 'Hidden' }, { id: a3, name: 'Mixed' }],
    photos: [
      albumPhoto(1, 'hidden', { albums: [a2] }), { ...albumPhoto(2, 'shown', { albums: [a3] }), turned: 3 },
      albumPhoto(3, 'shown', { albums: [a3], fileMissing: true })
    ]
  })
  await setImmediate()
  const words = id => f.screen.buttonByKey('open:' + id).textContent
  assert.equal(words(a1), 'EmptyNo photos')
  assert.equal(words(a2), 'Hidden1 photo, all hidden')
  assert.equal(words(a3), 'Mixed2 photos')
  const images = f.screen.buttonByKey('open:' + a3).querySelectorAll('img')
  assert.deepEqual(images.map(image => image.src), ['/api/photos/' + albumPhoto(2).id + '/thumb?turned=3'])
})

test('hundreds of photos go into an album in one go, and stay chosen when that fails', async () => {
  const a1 = albumId(1)
  const manyPhotos = Array.from({ length: 1000 }, (_, i) =>
    albumPhoto(i + 1, i === 2 ? 'hidden' : 'shown', { albums: i === 5 ? [a1] : [] }))
  let fails = true
  const sent = []
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Big Album' }],
    photos: manyPhotos,
    onRequest(reqPath, data) {
      if (reqPath === '/api/albums/' + a1 + '/photos') {
        sent.push(data.add.length)
        if (fails) return { status: 503, error: 'try-again' }
      }
    }
  })
  const { screen } = f
  await setImmediate()
  screen.buttonByKey('open:' + a1).fire('click')
  screen.buttonByKey('album-add-photos').fire('click')
  assert.equal(screen.location.hash, '#album=' + a1 + '&pick=1')

  // Every photo that isn't in it yet, small and only loaded when it comes into view.
  const tiles = () => pickGrid(screen).querySelectorAll('button').filter(item => item.className === 'photo-square')
  assert.equal(tiles().length, 999)
  assert.equal(screen.buttonByKey('pick:' + manyPhotos[5].id), undefined)
  assert.match(screen.main.textContent, /1 photo is already in it\./)
  for (const { src, loading } of pickGrid(screen).querySelectorAll('img')) {
    assert.match(src, /\/thumb$/)
    assert.equal(loading, 'lazy')
  }

  // The hidden one says so, and has a filter of its own.
  screen.buttonByKey('segment:hidden').fire('click')
  assert.equal(tiles().length, 1)
  assert.match(tiles()[0].textContent, /Hidden/)
  tiles()[0].fire('click')
  screen.buttonByKey('segment:shown').fire('click')
  for (const tile of tiles().slice(0, 249)) tile.fire('click')
  assert.match(pickBar(screen).textContent, /250 selected/, 'what another filter leaves out stays chosen')
  screen.buttonByKey('segment:chosen').fire('click')
  assert.equal(tiles().length, 250)
  assert.ok(tiles().every(tile => tile.attributes.get('aria-pressed') === 'true'))

  screen.buttonByKey('selected:add').fire('click')
  await settled()
  assert.deepEqual(sent, [250])
  assert.match(toastWords(screen), /^Big Album: /)
  assert.equal(screen.location.hash, '#album=' + a1 + '&pick=1')
  assert.match(pickBar(screen).textContent, /250 selected/)

  fails = false
  screen.buttonByKey('selected:add').fire('click')
  await settled()
  assert.deepEqual(sent, [250, 250])
  assert.equal(screen.location.hash, '#album=' + a1)
  assert.equal(f.getPhotos().filter(photo => photo.albums.includes(a1)).length, 251)
  assert.equal(toastWords(screen), '250 photos added to Big Album.')
  screen.button('Undo', screen.notice).fire('click')
  await settled()
  assert.equal(f.getPhotos().filter(photo => photo.albums.includes(a1)).length, 1)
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
      if (['/api/tv-choice', '/api/albums/' + a1 + '/remove'].includes(reqPath) && data.allowEmpty && staleOnce) {
        staleOnce = false
        h.setChoice({ mode: 'albums', version: h.choice.version + 1 })
        return { status: 409, error: 'choice-changed', current: h.albumListPayload() }
      }
    }
  })
  await setImmediate()

  // 1. Taking away the last tick -> nothing-to-show -> stale choice-changed -> asks again -> succeeds with version 3.
  f.screen.buttonByKey('tick:' + a1).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /No photos would play\. The TV will show the plain background\. Do it anyway\?/)
  assert.equal(f.getChoice().version, 2)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await settled()
  // Stale -> asks again with updated version 3.
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /Someone else changed what the TV shows/)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await settled()
  assert.equal(f.screen.dialog.open, false)
  assert.deepEqual(choiceCalls(f.screen).map(data => [data.version, Boolean(data.allowEmpty)]), [
    [2, false], [2, true], [3, false], [3, true]
  ])
  assert.equal(f.getChoice().version, 4)
  assert.equal(playsLine(f.screen), 'Nothing plays. The TV shows the plain background.')

  // Tick Active again (version 4 -> 5), then remove Active with stale choiceVersion re-ask.
  f.screen.buttonByKey('tick:' + a1).fire('click')
  await settled()
  assert.equal(f.getChoice().version, 5)

  staleOnce = true
  albumMore(f.screen, 'remove', a1)
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  await settled()
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /No photos would play/)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await settled()
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /Someone else changed what the TV shows/)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await settled()
  assert.equal(f.screen.dialog.open, false)
  const removeCalls = f.screen.calls.filter(c => c.path === '/api/albums/' + a1 + '/remove')
  assert.deepEqual(removeCalls.map(c => [c.data.allowEmpty ?? false, c.data.choiceVersion]), [
    [false, undefined], [true, 5], [false, undefined], [true, 6]
  ])
  assert.equal(f.getAlbums().some(a => a.id === a1), false)
})

test('Cancel on the question about an empty TV leaves the ticks as they were', async () => {
  const a1 = albumId(1)
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 }, albums: [{ id: a1, name: 'Active', onTv: true }], photos: [albumPhoto(1, 'shown', { albums: [a1] })]
  })
  await setImmediate()
  f.screen.buttonByKey('tick:' + a1).fire('click')
  await setImmediate()
  f.screen.button('Cancel', f.screen.dialog).fire('click')
  await settled()
  assert.equal(isTicked(f.screen, a1), true)
  assert.deepEqual([f.getChoice().version, choiceCalls(f.screen).length], [2, 1])
  f.screen.buttonByKey('tick:' + a1).fire('click') // And it can be asked again.
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
})

test('taking the last playing photo out of an open album asks first, also when somebody changed what plays meanwhile', async () => {
  const a1 = albumId(1)
  const photo = albumPhoto(1, 'shown', { albums: [a1] })
  let stale = true
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 }, albums: [{ id: a1, name: 'Active', onTv: true }], photos: [photo],
    onRequest(path, data, h) {
      if (path !== '/api/albums/' + a1 + '/photos' || !data.allowEmpty || !stale) return
      stale = false
      h.setChoice({ mode: 'albums', version: 3 })
      return { status: 409, error: 'choice-changed', current: h.albumListPayload() }
    }
  })
  const { screen } = f
  await setImmediate()
  screen.buttonByKey('open:' + a1).fire('click')
  openPhoto(screen, photo)
  assert.equal(screen.location.hash, '#album=' + a1 + '&photo=' + photo.id)
  screen.buttonByKey('take-out:' + photo.id).fire('click')
  await settled()
  assert.match(screen.dialog.textContent, /No photos would play/)
  screen.button('Do it anyway', screen.dialog).fire('click')
  await settled()
  assert.match(screen.dialog.textContent, /Someone else changed what the TV shows/)
  assert.deepEqual(f.getPhotos()[0].albums, [a1])
  screen.button('Do it anyway', screen.dialog).fire('click')
  await settled()
  assert.equal(screen.dialog.open, false)
  assert.deepEqual(f.getPhotos()[0].albums, [])
  assert.equal(viewerOf(screen), undefined, 'the album has no photo left to show')
  assert.equal(screen.location.hash, '#album=' + a1)
})

test('Photos says what the TV plays, filters by album, shows a photo’s albums, and says what doesn’t play', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const pPlaying = albumPhoto(1, 'shown', { albums: [a1] })
  const pUnassigned = albumPhoto(2, 'shown', { albums: [] })
  const pHidden = albumPhoto(3, 'hidden', { albums: [] })
  const f = albumsHarness({
    path: '/photos',
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', onTv: true }, { id: a2, name: 'Holiday', onTv: true }],
    photos: [pPlaying, pUnassigned, pHidden]
  })
  const { screen } = f
  await setImmediate()
  assert.equal(photoCountText(screen), '3 photos, 1 hidden. The TV plays Family and Holiday: 1 photo.')

  // A photo that isn't playing says so, to a screen reader in the grid and to everybody once it's open.
  const label = item => screen.buttonByKey('open-photo:' + item.id).attributes.get('aria-label')
  assert.match(label(pUnassigned), /isn’t playing/)
  assert.doesNotMatch(label(pPlaying), /isn’t playing/)

  filterTo(screen, 'unassigned')
  assert.equal(grid(screen).children.length, 1)
  assert.equal(photoCountText(screen), '1 photo')
  assert.equal(screen.buttonByKey('photo-filter').attributes.get('aria-label'), 'Filter: Not in an album')

  // Its albums, each with one tap in and one tap out.
  const viewer = openPhoto(screen, pUnassigned)
  assert.match(viewer.textContent, /Isn’t playing now/)
  screen.buttonByKey('album:' + pUnassigned.id).fire('click')
  assert.equal(inSheet(screen, 'pick-album:' + a1).attributes.get('aria-pressed'), 'false')
  inSheet(screen, 'pick-album:' + a1).fire('click')
  await setImmediate()
  assert.deepEqual(screen.calls.findLast(c => c.path === '/api/albums/' + a1 + '/photos').data.add, [pUnassigned.id])
  await settled()
  assert.equal(screen.dialog.open, true, 'the sheet stays for a photo that goes into more than one album')
  assert.equal(screen.location.hash, '#photo=' + pUnassigned.id, 'the photo stays open')
  assert.equal(inSheet(screen, 'pick-album:' + a1).attributes.get('aria-pressed'), 'true')
  assert.match(inSheet(screen, 'pick-album:' + a1).textContent, /In this album/)
  inSheet(screen, 'pick-album:' + a1).fire('click')
  await setImmediate()
  assert.deepEqual(screen.calls.findLast(c => c.path === '/api/albums/' + a1 + '/photos').data.remove, [pUnassigned.id])
  await settled()
  assert.equal(inSheet(screen, 'pick-album:' + a1).attributes.get('aria-pressed'), 'false')
  assert.equal(screen.button('Create and add', screen.dialog).disabled, false)
  // Undo in the toast changes what the sheet says too.
  screen.button('Undo', screen.notice).fire('click')
  await settled()
  assert.equal(inSheet(screen, 'pick-album:' + a1).attributes.get('aria-pressed'), 'true')
  inSheet(screen, 'pick-album:' + a1).fire('click')
  await settled()
  screen.button('Done', screen.dialog).fire('click')
  assert.equal(screen.dialog.open, false)
  closePhoto(screen)

  // Bringing back a photo that no chosen album has says so, with the way to change that.
  filterTo(screen, 'hidden')
  openPhoto(screen, pHidden)
  toggle(screen, pHidden).fire('click')
  await settled()
  assert.match(toastWords(screen), /Photo brought back\. It isn’t playing, because the TV is showing Family and Holiday\./)
  screen.button('Add to album', screen.notice).fire('click')
  inSheet(screen, 'pick-album:' + a1).fire('click')
  await setImmediate()
  assert.equal(screen.dialog.open, false)
  assert.ok(f.getPhotos().find(p => p.id === pHidden.id).albums.includes(a1))
  if (viewerOf(screen)) closePhoto(screen)

  // So does a photo that was just sent.
  filterTo(screen, 'all')
  const pNew = albumPhoto(99, 'shown', { albums: [], plays: false, inRotation: false })
  pickFiles(screen, [synthFile('new-shot.jpg')])
  await setImmediate()
  const row = () => uploadRows(screen)[0]
  row()
  f.getPhotos().push(pNew)
  screen.uploads[0].respond(200, { photo: { id: pNew.id, state: 'shown', version: 1 } })
  await setImmediate()
  assert.match(row().textContent, /Added\. Not playing, because the TV is showing Family and Holiday\./)
  assert.ok(screen.button('Add to album', row()))
})

test('whoever stops or starts editing photos on /albums gets the other Albums at once, and removal clears it', async () => {
  const member = { ...tablet, state: 'active' }
  const a1 = albumId(1)
  const downgraded = albumsHarness({
    path: '/albums',
    albums: [{ id: a1, name: 'Family' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })]
  })
  await setImmediate()
  assert.ok(downgraded.screen.buttonByKey('album-create'))
  downgraded.setSession(member)
  downgraded.screen.setAccess('member', 'tv-apps')
  downgraded.screen.tick(3000)
  await setImmediate()
  await setImmediate()
  assert.ok(downgraded.screen.buttonByKey('open:' + a1), 'they may still look')
  for (const key of ['album-create', 'play-everything', 'tick:' + a1]) assert.equal(downgraded.screen.buttonByKey(key), undefined, key)
  assert.deepEqual(downgraded.screen.links, ['/', '/photos'])
  downgraded.setSession(owner)
  downgraded.screen.setAccess('owner')
  downgraded.screen.tick(3000)
  await setImmediate()
  await setImmediate()
  assert.ok(downgraded.screen.buttonByKey('album-create'))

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
  removed.screen.buttonByKey('tick:' + a1).fire('click')
  await setImmediate()
  assert.match(removed.screen.main.textContent, /Your access ended/)
})

test('two owners changing what plays at once: the second sees what the first chose, and changes nothing before tapping again', async () => {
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
  f.screen.buttonByKey('tick:' + a1).fire('click')
  await settled()
  assert.equal(toastWords(f.screen), 'Someone else just changed this. The TV plays only Holiday. Tap again if you want something else.')
  assert.deepEqual([isTicked(f.screen, a1), isTicked(f.screen, a2)], [false, true])
  assert.equal(choiceCalls(f.screen).length, 1)
  f.screen.buttonByKey('tick:' + a1).fire('click')
  await settled()
  assert.deepEqual(choiceCalls(f.screen).at(-1), { version: 2, mode: 'albums', albums: [a2, a1] })
  assert.equal(f.getChoice().version, 3)

  // Somebody else changes it after that. The Undo that's still there would take back their change, so it goes.
  assert.ok(f.screen.button('Undo', f.screen.notice))
  f.setChoice({ mode: 'all', version: 4 })
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.notice.textContent, '')
  assert.equal(everythingIsOn(f.screen), true)

  // Both chose the same: nobody has to do anything.
  let same = true
  const both = albumsHarness({
    albums: [{ id: a1, name: 'Family' }], photos: [albumPhoto(1, 'shown', { albums: [a1] })],
    onRequest(path, _data, h) {
      if (path !== '/api/tv-choice' || !same) return
      same = false
      h.setChoice({ mode: 'albums', version: 2 })
      h.albums[0].onTv = true
      return { status: 409, error: 'choice-changed', current: h.albumListPayload() }
    }
  })
  await setImmediate()
  both.screen.buttonByKey('tick:' + a1).fire('click')
  await settled()
  assert.equal(toastWords(both.screen), 'The TV plays only Family.')

  // Reply that never arrives (network error) never confirms, and nothing says it plays.
  const hanging = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })],
    onRequest(reqPath) {
      if (reqPath === '/api/tv-choice') throw new TypeError('Load failed')
    }
  })
  await setImmediate()
  hanging.screen.buttonByKey('tick:' + a1).fire('click')
  await settled()
  assert.match(toastWords(hanging.screen), /Couldn’t confirm/)
  assert.deepEqual([isTicked(hanging.screen, a1), everythingIsOn(hanging.screen)], [false, true])
  hanging.screen.tick(3000)
  await settled()
  assert.equal(toastWords(hanging.screen), 'The change couldn’t be confirmed. The list is up to date.')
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
    path: '/photos',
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
  assert.equal(countLine.textContent, '240 photos. The TV plays Family and Holiday: 180 photos, 150 of them today.')

  // Zero playing in albums mode shows "No photos are playing" with a link to /albums.
  const emptyPlaying = albumsHarness({
    path: '/photos',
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

  // 50 albums is the most. New album says so.
  const fifty = Array.from({ length: 50 }, (_, i) => ({ id: albumId(i + 1), name: 'Album ' + (i + 1) }))
  const maxAlbums = albumsHarness({ path: '/albums', albums: fifty, photos: [] })
  await setImmediate()
  maxAlbums.screen.buttonByKey('album-create').fire('click')
  assert.ok(!maxAlbums.screen.dialog.open)
  assert.equal(toastWords(maxAlbums.screen), 'You can have up to 50 albums. Remove one before creating another.')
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
const previewSrc = item => '/api/review/' + item.id + '/preview?v=' + item.version
const reviewStageImgs = screen => {
  const slot = reviewSection(screen).querySelectorAll('div').find(el => el.className === 'review-stage-slot')
  return slot ? slot.querySelectorAll('img') : []
}
const reviewPreloadImgs = screen => {
  const host = reviewSection(screen).querySelectorAll('div').find(el => el.className === 'review-preload')
  return host ? host.querySelectorAll('img') : []
}
const reviewAllPreviewImgs = screen => reviewSection(screen).querySelectorAll('img')
  .filter(img => typeof img.src === 'string' && img.src.includes('/api/review/') && /\/preview(\?v=\d+)?$/.test(img.src))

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
  onRequest,
  path: address = '/check',
  env = {}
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
  const rowStates = new Map() // id -> { state, version, mine, waiting } | null

  const lookupCurrent = currentId => {
    if (rowStates.has(currentId)) {
      const override = rowStates.get(currentId)
      return override === null ? null : { id: currentId, ...override }
    }
    const w = waitingList.find(i => i.id === currentId)
    if (w) return { id: w.id, state: 'waiting', version: w.version, mine: false, waiting: true }
    const r = recentList.find(i => i.id === currentId)
    if (r) return { id: r.id, state: r.state, version: r.version, mine: true, waiting: false }
    const s = skippedList.flatMap(p => p.items).find(i => i.id === currentId)
    if (s) return { id: s.id, state: 'skipped', version: s.version, mine: false, waiting: false }
    return null
  }

  const overviewPayload = (currentId = undefined) => ({
    immich: currentImmich,
    paused: currentPaused,
    checking: currentChecking,
    waiting: customWaitingTotal !== null ? customWaitingTotal : waitingList.length,
    approving: currentApproving,
    next: structuredClone(waitingList.slice(0, 10)),
    recent: structuredClone(recentList.slice(0, 10)),
    ...(currentId !== undefined && { current: structuredClone(lookupCurrent(currentId)) })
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

  const screen = page(address, (reqPath, data) => {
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
        setRowState(id, val) {
          if (val === undefined) rowStates.delete(id)
          else rowStates.set(id, structuredClone(val))
        },
        overviewPayload
      })
      if (override !== undefined) return override
    }
    if (reqPath === '/api/photos') return photosPayload()
    if (reqPath === '/api/review' || reqPath.startsWith('/api/review?current=')) {
      assert.equal(sessionState.role, 'owner', 'member must never request /api/review')
      const curId = reqPath.startsWith('/api/review?current=')
        ? reqPath.slice('/api/review?current='.length)
        : undefined
      return overviewPayload(curId)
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
    const photoAction = /^\/api\/photos\/([0-9a-f]{32})\/(hide|restore|show|skip|reconsider)$/.exec(reqPath)
    if (photoAction) {
      const [, pid, verb] = photoAction
      const nextState = { hide: 'hidden', skip: 'skipped', reconsider: 'waiting' }[verb] ?? 'shown'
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
  }, storage, env)

  return {
    screen,
    setWaiting(list, total = null) { waitingList = structuredClone(list); customWaitingTotal = total },
    setRecent(list) { recentList = structuredClone(list) },
    setImmich(v) { currentImmich = v },
    setPaused(v) { currentPaused = v },
    setChecking(v) { currentChecking = v },
    setApproving(v) { currentApproving = v },
    setSession(s) { sessionState = structuredClone(s) },
    setRowState(id, val) {
      if (val === undefined) rowStates.delete(id)
      else rowStates.set(id, structuredClone(val))
    },
    wait(ms) {
      screen.dwell(ms)
      screen.tick(ms)
    }
  }
}

// --- To check: one line of what people sent and what's new in the photo library (p9.3) ---

const onStage = screen => reviewStageImgs(screen)[0]?.src
const decisions = screen => screen.calls.filter(({ path }) => /\/(show|skip|approve|back|reconsider|hide)$/.test(path)).map(({ path }) => path)
const reviewPath = (item, action) => '/api/review/' + item.id + '/' + action
// The picture has loaded and was looked at for long enough.
function lookAt(f) {
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
}
async function tapCheck(f, key) {
  f.wait(700)
  f.screen.buttonByKey(key).fire('click')
  await settled()
}
const about = screen => ['review-from', 'review-caption details'].map(name => reviewSection(screen).querySelectorAll('p').find(p => p.className === name).textContent)

test('To check is one line: what people sent first, then the photo library, with who, when and how many', async () => {
  const s1 = { ...albumPhoto(21, 'waiting'), addedBy: 'Kiko’s iPad', added: Date.now() }
  const s2 = { ...albumPhoto(22, 'waiting'), added: Date.UTC(2020, 5, 15, 2, 5) }
  const l1 = reviewItem(1)
  const f = reviewHarness({ photos: [albumPhoto(1, 'shown'), s1, s2], next: [l1], waitingTotal: 12 })
  await settled()
  const { screen } = f
  assert.equal(leftToCheck(screen), 14)
  assert.equal(onStage(screen), photoPath(s1, 'full'))
  assert.match(about(screen).join('|'), /^Sent by Kiko’s iPad\|Today, \d+:\d\d [AP]M$/)
  reviewStageImgs(screen)[0].fire('load')
  assert.deepEqual(reviewPreloadImgs(screen).map(img => img.src), [photoPath(s2, 'full'), previewSrc(l1)], 'the next two are loaded ahead, from both')

  lookAt(f)
  await tapCheck(f, 'review-approve')
  assert.deepEqual(about(screen), ['Sent by family', 'June 15, 2020, 12:05 PM'])
  await tapCheck(f, 'review-skip')
  assert.equal(about(screen)[0], 'From the photo library')
  assert.match(screen.main.querySelectorAll('p').find(p => p.className === 'check-place').textContent, /^3 of 14$/)
  lookAt(f)
  await tapCheck(f, 'review-approve')
  assert.deepEqual(decisions(screen), [photoPath(s1, 'show'), photoPath(s2, 'skip'), reviewPath(l1, 'approve')])
})

test('nothing from the photo library shows before it’s known what people sent, and if that can’t be read the library still works', async () => {
  let answer
  const f = reviewHarness({
    next: [reviewItem(1)], photos: [albumPhoto(21, 'waiting')],
    onRequest: path => path === '/api/photos' ? answer?.() ?? new Promise(() => {}) : undefined
  })
  await settled()
  assert.equal(onStage(f.screen), undefined)
  assert.match(reviewSection(f.screen).textContent, /Loading photos…/)

  answer = () => ({ status: 500, error: 'try-again' })
  const g = reviewHarness({ next: [reviewItem(1)], onRequest: path => path === '/api/photos' ? answer() : undefined })
  await g.screen.pass(1400)
  await settled()
  assert.equal(onStage(g.screen), previewSrc(reviewItem(1)))
  assert.match(g.screen.main.textContent, /Couldn’t load what people sent\./)
})

test('a swipe does what the button does, by the same rules', async () => {
  const [s1, s2, s3] = [21, 22, 23].map(n => albumPhoto(n, 'waiting'))
  const f = reviewHarness({ photos: [albumPhoto(1, 'shown'), s1, s2, s3] })
  await settled()
  const { screen } = f
  const stage = reviewSection(screen).querySelectorAll('div').find(div => div.className === 'review-stage')
  const swipe = (dx, { dy = 0, second = false, type = 'touch' } = {}) => {
    const at = (x, y) => ({ pointerId: 1, isPrimary: true, pointerType: type, clientX: x, clientY: y, target: {} })
    stage.fire('pointerdown', at(200, 300))
    stage.fire('pointermove', at(200 + dx / 2, 300 + dy / 2))
    if (second) stage.fire('pointerdown', { ...at(100, 300), pointerId: 2, isPrimary: false })
    stage.fire('pointermove', at(200 + dx, 300 + dy))
    stage.fire('pointerup', at(200 + dx, 300 + dy))
  }
  // Not before the picture has loaded, and not before it was there for 450 ms.
  f.wait(1000)
  swipe(200)
  reviewStageImgs(screen)[0].fire('load')
  swipe(200)
  assert.deepEqual(decisions(screen), [])
  f.wait(450)
  // Not when it goes back, up or down, with two fingers, or with a mouse.
  swipe(30)
  swipe(140, { dy: 300 })
  swipe(200, { second: true })
  swipe(200, { type: 'mouse' })
  assert.deepEqual(decisions(screen), [])
  // Right is yes.
  swipe(200)
  assert.deepEqual(decisions(screen), [photoPath(s1, 'show')])
  // A second one right after it doesn't decide the next photo, in either direction.
  reviewStageImgs(screen)[0].fire('load')
  swipe(200)
  swipe(-200)
  assert.equal(decisions(screen).length, 1)
  await settled()
  // Left is skip.
  f.wait(450)
  swipe(-200)
  assert.deepEqual(decisions(screen), [photoPath(s1, 'show'), photoPath(s2, 'skip')])
  assert.equal(onStage(screen), photoPath(s3, 'full'))
})

test('a swipe that began on one photo never decides the next one', async () => {
  const [s1, s2, s3] = [21, 22, 23].map(n => albumPhoto(n, 'waiting'))
  const f = reviewHarness({ photos: [albumPhoto(1, 'shown'), s1, s2, s3] })
  await settled()
  const { screen } = f
  const stage = reviewSection(screen).querySelectorAll('div').find(div => div.className === 'review-stage')
  const at = x => ({ pointerId: 1, isPrimary: true, pointerType: 'touch', clientX: x, clientY: 300, target: {} })
  lookAt(f)
  reviewPreloadImgs(screen)[0].fire('load')
  stage.fire('pointerdown', at(100))
  stage.fire('pointermove', at(200))
  await tapCheck(f, 'review-skip') // With the other hand, or the keyboard.
  assert.equal(onStage(screen), photoPath(s2, 'full'))
  f.wait(1500)
  stage.fire('pointermove', at(300))
  stage.fire('pointerup', at(300))
  await settled()
  assert.deepEqual(decisions(screen), [photoPath(s1, 'skip')])
})

test('Undo in To check brings the latest photo back to the stage, from both places, one after the other', async () => {
  const s1 = albumPhoto(21, 'waiting')
  const l1 = reviewItem(1)
  const f = reviewHarness({ photos: [albumPhoto(1, 'shown'), s1], next: [l1, reviewItem(2)] })
  await settled()
  const { screen } = f
  assert.equal(screen.buttonByKey('check-undo').hidden, true)
  await tapCheck(f, 'review-skip')
  lookAt(f)
  await tapCheck(f, 'review-approve')
  assert.equal(leftToCheck(screen), 1)
  screen.buttonByKey('check-undo').fire('click')
  await settled()
  assert.equal(onStage(screen), previewSrc({ ...l1, version: 3 }))
  assert.equal(leftToCheck(screen), 2)
  screen.buttonByKey('check-undo').fire('click')
  await settled()
  assert.equal(onStage(screen), photoPath(s1, 'full'))
  assert.equal(leftToCheck(screen), 3)
  assert.equal(screen.buttonByKey('check-undo').hidden, true)
  assert.deepEqual(decisions(screen).slice(2), [reviewPath(l1, 'back'), photoPath(s1, 'reconsider')])
  // It came back under somebody's finger, so it has to be looked at again.
  screen.buttonByKey('review-skip').fire('click')
  assert.equal(decisions(screen).length, 4)
})

test('Undo takes back the photo decided last, also when an earlier one is answered later, and shows which it is', async () => {
  const [s1, s2, s3] = [21, 22, 23].map(n => albumPhoto(n, 'waiting'))
  const first = Promise.withResolvers()
  const f = reviewHarness({ photos: [albumPhoto(1, 'shown'), s1, s2, s3], onRequest: path => path === photoPath(s1, 'skip') ? first.promise : undefined })
  await settled()
  const { screen } = f
  const undo = () => screen.buttonByKey('check-undo')
  const tapNow = async () => {
    screen.buttonByKey('review-skip').fire('click')
    await settled()
  }
  const undoShows = () => undo().querySelectorAll('img').map(img => img.src).join()
  await tapCheck(f, 'review-skip')
  assert.equal(undoShows(), photoPath(s1, 'thumb'))
  f.wait(449)
  await tapNow()
  assert.equal(undoShows(), photoPath(s1, 'thumb'), 'a tap that came too early left no trace')
  f.wait(1)
  await tapNow()
  assert.equal(undoShows(), photoPath(s2, 'thumb'))
  assert.equal(undo().attributes.get('aria-label'), 'Undo the last choice: skipped')
  first.resolve({ ...s1, state: 'skipped', version: s1.version + 1 })
  await settled()
  assert.equal(undoShows(), photoPath(s2, 'thumb'))
  undo().fire('click')
  await settled()
  assert.equal(onStage(screen), photoPath(s2, 'full'))
  assert.equal(undoShows(), photoPath(s1, 'thumb'))
})

test('Undo of Put on the TV takes a sent photo off the TV again and says where it is', async () => {
  const s1 = albumPhoto(21, 'waiting')
  const f = reviewHarness({
    photos: [albumPhoto(1, 'shown'), s1, albumPhoto(22, 'waiting')],
    onRequest: (path, data) => path === '/api/photos/many/hide' ? { changed: data.photos.map(({ id, version }) => ({ id, state: 'hidden', version: version + 1 })), already: [], failed: [] } : undefined
  })
  await settled()
  lookAt(f)
  await tapCheck(f, 'review-approve')
  f.screen.buttonByKey('check-undo').fire('click')
  await settled()
  assert.deepEqual(decisions(f.screen), [photoPath(s1, 'show'), '/api/photos/many/hide'])
  assert.equal(toastWords(f.screen), 'Off the TV again. You’ll find it under Hidden.')
})

test('Undo of the last photo that plays: thinking better of it or a failure keeps the Undo, and one more tap meanwhile takes back nothing else', async () => {
  const [s1, s2] = [albumPhoto(21, 'waiting'), albumPhoto(22, 'waiting', { plays: true })]
  let hide = () => ({ status: 500, error: 'photo-change-failed' })
  const f = reviewHarness({ photos: [s1, s2, albumPhoto(23, 'waiting')], onRequest: (path, data) => path === '/api/photos/many/hide' ? hide(data) : undefined })
  const { screen } = f
  const undoes = () => screen.buttonByKey('check-undo').querySelectorAll('img').map(img => img.src).join()
  const undo = async () => {
    screen.buttonByKey('check-undo').fire('click')
    await settled()
  }
  await settled()
  await tapCheck(f, 'review-skip')
  lookAt(f)
  await tapCheck(f, 'review-approve')
  assert.equal(undoes(), photoPath(s2, 'thumb'))

  await undo()
  assert.match(screen.dialog.textContent, /Hide this photo\?/)
  screen.button('Cancel', screen.dialog).fire('click')
  await settled()
  assert.equal(undoes(), photoPath(s2, 'thumb'), 'it is still on the TV')

  await undo()
  screen.button('Hide', screen.dialog).fire('click')
  await settled()
  screen.button('Cancel', screen.dialog).fire('click')
  await settled()
  assert.equal(undoes(), photoPath(s2, 'thumb'), 'hiding it failed')

  const answer = Promise.withResolvers()
  hide = () => answer.promise
  await undo()
  screen.button('Hide', screen.dialog).fire('click')
  await settled()
  screen.button('Close', screen.dialog).fire('click')
  assert.equal(screen.buttonByKey('check-undo').attributes.get('aria-disabled'), 'true')
  await undo()
  assert.equal(decisions(screen).some(path => path.endsWith('/reconsider')), false, 'the photo before it stays skipped')
  assert.equal(screen.dialog.open, false, 'and it is not asked again')
  answer.resolve({ changed: [{ id: s2.id, state: 'hidden', version: 3 }], already: [], failed: [] })
  await settled()
  assert.equal(undoes(), photoPath(s1, 'thumb'), 'now it is done, and the one before it is next')
  assert.equal(screen.buttonByKey('check-undo').attributes.get('aria-disabled'), undefined)
})

test('Undo that’s tapped while the choice is on its way waits for it', async () => {
  const s1 = albumPhoto(21, 'waiting')
  const hold = Promise.withResolvers()
  let done = false
  const f = reviewHarness({ photos: [s1, albumPhoto(22, 'waiting')], onRequest(path) {
    if (path === photoPath(s1, 'skip')) return hold.promise
    if (path === '/api/photos' && done) return { shown: [], hidden: [], waiting: [], skipped: [{ ...s1, state: 'skipped', version: 2 }], choice: { mode: 'all', version: 1 }, albums: [] }
  } })
  await settled()
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  f.screen.buttonByKey('check-undo').fire('click')
  await settled()
  assert.equal(f.screen.buttonByKey('check-undo').attributes.get('aria-disabled'), 'true')
  assert.deepEqual(decisions(f.screen), [photoPath(s1, 'skip')])
  done = true
  hold.resolve({ id: s1.id, state: 'skipped', version: 2 })
  await settled()
  assert.deepEqual(decisions(f.screen).slice(1), [photoPath(s1, 'reconsider')])
})

test('a sent photo comes back when the choice wasn’t saved, and nobody is told so when it was', async () => {
  for (const [answer, state, said] of [
    [() => ({ status: 429, error: 'slow-down' }), 'waiting', /Wait a moment and try again\./],
    [() => ({ status: 500, error: 'photo-change-failed' }), 'waiting', /Couldn’t update this photo\. Try again\./],
    [() => Promise.reject(new TypeError('cut')), 'waiting', /so that choice wasn’t saved\. Try again\./],
    [() => Promise.reject(new TypeError('cut')), 'skipped', null],
    [() => Promise.reject(new TypeError('cut')), 'deleted', /Couldn’t confirm that choice\. The list is up to date\./]
  ]) {
    const [s1, s2] = [albumPhoto(21, 'waiting'), albumPhoto(22, 'waiting')]
    let saved = 'waiting'
    const f = reviewHarness({
      onRequest(path) {
        if (path === photoPath(s1, 'skip')) {
          saved = state
          return answer()
        }
        if (path !== '/api/photos') return
        const now = { ...s1, state: saved, version: saved === 'waiting' ? 1 : 2 }
        return { shown: [], hidden: [], waiting: [...(saved === 'waiting' ? [now] : []), s2], skipped: saved === 'skipped' ? [now] : [], choice: { mode: 'all', version: 1 }, albums: [] }
      }
    })
    await settled()
    await tapCheck(f, 'review-skip')
    await settled()
    assert.equal(onStage(f.screen), photoPath(state === 'waiting' ? s1 : s2, 'full'), state)
    assert.equal(leftToCheck(f.screen), state === 'waiting' ? 2 : 1, state)
    if (said) assert.match(checkText(f.screen), said)
    else {
      assert.equal(saidWords(f.screen), '')
      assert.equal(f.screen.buttonByKey('check-undo').hidden, false, 'it was saved, so it can be undone')
    }
  }
})

test('a choice whose answer got lost stays open until a new list says what became of it, also when somebody goes to "See all" meanwhile', async () => {
  const [s1, s2, s3] = [21, 22, 23].map(n => albumPhoto(n, 'waiting'))
  const list = Promise.withResolvers()
  let lost = false
  const f = reviewHarness({ photos: [s1, s2, s3], onRequest(path) {
    if (path === photoPath(s1, 'skip')) {
      lost = true
      return Promise.reject(new TypeError('cut'))
    }
    if (path === '/api/photos' && lost) return list.promise
  } })
  await settled()
  await tapCheck(f, 'review-skip')
  await f.screen.pass(12_000)
  await settled()
  assert.match(saidWords(f.screen), /may not have been saved\. Checking again/)
  f.screen.buttonByKey('check-many').fire('click')
  await settled()
  assert.doesNotMatch(saidWords(f.screen), /wasn’t saved/, 'nobody knows that yet')
  list.resolve({ shown: [], hidden: [], waiting: [s2, s3], skipped: [{ ...s1, state: 'skipped', version: 2 }], choice: { mode: 'all', version: 1 }, albums: [] })
  await settled()
  f.screen.buttonByKey('select-cancel').fire('click')
  await settled()
  assert.equal(saidWords(f.screen), '')
  assert.equal(onStage(f.screen), photoPath(s2, 'full'))
  assert.equal(f.screen.buttonByKey('check-undo').hidden, false, 'it was saved, so it can be undone')
})

test('two people checking what was sent: the other choice wins and is said, with the photo it’s about', async () => {
  const [s1, s2] = [albumPhoto(21, 'waiting'), albumPhoto(22, 'waiting')]
  const f = reviewHarness({
    photos: [s1, s2],
    onRequest: path => path === photoPath(s1, 'skip') ? { status: 409, error: 'photo-changed', current: { ...s1, state: 'shown', version: 2 } } : undefined
  })
  await settled()
  await tapCheck(f, 'review-skip')
  assert.equal(toastWords(f.screen), 'Someone already put this photo on the TV.')
  assert.equal(f.screen.notice.querySelectorAll('img')[0].src, photoPath(s1, 'thumb'))
  assert.equal(onStage(f.screen), photoPath(s2, 'full'))
})

test('a photo whose file is missing can be skipped, and not put on the TV', async () => {
  const s1 = albumPhoto(21, 'waiting', { fileMissing: true })
  const f = reviewHarness({ photos: [s1] })
  await settled()
  assert.match(reviewSection(f.screen).textContent, /The file is missing, so this photo can’t go on the TV\./)
  await tapCheck(f, 'review-approve')
  assert.deepEqual(decisions(f.screen), [])
  await tapCheck(f, 'review-skip')
  assert.deepEqual(decisions(f.screen), [photoPath(s1, 'skip')])
})

test('choosing many: one request for each photo that was seen, and Undo for all of them', async () => {
  const [s1, s2] = [albumPhoto(21, 'waiting'), albumPhoto(22, 'waiting')]
  const l1 = reviewItem(1)
  const f = reviewHarness({ photos: [albumPhoto(1, 'shown'), s1, s2], next: [l1] })
  await settled()
  const { screen } = f
  screen.buttonByKey('check-many').fire('click')
  await settled()
  assert.equal(screen.location.hash, '#many')
  assert.equal(reviewSection(screen).hidden, true)
  const tile = id => screen.buttonByKey('pick:' + id)
  for (const { id } of [s1, l1]) tile(id).querySelectorAll('img')[0].fire('load') // s2 hasn't loaded, so nobody has seen it.
  screen.buttonByKey('select-all').fire('click')
  screen.buttonByKey('selected:show').fire('click')
  await settled()
  await settled()
  assert.deepEqual(decisions(screen), [photoPath(s1, 'show'), reviewPath(l1, 'approve')])
  assert.equal(toastWords(screen), 'Put on the TV: 2 photos. 1 is still here, because you haven’t seen it yet.')
  assert.ok(tile(s2.id))
  assert.equal(tile(s1.id), undefined)

  screen.notice.querySelectorAll('button')[0].fire('click')
  await settled()
  await settled()
  assert.deepEqual(decisions(screen).slice(2), [photoPath(s1, 'hide'), reviewPath(l1, 'back')])
  assert.equal(toastWords(screen), 'Back in To check: 1. Off the TV again: 1. You’ll find it under Hidden.')
  screen.buttonByKey('select-cancel').fire('click')
  await settled()
  assert.equal(screen.location.hash, '')
  assert.equal(reviewSection(screen).hidden, false)
})

test('choosing many shows what people sent, also when that list comes last or could not be read at first', async () => {
  const [s1, l1] = [albumPhoto(21, 'waiting'), reviewItem(1)]
  const photosNow = { shown: [], hidden: [], waiting: [s1], skipped: [], albums: [], choice: { mode: 'all', version: 1 } }
  for (const first of ['slow', 'failed']) {
    let answer
    let asked = 0
    const f = reviewHarness({ photos: [s1], next: [l1], path: '/check#many', onRequest: path => path !== '/api/photos' || asked++ ? undefined
      : first === 'slow' ? new Promise(resolve => { answer = () => resolve(photosNow) }) : { status: 500, error: 'try-again' } })
    await settled()
    const tile = id => f.screen.buttonByKey('pick:' + id)
    assert.equal(Boolean(tile(l1.id)), first === 'failed', 'nothing to choose from before it is known what people sent')
    if (answer) answer()
    else f.screen.tick(3000)
    await settled()
    assert.ok(tile(s1.id), first)
    assert.ok(tile(l1.id), first)
  }
})

test('choosing many never counts to zero: when nothing was saved it says only what happened', async () => {
  const taken = path => ({ status: 409, error: 'photo-changed', current: { id: path.split('/')[3], state: 'skipped', version: 5 } })
  for (const [key, answer, words] of [
    ['selected:show', taken, '2 were already chosen by someone else.'],
    ['selected:skip', taken, '2 were already chosen by someone else.'],
    ['selected:show', () => Promise.reject(new TypeError('cut')), 'The connection was cut. What’s still here wasn’t chosen.'],
    ['selected:skip', () => ({ status: 429, error: 'slow-down' }), 'Wait a minute, then try again.'],
    ['selected:skip', () => ({ status: 500, error: 'try-again' }), 'Nothing was saved. Try again.']
  ]) {
    const [s1, s2, s3] = [21, 22, 23].map(n => albumPhoto(n, 'waiting'))
    const f = reviewHarness({ photos: [s1, s2, s3], path: '/check#many', onRequest: path => /\/(show|skip)$/.test(path) ? answer(path) : undefined })
    await settled()
    for (const { id } of [s1, s2]) {
      f.screen.buttonByKey('pick:' + id).querySelectorAll('img')[0].fire('load')
      f.screen.buttonByKey('pick:' + id).fire('click')
    }
    f.screen.buttonByKey(key).fire('click')
    for (let tries = 0; tries < 24 && !/\.$/.test(toastWords(f.screen)); tries++) await f.screen.pass(500)
    assert.equal(toastWords(f.screen), words)
    assert.equal(f.screen.notice.querySelectorAll('button').length, 0)
  }
})

test('choosing many says a photo may have been saved when neither its answer nor a new list came', async () => {
  const [s1, l1] = [albumPhoto(21, 'waiting'), reviewItem(1)]
  for (const item of [s1, l1]) {
    let cut = false
    const f = reviewHarness({
      photos: [s1], next: [l1], path: '/check#many',
      onRequest(path) {
        if (/\/(skip|approve|show)$/.test(path)) cut = true // Saved, and then the connection goes.
        if (cut) return Promise.reject(new TypeError('cut'))
      }
    })
    await settled()
    f.screen.buttonByKey('pick:' + item.id).querySelectorAll('img')[0].fire('load')
    f.screen.buttonByKey('pick:' + item.id).fire('click')
    f.screen.buttonByKey('selected:skip').fire('click')
    for (let tries = 0; tries < 60 && !/\.$/.test(toastWords(f.screen)); tries++) await f.screen.pass(500)
    assert.equal(toastWords(f.screen), 'The connection was cut. One photo may have been saved anyway. Look again once you’re connected.')
  }
})

test('choosing many stops at a cut connection or the limit, and keeps what wasn’t sent', async () => {
  for (const [answer, words] of [[() => Promise.reject(new TypeError('cut')), /Then the connection was cut\./], [() => ({ status: 429, error: 'slow-down' }), /Wait a minute, then go on with the rest\./]]) {
    const [s1, s2, s3] = [21, 22, 23].map(n => albumPhoto(n, 'waiting'))
    const f = reviewHarness({ photos: [s1, s2, s3], path: '/check#many', onRequest: path => path === photoPath(s2, 'skip') ? answer() : undefined })
    await settled()
    for (const { id } of [s1, s2, s3]) f.screen.buttonByKey('pick:' + id).querySelectorAll('img')[0].fire('load')
    f.screen.buttonByKey('select-all').fire('click')
    f.screen.buttonByKey('selected:skip').fire('click')
    await f.screen.pass(8_000)
    await settled()
    assert.match(toastWords(f.screen), /^Skipped 1 photo\. /)
    assert.match(toastWords(f.screen), words)
    assert.equal(decisions(f.screen).includes(photoPath(s3, 'skip')), false)
    assert.equal(f.screen.buttonByKey('pick:' + s3.id).attributes.get('aria-pressed'), 'true')
  }
})

test('To check says how many are left, formats dates per note, disables Approve until loaded, and blocks double tap', async () => {
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  const items = [
    reviewItem(1, { taken: Date.UTC(2024, 10, 12, 14, 30), added: now }),
    reviewItem(2, { taken: Date.UTC(2024, 10, 13, 8, 0), added: now - day }),
    reviewItem(3, { taken: Date.UTC(2024, 10, 14, 8, 0), added: Date.UTC(2020, 5, 15, 2, 0), reason: 'too-big' })
  ]
  const f = reviewHarness({ next: items, waitingTotal: 200 })
  await setImmediate()

  assert.equal(f.screen.main.querySelectorAll('p').find(p => p.className === 'check-place').textContent, '1 of 200')

  const caption = () => reviewSection(f.screen).querySelectorAll('p').find(p => p.className === 'review-caption details')
  assert.equal(caption().textContent, 'Taken November 12, 2024 · added today')

  // Approve is aria-disabled before the preview image loads; clicking sends nothing.
  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Preload photo 2 as already loaded BEFORE photo 1 is approved, to prove double tap never decides photo 2.
  reviewStageImgs(f.screen)[0].fire('load')
  const [preload2] = reviewPreloadImgs(f.screen)
  preload2.fire('load')
  f.wait(450)
  assert.equal(approve.attributes.get('aria-disabled'), undefined)

  // First tap approves photo 1 and moves on at once to photo 2.
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1)
  assert.equal(caption().textContent, 'Taken November 13, 2024 · added yesterday')

  // Immediate double tap on Approve or Skip MUST NOT decide photo 2, and the buttons look off, because they are.
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')
  approve.fire('click')
  skip.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1)
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 0)

  // After 449 ms on screen, neither Skip nor Approve works yet, and they still look it; both need 450 ms on screen.
  f.wait(449)
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')
  approve.fire('click')
  skip.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1)
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 0)
  await setImmediate()

  // After 450 ms they look ready and are; move to photo 3 (which has a previous failure reason and an older-year added date).
  f.wait(1)
  assert.equal(approve.attributes.get('aria-disabled'), undefined)
  assert.equal(skip.attributes.get('aria-disabled'), undefined)
  skip.fire('click')
  f.wait(700)
  await setImmediate()
  assert.equal(caption().textContent, 'Taken November 14, 2024 · added June 15, 2020')
  assert.match(checkText(f.screen), /Couldn’t prepare it: too big/)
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
  assert.equal(leftToCheck(f.screen), 4)

  const img1 = reviewStageImgs(f.screen)[0]
  img1.fire('load')
  const [img2, img3] = reviewPreloadImgs(f.screen)
  assert.equal(img1.src, previewSrc(p1))
  assert.equal(img2.src, previewSrc(p2))
  assert.equal(img3.src, previewSrc(p3))
  assert.equal(reviewAllPreviewImgs(f.screen).length, 3)

  // A new arrival in Immich arrives on poll: p1 MUST remain on screen with same <img>, pNew queues behind it.
  f.setWaiting([pNew, p1, p2, p3, p4])
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0], img1)
  const preloadsAfterArrival = reviewPreloadImgs(f.screen)
  assert.equal(preloadsAfterArrival.length, 2)
  assert.ok(preloadsAfterArrival.some(img => img.src === previewSrc(pNew)))
  assert.ok(preloadsAfterArrival.includes(img2))

  // Even if 12 brand-new photos push p1 out of the top-10 server window, p1 stays on screen when server says still waiting.
  const twelveNew = Array.from({ length: 12 }, (_, i) => reviewItem(500 + i))
  f.setWaiting(twelveNew, 15)
  f.setRowState(p1.id, { state: 'waiting', version: 1, mine: false, waiting: true })
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0], img1)
  f.setRowState(p1.id, undefined)

  // Restore [pNew, p1, p2, p3] and verify moving on reuses the exact preloaded <img> element for pNew.
  f.setWaiting([pNew, p1, p2, p3])
  f.screen.tick(3000)
  await setImmediate()
  const preloadedNewImg = reviewPreloadImgs(f.screen).find(img => img.src === previewSrc(pNew))
  assert.ok(preloadedNewImg)

  // Server refuses Approve on p1 -> p1 moves on immediately, then comes BACK with a plain reason.
  img1.fire('load')
  f.wait(700)
  refuseApprove = { status: 503, error: 'photo-checking' }
  f.screen.buttonByKey('review-approve').fire('click')
  // Immediately moved on to pNew using its exact preloaded element!
  assert.equal(reviewStageImgs(f.screen)[0], preloadedNewImg)
  await setImmediate()
  // Refusal arrived: p1 is back at the front with a plain reason!
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p1))
  assert.match(checkText(f.screen), /Still updating the TV from an earlier change/)

  // Also test network failure (lost reply) where server did NOT save it -> reads state first, then restores photo with plain reason.
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  refuseApprove = Promise.reject(new TypeError('Load failed'))
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p1))
  assert.match(checkText(f.screen), /Couldn’t reach Hafa TV, so that choice wasn’t saved/)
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
  assert.equal(leftToCheck(f.screen), 1)

  const rows = () => reviewSection(f.screen).querySelectorAll('li').filter(li => li.className === 'review-recent-item')
  assert.equal(rows().length, 10)
  assert.match(rows()[0].textContent, /Getting ready/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(1)).textContent, 'Undo')
  assert.match(rows()[1].textContent, /Skipped/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(2)).textContent, 'Undo')
  assert.match(rows()[2].textContent, /Added/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(3)).textContent, 'Hide')
  assert.match(rows()[3].textContent, /Added\. It takes its turn on the TV another day/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(4)).textContent, 'Hide')
  assert.match(rows()[4].textContent, /Added\. Not playing, because the TV is showing Family/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(5)).textContent, 'Add to album')
  assert.match(rows()[5].textContent, /Couldn’t prepare it: too big/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(6)), undefined)
  assert.match(rows()[6].textContent, /No longer in the photo library, so it wasn’t added/)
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
  inSheet(f.screen, 'pick-album:' + a1).fire('click')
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
  assert.match(rows()[0].textContent, /You already have this photo\. It’s waiting to be checked/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(20)).textContent, 'Check it now')
  assert.match(rows()[1].textContent, /You already have this photo\. It was skipped earlier/)
  assert.equal(f.screen.buttonByKey('recent:' + reviewUuid(21)).textContent, 'Open Skipped')

  f.screen.buttonByKey('recent:' + reviewUuid(20)).fire('click')
  assert.equal(reviewStageImgs(f.screen)[0].src, photoPath(pAlreadyWaiting, 'full'))
  f.screen.buttonByKey('recent:' + reviewUuid(21)).fire('click')
  await setImmediate()
  assert.equal(f.screen.location.pathname, '/photos')
  assert.equal(f.screen.buttonByKey('photo-filter').textContent, 'Skipped')
})

test('Skipped shows the photo library’s group 60 at a time, replaces broken thumbs with a plain tile, and Bring back returns items', async () => {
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
  await openSkipped(f.screen)
  await setImmediate()

  const skippedSection = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  assert.equal(skippedSection.hidden, false)
  assert.equal(skippedSection.querySelector('h2').textContent, 'From the photo library')
  const tiles = () => skippedSection.querySelectorAll('article').filter(a => a.className === 'review-skipped-tile')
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
  await openCheck(f.screen)
  assert.equal(leftToCheck(f.screen), 1)
})

test('Empty, 12 getting ready, Check now, every trouble line, and Immich not set up yet render accurately', async () => {
  const f = reviewHarness({ immich: 'not-set-up', approving: 12 })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 0)
  assert.match(checkText(f.screen), /The photo library isn’t set up yet\./)
  assert.match(checkText(f.screen), /12 getting ready/)
  assert.equal(f.screen.buttonByKey('review-check-empty').parentElement.hidden, true)

  // Empty queue when configured -> exact empty text + Check now.
  f.setImmich('ok')
  f.screen.tick(3000)
  await setImmediate()
  assert.match(checkText(f.screen), /Nothing to check\s*New photos from the photo library appear here a few minutes after your phone backs them up\./)
  assert.match(checkText(f.screen), /12 getting ready/)
  const checkBtn = f.screen.buttonByKey('review-check-empty')
  assert.equal(checkBtn.disabled, false)
  checkBtn.fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/check'))
  assert.equal(checkBtn.disabled, true)
  assert.equal(checkBtn.textContent, 'Looking…')

  // Every trouble line stays on the screen and ends with "Your choices are saved."
  const cases = [
    ['unreachable', null, 'Can’t reach the photo library. Your choices are saved.'],
    ['key-refused', null, 'The photo library refused the key. Somebody has to set it again on the Mac mini. Your choices are saved.'],
    ['sharing-off', null, 'The photo library isn’t sharing photos any more. Your choices are saved.'],
    ['unexpected', null, 'The photo library answered in a way Hafa TV doesn’t know. Your choices are saved.'],
    ['ok', 'low-space', 'Hafa TV is low on space. Your choices are saved.'],
    ['ok', 'no-converter', 'Photos can’t be prepared right now. Your choices are saved.']
  ]
  f.setChecking(false)
  for (const [immichState, pausedState, expected] of cases) {
    f.setImmich(immichState)
    f.setPaused(pausedState)
    f.screen.tick(3000)
    await setImmediate()
    assert.equal(f.screen.strip.textContent, expected, immichState + '/' + pausedState)
  }
})

test('picture load error keeps Skip working with retry-later message, and 3s polling stops when hidden and never piles up', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  let heldReview = null
  const f = reviewHarness({
    next: [p1, p2],
    onRequest(reqPath) {
      if ((reqPath === '/api/review' || reqPath.startsWith('/api/review?current=')) && heldReview) return heldReview.promise
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 2)

  const isReviewGet = c => c.path === '/api/review' || c.path.startsWith('/api/review?current=')
  const reviewCallsBefore = f.screen.calls.filter(isReviewGet).length
  reviewStageImgs(f.screen)[0].fire('error')
  await setImmediate()
  // Error triggers a background /api/review check, disables Approve, shows try-again-later text, and keeps Skip working.
  assert.equal(f.screen.calls.filter(isReviewGet).length, reviewCallsBefore + 1)
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), 'true')
  assert.match(checkText(f.screen), /It’ll be tried again later/)

  // Skip still works on a picture that won't load (after 450 ms on screen)!
  f.wait(450)
  assert.equal(f.screen.buttonByKey('review-skip').attributes.get('aria-disabled'), undefined)
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), 'true')
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/' + p1.id + '/skip'))
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))

  // Hidden page stops 3s polling completely.
  const countBeforeHide = f.screen.calls.filter(isReviewGet).length
  f.screen.document.visibilityState = 'hidden'
  f.screen.event('visibilitychange')
  f.screen.tick(3000)
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.calls.filter(isReviewGet).length, countBeforeHide)

  // Becoming visible resumes polling, and a hanging /api/review never piles up concurrent requests.
  heldReview = Promise.withResolvers()
  f.screen.document.visibilityState = 'visible'
  f.screen.event('visibilitychange')
  assert.equal(f.screen.calls.filter(isReviewGet).length, countBeforeHide + 1)
  f.screen.tick(3000)
  f.screen.event('visibilitychange')
  f.screen.event('online')
  assert.equal(f.screen.calls.filter(isReviewGet).length, countBeforeHide + 1)
  heldReview.resolve({ immich: 'ok', paused: null, checking: false, waiting: 1, approving: 0, next: [p2], recent: [], current: { id: p2.id, state: 'waiting', version: 1, mine: false, waiting: true } })
  heldReview = null
  await setImmediate()
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.calls.filter(isReviewGet).length, countBeforeHide + 2)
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
    // 4. I skipped, other approved (still approving) -> "Someone already put this photo on the TV." + Undo
    [items[3].id + ':skip', { status: 409, error: 'review-changed', current: { ...items[3], state: 'approving', version: 2, photo: null } }],
    // 5. I skipped, other approved (already added) -> "Someone already put this photo on the TV." + Hide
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
  assert.equal(leftToCheck(f.screen), 8)

  const banner = () => saidOf(f.screen)

  // Case 1: approve + approving -> silent
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)

  // Case 2: approve + approved -> silent
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)

  // Case 3: skip + skipped -> silent
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)

  // Case 4: skip + approving -> "Someone already put this photo on the TV." + Undo
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, false)
  assert.match(banner().textContent, /Someone already put this photo on the TV\./)
  assert.equal(saidButton(f.screen).textContent, 'Undo')
  saidButton(f.screen).fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/' + items[3].id + '/back' && c.data.version === 2))

  // Case 5: skip + approved -> "Someone already put this photo on the TV." + Hide
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.match(banner().textContent, /Someone already put this photo on the TV\./)
  assert.equal(saidButton(f.screen).textContent, 'Hide')
  saidButton(f.screen).fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/photos/' + albumPhoto(51).id + '/hide' && c.data.version === 1))

  // Case 6: approve + skipped -> "Someone already skipped this photo." + Bring back
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.match(banner().textContent, /Someone already skipped this photo\./)
  assert.equal(saidButton(f.screen).textContent, 'Bring back')
  saidButton(f.screen).fire('click')
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review/' + items[5].id + '/back' && c.data.version === 2))

  // Case 7: still waiting (other copy decided) -> silent refresh
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().textContent, 'Back in To check.', 'only what was said before')

  // Case 8: 409 review-changed WITHOUT current -> plain message, no crash
  f.wait(700)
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
  assert.equal(leftToCheck(f.screen), 0)

  const banner = () => saidOf(f.screen)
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
  assert.match(recentRows()[1].textContent, /No longer in the photo library, so it wasn’t added/)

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
  assert.equal(leftToCheck(removed.screen), 1)
  reviewStageImgs(removed.screen)[0].fire('load')
  removed.wait(700)
  removed.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.match(removed.screen.main.textContent, /Your access ended/)
  assert.equal(removed.screen.main.querySelector('img'), undefined)

  // 3. Immich hanging (/api/review never resolves): Shown photos still load and work normally.
  const never = new Promise(() => {})
  const hanging = reviewHarness({
    path: '/photos',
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
      if (downgraded && (reqPath === '/api/review' || reqPath.startsWith('/api/review?current='))) return { status: 403, error: 'access-denied' }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(down.screen), 2)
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
      if ((reqPath === '/api/review' || reqPath.startsWith('/api/review?current=')) && interceptReview) {
        const d = Promise.withResolvers()
        heldPolls.push(d)
        return d.promise
      }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(stale.screen), 2)
  reviewStageImgs(stale.screen)[0].fire('load')
  stale.wait(700)
  interceptReview = true
  stale.screen.tick(3000) // starts in-flight GET #1 before Approve
  stale.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  // Resolve the stale GET #1 (which still had waiting: 2 and empty recent), while follow-up GET #2 is still held.
  heldPolls[0].resolve({ immich: 'ok', paused: null, checking: false, waiting: 2, approving: 0, next: [staleA, staleB], recent: [] })
  await setImmediate()
  assert.equal(reviewStageImgs(stale.screen)[0].src, previewSrc(staleB))
  assert.equal(reviewPreloadImgs(stale.screen).some(img => img.src.includes(staleA.id)), false)
  assert.equal(leftToCheck(stale.screen), 1)
  assert.match(checkText(stale.screen), /Getting ready/)
  heldPolls[1]?.resolve({ immich: 'ok', paused: null, checking: false, waiting: 1, approving: 1, next: [staleB], recent: [{ ...staleA, state: 'approving', version: 2, photo: null }] })
  await setImmediate()

  // 6. Reload / locked phone restores From Immich tab, first undecided photo, and "12 getting ready".
  const pA = reviewItem(10)
  const pB = reviewItem(11)
  const first = reviewHarness({ next: [pA, pB], approving: 12 })
  await setImmediate()
  assert.equal(leftToCheck(first.screen), 2)
  first.screen.event('pagehide')
  assert.equal(first.screen.location.pathname, '/check')
  const reopened = reviewHarness({ path: '/check', next: [pA, pB], approving: 12, storage: first.screen.storage })
  await setImmediate()
  assert.equal(leftToCheck(reopened.screen), 2)
  assert.equal(reviewStageImgs(reopened.screen)[0].src, previewSrc(pA))
  assert.match(checkText(reopened.screen), /12 getting ready/)
})

test('200 decisions in a row never leak preview pictures and clear all evicted image elements', async () => {
  const twoHundred = Array.from({ length: 200 }, (_, i) => reviewItem(i + 1))
  const f = reviewHarness({ next: twoHundred })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 200)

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
      f.wait(700)
      f.screen.buttonByKey('review-approve').fire('click')
    } else {
      f.wait(700)
      f.screen.buttonByKey('review-skip').fire('click')
    }
    await setImmediate()
  }

  assert.equal(seenImgs.size, 200)
  assert.equal(reviewAllPreviewImgs(f.screen).length, 0)
  for (const img of seenImgs) {
    assert.equal(img.isConnected, false)
    assert.equal(img.src, '')
  }
  assert.match(checkText(f.screen), /Nothing to check/)
  assert.match(checkText(f.screen), /100 getting ready/)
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
  assert.equal(leftToCheck(f.screen), 3)

  // Approve p1 (held in flight), move to p2, Skip p2 (held in flight), now p3 is on screen.
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  f.wait(700)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))
  f.screen.buttonByKey('review-skip').fire('click')
  f.wait(700)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p3))

  // p2's Skip resolves for p2 ONLY (p3 remains on screen; Just now gets p2, not p3).
  const skipP2 = pending.get('/api/review/' + p2.id + '/skip')
  skipP2.h.setWaiting([p1, p3])
  skipP2.h.setRecent([{ ...p2, state: 'skipped', version: 2, photo: null }])
  skipP2.d.resolve({ ...p2, state: 'skipped', version: 2, photo: null })
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p3))
  assert.ok(f.screen.buttonByKey('recent:' + p2.id))
  assert.equal(f.screen.buttonByKey('recent:' + p3.id), undefined)

  // p1's Approve fails with 503 -> brings p1 back (not p3) without affecting p2's saved skip.
  pending.get('/api/review/' + p1.id + '/approve').d.resolve({ status: 503, error: 'photo-checking' })
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p1))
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
  assert.equal(leftToCheck(b.screen), 2)
  b.wait(700)
  b.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  // Click Undo in c1's banner (held open).
  saidButton(b.screen).fire('click')
  // Meanwhile approve c2, which produces c2's newer banner ("Someone already skipped this photo.").
  reviewStageImgs(b.screen)[0].fire('load')
  b.wait(700)
  b.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  const bannerEl = saidOf(b.screen)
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
  assert.equal(leftToCheck(f.screen), 2)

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
  await openSkipped(f.screen)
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
  assert.equal(leftToCheck(f.screen), 1)
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)

  // Tap Approve on the only photo; server has NOT replied yet.
  f.screen.buttonByKey('review-approve').fire('click')
  assert.doesNotMatch(checkText(f.screen), /1 getting ready/)
  assert.doesNotMatch(checkText(f.screen), /Getting ready/)
  assert.doesNotMatch(checkText(f.screen), /Nothing to check/)
  assert.match(checkText(f.screen), /Saving…/)

  // Only after the server confirms 200 OK do the confirmed counts, Just now, and empty state appear.
  const confirmed = { ...only, state: 'approving', version: 2, photo: null }
  approveDeferred.h.setWaiting([])
  approveDeferred.h.setApproving(1)
  approveDeferred.h.setRecent([confirmed])
  approveDeferred.d.resolve(confirmed)
  await setImmediate()
  assert.match(checkText(f.screen), /1 getting ready/)
  assert.match(checkText(f.screen), /Getting ready/)
  assert.match(checkText(f.screen), /Nothing to check/)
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
      if ((reqPath === '/api/review' || reqPath.startsWith('/api/review?current=')) && offlineReads) {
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
  assert.equal(leftToCheck(f.screen), 3)
  const banner = () => saidOf(f.screen)

  // 1. p1 saved on server, reply lost -> reads /api/review first, confirms saved, NO error, NO blame, stays on p2.
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, true)
  assert.doesNotMatch(checkText(f.screen), /wasn’t saved|Someone already/)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))
  assert.match(checkText(f.screen), /1 getting ready/)
  assert.ok(f.screen.buttonByKey('recent:' + p1.id))

  // 2. p2 NOT saved on server, reply lost -> reads /api/review first, sees p2 still waiting, restores p2 plainly.
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))
  assert.match(banner().textContent, /wasn’t saved/)

  // Skip p2 normally after the 450 ms dwell clears.
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p3))

  // 3. p3 saved on server, BOTH POST and immediate re-read offline -> says "may not have been saved" (NOT "wasn't saved").
  f.wait(700)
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
  assert.equal(f.screen.notice.textContent, 'Back in To check.')
  assert.equal(f.screen.buttonByKey('recent:' + p1.id), undefined)
})

test('rework 1 (#1): photos on their way into Alpha leave the choosing for Beta alone, and a failure says which album', async () => {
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
        return new Promise(resolve => {
          releaseAlpha = () => {
            if (failAlpha) {
              resolve({ status: 503, error: 'try-again' })
              return
            }
            for (const id of data.add) {
              const p = h.photos.find(item => item.id === id)
              if (p && !p.albums.includes(alpha)) p.albums.push(alpha)
            }
            resolve({ ...h.albumListPayload(), ignored: 0, changed: data.add })
          }
        })
      }
    }
  })
  const { screen } = f
  await setImmediate()

  // Open Alpha picker, select photo 1, start slow save.
  screen.buttonByKey('open:' + alpha).fire('click')
  screen.buttonByKey('album-add-photos').fire('click')
  screen.buttonByKey('pick:' + photos[0].id).fire('click')
  screen.buttonByKey('selected:add').fire('click')
  assert.match(pickBar(screen).textContent, /Adding 1 photo…/)
  screen.buttonByKey('pick:' + photos[2].id).fire('click')
  assert.equal(screen.buttonByKey('pick:' + photos[2].id).attributes.get('aria-pressed'), 'false', 'nothing more is chosen meanwhile')

  // Navigate Back twice to overview, then open Beta picker and select 5 photos.
  screen.history.back()
  screen.history.back()
  assert.equal(screen.location.hash, '')
  screen.buttonByKey('open:' + beta).fire('click')
  screen.buttonByKey('album-add-photos').fire('click')
  assert.equal(screen.location.hash, '#album=' + beta + '&pick=1')
  for (let i = 1; i <= 5; i++) screen.buttonByKey('pick:' + photos[i].id).fire('click')
  assert.match(pickBar(screen).textContent, /5 selected/)
  screen.buttonByKey('selected:add').fire('click') // One change at a time, and it says so.
  assert.match(toastWords(screen), /Still busy with the last change/)

  // Alpha's slow save finishes: Beta stays open with all 5 unsaved picks intact, and Alpha is announced by name.
  releaseAlpha()
  await settled()
  assert.equal(screen.location.hash, '#album=' + beta + '&pick=1')
  assert.match(pickBar(screen).textContent, /5 selected/)
  for (let i = 1; i <= 5; i++) {
    assert.equal(screen.buttonByKey('pick:' + photos[i].id).attributes.get('aria-pressed'), 'true')
  }

  // Failed save on Alpha after Back announces the failure with Alpha's name.
  failAlpha = true
  screen.history.back()
  assert.match(screen.notice.textContent, /Photo added to Alpha\./)
  screen.history.back()
  screen.buttonByKey('open:' + alpha).fire('click')
  screen.buttonByKey('album-add-photos').fire('click')
  assert.match(pickBar(screen).textContent, /Tap photos to select them/, 'what was added isn’t chosen any more')
  screen.buttonByKey('pick:' + photos[1].id).fire('click')
  screen.buttonByKey('selected:add').fire('click')
  screen.history.back()
  screen.history.back()
  releaseAlpha()
  await settled()
  assert.match(screen.notice.textContent, /Alpha:/)

  // What was chosen for Beta is still there after coming back, and Cancel forgets it.
  screen.buttonByKey('open:' + beta).fire('click')
  screen.buttonByKey('album-add-photos').fire('click')
  assert.match(pickBar(screen).textContent, /5 selected/)
  pickBar(screen).querySelectorAll('button').find(item => item.dataset.control === 'select-cancel').fire('click')
  assert.equal(screen.location.hash, '#album=' + beta)
  screen.buttonByKey('album-add-photos').fire('click')
  assert.match(pickBar(screen).textContent, /Tap photos to select them/)
})

test('rework 1 (#2): what plays comes from refreshed plays, never from the tap', async () => {
  const xmas = albumId(1)
  const hiddenOnly = albumId(2)
  const pShown = albumPhoto(1, 'shown', { albums: [xmas] })
  const pHidden = albumPhoto(2, 'hidden', { albums: [hiddenOnly] })
  const f = albumsHarness({
    choice: { mode: 'all', version: 1 },
    albums: [{ id: xmas, name: 'Christmas' }, { id: hiddenOnly, name: 'Hidden Only' }],
    photos: [pShown, pHidden]
  })
  const { screen } = f
  const plainBackground = 'Nothing plays. The TV shows the plain background.'
  await setImmediate()

  // Tick Hidden Only (0 playing photos) with allowEmpty -> must NOT say that the TV plays it.
  screen.buttonByKey('tick:' + hiddenOnly).fire('click')
  await setImmediate()
  assert.equal(screen.dialog.open, true)
  screen.button('Do it anyway', screen.dialog).fire('click')
  await settled()
  assert.equal(toastWords(screen), plainBackground)
  assert.equal(playsLine(screen), plainBackground)

  // Open Hidden Only -> must NOT say that it plays.
  screen.buttonByKey('open:' + hiddenOnly).fire('click')
  assert.doesNotMatch(screen.main.textContent, /Plays on the TV/)
  screen.buttonByKey('album-back').fire('click')

  // Tick Christmas (has 1 shown photo) -> says so, here and in the album.
  screen.buttonByKey('tick:' + xmas).fire('click')
  await settled()
  assert.equal(playsLine(screen), 'Only these albums play: 1 photo')
  assert.match(toastWords(screen), /The TV plays only Christmas and Hidden Only\./)
  screen.buttonByKey('open:' + xmas).fire('click')
  assert.match(screen.main.textContent, /1 photo · Plays on the TV/)

  // Hide Christmas's only photo on server -> the next 3 s poll drops all of it.
  f.getPhotos().find(p => p.id === pShown.id).state = 'hidden'
  screen.tick(3000)
  await setImmediate()
  assert.doesNotMatch(screen.main.textContent, /Plays on the TV/)
  assert.equal(screen.notice.textContent, '')
  screen.buttonByKey('album-back').fire('click')
  assert.equal(playsLine(screen), plainBackground)
})

test('rework 1 (#3): the covers stay the same elements on a tick and a 3 s refresh, so nothing moves', async () => {
  const albums = Array.from({ length: 20 }, (_, i) => ({ id: albumId(i + 1), name: 'Album ' + (i + 1) }))
  const f = albumsHarness({ albums, photos: albums.map(({ id }, i) => albumPhoto(i + 1, 'shown', { albums: [id] })) })
  await setImmediate()
  const covers = () => f.screen.main.querySelectorAll('li').filter(item => item.className === 'album-cover')
  const before = covers()
  const images = f.screen.main.querySelectorAll('img')
  const tick = f.screen.buttonByKey('tick:' + albums[10].id)
  tick.fire('click')
  await settled()
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.buttonByKey('tick:' + albums[10].id), tick)
  assert.equal(tick.attributes.get('aria-pressed'), 'true')
  assert.deepEqual(covers(), before)
  assert.deepEqual(f.screen.main.querySelectorAll('img'), images, 'no picture is loaded again')
})

test('rework 1 (#4): 3 s refresh preserves focus in Albums, in an album, and while choosing, also when something changes', async () => {
  const a1 = albumId(1)
  const a2 = albumId(2)
  const p1 = albumPhoto(1, 'shown', { albums: [a1] })
  const p2 = albumPhoto(2, 'shown', { albums: [] })
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }, { id: a2, name: 'Travel' }],
    photos: [p1, p2]
  })
  await setImmediate()
  async function stays(control, change) {
    control.focus()
    f.screen.tick(3000)
    await setImmediate()
    assert.equal(f.screen.document.activeElement, control)
    change()
    f.screen.tick(3000)
    await setImmediate()
    assert.equal(f.screen.document.activeElement, control)
  }
  await stays(f.screen.buttonByKey('open:' + a1), () => {
    f.getAlbums().find(a => a.id === a2).name = 'Trips'
    f.getAlbums().find(a => a.id === a2).version += 1
  })
  assert.match(f.screen.main.textContent, /Trips/)
  f.screen.buttonByKey('open:' + a1).fire('click')
  await stays(f.screen.buttonByKey('open-photo:' + p1.id), () => f.getPhotos().push(albumPhoto(4, 'shown', { albums: [a1] })))
  assert.ok(f.screen.buttonByKey('open-photo:' + albumPhoto(4).id))
  f.screen.buttonByKey('album-add-photos').fire('click')
  await stays(f.screen.buttonByKey('pick:' + p2.id), () => f.getPhotos().push(albumPhoto(3, 'shown', { albums: [] })))
})

test('rework 1 (#5): closing a sheet gives the focus back with preventScroll, and removing an album gives it to another one', async () => {
  const [a1, a2, a3] = [albumId(1), albumId(2), albumId(3)]
  const f = albumsHarness({
    albums: [{ id: a1, name: 'First' }, { id: a2, name: 'Second' }, { id: a3, name: 'Third' }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })]
  })
  const { screen } = f
  await setImmediate()
  albumMore(screen, 'rename', a2)
  assert.equal(screen.dialog.open, true)
  f.getAlbums().find(a => a.id === a1).name = 'First Renamed'
  screen.tick(3000)
  await setImmediate()
  screen.button('Cancel', screen.dialog).fire('click')
  assert.equal(screen.document.activeElement.dataset.control, 'album-more')
  assert.equal(screen.document.activeElement.lastFocusOptions?.preventScroll, true)

  albumMore(screen, 'remove')
  screen.button('Remove album', screen.dialog).fire('click')
  await settled()
  assert.equal(screen.location.hash, '')
  assert.equal(screen.document.activeElement.lastFocusOptions?.preventScroll, true)
  assert.equal(screen.document.title, 'Albums · Hafa TV')
  assert.notEqual(screen.document.activeElement, screen.document.body)
})

test('rework 1 (#6): lost reply reconciles saved state across rename, a new album, TV choice, photos going in, and Add to album without blaming others', async () => {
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
  albumMore(rf.screen, 'rename', a1)
  const renameInput = rf.screen.dialog.querySelector('input')
  renameInput.value = 'New Name'
  renameInput.fire('input')
  rf.screen.dialog.querySelector('form').fire('submit')
  await settled()
  assert.equal(rf.screen.dialog.open, false)
  assert.equal(rf.screen.notice.textContent, 'Album renamed.')
  assert.doesNotMatch(rf.screen.main.textContent, /Someone else/)

  // 1b. The same for a new album. When the server doesn't have it, the same change is sent again, so it's never made twice.
  for (const arrives of [true, false]) {
    let lose = true
    const nf = albumsHarness({
      onRequest(path, data, h) {
        if (path !== '/api/albums/create' || !lose) return
        lose = false
        if (arrives) h.albums.push({ id: a1, name: data.name, version: 1, onTv: false, photos: 0, leaves: 0 })
        throw new TypeError('Load failed')
      }
    })
    await setImmediate()
    nf.screen.buttonByKey('album-create').fire('click')
    nf.screen.dialog.querySelector('input').value = 'Beach'
    nf.screen.dialog.querySelector('form').fire('submit')
    await settled()
    if (!arrives) {
      assert.match(nf.screen.dialog.textContent, /Couldn’t confirm whether this album was created\. Try again\./)
      nf.screen.dialog.querySelector('form').fire('submit')
      await settled()
      // Here a lost number stays lost, so a new one would have arrived.
      assert.equal(nf.screen.calls.filter(call => call.path === '/api/albums/create').length, 1, 'it asks for the same change')
      assert.equal(nf.getAlbums().length, 0)
      continue
    }
    assert.equal(nf.screen.dialog.open, false)
    assert.equal(nf.screen.notice.textContent, 'Album created.')
    assert.equal(nf.getAlbums().length, 1)
  }

  // 2. TV choice lost reply where server DID commit -> re-read confirms saved.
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
  cf.screen.buttonByKey('tick:' + a1).fire('click')
  await settled()
  assert.equal(toastWords(cf.screen), 'The TV plays only Family.')
  assert.equal(isTicked(cf.screen, a1), true)

  // 3. Photos going in, the reply is lost, but the server has them: nothing says they aren't, and they aren't sent again.
  const pf = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1, p2],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/albums/' + a1 + '/photos') {
        for (const id of data.add) {
          const photo = h.photos.find(p => p.id === id)
          if (!photo.albums.includes(a1)) photo.albums.push(a1)
        }
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  pf.screen.buttonByKey('open:' + a1).fire('click')
  pf.screen.buttonByKey('album-add-photos').fire('click')
  pf.screen.buttonByKey('pick:' + p2.id).fire('click')
  pf.screen.buttonByKey('selected:add').fire('click')
  await settled()
  assert.match(toastWords(pf.screen), /This may not have gone through/)
  pf.screen.tick(3000)
  await settled()
  assert.match(pickBar(pf.screen).textContent, /Tap photos to select them/)
  assert.match(pf.screen.main.textContent, /2 photos are already in it\./)

  // 5. Add to album dialog lost reply where server DID commit -> the sheet says so, and trying again finds it done.
  let loseAdd = true
  const af = albumsHarness({
    path: '/photos',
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
  openPhoto(af.screen, p2)
  af.screen.buttonByKey('album:' + p2.id).fire('click')
  inSheet(af.screen, 'pick-album:' + a1).fire('click')
  await settled()
  // Nobody knows yet, so the sheet stays. The same tap again finds it done.
  assert.match(af.screen.dialog.textContent, /This may not have gone through/)
  af.screen.tick(3000)
  await settled()
  inSheet(af.screen, 'pick-album:' + a1).fire('click')
  await settled()
  assert.doesNotMatch(af.screen.dialog.textContent, /This may not have gone through/)
  assert.equal(inSheet(af.screen, 'pick-album:' + a1).attributes.get('aria-pressed'), 'true')
  assert.equal(af.getPhotos().find(p => p.id === p2.id).albums.length, 1)
})

test('rework 1 (#7): a tick that follows another one never overwrites what somebody else chose in between', async () => {
  const [a1, a2, a3] = [albumId(1), albumId(2), albumId(3)]
  const writes = []
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', onTv: true }, { id: a2, name: 'Travel' }, { id: a3, name: 'Beach' }],
    photos: [a1, a2, a3].map((id, i) => albumPhoto(i + 1, 'shown', { albums: [id] })),
    onRequest(path, data) {
      if (path !== '/api/tv-choice' || writes.length) return
      const write = Promise.withResolvers()
      writes.push(write)
      return write.promise
    }
  })
  const { screen } = f
  await setImmediate()
  screen.buttonByKey('tick:' + a2).fire('click')
  // It arrives, and right after it somebody else turns on “Play everything”. The page hears of that first.
  f.setAlbums(f.getAlbums().map(album => ({ ...album, onTv: album.id !== a3 })))
  f.setChoice({ mode: 'all', version: 4 })
  screen.tick(3000)
  await setImmediate()
  screen.buttonByKey('tick:' + a3).fire('click')
  writes[0].resolve({ choice: { mode: 'albums', version: 3 }, albums: structuredClone(f.getAlbums()) })
  await settled()
  assert.deepEqual(choiceCalls(screen).map(({ version }) => version), [2, 3])
  assert.equal(f.getChoice().mode, 'all', 'their choice stays')
  assert.equal(everythingIsOn(screen), true)
  assert.match(toastWords(screen), /Someone else just changed this\. The TV plays every photo\./)
})

test('rework 1 (#8): Cancel and Escape are blocked while Do it anyway is sending; Remove album can be closed and says how it ended', async () => {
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

  // 2. Remove album: it goes on when somebody closes the question, and the page says so.
  albumMore(f.screen, 'remove', aEmpty)
  const confirm = f.screen.button('Remove album', f.screen.dialog)
  confirm.fire('click')
  confirm.fire('click')
  assert.equal(confirm.disabled, true)
  assert.equal(confirm.textContent, 'Removing…')
  assert.equal(f.screen.calls.filter(call => call.path.endsWith('/remove')).length, 1)
  f.screen.button('Close', f.screen.dialog).fire('click')
  assert.equal(f.screen.dialog.open, false)
  releaseRemove()
  await settled()
  assert.equal(toastWords(f.screen), 'Album removed.')
  assert.equal(f.screen.location.hash, '')
})

test('rework 1 (#9): 3 s photo poll does not rebuild upload rows when their text has not changed', async () => {
  const a1 = albumId(1)
  const pNew = albumPhoto(99, 'shown', { albums: [], plays: false, inRotation: false })
  const f = albumsHarness({
    path: '/photos',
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

  albumMore(f.screen, 'remove', a1)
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

test('rework 1 (#11): a photo somebody else files into an album keeps its place under Not in an album, marked, with accurate counts', async () => {
  const a1 = albumId(1)
  const p1 = albumPhoto(1, 'shown', { albums: [] })
  const p2 = albumPhoto(2, 'shown', { albums: [] })
  const f = albumsHarness({
    path: '/photos',
    choice: { mode: 'all', version: 1 },
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1, p2]
  })
  await setImmediate()
  filterTo(f.screen, 'unassigned')
  assert.equal(photoCountText(f.screen), '2 photos')
  const tile = f.screen.buttonByKey('open-photo:' + p1.id)
  const before = grid(f.screen).children

  f.getPhotos().find(p => p.id === p1.id).albums.push(a1)
  f.screen.tick(3000)
  await setImmediate()
  assert.deepEqual(grid(f.screen).children, before)
  assert.ok(tile.classes.has('photo-dim'))
  assert.match(tile.attributes.get('aria-label'), /in an album/)
  assert.equal(photoCountText(f.screen), '1 photo')

  f.getPhotos().find(p => p.id === p2.id).albums.push(a1)
  f.screen.tick(3000)
  await setImmediate()
  assert.deepEqual(grid(f.screen).children, before)
  assert.equal(photoCountText(f.screen), '')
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
    path: '/photos',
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
  assert.match(rowText, /Hidden from the TV/)
  assert.doesNotMatch(rowText, /because the TV is showing/)
  assert.equal(uploadRows(f.screen)[0].querySelectorAll('button').some(b => b.textContent === 'Add to album'), false)
})

test('rework 1 (#14): taking the last playing photo out of its album asks first, and Cancel leaves everything as it was', async () => {
  const [a1, a2] = [albumId(1), albumId(2)]
  const target = albumPhoto(2, 'shown', { albums: [a2] })
  const f = albumsHarness({
    path: '/photos',
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Archive', onTv: false }, { id: a2, name: 'Featured', onTv: true }],
    photos: [target]
  })
  const { screen } = f
  await setImmediate()
  openPhoto(screen, target)
  screen.buttonByKey('album:' + target.id).fire('click')
  inSheet(screen, 'pick-album:' + a1).fire('click')
  await setImmediate()
  assert.equal(toastWords(screen), 'Photo added to Archive.')
  screen.buttonByKey('album:' + target.id).fire('click')
  inSheet(screen, 'pick-album:' + a2).fire('click')
  await setImmediate()
  assert.match(screen.dialog.textContent, /No photos would play/)
  screen.button('Cancel', screen.dialog).fire('click')
  await setImmediate()
  assert.deepEqual(f.getPhotos()[0].albums, [a2, a1])
})

test('rework 1 (#15): single copy of empty confirmation and album-name list, and no dead ternary check', () => {
  const controlSrc = readFileSync(new URL('./public/control.js', import.meta.url), 'utf8')
  assert.doesNotMatch(albumsScript, /function albumFormatNames\b/)
  assert.doesNotMatch(albumsScript, /function openEmptyConfirm\b/)
  assert.doesNotMatch(controlSrc, /node\('p', ''\)\.append \?/)
})

test('rework 1 (#16): choosing photos for an album has the count, Cancel and Add in the bar at the bottom, clear of the home bar', async () => {
  const a1 = albumId(1)
  const photos = Array.from({ length: 12 }, (_, i) => albumPhoto(i + 1, 'shown', { albums: [] }))
  const f = albumsHarness({ albums: [{ id: a1, name: 'Phone Album' }], photos })
  await setImmediate()
  f.screen.buttonByKey('open:' + a1).fire('click')
  assert.equal(pickBar(f.screen), undefined)
  f.screen.buttonByKey('album-empty-add').fire('click')
  assert.equal(f.screen.buttonByKey('selected:add').disabled, true, 'nothing is chosen yet')
  f.screen.buttonByKey('pick:' + photos[0].id).fire('click')
  f.screen.buttonByKey('pick:' + photos[1].id).fire('click')
  assert.match(pickBar(f.screen).textContent, /2 selected/)
  assert.equal(f.screen.buttonByKey('selected:add').textContent, 'Add to Phone Album')
  assert.equal(f.screen.buttonByKey('selected:add').disabled, false)
  assert.match(pageStyle('photos'), /\.photo-select-bar \{\s*position: fixed[^}]*var\(--safe\)/)
  assert.match(pageStyle('base'), /--safe: env\(safe-area-inset-bottom[^]*--tabs: calc\([^;]*var\(--safe\)\);\s*--dock: var\(--tabs\)/, 'above the tabs, which are clear of the home bar')
})

test('an album that somebody else removes takes its open "…" along', async () => {
  const a1 = albumId(1)
  let gone = false
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Beach' }, { id: albumId(2), name: 'Travel' }], photos: [albumPhoto(1, 'shown', { albums: [a1] })],
    onRequest: path => gone && path === '/api/photos'
      ? { shown: [albumPhoto(1, 'shown')], hidden: [], waiting: [], skipped: [], choice: { mode: 'all', version: 2 }, albums: [{ id: albumId(2), name: 'Travel', version: 1, photos: 0, onTv: false, leaves: 0 }] } : undefined
  })
  const { screen } = f
  await settled()
  screen.buttonByKey('open:' + a1).fire('click')
  screen.buttonByKey('album-more').fire('click')
  const send = inSheet(screen, 'album-send-here')
  gone = true
  screen.tick(3000)
  await settled()
  assert.equal(toastWords(screen), 'That album is no longer there.')
  assert.equal(screen.dialog.open, false)
  assert.doesNotThrow(() => send.fire('click'))
})

test('new photos can be sent straight into the open album, from its top, its "…" and when it’s empty', async () => {
  const [a1, a2] = [albumId(1), albumId(2)]
  const f = albumsHarness({ albums: [{ id: a1, name: 'Beach' }, { id: a2, name: 'Empty' }], photos: [albumPhoto(1, 'shown', { albums: [a1] })] })
  const { screen } = f
  await settled()
  screen.buttonByKey('open:' + a1).fire('click')
  assert.equal(screen.buttonByKey('album-send-new').hidden, false)
  screen.buttonByKey('album-more').fire('click')
  inSheet(screen, 'album-send-here').fire('click')
  await settled()
  assert.equal(screen.dialog.open, false, 'the sheet is out of the way of choosing files')
  assert.equal(screen.location.pathname, '/albums')
  assert.ok(uploadPickers(screen).length > 0, 'a file picker is there')
  screen.buttonByKey('album-back').fire('click')
  await settled()
  screen.buttonByKey('open:' + a2).fire('click')
  await settled()
  assert.equal(screen.buttonByKey('album-send-new').hidden, true, 'once is enough')
  assert.ok(screen.buttonByKey('album-empty-send'))
})

// --- Photo review rework 1 regression tests (items 1–10) ---

test('review rework 1 (#1): tap never lands on a different photo, poll never swaps viewed photo, 450 ms post-load unsolicited guard, and 5 failed Skips return in one step', async () => {
  const [p1, p2, p3, p4, p5, p6] = Array.from({ length: 6 }, (_, i) => reviewItem(i + 1))
  const f = reviewHarness({ next: [p1, p2, p3] })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 3)

  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)

  // Real order: finger goes down on #1 (even when 70 total photos are waiting!) -> poll sees another owner decided #1 -> finger lifts (click).
  const olderTen = Array.from({ length: 10 }, (_, i) => reviewItem(100 + i, { added: Date.UTC(2024, 10, 10 - i) }))
  const newest = reviewItem(1, { added: Date.UTC(2024, 10, 20) })
  const fBig = reviewHarness({ next: [newest, ...olderTen.slice(0, 9)], waitingTotal: 70 })
  await setImmediate()
  assert.equal(leftToCheck(fBig.screen), 70)
  reviewStageImgs(fBig.screen)[0].fire('load')
  fBig.wait(700)
  fBig.screen.buttonByKey('review-approve').fire('pointerdown')
  fBig.setWaiting(olderTen, 69)
  fBig.setRowState(newest.id, { state: 'approving', version: 2, mine: false, waiting: false })
  fBig.screen.tick(3000)
  await setImmediate()
  assert.equal(reviewStageImgs(fBig.screen)[0].src, previewSrc(newest))
  assert.ok(fBig.screen.buttonByKey('review-next-photo'))
  fBig.screen.buttonByKey('review-approve').fire('click')
  assert.equal(fBig.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Real order: finger goes down on #1 -> poll sees another owner decided #1 -> finger lifts (click).
  approve.fire('pointerdown')
  f.setWaiting([p2, p3])
  f.setRowState(p1.id, { state: 'approving', version: 2, mine: false, waiting: false })
  f.screen.tick(3000)
  await setImmediate()
  // #1 MUST still be on screen (never swapped out by a poll), both buttons off, Next photo offered.
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p1))
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')
  assert.match(checkText(f.screen), /Someone else already chose this one/)
  const nextBtn = f.screen.buttonByKey('review-next-photo')
  assert.ok(nextBtn)
  // Finger lifts: click MUST be ignored and send zero approve/skip requests.
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve') || c.path.endsWith('/skip')).length, 0)

  // Clicking "Next photo" advances cleanly to #2.
  nextBtn.fire('click')
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))
  f.wait(400)

  // Real order: pointerdown/keydown on #2, then an unsolicited refusal returns #1 before click -> click ignored AND 450 ms post-load guard holds.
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
  assert.equal(leftToCheck(g.screen), 6)
  const gApprove = g.screen.buttonByKey('review-approve')
  const gSkip = g.screen.buttonByKey('review-skip')
  reviewStageImgs(g.screen)[0].fire('load')
  reviewPreloadImgs(g.screen)[0].fire('load')
  g.wait(700)

  // Skip #1 (held in flight); #2 is now on screen.
  gSkip.fire('click')
  g.wait(700)
  assert.equal(reviewStageImgs(g.screen)[0].src, previewSrc(p2))

  // Finger goes down on #2, THEN #1's Skip is refused bringing #1 back.
  gApprove.fire('pointerdown')
  held.get('/api/review/' + p1.id + '/skip').resolve({ status: 503, error: 'photo-checking' })
  await setImmediate()
  assert.equal(reviewStageImgs(g.screen)[0].src, previewSrc(p1))
  // Finger lifts after swap: click MUST NOT approve #1!
  gApprove.fire('click')
  assert.equal(g.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Approve stays off BEFORE image load, refuses press at 400 ms after load, unlocks at 450 ms AFTER image load.
  assert.equal(gApprove.attributes.get('aria-disabled'), 'true')
  g.wait(700)
  assert.equal(gApprove.attributes.get('aria-disabled'), 'true')
  reviewStageImgs(g.screen)[0].fire('load')
  g.wait(400)
  gApprove.fire('click')
  assert.equal(g.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)
  assert.equal(gApprove.attributes.get('aria-disabled'), 'true')
  g.wait(50) // total 450 ms after load -> now unlocked!
  assert.equal(gApprove.attributes.get('aria-disabled'), undefined)
  assert.equal(gSkip.attributes.get('aria-disabled'), undefined)

  // Keydown on #2 -> swap via refusal -> click ignored (prove keydown binding too).
  gSkip.fire('click')
  g.wait(700)
  gApprove.fire('keydown', { key: 'Enter' })
  held.get('/api/review/' + p1.id + '/skip').resolve({ status: 503, error: 'photo-checking' })
  await setImmediate()
  reviewStageImgs(g.screen)[0].fire('load')
  g.wait(700)
  gApprove.fire('click')
  assert.equal(g.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Five Skips on a hanging connection fail -> must NOT flick past one by one; bring back as ONE step with ONE message.
  held.clear()
  for (let i = 0; i < 5; i++) {
    g.wait(700)
    gSkip.fire('click')
  }
  assert.equal(reviewStageImgs(g.screen)[0].src, previewSrc(p6))
  // Fail the first 4 skips while the 5th is still pending: screen MUST stay on #6 (no flicking!).
  for (const item of [p1, p2, p3, p4]) {
    held.get('/api/review/' + item.id + '/skip').resolve({ status: 503, error: 'photo-checking' })
    await setImmediate()
    assert.equal(reviewStageImgs(g.screen)[0].src, previewSrc(p6))
  }
  // 5th fails -> all 5 return in one step in original order (#1 on screen) with one message.
  held.get('/api/review/' + p5.id + '/skip').resolve({ status: 503, error: 'photo-checking' })
  await setImmediate()
  assert.equal(reviewStageImgs(g.screen)[0].src, previewSrc(p1))
  assert.match(checkText(g.screen), /5 choices weren’t saved\. Returned to the queue\./)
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
  assert.equal(leftToCheck(a.screen), 0)
  a.screen.buttonByKey('recent:' + p1.id).fire('click')
  await setImmediate()
  assert.notEqual(a.screen.notice.textContent, 'Back in To check.')
  const rowsA = reviewSection(a.screen).querySelectorAll('li').filter(li => li.className === 'review-recent-item')
  assert.match(rowsA[0].textContent, /Already added to Hafa TV\./)
  assert.equal(a.screen.buttonByKey('recent:' + p1.id).textContent, 'Hide')

  // Case B: Undo in "Someone already approved" banner, request lost before reaching server -> ?current=<id> confirms still approving.
  const [b1, b2] = [reviewItem(10), reviewItem(11)]
  const b = reviewHarness({
    next: [b1, b2],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + b1.id + '/skip') {
        h.setWaiting([b2])
        h.setApproving(1)
        h.setRowState(b1.id, { state: 'approving', version: 2, mine: false, waiting: false })
        return { status: 409, error: 'review-changed', current: { ...b1, state: 'approving', version: 2, photo: null } }
      }
      if (reqPath === '/api/review/' + b1.id + '/back') {
        // Request lost before reaching server; b1 is still approving at version 2.
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(b.screen), 2)
  b.wait(700)
  b.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  saidButton(b.screen).fire('click')
  await setImmediate()
  assert.notEqual(b.screen.notice.textContent, 'Back in To check.')
  const bannerB = saidOf(b.screen)
  assert.match(bannerB.textContent, /wasn’t saved\. Try again\./)

  // Case C: Bring back beyond the first 60 skipped, request lost before reaching server -> ?current=<id> confirms still skipped AND keeps tile.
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
  await openSkipped(c.screen)
  await setImmediate()
  c.screen.buttonByKey('review-skipped-more').fire('click')
  await setImmediate()
  const skippedSec = c.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  assert.equal(skippedSec.querySelectorAll('article').length, 65)
  c.screen.buttonByKey('skipped-back:' + target.id).fire('click')
  await setImmediate()
  assert.notEqual(c.screen.notice.textContent, 'Back in To check.')
  assert.match(skippedSec.textContent, /wasn’t saved\. Try again\./)
  assert.equal(skippedSec.querySelectorAll('article').length, 65)
  assert.ok(c.screen.buttonByKey('skipped-back:' + target.id))
})

test('review rework 1 (#3): phone layout wrapper isolates sticky actions from Just now, moves Check now after Just now, and toggles review-immich-active', async () => {
  const f = reviewHarness({
    next: [reviewItem(1), reviewItem(2)],
    recent: [reviewItem(3, { state: 'skipped', version: 2 })]
  })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 2)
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

  // Leaving From Immich removes the body class, so the library has its heading.
  await openSkipped(f.screen)
  assert.equal(f.screen.document.body.classes.has('review-immich-active'), false)

  const css = pageStyle('check')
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
  assert.equal(leftToCheck(f.screen), 3)

  const banner = () => saidOf(f.screen)
  f.wait(700)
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
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(banner().hidden, false)
  assert.equal(banner().querySelector('img').src, '/api/review/' + p2.id + '/thumb')
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  assert.equal(banner().hidden, true)
})

test('review rework 1 (#5): failed preview retries every 30 s while visible, on immich ok, and when a failed preload reaches the front', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  const f = reviewHarness({ next: [p1, p2], immich: 'unreachable' })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 2)

  // Fail both #1 (on stage) and #2 (preloaded).
  const firstImg1 = reviewStageImgs(f.screen)[0]
  firstImg1.fire('error')
  const firstImg2 = reviewPreloadImgs(f.screen)[0]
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
  assert.equal(retriedImg1.src, previewSrc(p1))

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
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  assert.equal(reviewStageImgs(f.screen).length, 1)
  assert.notEqual(reviewStageImgs(f.screen)[0], preload2)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))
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
  assert.equal(leftToCheck(f.screen), 2)
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  const banner = () => saidOf(f.screen)
  assert.match(banner().textContent, /wasn’t saved/)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p1))

  // Slow POST arrives late on server: next poll clears "wasn't saved" and shows "You already put this photo on the TV" + Next photo (never silently swaps!).
  f.setWaiting([p2])
  f.setApproving(1)
  f.setRecent([{ ...p1, state: 'approving', version: 2, photo: null }])
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(banner().hidden, true)
  assert.match(checkText(f.screen), /You already put this photo on the TV/)
  f.screen.buttonByKey('review-next-photo').fire('click')
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))

  // Part B: slow Approve lands late on server, user taps Skip before poll -> 409 (with current.mine: true) says "You already approved" (NOT "Someone").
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
        const current = { ...q1, state: 'approving', version: 2, photo: null, mine: true }
        h.setRecent([current])
        return { status: 409, error: 'review-changed', current }
      }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(g.screen), 2)
  reviewStageImgs(g.screen)[0].fire('load')
  g.wait(700)
  g.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  reviewStageImgs(g.screen)[0].fire('load')
  g.wait(700)
  g.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  const bannerG = saidOf(g.screen)
  assert.match(bannerG.textContent, /You already put this photo on the TV\./)
  assert.doesNotMatch(bannerG.textContent, /Someone/)
})

test('review rework 1 (#6c): slow lost-reply re-check retries when writeEpoch changes before it finishes and sees saved decision', async () => {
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
        // Server actually saved r1, but our first re-check will resolve late with a stale snapshot!
        state.setWaiting([r2])
        state.setRecent([{ ...r1, state: 'skipped', version: 2, photo: null }])
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/review?current=' + r1.id && interceptRecheck) {
        interceptRecheck = false
        return recheck.promise
      }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(h.screen), 2)
  h.wait(700)
  h.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  // User skips r2 successfully -> writeEpoch increments.
  h.wait(700)
  h.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  // Stale re-check resolves saying r1 is still waiting -> retries fresh re-check, sees r1 was saved, NO "wasn’t saved" and r1 not put back on screen!
  recheck.resolve({ immich: 'ok', paused: null, checking: false, waiting: 2, approving: 0, next: [r1, r2], recent: [], current: { id: r1.id, state: 'waiting', version: 1, mine: false, waiting: true } })
  await setImmediate()
  await setImmediate()
  const banner = saidOf(h.screen)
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
  assert.equal(leftToCheck(f.screen), 1)

  const banner = saidOf(f.screen)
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
  assert.equal(leftToCheck(f.screen), 2)

  const skip = f.screen.buttonByKey('review-skip')
  const approve = f.screen.buttonByKey('review-approve')
  reviewStageImgs(f.screen)[0].fire('load')
  reviewPreloadImgs(f.screen)[0].fire('load')

  // Focus Skip -> click -> focus MUST stay on Skip (no disabled attribute, only the look of it).
  f.wait(700)
  skip.focus()
  skip.fire('click')
  assert.equal(f.screen.document.activeElement, skip)
  assert.equal(skip.disabled, undefined)
  assert.equal(skip.attributes.get('aria-disabled'), 'true')
  await setImmediate()
  f.wait(700)
  assert.equal(skip.attributes.get('aria-disabled'), undefined)
  assert.equal(f.screen.document.activeElement, skip)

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
  assert.equal(leftToCheck(f.screen), 0)

  const recentRow = () => reviewSection(f.screen).querySelectorAll('li').find(li => li.className === 'review-recent-item')
  const origRecentImg = recentRow().querySelector('img')
  origRecentImg.fire('error')
  assert.equal(recentRow().querySelector('img'), undefined)

  // Switching to Skipped and failing its thumb, then switching back to From Immich retries Just now's failed thumb!
  await openSkipped(f.screen)
  await setImmediate()
  const skippedSec = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  const firstTile = () => skippedSec.querySelectorAll('article')[0]
  const origSkippedImg = firstTile().querySelector('img')
  origSkippedImg.fire('error')
  assert.equal(firstTile().querySelector('img'), undefined)

  await openCheck(f.screen)
  assert.ok(recentRow().querySelector('img'))
  assert.notEqual(recentRow().querySelector('img'), origRecentImg)

  // Returning to Skipped retries Skipped's failed thumb!
  await openSkipped(f.screen)
  await setImmediate()
  assert.ok(firstTile().querySelector('img'))
  assert.notEqual(firstTile().querySelector('img'), origSkippedImg)

  // Fail both again, then bring immich back to ok -> both retry!
  firstTile().querySelector('img').fire('error')
  await openCheck(f.screen)
  recentRow().querySelector('img').fire('error')
  assert.equal(recentRow().querySelector('img'), undefined)
  f.setImmich('ok')
  f.screen.tick(3000)
  await setImmediate()
  assert.ok(recentRow().querySelector('img'))
  await openSkipped(f.screen)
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
  await openSkipped(f.screen)
  await setImmediate()
  f.screen.buttonByKey('review-skipped-more').fire('click')
  await setImmediate()
  const skippedSec = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  assert.equal(skippedSec.querySelectorAll('article').length, 65)

  // Leave Skipped, a new photo is skipped, return to Skipped -> page 2 MUST stay loaded (66 total)!
  await openCheck(f.screen)
  returnNewHead = true
  await openSkipped(f.screen)
  await setImmediate()
  assert.equal(skippedSec.querySelectorAll('article').length, 66)
  assert.ok(f.screen.buttonByKey('skipped-back:' + newlySkipped.id))
  assert.ok(f.screen.buttonByKey('skipped-back:' + page2[4].id))
})

// --- Photo review rework 2 regression tests (items 1–10) ---

test('review rework 2 (#1): page sends ?current=<id>, believes only server current, and deletes sort-order guessing', async () => {
  assert.doesNotMatch(reviewScript, /function reviewSortCompare\b/)

  const eleven = Array.from({ length: 11 }, (_, i) => reviewItem(100 + i, { added: Date.UTC(2024, 10, 20 - i) }))
  const [p1, ...restTen] = eleven
  const f = reviewHarness({ next: eleven, waitingTotal: 11 })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 11)
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)

  // 1) Demoted/not-ready with 11+ waiting: server drops p1 from top-10 next, but ?current=p1 says still waiting -> stays active!
  f.setWaiting(restTen, 11)
  f.setRowState(p1.id, { state: 'waiting', version: 1, mine: false, waiting: true })
  f.screen.tick(3000)
  await setImmediate()
  assert.ok(f.screen.calls.some(c => c.path === '/api/review?current=' + p1.id))
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p1))
  assert.equal(f.screen.buttonByKey('review-next-photo'), undefined)
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), undefined)
  assert.equal(f.screen.buttonByKey('review-skip').attributes.get('aria-disabled'), undefined)

  // 2) Trashed (gone) -> "This photo isn’t waiting any more" + Next photo, both buttons off.
  f.setRowState(p1.id, { state: 'gone', version: 2, mine: false, waiting: false })
  f.screen.tick(3000)
  await setImmediate()
  assert.match(checkText(f.screen), /This photo isn’t waiting any more/)
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), 'true')
  assert.equal(f.screen.buttonByKey('review-skip').attributes.get('aria-disabled'), 'true')
  assert.ok(f.screen.buttonByKey('review-next-photo'))

  // 3) Replaced by a newer copy (state: 'waiting', waiting: false) -> "This photo isn’t waiting any more".
  f.setRowState(p1.id, { state: 'waiting', version: 1, mine: false, waiting: false })
  f.screen.tick(3000)
  await setImmediate()
  assert.match(checkText(f.screen), /This photo isn’t waiting any more/)
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), 'true')
  assert.equal(f.screen.buttonByKey('review-skip').attributes.get('aria-disabled'), 'true')

  // 4) Missing row (current: null) -> "This photo isn’t waiting any more".
  f.setRowState(p1.id, null)
  f.screen.tick(3000)
  await setImmediate()
  assert.match(checkText(f.screen), /This photo isn’t waiting any more/)

  // 5) Decided by someone else -> "Someone else already chose this one".
  f.setRowState(p1.id, { state: 'approving', version: 2, mine: false, waiting: false })
  f.screen.tick(3000)
  await setImmediate()
  assert.match(checkText(f.screen), /Someone else already chose this one/)

  // 6) Decided by this device (another tab / late request): approved vs skipped.
  f.setRowState(p1.id, { state: 'approved', version: 3, mine: true, waiting: false })
  f.screen.tick(3000)
  await setImmediate()
  assert.match(checkText(f.screen), /You already put this photo on the TV/)

  f.setRowState(p1.id, { state: 'skipped', version: 2, mine: true, waiting: false })
  f.screen.tick(3000)
  await setImmediate()
  assert.match(checkText(f.screen), /You already skipped this photo/)
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), 'true')
  assert.equal(f.screen.buttonByKey('review-skip').attributes.get('aria-disabled'), 'true')
  f.screen.buttonByKey('review-next-photo').fire('click')
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(restTen[0]))
})

test('review rework 2 (#2): one dwell rule (450 ms loaded Approve, 450 ms Skip), press must begin while ready, no key repeat, buttons look the way they work, proved with real clocks', async () => {
  // Part A: real event orders for long press, held Enter, held Space, slow picture, and honest buttons.
  const [p1, p2, p3, p4] = [reviewItem(1), reviewItem(2), reviewItem(3), reviewItem(4)]
  const f = reviewHarness({ next: [p1, p2, p3, p4] })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 4)

  const skip = f.screen.buttonByKey('review-skip')
  const approve = f.screen.buttonByKey('review-approve')

  // Slow picture p1: before 450 ms Skip is refused, and looks it; Approve stays off until load.
  f.wait(399)
  skip.fire('pointerdown', { pointerType: 'touch', isPrimary: true })
  skip.fire('click', { detail: 1, pointerType: 'touch' })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 0)
  assert.equal(skip.attributes.get('aria-disabled'), 'true')

  // p1 finishes loading at t=500ms: a tap 50 ms after load MUST NOT approve it!
  f.wait(101)
  reviewStageImgs(f.screen)[0].fire('load')
  // p2 and p3 are there before p1 is decided.
  reviewPreloadImgs(f.screen)[0].fire('load')
  reviewPreloadImgs(f.screen)[1].fire('load')
  assert.equal(skip.attributes.get('aria-disabled'), undefined)
  assert.equal(approve.attributes.get('aria-disabled'), 'true') // Its picture is only just there.
  f.wait(50)
  approve.fire('pointerdown', { pointerType: 'touch', isPrimary: true })
  approve.fire('click', { detail: 1, pointerType: 'touch' })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Long press started at 440 ms after load (NOT ready), lifted at 640 ms after load (ready): MUST be refused!
  f.wait(390)
  approve.fire('pointerdown', { pointerType: 'touch', isPrimary: true })
  f.wait(200)
  approve.fire('click', { detail: 1, pointerType: 'touch' })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Fresh tap started AFTER 450 ms loaded approves p1 -> p2 enters screen already preloaded, and the buttons are off until it can be decided.
  assert.equal(approve.attributes.get('aria-disabled'), undefined)
  approve.fire('pointerdown', { pointerType: 'touch', isPrimary: true })
  approve.fire('click', { detail: 1, pointerType: 'touch' })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')

  // Tap 7 ms after swap MUST NOT approve p2!
  f.wait(7)
  approve.fire('pointerdown', { pointerType: 'touch', isPrimary: true })
  approve.fire('click', { detail: 1, pointerType: 'touch' })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1)

  // Held Enter for 2.5 s after p2 is ready: first press decides p2, ALL repeats preventDefault and NEVER decide p3!
  f.wait(700)
  const firstPrevented = approve.fire('keydown', { key: 'Enter', repeat: false })
  assert.equal(firstPrevented, false)
  approve.fire('click', { detail: 0 })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 2)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p3))
  for (let i = 0; i < 10; i++) {
    f.wait(250)
    const prevented = approve.fire('keydown', { key: 'Enter', repeat: true })
    assert.equal(prevented, true, 'repeat Enter must call preventDefault')
  }
  approve.fire('keyup', { key: 'Enter' })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 2)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p3))

  // Held Space started while p4 is NOT ready -> preventDefault, wait 800 ms, release -> MUST NOT decide p4!
  approve.fire('pointerdown', { pointerType: 'touch', isPrimary: true })
  approve.fire('click', { detail: 1, pointerType: 'touch' }) // approves p3 (which has been on screen 2.5s)
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 3)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p4))
  const spaceEarlyPrevented = skip.fire('keydown', { key: ' ', repeat: false })
  assert.equal(spaceEarlyPrevented, true)
  f.wait(800)
  skip.fire('keyup', { key: ' ' })
  skip.fire('click', { detail: 0 })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 0)

  // Part B: real wall-clock timing test (real performance.now() and real setTimeout, no fake clock!).
  const [r1, r2] = [reviewItem(50), reviewItem(51)]
  let realCalls = 0
  const bodyEl = { classes: new Set(), classList: { toggle: (n, on) => on ? bodyEl.classes.add(n) : bodyEl.classes.delete(n) } }
  const makeEl = tag => {
    const el = {
      tag, tagName: tag.toUpperCase(), text: '', children: [], dataset: {}, events: new Map(), attributes: new Map(),
      classes: new Set(),
      classList: { add: n => el.classes.add(n), toggle: (n, on) => on ? el.classes.add(n) : el.classes.delete(n) },
      get firstChild() { return el.children[0] },
      get isConnected() { return true },
      get textContent() { return el.text + el.children.map(c => c.textContent).join('') },
      set textContent(t) { el.text = t; el.replaceChildren() },
      append(...cs) { for (const c of cs) { c.parentElement = el; el.children.push(c) } },
      replaceChildren(...cs) { for (const c of el.children) c.parentElement = null; el.children = []; el.append(...cs) },
      remove() { if (el.parentElement) { el.parentElement.children = el.parentElement.children.filter(c => c !== el); el.parentElement = null } },
      contains(target) { return target === el || el.children.some(c => c.contains(target)) },
      querySelectorAll(sel) {
        const match = e => sel === e.tag || (sel === '[data-control]' && e.dataset.control)
        return el.children.flatMap(c => [...(match(c) ? [c] : []), ...c.querySelectorAll(sel)])
      },
      setAttribute(k, v) { el.attributes.set(k, v) },
      removeAttribute(k) { el.attributes.delete(k) },
      addEventListener(k, fn) { const l = el.events.get(k) ?? []; l.push(fn); el.events.set(k, l) },
      fire(k, d = {}) { for (const fn of el.events.get(k) ?? []) fn({ ...d, currentTarget: el, preventDefault() {} }) },
      focus() {}
    }
    return el
  }
  const realDoc = { body: bodyEl, visibilityState: 'visible', activeElement: bodyEl }
  const realMod = runInNewContext(reviewScript + '\nreviewScreen', {
    document: realDoc, performance, setTimeout, clearTimeout, queueMicrotask, Intl, Date, Map, Set, Array, Object, JSON, Math, String, Number, Boolean, Error, Promise
  })
  const realNode = (tag, text, cls) => { const e = makeEl(tag); if (text) e.text = text; if (cls) e.className = cls; return e }
  const screenReal = realMod({
    node: realNode,
    box: (...c) => { const e = realNode('div', '', 'stack'); e.append(...c); return e },
    panel: (...c) => { const e = realNode('section', '', 'panel stack'); e.append(...c); return e },
    button: (text, fn, cls) => { const e = realNode('button', text, cls); e.addEventListener('click', fn); return e },
    api: async (path) => {
      if (path.startsWith('/api/review')) {
        if (path.endsWith('/approve') || path.endsWith('/skip')) {
          realCalls++
          return { ...r1, state: 'approving', version: 2, photo: null }
        }
        return { immich: 'ok', paused: null, checking: false, waiting: 2, approving: 0, next: [r1, r2], recent: [] }
      }
      return {}
    },
    notify: () => {},
    viewer: owner,
    awake: () => true,
    onWaitingCount: () => {},
    onPhotoMutated: () => {},
    onAccessLost: () => {}
  })
  screenReal.setMode('immich')
  await new Promise(r => setTimeout(r, 20))
  const realStageImg = screenReal.wrapper.querySelectorAll('img').find(i => i.src === previewSrc(r1))
  const realApprove = screenReal.wrapper.querySelectorAll('[data-control]').find(b => b.dataset.control === 'review-approve')
  realStageImg.fire('load')
  const loadTs = performance.now()
  // Real 50 ms wait -> Approve MUST be refused!
  await new Promise(r => setTimeout(r, 50))
  realApprove.fire('pointerdown', { pointerType: 'mouse', button: 0, isPrimary: true })
  realApprove.fire('click', { detail: 1, pointerType: 'mouse' })
  assert.equal(realCalls, 0)
  // Real wait to >= 470 ms -> Approve MUST succeed!
  await new Promise(r => setTimeout(r, Math.max(0, 470 - (performance.now() - loadTs))))
  realApprove.fire('pointerdown', { pointerType: 'mouse', button: 0, isPrimary: true })
  realApprove.fire('click', { detail: 1, pointerType: 'mouse' })
  assert.equal(realCalls, 1)
  screenReal.stop()
})

test('review rework 2 (#3): 3s polls do not reset the 30s picture retry timer, and Immich ok clears Can’t reach the photo library without reload', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  // Use a real chronological clock on reviewScreen directly so any clearTimeout+setTimeout restart would push retry past 30 s!
  let clockMs = 0
  const scheduled = new Map()
  let nextId = 1
  const fakeSetTimeout = (fn, ms) => {
    const id = nextId++
    scheduled.set(id, { fn, due: clockMs + ms, ms })
    return id
  }
  const fakeClearTimeout = id => scheduled.delete(id)
  const advanceClock = async targetMs => {
    while (clockMs < targetMs) {
      let earliest = null
      for (const [id, job] of scheduled) {
        if (job.due <= targetMs && (!earliest || job.due < earliest.due)) earliest = { id, ...job }
      }
      if (!earliest) {
        clockMs = targetMs
        break
      }
      clockMs = earliest.due
      scheduled.delete(earliest.id)
      earliest.fn()
      await setImmediate()
    }
  }
  const bodyEl = { classes: new Set(), classList: { toggle: () => {} } }
  const makeEl = tag => {
    const el = {
      tag, tagName: tag.toUpperCase(), text: '', children: [], dataset: {}, events: new Map(), attributes: new Map(),
      classes: new Set(),
      classList: { add: n => el.classes.add(n), toggle: (n, on) => on ? el.classes.add(n) : el.classes.delete(n) },
      get firstChild() { return el.children[0] },
      get isConnected() { return true },
      get textContent() { return el.text + el.children.map(c => c.textContent).join('') },
      set textContent(t) { el.text = t; el.replaceChildren() },
      append(...cs) { for (const c of cs) { c.parentElement = el; el.children.push(c) } },
      replaceChildren(...cs) { for (const c of el.children) c.parentElement = null; el.children = []; el.append(...cs) },
      remove() { if (el.parentElement) { el.parentElement.children = el.parentElement.children.filter(c => c !== el); el.parentElement = null } },
      contains(t) { return t === el || el.children.some(c => c.contains(t)) },
      querySelectorAll(sel) {
        const match = e => sel === e.tag || (sel === '[data-control]' && e.dataset.control)
        return el.children.flatMap(c => [...(match(c) ? [c] : []), ...c.querySelectorAll(sel)])
      },
      setAttribute(k, v) { el.attributes.set(k, v) },
      removeAttribute(k) { el.attributes.delete(k) },
      addEventListener(k, fn) { const l = el.events.get(k) ?? []; l.push(fn); el.events.set(k, l) },
      fire(k, d = {}) { for (const fn of el.events.get(k) ?? []) fn({ ...d, currentTarget: el, preventDefault() {} }) },
      focus() {}
    }
    return el
  }
  const mod = runInNewContext(reviewScript + '\nreviewScreen', {
    document: { body: bodyEl, visibilityState: 'visible', activeElement: bodyEl },
    performance: { now: () => clockMs },
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, queueMicrotask,
    Intl, Date, Map, Set, Array, Object, JSON, Math, String, Number, Boolean, Error, Promise
  })
  const makeNode = (tag, text, cls) => { const e = makeEl(tag); if (text) e.text = text; if (cls) e.className = cls; return e }
  let serverImmich = 'unreachable'
  let pollCount = 0
  const screen = mod({
    node: makeNode,
    box: (...c) => { const e = makeNode('div', '', 'stack'); e.append(...c); return e },
    panel: (...c) => { const e = makeNode('section', '', 'panel stack'); e.append(...c); return e },
    button: (text, fn, cls) => { const e = makeNode('button', text, cls); e.addEventListener('click', fn); return e },
    api: async () => {
      pollCount++
      return {
        immich: serverImmich, paused: null, checking: false, waiting: 2, approving: 0,
        next: [p1, p2], recent: [],
        current: { id: p1.id, state: 'waiting', version: 1, mine: false, waiting: true }
      }
    },
    notify: () => {},
    viewer: owner,
    awake: () => true,
    onWaitingCount: () => {},
    onPhotoMutated: () => {},
    onAccessLost: () => {}
  })
  screen.setMode('immich')
  await setImmediate()

  const stageSlot = screen.wrapper.querySelectorAll('div').find(d => d.className === 'review-stage-slot')
  assert.match(screen.trouble(), /Can’t reach the photo library/)

  // Fail p1's preview at t=0.
  const img1 = stageSlot.children[0]
  img1.fire('error')
  await setImmediate()
  assert.equal(stageSlot.children.length, 0)

  // Advance 29 seconds: 9 polls run (every 3 s), retry MUST NOT fire early and MUST NOT be reset!
  await advanceClock(29_000)
  assert.ok(pollCount >= 9)
  assert.equal(stageSlot.children.length, 0)

  // Advance to 30 seconds: the 30 s retry fires by itself despite the 9 intervening polls!
  await advanceClock(30_000)
  assert.equal(stageSlot.children.length, 1)
  assert.notEqual(stageSlot.children[0], img1)

  // Immich comes back: retried picture loads -> server returns immich: 'ok' -> "Can't reach Immich" disappears without reload!
  serverImmich = 'ok'
  stageSlot.children[0].fire('load')
  await setImmediate()
  assert.equal(screen.trouble(), '')
  screen.stop()
})

test('review rework 2 (#4): lost Undo in banner shows result as a notice when the banner has gone', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  const f = reviewHarness({
    next: [p1, p2],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + p1.id + '/skip') {
        h.setWaiting([p2])
        h.setApproving(1)
        return { status: 409, error: 'review-changed', current: { ...p1, state: 'approving', version: 2, photo: null, mine: false } }
      }
      if (reqPath === '/api/review/' + p1.id + '/back') {
        // Worker finished approving (approving drops 1 -> 0) and Undo reply is lost!
        h.setApproving(0)
        h.setRowState(p1.id, { state: 'approved', version: 3, mine: false, waiting: false })
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 2)
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()

  // Banner appears ("Someone already put this photo on the TV." with Undo), then user taps Undo.
  const banner = saidOf(f.screen)
  assert.equal(banner.hidden, false)
  saidButton(f.screen).fire('click')
  await setImmediate()

  // Banner cleared because approving dropped to 0; lost Undo outcome MUST appear as a notice instead of silence!
  assert.equal(f.screen.notice.textContent, 'Already added to Hafa TV.')
})

test('review rework 2 (#5): if another choice is saved during a lost-Skip re-check, checks again and returns the photo with a message', async () => {
  const [p1, p2, p3] = [reviewItem(1), reviewItem(2), reviewItem(3)]
  const firstRecheck = Promise.withResolvers()
  let holdFirstRecheck = false
  let loseP1 = true
  let recheckCount = 0
  const f = reviewHarness({
    next: [p1, p2, p3],
    onRequest(reqPath) {
      if (reqPath === '/api/review/' + p1.id + '/skip' && loseP1) {
        loseP1 = false
        holdFirstRecheck = true
        // Lost BEFORE reaching server: p1 stays in waitingList!
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/review?current=' + p1.id) {
        recheckCount++
        if (holdFirstRecheck) {
          holdFirstRecheck = false
          return firstRecheck.promise
        }
      }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 3)

  // Skip p1 (lost before reaching server) -> re-check #1 is held in flight.
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))

  // While p1's re-check #1 is in flight, user skips p2 -> p2 succeeds (writeEpoch bumps, post-write refresh runs!).
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  // p1 must NOT have silently slipped back into the queue ahead of p3!
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p3))

  // Now re-check #1 resolves (stale epoch): must NOT drop it, must check again (#2) and restore p1 WITH message!
  firstRecheck.resolve({
    immich: 'ok', paused: null, checking: false, waiting: 3, approving: 0,
    next: [p1, p2, p3], recent: [],
    current: { id: p1.id, state: 'waiting', version: 1, mine: false, waiting: true }
  })
  await setImmediate()
  await setImmediate()
  await setImmediate()

  assert.equal(recheckCount, 2)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p1))
  const banner = saidOf(f.screen)
  assert.equal(banner.hidden, false)
  assert.match(banner.textContent, /wasn’t saved/)
})

test('review rework 2 (#6): 409 conflict trusts server mine (says Someone when other owner approved after our lost Approve)', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  let loseApprove = true
  const f = reviewHarness({
    next: [p1, p2],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + p1.id + '/approve' && loseApprove) {
        loseApprove = false
        // Lost BEFORE reaching server; p1 returns to queue.
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/review/' + p1.id + '/skip') {
        // Meanwhile the OTHER owner approved p1 (mine: false)!
        h.setWaiting([p2])
        h.setApproving(1)
        return { status: 409, error: 'review-changed', current: { ...p1, state: 'approving', version: 2, photo: null, mine: false } }
      }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 2)
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(700)
  f.screen.buttonByKey('review-approve').fire('click')
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p1))

  // Now user taps Skip on p1 -> 409 with mine: false MUST say "Someone", NOT "You"!
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  const banner = saidOf(f.screen)
  assert.match(banner.textContent, /Someone already put this photo on the TV\./)
  assert.doesNotMatch(banner.textContent, /You already/)
})

test('review rework 2 (#7): Skipped drops first-page tiles another owner brought back while keeping later pages', async () => {
  const page1 = Array.from({ length: 60 }, (_, i) => reviewItem(100 + i, { state: 'skipped', version: 2 }))
  const page2 = Array.from({ length: 5 }, (_, i) => reviewItem(200 + i, { state: 'skipped', version: 2 }))
  const removedByOther = page1[3]
  const cursor = '1798099200000-' + reviewUuid(159)
  let otherBroughtBack = false
  const f = reviewHarness({
    skippedPages: [{ items: page1, next: cursor }, { items: page2, next: null }],
    onRequest(reqPath) {
      if (reqPath === '/api/review/skipped' && otherBroughtBack) {
        // Server's fresh page 1 no longer has page1[3]; page2[0] slid up into slot 60.
        return { items: [...page1.filter(i => i.id !== removedByOther.id), page2[0]], next: cursor }
      }
    }
  })
  await setImmediate()
  await openSkipped(f.screen)
  await setImmediate()
  f.screen.buttonByKey('review-skipped-more').fire('click')
  await setImmediate()
  const skippedSec = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  assert.equal(skippedSec.querySelectorAll('article').length, 65)

  // Leave Skipped; another owner brings back page1[3]; return to Skipped.
  await openCheck(f.screen)
  otherBroughtBack = true
  await openSkipped(f.screen)
  await setImmediate()

  assert.equal(skippedSec.querySelectorAll('article').length, 64)
  assert.equal(f.screen.buttonByKey('skipped-back:' + removedByOther.id), undefined)
  assert.ok(f.screen.buttonByKey('skipped-back:' + page2[4].id))
})

test('review rework 2 (#8): failed Bring back far down in Skipped reports on that tile, not at the top of the list', async () => {
  const page1 = Array.from({ length: 60 }, (_, i) => reviewItem(100 + i, { state: 'skipped', version: 2 }))
  const page2 = Array.from({ length: 5 }, (_, i) => reviewItem(200 + i, { state: 'skipped', version: 2 }))
  const deepItem = page2[4]
  const cursor = '1798099200000-' + reviewUuid(159)
  const f = reviewHarness({
    skippedPages: [{ items: page1, next: cursor }, { items: page2, next: null }],
    onRequest(reqPath) {
      if (reqPath === '/api/review/' + deepItem.id + '/back') {
        return { status: 503, error: 'photo-checking' }
      }
    }
  })
  await setImmediate()
  await openSkipped(f.screen)
  await setImmediate()
  f.screen.buttonByKey('review-skipped-more').fire('click')
  await setImmediate()

  f.screen.buttonByKey('skipped-back:' + deepItem.id).fire('click')
  await setImmediate()

  const skippedSec = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  const topNotice = skippedSec.querySelectorAll('p').find(p => p.className === 'details review-skipped-notice')
  const tiles = skippedSec.querySelectorAll('article')
  assert.equal(topNotice.hidden, true)
  assert.equal(topNotice.textContent, '')
  assert.match(tiles[64].textContent, /Still updating the TV/)
  assert.doesNotMatch(tiles[0].textContent, /Still updating the TV/)
})

test('review rework 2 (#9): a hanging picture still lets Skip work after 450 ms, and counts as failed after 8 s with auto-retry', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  const f = reviewHarness({ next: [p1, p2] })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 2)

  const skip = f.screen.buttonByKey('review-skip')
  const approve = f.screen.buttonByKey('review-approve')
  // Neither load nor error fires on p1 (picture hangs).
  assert.equal(approve.attributes.get('aria-disabled'), 'true')

  // Skip works after 450 ms even while p1 is still loading!
  f.wait(450)
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  assert.equal(skip.attributes.get('aria-disabled'), undefined)
  skip.fire('pointerdown', { pointerType: 'touch', isPrimary: true })
  skip.fire('click', { detail: 1, pointerType: 'touch' })
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))

  // p2 also hangs: after 8 s it counts as failed, detaches hung img, shows retry text, and retries at 30 s!
  const hungImg2 = reviewStageImgs(f.screen)[0]
  f.wait(8000)
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen).length, 0)
  assert.equal(hungImg2.src, '')
  assert.match(checkText(f.screen), /This picture couldn’t load right now\. It’ll be tried again later\./)
  assert.ok(f.screen.buttonByKey('review-retry-picture'))

  f.wait(30_000)
  assert.equal(reviewStageImgs(f.screen).length, 1)
  assert.notEqual(reviewStageImgs(f.screen)[0], hungImg2)
})

test('on a slow connection the photo in front comes alone, the next ones after it, and each new try gets longer', async () => {
  const [p1, p2, p3] = [reviewItem(1), reviewItem(2), reviewItem(3)]
  const f = reviewHarness({ next: [p1, p2, p3] })
  await setImmediate()
  const small = () => f.screen.main.querySelectorAll('img').filter(img => img.src.endsWith('/thumb')).length
  assert.deepEqual(reviewAllPreviewImgs(f.screen).map(img => img.src), [previewSrc(p1)])
  assert.equal(small(), 0, 'the small ones wait too')

  // It takes too long, so the next ones may load. The next try has 16 seconds, not 8 again.
  f.wait(8000)
  await setImmediate()
  assert.match(checkText(f.screen), /This picture couldn’t load right now/)
  assert.deepEqual(reviewPreloadImgs(f.screen).map(img => img.src), [previewSrc(p2), previewSrc(p3)])
  assert.equal(small(), 3)
  f.screen.buttonByKey('review-retry-picture').fire('click')
  f.wait(15_000)
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen).length, 1, 'still coming')
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(450)
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), undefined)
})

test('review rework 2 (#10): focus never drops to document.body when an Undo reply is cut but the Undo was saved', async () => {
  const r1 = reviewItem(10, { state: 'skipped', version: 2 })
  const r2 = reviewItem(11, { state: 'skipped', version: 2 })
  const f = reviewHarness({
    next: [reviewItem(1)],
    recent: [r1, r2],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + r1.id + '/back') {
        // Server SAVED the Undo (r1 moved back to waiting v3, removed from recent), but the HTTP reply was cut!
        h.setWaiting([{ ...r1, state: 'waiting', version: 3 }, reviewItem(1)])
        h.setRecent([r2])
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/review/' + r2.id + '/back') {
        h.setWaiting([{ ...r2, state: 'waiting', version: 3 }, { ...r1, state: 'waiting', version: 3 }, reviewItem(1)])
        h.setRecent([])
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 1)

  // Focus Undo on r1 -> reply cut, Undo saved -> r1 row disappears, focus moves to r2's Undo (NOT body!).
  const undo1 = f.screen.buttonByKey('recent:' + r1.id)
  undo1.focus()
  assert.equal(f.screen.document.activeElement, undo1)
  undo1.fire('click')
  await setImmediate()
  assert.equal(f.screen.notice.textContent, 'Back in To check.')
  assert.notEqual(f.screen.document.activeElement, f.screen.document.body)
  assert.equal(f.screen.document.activeElement, f.screen.buttonByKey('recent:' + r2.id))

  // Focus Undo on last remaining row r2 -> reply cut, Undo saved -> Just now hides, focus moves to skipBtn (NOT body!).
  const undo2 = f.screen.buttonByKey('recent:' + r2.id)
  undo2.focus()
  undo2.fire('click')
  await setImmediate()
  assert.notEqual(f.screen.document.activeElement, f.screen.document.body)
  assert.equal(f.screen.document.activeElement, f.screen.buttonByKey('review-skip'))
})

test('rework 2 (#1): dropped connection during a tick with an in-flight poll clears refreshing so future 3 s polls recover', async () => {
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
          // Hold the first 3 s background poll so it is in flight when the tick fails.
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

  // Network drops during the tick; it and its re-check both fail while old poll is still in flight.
  offline = true
  f.screen.buttonByKey('tick:' + a1).fire('click')
  await settled()
  await f.screen.pass(1400)
  await settled()
  assert.match(f.screen.strip.textContent, /Can’t reach Hafa TV/)

  // Old superseded poll finally finishes; network recovers.
  releaseOldPoll()
  await setImmediate()
  offline = false
  const readsBeforeRecover = photosReads
  f.getAlbums()[0].name = 'Recovered Family'
  f.getAlbums()[0].version += 1

  // Next 3 s poll must actually run (not be stuck behind the one that was overtaken) and recover the page!
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(photosReads, readsBeforeRecover + 1)
  assert.equal(f.screen.strip.textContent, '')
  assert.match(f.screen.main.textContent, /Recovered Family/)
})

test('rework 2 (#2): changing album.leaves on another album change updates what Remove says', async () => {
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
  albumMore(f.screen, 'remove', a1)
  assert.doesNotMatch(f.screen.dialog.textContent, /stops playing/)
  f.screen.button('Cancel', f.screen.dialog).fire('click')

  // Another owner removes p1 from Shared B: Shared A's id/name/version/photos/onTv/thumbs are unchanged, ONLY leaves changes 0 -> 1.
  f.getPhotos()[0].albums = [a1]
  f.screen.tick(3000)
  await setImmediate()
  albumMore(f.screen, 'remove')
  assert.match(f.screen.dialog.textContent, /1 photo stops playing on the TV\./)
  f.screen.button('Cancel', f.screen.dialog).fire('click')
})

test('somebody who removes or renames the album first: the sheet says so, shows what’s true now, and does nothing by itself', async () => {
  const a1 = albumId(1)
  const f = albumsHarness({ albums: [{ id: a1, name: 'Family' }], photos: [albumPhoto(1, 'shown', { albums: [a1] })] })
  const { screen } = f
  await setImmediate()
  albumMore(screen, 'remove', a1)
  Object.assign(f.getAlbums()[0], { name: 'Trips', version: 2 })
  screen.button('Remove album', screen.dialog).fire('click')
  await settled()
  assert.equal(screen.dialog.querySelector('h2').textContent, 'Remove Trips?')
  assert.match(screen.dialog.textContent, /Someone else updated this album\. Look again, then tap Remove album\./)
  assert.equal(f.getAlbums().length, 1)
  screen.button('Cancel', screen.dialog).fire('click')

  albumMore(screen, 'rename')
  Object.assign(f.getAlbums()[0], { name: 'Journeys', version: 3 })
  screen.dialog.querySelector('input').value = 'Travels'
  screen.dialog.querySelector('form').fire('submit')
  await settled()
  assert.match(screen.dialog.textContent, /Someone else renamed this album to “Journeys”\. Tap Save name again to use your name\./)
  assert.equal(f.getAlbums()[0].name, 'Journeys')
  screen.dialog.querySelector('form').fire('submit')
  await settled()
  assert.equal(f.getAlbums()[0].name, 'Travels')

  albumMore(screen, 'rename')
  f.setAlbums([])
  screen.dialog.querySelector('input').value = 'Too late'
  screen.dialog.querySelector('form').fire('submit')
  await settled()
  assert.equal(screen.dialog.open, false)
  assert.equal(screen.location.hash, '')
  assert.match(screen.notice.textContent, /That album (was already removed|is no longer there)\./)
})

test('rework 2 (#3): failed read after a tick says nothing about what is playing while offline', async () => {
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

  // Tick Christmas (0 playing photos); POST succeeds with allowEmpty, then follow-up GET /api/photos fails.
  f.screen.buttonByKey('tick:' + xmas).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  await settled()

  // Must NOT claim that Christmas plays, or how many photos do, while offline!
  assert.equal(playsLine(f.screen), 'Only these albums play')
  await f.screen.pass(1400)
  await settled()
  assert.equal(playsLine(f.screen), 'Only these albums play')
  assert.doesNotMatch(f.screen.notice.textContent, /plays only Christmas/)
  assert.match(f.screen.strip.textContent, /Can’t reach Hafa TV/)

  // When connection returns and poll succeeds, true refreshed status appears.
  failPhotosAfterApply = false
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(playsLine(f.screen), 'Nothing plays. The TV shows the plain background.')
})

test('rework 2 (#4): after removing a playing album yourself, the next tick just works and blames nobody', async () => {
  const [a1, a2, a3] = [albumId(1), albumId(2), albumId(3)]
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Alpha', onTv: true }, { id: a2, name: 'Beta', onTv: true }, { id: a3, name: 'Gamma', onTv: false }],
    photos: [a1, a2, a3].map((id, i) => albumPhoto(i + 1, 'shown', { albums: [id] }))
  })
  await setImmediate()
  albumMore(f.screen, 'remove', a1)
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  await settled()
  f.screen.buttonByKey('tick:' + a3).fire('click')
  await settled()
  assert.deepEqual(choiceCalls(f.screen), [{ version: 3, mode: 'albums', albums: [a2, a3] }])
  assert.equal(toastWords(f.screen), 'The TV plays only Beta and Gamma.')
})

test('rework 2 (#5): Escape keydown is blocked while a dialog request is in flight', async () => {
  const a1 = albumId(1)
  let release
  const f = albumsHarness({
    choice: { mode: 'albums', version: 2 },
    albums: [{ id: a1, name: 'Family', onTv: true }],
    photos: [albumPhoto(1, 'shown', { albums: [a1] })],
    onRequest(reqPath, data, h) {
      if (reqPath === '/api/tv-choice' && data.allowEmpty) {
        return new Promise(resolve => {
          release = () => {
            h.setChoice({ mode: 'albums', version: 3 })
            h.albums[0].onTv = false
            resolve(h.albumListPayload())
          }
        })
      }
    }
  })
  await setImmediate()

  f.screen.buttonByKey('tick:' + a1).fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  // Before sending, Escape keydown is not blocked.
  assert.equal(f.screen.dialog.fire('keydown', { key: 'Escape' }), false)

  // While sending, Escape keydown is prevented on both dialog and document (blocking Chrome's 2nd Escape).
  f.screen.button('Do it anyway', f.screen.dialog).fire('click')
  assert.equal(f.screen.dialog.fire('keydown', { key: 'Escape' }), true)
  assert.equal(f.screen.event('keydown', { key: 'Escape' }), true)
  assert.equal(f.screen.dialog.open, true)

  release()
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

test('final rework (#3): lost reply of a 250-photo save with a new look meanwhile recovers cleanly instead of staying busy', async () => {
  const a1 = albumId(1)
  const photos = Array.from({ length: 250 }, (_, i) => albumPhoto(i + 1, 'shown', { albums: [] }))
  let lost = true
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Big' }],
    photos,
    onRequest(reqPath) {
      if (reqPath === '/api/albums/' + a1 + '/photos' && lost) throw new TypeError('Load failed')
    }
  })
  const { screen } = f
  await setImmediate()
  screen.buttonByKey('open:' + a1).fire('click')
  screen.buttonByKey('album-add-photos').fire('click')
  pickBar(screen).querySelectorAll('button').find(item => item.dataset.control === 'select-all').fire('click')
  assert.match(pickBar(screen).textContent, /250 selected/)
  screen.buttonByKey('selected:add').fire('click')
  assert.match(pickBar(screen).textContent, /Adding 250 photos…/)
  screen.event('visibilitychange')
  await settled()
  assert.match(toastWords(screen), /^Big: .*This may not have gone through\. Try again\.$/)
  assert.match(pickBar(screen).textContent, /250 selected/)
  assert.equal(screen.buttonByKey('selected:add').disabled, false)
  lost = false
  screen.buttonByKey('selected:add').fire('click')
  await settled()
  assert.equal(screen.location.hash, '#album=' + a1)
  assert.equal(f.getPhotos().filter(photo => photo.albums.includes(a1)).length, 250)
})

test('final rework (#4): a photo whose Take out got no answer stays, says so, and can be taken out again', async () => {
  const a1 = albumId(1)
  const p1 = albumPhoto(1, 'shown', { albums: [a1] })
  const p2 = albumPhoto(2, 'shown', { albums: [a1] })
  let lost = true
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1, p2],
    onRequest(reqPath) {
      if (reqPath === '/api/albums/' + a1 + '/photos' && lost) throw new TypeError('Load failed')
    }
  })
  const { screen } = f
  await setImmediate()
  screen.buttonByKey('open:' + a1).fire('click')
  openPhoto(screen, p1)
  screen.buttonByKey('take-out:' + p1.id).fire('click')
  screen.event('visibilitychange')
  await settled()
  assert.match(toastWords(screen), /^Family: .*This may not have gone through\. Try again\.$/)
  assert.equal(screen.location.hash, '#album=' + a1 + '&photo=' + p1.id)
  assert.notEqual(screen.buttonByKey('take-out:' + p1.id).attributes.get('aria-disabled'), 'true')
  lost = false
  screen.buttonByKey('take-out:' + p1.id).fire('click')
  await settled()
  assert.equal(toastWords(screen), 'Photo removed from Family.')
  assert.equal(screen.location.hash, '#album=' + a1 + '&photo=' + p2.id, 'the next one is there')
  screen.button('Undo', screen.notice).fire('click')
  await settled()
  assert.deepEqual(f.getPhotos().map(photo => photo.albums), [[a1], [a1]])
  assert.equal(screen.location.hash, '#album=' + a1 + '&photo=' + p1.id, 'Undo brings it back in view')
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

test('final rework (#6): Approve/Skip dwell counts only while >=50% of photo (or as much as fits) is unobstructed in view, restarts on leave, and buttons look off when out of view', async () => {
  let obsCallback = null
  let observedTargets = []
  let disconnected = false
  class MockIntersectionObserver {
    constructor(cb) { obsCallback = cb }
    observe(el) { observedTargets.push(el) }
    unobserve(el) { observedTargets = observedTargets.filter(x => x !== el) }
    disconnect() { disconnected = true; observedTargets = [] }
  }
  const viewport = { width: 390, height: 664 }
  let actionsRect = { left: 0, top: 604, right: 390, bottom: 664, width: 390, height: 60 }
  let stageRect = { left: 16, top: 100, right: 374, bottom: 500, width: 358, height: 400 }

  const p1 = reviewItem(1)
  const p2 = reviewItem(2)
  const f = reviewHarness({
    next: [p1, p2],
    env: { IntersectionObserver: MockIntersectionObserver, viewport }
  })
  await setImmediate()

  // Attach getBoundingClientRect to stage, img, and cardActions
  const stageEl = f.screen.main.querySelectorAll('div').find(d => d.className === 'review-stage')
  const actionsEl = f.screen.main.querySelectorAll('div').find(d => d.className === 'review-actions')
  stageEl.getBoundingClientRect = () => stageRect
  actionsEl.getBoundingClientRect = () => actionsRect

  // Open From Immich tab; photo starts OFF SCREEN (scrolled above viewport)
  stageRect = { left: 16, top: -350, right: 374, bottom: 50, width: 358, height: 400 }
  assert.equal(leftToCheck(f.screen), 2)
  await setImmediate()
  const img = reviewStageImgs(f.screen)[0]
  img.getBoundingClientRect = () => stageRect
  img.fire('load')
  assert.ok(observedTargets.length > 0, 'IntersectionObserver must observe the stage')

  // Advance 1000 ms while photo is off screen (all but its last 50px):
  // Approve and Skip must look off (aria-disabled="true") and refuse clicks!
  f.screen.dwell(1000)
  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')
  assert.equal(approve.attributes.get('aria-disabled'), 'true', 'Approve must look off while photo is off screen')
  assert.equal(skip.attributes.get('aria-disabled'), 'true', 'Skip must look off while photo is off screen')
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  skip.fire('pointerdown', { isPrimary: true })
  skip.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.includes('/approve') || c.path.includes('/skip')).length, 0)

  // Photo partially under sticky buttons: only 199px of 400px visible above actionsRect.top (604) -> < 50% -> still OFF!
  stageRect = { left: 16, top: 405, right: 374, bottom: 805, width: 358, height: 400 }
  obsCallback?.([{ target: stageEl, isIntersecting: true, intersectionRatio: 0.49 }])
  f.screen.dwell(1000)
  assert.equal(approve.attributes.get('aria-disabled'), 'true', 'Approve stays off when sticky buttons cover >50% of photo')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')

  // Bring photo fully into unobstructed view: the time starts from 0, and the buttons look ready after it.
  stageRect = { left: 16, top: 100, right: 374, bottom: 500, width: 358, height: 400 }
  obsCallback?.([{ target: stageEl, isIntersecting: true, intersectionRatio: 1 }])
  f.screen.dwell(440)
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')

  // After 440 ms (< 450 ms) Approve is still blocked; leave view and come back -> timer MUST restart from 0!
  stageRect = { left: 16, top: -400, right: 374, bottom: 0, width: 358, height: 400 }
  obsCallback?.([{ target: stageEl, isIntersecting: false, intersectionRatio: 0 }])
  assert.equal(approve.attributes.get('aria-disabled'), 'true')
  f.screen.dwell(200)
  stageRect = { left: 16, top: 100, right: 374, bottom: 500, width: 358, height: 400 }
  obsCallback?.([{ target: stageEl, isIntersecting: true, intersectionRatio: 1 }])
  // Only 400 ms since re-entering view -> Approve MUST still be blocked (would be 1200ms if not restarted)
  f.screen.dwell(400)
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.includes('/approve')).length, 0, 'Approve dwell must restart when photo leaves and returns')

  // Wait remaining 50 ms (total 450 ms since re-entering), BUT scroll off screen at the moment of the tap BEFORE observer fires!
  f.screen.dwell(50)
  stageRect = { left: 16, top: -400, right: 374, bottom: 0, width: 358, height: 400 }
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.includes('/approve')).length, 0, 'tap-time geometry check must block Approve even before IntersectionObserver fires')

  // Photo taller than the screen (height 1200 in 554px unobstructed band): filling what fits MUST be approvable after 450 ms!
  stageRect = { left: 16, top: 50, right: 374, bottom: 1250, width: 358, height: 1200 }
  obsCallback?.([{ target: stageEl, isIntersecting: true, intersectionRatio: 0.46 }])
  f.screen.dwell(450)
  assert.equal(approve.attributes.get('aria-disabled'), undefined, 'tall photo filling unobstructed screen must be enabled')
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/review/' + p1.id + '/approve').length, 1, 'tall photo filling screen must be approvable after 450 ms')
})

test('final rework (#8): lost Undo reply with >10 photos waiting asks ?current=<id> and reports true outcome in Just now and Skipped', async () => {
  // 12 waiting photos + 1 skipped item (whose Undo puts it at position 13, outside top-10 next!)
  const waiting12 = Array.from({ length: 12 }, (_, i) => reviewItem(i + 1, { added: 1_700_000_000_000 - i * 1000 }))
  const undoneFromRecent = reviewItem(20, { state: 'skipped', version: 2, added: 1_699_000_000_000 })
  const undoneFromSkipped = reviewItem(21, { state: 'skipped', version: 2, added: 1_698_000_000_000 })
  const lostSkippedNotSaved = reviewItem(22, { state: 'skipped', version: 2, added: 1_697_000_000_000 })
  const reviewQueries = []
  const f = reviewHarness({
    next: waiting12,
    recent: [undoneFromRecent],
    skippedPages: [{ items: [undoneFromSkipped, lostSkippedNotSaved], next: null }],
    onRequest(reqPath, _data, h) {
      if (reqPath.startsWith('/api/review?')) reviewQueries.push(reqPath)
      if (reqPath === '/api/review/' + undoneFromRecent.id + '/back') {
        // Server saved Undo -> moved back to waiting (version 3, mine: true), NOT in top-10 next (13th waiting item), reply lost!
        h.setRecent([])
        h.setRowState(undoneFromRecent.id, { state: 'waiting', version: 3, mine: true, waiting: true })
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/review/' + undoneFromSkipped.id + '/back') {
        // Server saved Bring back -> moved back to waiting (version 3, mine: true), NOT in top-10 next, reply lost!
        h.setRowState(undoneFromSkipped.id, { state: 'waiting', version: 3, mine: true, waiting: true })
        throw new TypeError('Load failed')
      }
      if (reqPath === '/api/review/' + lostSkippedNotSaved.id + '/back') {
        // Server did NOT save Bring back -> still skipped version 2, reply lost!
        h.setRowState(lostSkippedNotSaved.id, { state: 'skipped', version: 2, mine: true, waiting: false })
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 12)
  await setImmediate()

  // 1) Undo in Just now -> reply lost, photo is waiting #13 (not in top-10 next).
  f.screen.buttonByKey('recent:' + undoneFromRecent.id).fire('click')
  await setImmediate()
  await setImmediate()
  assert.ok(reviewQueries.includes('/api/review?current=' + undoneFromRecent.id), 'recoverLostBack must query ?current=<id>')
  assert.match(f.screen.notice.textContent, /Back in To check\./)
  assert.doesNotMatch(f.screen.main.textContent, /Couldn’t confirm/)

  // 2) Switch to Skipped -> Bring back succeeds with lost reply (waiting #14, not in top-10 next).
  await openSkipped(f.screen)
  await setImmediate()
  f.screen.buttonByKey('skipped-back:' + undoneFromSkipped.id).fire('click')
  await setImmediate()
  await setImmediate()
  assert.ok(reviewQueries.includes('/api/review?current=' + undoneFromSkipped.id))
  assert.equal(f.screen.buttonByKey('skipped-back:' + undoneFromSkipped.id), undefined, 'confirmed Bring back removes tile from Skipped')
  assert.match(f.screen.notice.textContent, /Back in To check\./)

  // 3) Bring back in Skipped where server did NOT save -> says wasn't saved on that tile (via ?current=<id>).
  f.screen.buttonByKey('skipped-back:' + lostSkippedNotSaved.id).fire('click')
  await setImmediate()
  await setImmediate()
  assert.ok(reviewQueries.includes('/api/review?current=' + lostSkippedNotSaved.id))
  assert.ok(f.screen.buttonByKey('skipped-back:' + lostSkippedNotSaved.id), 'unsaved tile stays in Skipped')
  assert.match(f.screen.main.textContent, /wasn’t saved\. Try again\./)
})

test('final rework (#9): when a photo version changes under the same ID, picture reloads and 450 ms Approve dwell starts again', async () => {
  const p1 = reviewItem(1, { version: 1 })
  const f = reviewHarness({ next: [p1] })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 1)
  await setImmediate()

  const stageEl = f.screen.main.querySelectorAll('div').find(d => d.className === 'review-stage')
  const imgV1 = stageEl.querySelector('img')
  assert.ok(imgV1)
  imgV1.fire('load')
  f.screen.dwell(450)
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), undefined)

  // Server replaces the photo's file under the SAME ID (version 1 -> 2) on the next poll!
  f.setWaiting([{ ...p1, version: 2 }])
  f.screen.tick(3000)
  await setImmediate()

  // Must create a new <img> to load the replaced picture, and Approve must be disabled until the new picture loads + 450 ms!
  const imgV2 = stageEl.querySelector('img')
  assert.ok(imgV2)
  assert.notEqual(imgV2, imgV1, 'version change must reload the picture with a fresh image element')
  assert.equal(f.screen.buttonByKey('review-approve').attributes.get('aria-disabled'), 'true')

  // Tap Approve before new image loads -> blocked!
  const approve = f.screen.buttonByKey('review-approve')
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.includes('/approve')).length, 0)

  // New image loads, wait 449 ms -> still blocked!
  imgV2.fire('load')
  f.screen.dwell(449)
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.includes('/approve')).length, 0, 'Approve must wait a full 450 ms after the replaced picture loads')

  // At 450 ms -> Approve succeeds with version 2!
  f.screen.dwell(1)
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  await setImmediate()
  const approveCall = f.screen.calls.find(c => c.path === '/api/review/' + p1.id + '/approve')
  assert.ok(approveCall)
  assert.equal(approveCall.data.version, 2)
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
    path === '/api/invites' ? { ...invitation, secret } : overview({ invites: [invitation] }))
  await setImmediate()
  const form = inviteForm(p)
  inSheet(p, 'segment:owner').fire('click')
  const createBtn = p.button('Create invite link')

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
})

test('guard addition (#5): double tapping Add photos opens the file picker only once', async () => {
  const f = gallery([photo(1, 'shown')])
  await setImmediate()
  const addBtn = f.screen.buttonByKey('add-photos')
  const picker = uploadPickers(f.screen)[0]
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

  const form = inviteForm(p)
  const nameInput = form.querySelector('input')
  nameInput.value = trickyName
  nameInput.fire('input')
  inSheet(p, 'segment:owner').fire('click')
  p.button('Create invite link').focus()
  form.fire('submit')
  await setImmediate()
  await setImmediate()

  // Inline SVG QR code: single path, white rect, black path, accessible name, no <img>
  const svg = qrIn(p)
  assert.ok(svg, 'QR SVG rendered')
  assert.equal(svg.getAttribute('role'), 'img')
  assert.equal(p.document.activeElement.textContent, 'Invite for ' + trickyName)
  assert.equal(svg.getAttribute('aria-label'), 'QR code for the invite link')
  assert.equal(p.dialog.querySelectorAll('img').length, 0)
  const paths = svg.querySelectorAll('path')
  const rects = svg.querySelectorAll('rect')
  assert.equal(paths.length, 1)
  assert.equal(rects.length, 1)
  assert.equal(rects[0].getAttribute('fill'), '#ffffff')
  assert.equal(paths[0].getAttribute('fill'), '#000000')
  assert.ok(paths[0].getAttribute('d').length > 20)

  // Invite link input remains available and read-only
  const linkInput = p.dialog.querySelectorAll('input').find(el => el.readOnly)
  const expectedUrl = 'https://example.test/join#' + trickySecret
  assert.equal(linkInput.value, expectedUrl)

  // Exact mailto: and sms: links with apostrophe, &, and # encoded via encodeURIComponent
  const expectedSubject = 'Join Hafa TV — ' + trickyName
  const expectedBody = 'Open this on the home Wi-Fi, then press Ask to join:\n' + expectedUrl +
    '\nIt works once, for 24 hours. Open it on the phone you’ll use for Hafa TV.'
  const links = p.dialog.querySelectorAll('a')
  const emailLink = links.find(a => a.textContent === 'Email')
  const smsLink = links.find(a => a.textContent === 'Message')
  assert.ok(emailLink)
  assert.ok(smsLink)
  assert.equal(emailLink.href, 'mailto:?subject=' + encodeURIComponent(expectedSubject) + '&body=' + encodeURIComponent(expectedBody))
  assert.equal(smsLink.href, 'sms:?&body=' + encodeURIComponent(expectedBody))
  assert.ok(emailLink.href.includes('%26') && emailLink.href.includes('%23') && emailLink.href.includes("'"))
  assert.ok(smsLink.href.includes('%26') && smsLink.href.includes('%23') && smsLink.href.includes("'"))
  assert.ok(p.button('Copy link'))

  // The open invites say who it's for.
  assert.match(p.main.textContent, /Invite for Pat's & Sam's #1Ends /)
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
  const form = () => inviteForm(p)
  const qr = () => qrIn(p)

  // 1. Approval removes QR and link
  form().fire('submit')
  await setImmediate()
  await setImmediate()
  assert.ok(qr())
  assert.equal(linkIn(p), 'https://example.test/join#synthetic-secret-1')
  waitingList = [{ id: 'w1', name: "Pat's phone", role: 'member', code: '1234' }]
  p.advance(3000)
  p.tick(3000)
  await setImmediate()
  p.buttonByKey('review:w1').fire('click')
  p.button('Same code, let in', p.dialog).fire('click')
  await setImmediate()
  await setImmediate()
  assert.equal(qr(), undefined, 'QR removed after approval')
  assert.equal(linkIn(p), undefined, 'link removed after approval')

  // 2. Cancel removes QR and link immediately
  p.advance(600)
  form().fire('submit')
  await setImmediate()
  await setImmediate()
  assert.ok(qr())
  inSheet(p, 'cancel:inv-2').fire('click')
  p.dialog.querySelector('form').fire('submit')
  await setImmediate()
  await setImmediate()
  assert.equal(qr(), undefined, 'QR removed after cancel')
  assert.equal(linkIn(p), undefined, 'link removed after cancel')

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
  assert.equal(linkIn(p), undefined, 'link removed after expiry')

  // 4. Replacement by a new invite replaces the QR code and link
  p.advance(600)
  form().fire('submit')
  await setImmediate()
  await setImmediate()
  const firstPath = qr().querySelector('path').getAttribute('d')
  assert.equal(linkIn(p), 'https://example.test/join#synthetic-secret-4')
  p.dialog.fire('cancel')
  p.advance(600)
  form().fire('submit')
  await setImmediate()
  await setImmediate()
  const secondPath = qr().querySelector('path').getAttribute('d')
  assert.notEqual(secondPath, firstPath, 'replacement invite draws a new QR path')
  assert.equal(linkIn(p), 'https://example.test/join#synthetic-secret-5')

  // 5. Leaving the page (pagehide + persisted pageshow) clears QR and link
  p.event('pagehide')
  assert.equal(qr(), undefined, 'QR removed on pagehide')
  assert.equal(linkIn(p), undefined, 'link removed on pagehide')
  p.event('pageshow', { persisted: true })
  await setImmediate()
  await setImmediate()
  assert.equal(qr(), undefined, 'QR does not return after persisted pageshow')
  assert.equal(linkIn(p), undefined, 'link does not return after persisted pageshow')
})

test('Create invite link holds button until reply, and one form makes one invite', async () => {
  const pendingReply = Promise.withResolvers()
  const p = page('/devices', path => {
    if (path === '/api/session') return owner
    if (path === '/api/devices') return overview({ invites: [invitation] })
    if (path === '/api/invites') return pendingReply.promise
    assert.fail(path)
  })
  await setImmediate()
  const form = inviteForm(p)
  inSheet(p, 'segment:owner').fire('click')
  const createBtn = p.button('Create invite link')

  form.fire('submit')
  assert.equal(createBtn.disabled, true, 'button held disabled while request is in flight')
  p.advance(900)
  form.fire('submit')
  pendingReply.resolve({ ...invitation, role: 'owner', secret })
  await setImmediate()
  await setImmediate()
  assert.ok(linkIn(p), 'the link took its place')
  assert.equal(form.isConnected, false)
  p.advance(900)
  form.fire('submit')
  await setImmediate()
  assert.deepEqual(p.calls.filter(c => c.path === '/api/invites').map(c => c.data.role), ['owner'])
})

test('an invite whose sheet was closed before the answer is still said, with the way to its link', async () => {
  const reply = Promise.withResolvers()
  const p = page('/devices', path => path === '/api/session' ? owner : path === '/api/invites' ? reply.promise : overview({ invites: [invitation] }))
  await setImmediate()
  inviteForm(p).fire('submit')
  p.dialog.fire('cancel')
  reply.resolve({ ...invitation, secret })
  await setImmediate()
  await setImmediate()
  assert.equal(toastWords(p), 'The invite is ready.')
  p.button('Show it', p.notice).click()
  assert.equal(linkIn(p), 'https://example.test/join#' + secret)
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
  assert.match(p.main.textContent, /You join with this phone only\. Keep using it for Hafa TV\./)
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
    [{ state: 'cancelled', name: null }, 'This invite was cancelled'],
    [{ state: 'used', name: null }, 'This invite was already used'],
    [{ state: 'expired', name: null }, 'This invite has ended'],
    [{ error: 'invalid-invite' }, 'This link doesn’t work'],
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
  inviteForm(p).fire('submit')
  await setImmediate()
  await setImmediate()
  assert.ok(qrIn(p))
  reachable = false
  p.tick(3000)
  await setImmediate()
  assert.ok(qrIn(p), 'one failed refresh does not remove it')
  p.tick(life)
  assert.equal(qrIn(p), undefined)
  assert.equal(linkIn(p), undefined)
  assert.equal(p.document.activeElement, p.buttonByKey('invite-open'), 'focus goes back to where it was opened')
})

test('member cannot open People or see the invite form', async () => {
  const member = { id: 'member', name: 'Test tablet', role: 'member', state: 'active' }
  const p = page('/devices', path => {
    if (path === '/api/session') return member
    if (path === '/api/photos') return { shown: [], choice: { mode: 'all' } }
    assert.fail(path)
  })
  await setImmediate()
  await setImmediate()
  assert.equal(p.location.pathname, '/')
  assert.equal(p.main.querySelector('h1').textContent, 'Living room TV')
  assert.deepEqual(p.links, ['/', '/photos'])
  assert.equal(p.calls.some(c => c.path === '/api/invites'), false)
})

test('last fixes (#1): zoomed visualViewport uses offsetLeft/offsetTop — panned to bottom (<50%) refuses Approve, over half allows, and 2x on 768x1024 allows when what fits (69%) is in view', async () => {
  const viewport = { width: 768, height: 1024 }
  const vv = { offsetLeft: 106, offsetTop: 420, width: 384, height: 512, addEventListener() {}, removeEventListener() {} }
  let stageRect = { left: 106, top: 120, right: 662, bottom: 520, width: 556, height: 400 }
  let actionsRect = { left: 106, top: 550, right: 662, bottom: 602, width: 556, height: 52 }

  const p1 = reviewItem(1)
  const p2 = reviewItem(2)
  const f = reviewHarness({
    next: [p1, p2],
    env: { viewport, visualViewport: vv }
  })
  await setImmediate()

  const stageEl = f.screen.main.querySelectorAll('div').find(d => d.className === 'review-stage')
  const actionsEl = f.screen.main.querySelectorAll('div').find(d => d.className === 'review-actions')
  stageEl.getBoundingClientRect = () => stageRect
  actionsEl.getBoundingClientRect = () => actionsRect

  assert.equal(leftToCheck(f.screen), 2)
  await setImmediate()
  const img1 = reviewStageImgs(f.screen)[0]
  img1.getBoundingClientRect = () => stageRect
  img1.fire('load')

  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')

  // 1) Zoomed 2x on 768x1024 and panned to bottom (offsetTop = 420, visTop..visBottom = 420..932):
  //    only 100px of 400px height (17.3% of photo area) is in view -> MUST refuse Approve!
  //    (Without offsetTop, visTop=0..512 would see 392px = 68% and wrongly allow.)
  f.screen.dwell(1000)
  assert.equal(approve.attributes.get('aria-disabled'), 'true', 'Approve must look off when zoomed and panned past photo')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.includes('/approve')).length, 0, 'zoomed & panned to bottom with <50% in view must refuse Approve')

  // Even if actions bar sits right at pic.bottom while panned to bottom (only 35px of photo in view), still refused.
  actionsRect = { left: 106, top: 520, right: 662, bottom: 572, width: 556, height: 52 }
  vv.offsetTop = 485
  f.screen.event('scroll')
  f.screen.dwell(1000)
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.includes('/approve')).length, 0)

  // 2) Zoomed with over half in view (offsetLeft = 20, offsetTop = 100 -> 298x400 = 53.6% of 556x400): allowed after 450 ms!
  actionsRect = { left: 106, top: 550, right: 662, bottom: 602, width: 556, height: 52 }
  vv.offsetLeft = 20
  vv.offsetTop = 100
  f.screen.event('scroll')
  f.screen.dwell(450)
  assert.equal(approve.attributes.get('aria-disabled'), undefined)
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/review/' + p1.id + '/approve').length, 1, 'zoomed with >50% in view must allow Approve')

  // 3) At 2x on 768x1024 (vv 384x512) with photo 556x400 where at most 69% (384/556) can fit:
  //    when what fits is in view (offsetLeft = 192, offsetTop = 100 -> 384x400 = 69.06%), approval MUST be possible!
  const img2 = stageEl.querySelector('img')
  img2.getBoundingClientRect = () => stageRect
  img2.fire('load')
  vv.offsetLeft = 192
  vv.offsetTop = 100
  f.screen.event('scroll')
  f.screen.dwell(450)
  assert.equal(approve.attributes.get('aria-disabled'), undefined)
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/review/' + p2.id + '/approve').length, 1, 'at 2x on 768x1024, approval must succeed when the 69% that fits is in view')
})

test('last fixes (#2): after a 1,200 ms page freeze, a second tap whose pointerdown landed 300 ms after tap 1 cannot approve or skip the next photo, and missing/impossible timeStamps fall back to now', async () => {
  const [p1, p2, p3, p4] = [reviewItem(1), reviewItem(2), reviewItem(3), reviewItem(4)]
  const f = reviewHarness({ next: [p1, p2, p3, p4] })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 4)

  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')
  reviewStageImgs(f.screen)[0].fire('load')
  reviewPreloadImgs(f.screen)[0].fire('load')
  reviewPreloadImgs(f.screen)[1].fire('load')

  // Photo 1 loaded at t = 0; calm tap 1 approves photo 1 at t = 1000.
  f.screen.advance(1000)
  approve.fire('pointerdown', { isPrimary: true, pointerType: 'touch', timeStamp: 1000 })
  approve.fire('click', { detail: 1, pointerType: 'touch', timeStamp: 1010 })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))

  // 1,200 ms freeze (clock jumps to t = 2200), then browser delivers tap 2 whose finger landed 300 ms after tap 1 (timeStamp = 1300)!
  f.screen.advance(1200)
  approve.fire('pointerdown', { isPrimary: true, pointerType: 'touch', timeStamp: 1300 })
  approve.fire('click', { detail: 1, pointerType: 'touch', timeStamp: 1310 })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1, 'tap 2 from 300 ms after tap 1 must not approve p2 after 1,200 ms freeze')
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))

  // Same freeze check for Skip: pointerdown timeStamp = 1300 (300 ms after p2 entered stage at t = 1000) -> refused!
  skip.fire('pointerdown', { isPrimary: true, pointerType: 'touch', timeStamp: 1300 })
  skip.fire('click', { detail: 1, pointerType: 'touch', timeStamp: 1310 })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 0, 'frozen-page Skip tap from 300 ms after swap must not skip p2')

  // Calm tap after freeze (timeStamp = 2200, >= 450 ms after t = 1000) approves p2.
  approve.fire('pointerdown', { isPrimary: true, pointerType: 'touch', timeStamp: 2200 })
  approve.fire('click', { detail: 1, pointerType: 'touch', timeStamp: 2210 })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 2)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p3))

  // Missing or impossible timeStamp (future epoch, negative, 0, NaN, undefined) is treated as "now":
  // At 100 ms after p3 entered (t = 2300), NONE of them may bypass the 450 ms dwell.
  f.screen.advance(100)
  for (const badTs of [undefined, NaN, 0, -50, 1_700_000_000_000, 999_999]) {
    approve.fire('pointerdown', { isPrimary: true, pointerType: 'touch', timeStamp: badTs })
    approve.fire('click', { detail: 1, pointerType: 'touch', timeStamp: badTs })
  }
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 2, 'impossible/missing timeStamps must fall back to now and never bypass 450 ms dwell')

  // After 450 ms total on p3 (t = 2650), an impossible future epoch timeStamp falls back to now and allows the calm tap.
  f.screen.advance(350)
  approve.fire('pointerdown', { isPrimary: true, pointerType: 'touch', timeStamp: 1_700_000_000_000 })
  approve.fire('click', { detail: 1, pointerType: 'touch', timeStamp: 1_700_000_000_000 })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 3)
})

test('last fixes (#4): time behind an open dialog does not count as viewing time and dwell restarts when the dialog closes', async () => {
  const p1 = reviewItem(1)
  const recentAdded = reviewItem(10, {
    state: 'approved',
    version: 2,
    photo: { id: 'a'.repeat(32), state: 'shown', version: 1, plays: false, inRotation: true, albums: [] }
  })
  const f = reviewHarness({
    next: [p1],
    recent: [recentAdded],
    photos: [{ id: 'a'.repeat(32), state: 'shown', version: 1, plays: false, inRotation: true, albums: [] }],
    albums: [{ id: albumId(1), name: 'Family', onTv: true, count: 0 }],
    choice: { mode: 'albums', version: 1 }
  })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 1)
  await setImmediate()

  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')
  reviewStageImgs(f.screen)[0].fire('load')

  // View photo for 1,000 ms (already ready), then open the Add to album dialog from Just now.
  f.screen.dwell(1000)
  assert.equal(approve.attributes.get('aria-disabled'), undefined)
  f.screen.buttonByKey('recent:' + recentAdded.id).fire('click')
  assert.equal(f.screen.dialog.open, true)
  assert.equal(approve.attributes.get('aria-disabled'), 'true', 'Approve must look off while a dialog covers the photo')
  assert.equal(skip.attributes.get('aria-disabled'), 'true', 'Skip must look off while a dialog covers the photo')

  // Spend 2,000 ms behind the open dialog, then close it.
  f.screen.dwell(2000)
  f.screen.button('Cancel', f.screen.dialog).fire('click')
  assert.equal(f.screen.dialog.open, false)

  // Immediately and at 449 ms after closing, both Approve and Skip MUST be refused (time behind dialog did not count).
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  skip.fire('pointerdown', { isPrimary: true })
  skip.fire('click')
  f.screen.dwell(449)
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  skip.fire('pointerdown', { isPrimary: true })
  skip.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.includes('/approve') || c.path.includes('/skip')).length, 0, 'dwell must restart when dialog closes')

  // At 450 ms after dialog closes, calm Approve succeeds.
  f.screen.dwell(1)
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/review/' + p1.id + '/approve').length, 1)
})

test('last fixes (#5): quick taps on Skip cannot skip two photos within 450 ms', async () => {
  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  const f = reviewHarness({ next: [p1, p2] })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 2)

  const skip = f.screen.buttonByKey('review-skip')
  f.wait(450)
  skip.fire('pointerdown', { isPrimary: true, pointerType: 'touch' })
  skip.fire('click', { detail: 1, pointerType: 'touch' })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 1)
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(p2))

  // 300 ms and 449 ms after tap 1 -> second Skip MUST be refused, and the button looks off.
  f.wait(300)
  skip.fire('pointerdown', { isPrimary: true, pointerType: 'touch' })
  skip.fire('click', { detail: 1, pointerType: 'touch' })
  f.wait(149)
  assert.equal(skip.attributes.get('aria-disabled'), 'true')
  skip.fire('pointerdown', { isPrimary: true, pointerType: 'touch' })
  skip.fire('click', { detail: 1, pointerType: 'touch' })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 1, 'Skip must require 450 ms dwell on the next photo')

  // At 450 ms -> Skip looks ready and works.
  f.wait(1)
  assert.equal(skip.attributes.get('aria-disabled'), undefined)
  skip.fire('pointerdown', { isPrimary: true, pointerType: 'touch' })
  skip.fire('click', { detail: 1, pointerType: 'touch' })
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 2)
})

test('the buttons of To check come in with a fade, and with reduced motion they fade both ways instead of jumping', () => {
  const css = pageStyle('check')
  assert.match(css, /\.review-actions button:not\(\[aria-disabled="true"\]\) \{[^}]*opacity var\(--quick\)/)
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.review-actions button:is\([^{]*\{ transition: opacity var\(--quick\) linear !important; \} \}/)
})

test('last fixes (#6): phone top #notice passes taps through via pointer-events: none unless a button inside it is tapped', () => {
  const css = pageStyle('check')
  const phoneNoticeRule = css.match(/\.review-immich-active\s+#notice:not\(:empty, \.sr-only\)[^{]*\{([^}]*)\}/s)
  assert.ok(phoneNoticeRule, 'phone #notice rule must exist in check.css')
  assert.match(phoneNoticeRule[1], /pointer-events:\s*none/, 'phone #notice must set pointer-events: none so it never blocks top buttons')
  assert.doesNotMatch(phoneNoticeRule[1], /pointer-events:\s*auto/)
  const noticeBtnRule = css.match(/\.review-immich-active\s+#notice\s+button\s*\{([^}]*)\}/s)
  assert.ok(noticeBtnRule, 'phone #notice button rule must exist in check.css')
  assert.match(noticeBtnRule[1], /pointer-events:\s*auto/, 'only a button inside #notice should take taps')
})

test('last fixes (#7a): in-view check at the moment of the press blocks both Approve and Skip before observer fires and restarts dwell', async () => {
  class QuietObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const viewport = { width: 390, height: 664 }
  let stageRect = { left: 16, top: 100, right: 374, bottom: 500, width: 358, height: 400 }
  const actionsRect = { left: 0, top: 604, right: 390, bottom: 664, width: 390, height: 60 }

  const [p1, p2] = [reviewItem(1), reviewItem(2)]
  const f = reviewHarness({
    next: [p1, p2],
    env: { IntersectionObserver: QuietObserver, viewport }
  })
  await setImmediate()
  const stageEl = f.screen.main.querySelectorAll('div').find(d => d.className === 'review-stage')
  const actionsEl = f.screen.main.querySelectorAll('div').find(d => d.className === 'review-actions')
  stageEl.getBoundingClientRect = () => stageRect
  actionsEl.getBoundingClientRect = () => actionsRect

  assert.equal(leftToCheck(f.screen), 2)
  await setImmediate()
  const img = reviewStageImgs(f.screen)[0]
  img.getBoundingClientRect = () => stageRect
  img.fire('load')

  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')

  // Ready after 450 ms in view, then scrolled off-screen WITHOUT any observer or scroll event firing.
  f.screen.dwell(450)
  stageRect = { left: 16, top: -400, right: 374, bottom: 0, width: 358, height: 400 }
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0, 'press-time in-view check must block Approve')
  assert.equal(approve.attributes.get('aria-disabled'), 'true')

  // Bring back into view and wait 450 ms -> ready again, then scroll off-screen WITHOUT observer/scroll and press Skip!
  stageRect = { left: 16, top: 100, right: 374, bottom: 500, width: 358, height: 400 }
  f.screen.event('scroll')
  f.screen.dwell(450)
  assert.equal(skip.attributes.get('aria-disabled'), undefined)
  stageRect = { left: 16, top: -400, right: 374, bottom: 0, width: 358, height: 400 }
  skip.fire('pointerdown', { isPrimary: true })
  skip.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 0, 'press-time in-view check must block Skip')
  assert.equal(skip.attributes.get('aria-disabled'), 'true')

  // Returning to view requires a fresh 450 ms before Skip succeeds.
  stageRect = { left: 16, top: 100, right: 374, bottom: 500, width: 358, height: 400 }
  f.screen.event('scroll')
  f.screen.dwell(449)
  skip.fire('pointerdown', { isPrimary: true })
  skip.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 0)
  f.screen.dwell(1)
  skip.fire('pointerdown', { isPrimary: true })
  skip.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/skip')).length, 1)
})

test('last fixes (#7b): the tabs over the bottom of the page count as cover when checking unobstructed photo area', async () => {
  const viewport = { width: 390, height: 664 }
  const nav = () => ({ left: 0, top: 614, right: 390, bottom: 664, width: 390, height: 50 })
  // 224px of 400px (56%) is inside the raw viewport 0..664, but only 174px (43.5%) is above the 50px of tabs!
  let stageRect = { left: 16, top: 440, right: 374, bottom: 840, width: 358, height: 400 }
  const actionsRect = { left: 0, top: 900, right: 390, bottom: 960, width: 390, height: 60 }

  const p1 = reviewItem(1)
  const f = reviewHarness({
    next: [p1],
    env: { viewport, nav }
  })
  await setImmediate()
  const stageEl = f.screen.main.querySelectorAll('div').find(d => d.className === 'review-stage')
  const actionsEl = f.screen.main.querySelectorAll('div').find(d => d.className === 'review-actions')
  stageEl.getBoundingClientRect = () => stageRect
  actionsEl.getBoundingClientRect = () => actionsRect

  assert.equal(leftToCheck(f.screen), 1)
  await setImmediate()
  const img = reviewStageImgs(f.screen)[0]
  img.getBoundingClientRect = () => stageRect
  img.fire('load')

  const approve = f.screen.buttonByKey('review-approve')
  const skip = f.screen.buttonByKey('review-skip')
  f.screen.dwell(1000)
  assert.equal(approve.attributes.get('aria-disabled'), 'true', 'tabs covering photo below 50% must disable Approve')
  assert.equal(skip.attributes.get('aria-disabled'), 'true', 'tabs covering photo below 50% must disable Skip')
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 0)

  // Scrolling 30px on brings 204px (51%) above the tabs -> allowed after 450 ms.
  stageRect = { left: 16, top: 410, right: 374, bottom: 810, width: 358, height: 400 }
  f.screen.event('scroll')
  f.screen.dwell(450)
  assert.equal(approve.attributes.get('aria-disabled'), undefined)
  approve.fire('pointerdown', { isPrimary: true })
  approve.fire('click')
  assert.equal(f.screen.calls.filter(c => c.path.endsWith('/approve')).length, 1)
})

test('last fixes (#7c): version check inside canApproveCurrent refuses stale image version and stale stageGate version', () => {
  const canApprove = runInNewContext(reviewScript + '\n;reviewCanApprove', {})
  const item = { id: reviewUuid(1), version: 2 }

  assert.equal(canApprove({
    item,
    entry: { status: 'loaded', version: 2 },
    stageGate: { id: item.id, version: 2, loadedAt: 0 },
    lastApprovedAt: null,
    nowMs: 450
  }), true, 'matching versions after 450 ms must be allowed')

  assert.equal(canApprove({
    item,
    entry: { status: 'loaded', version: 1 },
    stageGate: { id: item.id, version: 2, loadedAt: 0 },
    lastApprovedAt: null,
    nowMs: 450
  }), false, 'stale loaded image entry.version must be refused')

  assert.equal(canApprove({
    item,
    entry: { status: 'loaded', version: 2 },
    stageGate: { id: item.id, version: 1, loadedAt: 0 },
    lastApprovedAt: null,
    nowMs: 450
  }), false, 'stale stageGate.version must be refused')
})

test('last fixes (#7d): disabled-tap handling works on pointerdown alone and on pointerup alone', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()

  function clickAt(control, timeStamp) {
    let stopped = false
    const stop = () => { stopped = true }
    p.event('pointerdown', { isPrimary: true, target: { closest: () => control }, clientX: 100, clientY: 100, timeStamp })
    p.event('pointerup', { isPrimary: true, target: { closest: () => control }, clientX: 100, clientY: 100, timeStamp: timeStamp + 10 })
    p.event('click', { target: { closest: () => control }, clientX: 100, clientY: 100, detail: 1, timeStamp: timeStamp + 10,
      preventDefault: stop, stopImmediatePropagation: stop })
    return !stopped
  }

  // 1) pointerdown alone on a disabled button (no disabled pointerup — button re-enables or pointer cancels):
  const btnA = { dataset: { control: 'row:a' }, textContent: 'Skip', disabled: true }
  const btnB = { dataset: { control: 'row:b' }, textContent: 'Skip', disabled: false }
  p.event('pointerdown', { isPrimary: true, target: { closest: () => btnA }, clientX: 100, clientY: 100, timeStamp: 1600 })
  btnA.disabled = false
  p.event('pointercancel', { isPrimary: true })
  assert.equal(clickAt(btnB, 1900), false, 'disabled pointerdown alone must block a tap on another control 300 ms later')

  // 2) pointerup alone on a disabled button (enabled on pointerdown, disabled before pointerup, so browser fires no click):
  const btnC = { dataset: { control: 'row:c' }, textContent: 'Skip', disabled: false }
  const btnD = { dataset: { control: 'row:d' }, textContent: 'Skip', disabled: false }
  p.event('pointerdown', { isPrimary: true, target: { closest: () => btnC }, clientX: 100, clientY: 100, timeStamp: 5000 })
  btnC.disabled = true
  p.event('pointerup', { isPrimary: true, target: { closest: () => btnC }, clientX: 100, clientY: 100, timeStamp: 5050 })
  assert.equal(clickAt(btnD, 5350), false, 'disabled pointerup alone must block a tap on another control 300 ms later')
})

test('last fixes (#7e): a removal that was saved although its answer got lost shows as saved, also after a stale read', async () => {
  const a1 = albumId(1)
  const p1 = albumPhoto(1, 'shown', { albums: [a1] })
  const p2 = albumPhoto(2, 'shown', { albums: [a1] })
  const pendingReads = []
  let interceptReads = false
  const f = albumsHarness({
    albums: [{ id: a1, name: 'Family' }],
    photos: [p1, p2],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/albums/' + a1 + '/remove') {
        // The server removes it, and the reply is lost.
        h.setAlbums([])
        for (const photo of h.photos) photo.albums = []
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
  albumMore(f.screen, 'remove', a1)
  f.screen.button('Remove album', f.screen.dialog).fire('click')
  for (let i = 0; i < 6 && !pendingReads.length; i++) await settled()
  assert.equal(pendingReads.length, 1, 'it looks whether the album is still there')
  interceptReads = false
  pendingReads[0].resolve()
  await settled()
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.screen.location.hash, '')
  assert.match(f.screen.notice.textContent, /^(Album removed\.|That album is no longer there\.)/)
  assert.match(f.screen.main.textContent, /No albums yet/)
})

// How the last tap went, and what's on in words. Both are empty while there's nothing to say: then the photo is there.
const tvSaid = screen => screen.main.querySelector('.tv-quiet')?.querySelector('strong')?.textContent ?? ''
const tvOnNow = screen => {
  if (screen.main.querySelector('.tv-now-other').hidden) return ''
  return ['tv-now-name', 'tv-now-line'].map(name => screen.main.querySelector('.' + name).textContent).filter(Boolean).join(' ')
}

// TV with a TV service behind it. A test that asks for an app's button finds the sheet with the apps open.
function tvActionsPage({
  path: address = '/',
  role = owner,
  tvAvailable = true,
  tvState = {},
  stateAge = 0,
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
  const screen = page(address, (path, data) => {
    if (path === '/api/session') return role
    if (path === '/api/now') return nowOnTv()
    if (path === '/api/photos') return { shown: [], hidden: [], waiting: [], skipped: [], albums: [], choice: { mode: 'all', version: 1 } }
    if (path === '/api/review') return { immich: 'not-set-up' }
    if (path === '/api/devices') return overview()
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
        ? { available: true, stateAge: age, state: structuredClone(state) }
        : { available: false, state: null }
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
  }, storage, { rects: true })
  const { tick, buttonByKey } = screen
  screen.tick = ms => { // It looks every 2 seconds, every second while something is going on, and Settings every 3.
    tick(ms)
    if (ms === 1000) tick(screen.location.pathname === '/settings' ? 3000 : 2000)
  }
  screen.buttonByKey = key => {
    if (key.startsWith('tv-app:') && !buttonByKey(key)) {
      buttonByKey('open-apps')?.fire('click')
      screen.advance(600)
    }
    return buttonByKey(key)
  }
  return {
    screen,
    getState: () => state,
    setTv(patch) { state = { ...state, ...patch } },
    setAvailable(flag) { available = flag },
    setAge(ms) { age = ms },
    // How long to stay on other things is in a sheet of Settings.
    async openPause() {
      if (screen.location.pathname !== '/settings') {
        await goTo(screen, '/settings')
      }
      screen.buttonByKey('open-pause').fire('click')
      await setImmediate()
      screen.advance(600)
    }
  }
}

test('TV shows in words what’s on, why it can’t act, and what’s old or unavailable, while speed and message keep working', async () => {
  const keys = ['powerOff', 'volumeUp', 'volumeDown', 'mute', 'home']
  const cases = [
    [{ reading: { on: 'hafaTV', app: null, age: 100 }, live: true, busy: false }, ''],
    [{ reading: { on: 'app', app: 'Netflix', age: 100 }, live: false, busy: false }, 'Netflix'],
    [{ reading: { on: 'web', app: null, age: 100 }, live: false, busy: false }, 'The TV is on It can’t say whether the photos are showing.'],
    [{ reading: { on: 'vizioHome', app: null, age: 100 }, live: false, busy: false }, 'The TV’s own menu The photos come back by themselves.'],
    [{ reading: { on: 'unknown', app: null, age: 100 }, live: false, busy: false }, 'The TV is on We can’t tell what’s showing.'],
    [{ reading: { on: 'off', app: null, age: 100 }, live: false, busy: false, keys: ['powerOn'] }, 'The TV is off'],
    [{ reading: { on: 'off', app: null, age: 100 }, live: false, busy: false, keys: [] }, 'The TV is off Turn it on with the TV remote.'],
    [{ reading: { on: 'otherInput', app: null, age: 100 }, live: false, busy: false, keys }, 'Something plugged in For the photos, tap More buttons, then TV menu.'],
    [{ reading: { on: 'otherInput', app: null, age: 100 }, live: false, busy: false, keys: [] }, 'Something plugged in Switch it back with the TV remote.'],
    [{ reading: { on: 'unreachable', app: null, age: null }, live: false, busy: false }, 'Can’t reach the TV Check that the TV is plugged in. This page keeps trying.'],
    [{ reading: { on: 'needsPairing', app: null, age: null }, live: false, busy: false }, 'Can’t reach the TV It has to be connected to Hafa TV again. Tell somebody who can manage.'],
    [{ reading: { on: 'hafaTV', app: null, age: 100 }, live: true, busy: true }, ''],
    [{ reading: { on: 'hafaTV', app: null, age: 5_001 }, live: true, busy: false }, 'Can’t see the TV right now Trying again. It shows here by itself.']
  ]
  const f = tvActionsPage()
  await setImmediate()
  assert.doesNotMatch(f.screen.main.textContent, /Jellyfin/, 'nobody is sent to another remote for it')

  for (const [patch, expected] of cases) {
    f.setTv(patch)
    f.screen.tick(1000)
    await setImmediate()
    assert.equal(tvOnNow(f.screen), expected)
    // The way back is there unless the photos are on, or the TV can’t show them at all.
    assert.equal(f.screen.buttonByKey('tv-return')?.textContent, ['app', 'web', 'vizioHome', 'unknown'].includes(patch.reading.on) ? 'Back to photos' : undefined, expected)
  }

  // Empty actions shows the exact section 11 / brief message.
  f.setTv({ reading: { on: 'hafaTV', app: null, age: 100 }, live: true, busy: false, actions: [] })
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  f.screen.buttonByKey('open-apps').fire('click')
  assert.match(f.screen.dialog.textContent, /No TV actions are ready yet\. Use the TV remote\./)
  f.screen.dialog.fire('cancel')

  // Old state (> 5 s old) or unavailable TV service shows exact notice while speed and message still work!
  f.setTv({ actions: ['return', 'YouTube'] })
  f.setAge(0)
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(5_001)
  f.setAvailable(false)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(tvOnNow(f.screen), "Can’t see the TV right now The TV controls aren’t working right now. Photos and messages still work.")

  assert.ok(f.screen.buttonByKey('open-message'), 'as the line says')

  // The message and the speed need no TV service.
  const home = tvPage()
  await setImmediate()
  await home.open('message')
  type(home, 'Dinner at 6')
  home.screen.dialog.querySelector('form').fire('submit')
  await setImmediate()
  assert.match(home.screen.dialog.textContent, /On the TV nowDinner at 6/)
  await home.open('speed')
  home.screen.button('30s').fire('click')
  home.screen.advance(600)
  home.screen.button('Save speed').fire('click')
  await setImmediate()
  assert.match(home.screen.dialog.textContent, /30 seconds per photo/)
  assert.equal(home.getState().seconds, 30)
})

test('TV page renders every refusal word and every outcome word including pauseEnded suffix', async () => {
  const refusals = [
    ['busy', 'The TV is busy. Try again in a few seconds.', { busy: true }],
    ['busy', 'The TV is busy. Try again in a few seconds.', { reading: { on: 'hafaTV', app: null, age: 10 }, actions: ['return', 'YouTube'], busy: false }],
    ['off', 'The TV is off. Turn it on with the TV remote.', { reading: { on: 'off', app: null, age: 10 }, busy: false }],
    ['otherInput', 'The TV is on another input. Switch it back with the TV remote.', { reading: { on: 'otherInput', app: null, age: 10 }, busy: false }],
    ['unreachable', "Can't reach the TV. Trying again.", { reading: { on: 'unreachable', app: null, age: null }, busy: false }],
    ['needsPairing', "The TV needs pairing again. That's done on the Mac mini.", { reading: { on: 'needsPairing', app: null, age: null }, busy: false }],
    ['alreadyOpen', 'YouTube is on already.', { reading: { on: 'app', app: 'YouTube', age: 10 }, live: false, busy: false }],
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
  const feedbackEl = () => ({ textContent: tvSaid(f.screen) })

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
    ['return', 'changed', true, 'The TV changed first. Nothing was sent. The photos come back from the TV’s own menu by themselves again.', { reading: { on: 'app', app: 'YouTube', age: 10 }, live: false, busy: false, last: null }],
    ['YouTube', 'opened', false, 'YouTube is open.', { reading: { on: 'app', app: 'YouTube', age: 10 }, live: false, busy: false }],
    ['return', 'alreadyLive', false, 'Hafa TV is on.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false }],
    ['return', 'throughHome', false, 'Going through Vizio Home. Hafa TV opens next.', { reading: { on: 'vizioHome', app: null, age: 10 }, live: false, busy: false }],
    ['YouTube', 'unconfirmed', false, 'Sent to the TV, not confirmed. Look at the TV before trying again.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: { id: (103).toString(16).padStart(32, '0'), what: 'YouTube', outcome: 'unconfirmed', pauseEnded: false, age: 10 } }],
    ['YouTube', 'changed', false, 'The TV changed first. Nothing was sent.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['YouTube', 'expired', false, 'That question ran out. Nothing was sent.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['YouTube', 'notSent', false, "Couldn't send it. Nothing was sent.", { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['YouTube', 'busy', false, 'The TV is busy. Try again in a few seconds.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: true, last: null }],
    ['YouTube', 'busy', false, 'The TV is busy. Try again in a few seconds.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['YouTube', 'mayHaveSent', false, 'This may have been sent. Look at the TV before trying again.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['return', 'changed', true, 'The TV changed first. Nothing was sent. The photos come back from the TV’s own menu by themselves again.', { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }],
    ['return', 'notSent', true, "Couldn't send it. Nothing was sent. The photos come back from the TV’s own menu by themselves again.", { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null }]
  ]
  for (let i = 0; i < outcomes.length; i++) {
    const [what, outcome, pauseEnded, expected, afterState] = outcomes[i]
    f.setTv({ reading: { on: what === 'return' ? 'vizioHome' : 'hafaTV', app: null, age: 10 }, live: what !== 'return', busy: false, actions: ['return', 'YouTube', 'Netflix'], last: null, pause: { left: 60_000 } })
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
  assert.equal(f3.screen.buttonByKey('tv-app:Hulu').getAttribute('aria-disabled'), 'true')
  assert.match(f3.screen.dialog.textContent, /The TV is busy\. Try again in a few seconds\./)
  assert.doesNotMatch(f3.screen.main.textContent, /Opening Disney\+…/)
  f3.setTv({
    busy: false,
    reading: { on: 'app', app: 'Disney+', age: 10 },
    last: { id: workId, what: 'Disney+', outcome: 'opened', pauseEnded: false, age: 1500 }
  })
  f3.screen.tick(1000)
  await setImmediate()
  assert.equal(tvOnNow(f3.screen), 'Disney+')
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
          available: true, stateAge: 200, 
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
  await ownerPage.openPause()
  assert.match(ownerPage.screen.main.textContent, /Stay in the TV’s own menu42 min left/)
  assert.match(ownerPage.screen.dialog.textContent, /Hafa TV won't come back by itself for 42 minutes\./)
  assert.ok(ownerPage.screen.buttonByKey('tv-pause:15'))
  assert.ok(ownerPage.screen.buttonByKey('tv-pause:240'))
  assert.equal(ownerPage.screen.buttonByKey('tv-resume').hidden, false)

  // Resume clears pause after server confirms.
  ownerPage.screen.advance(600)
  ownerPage.screen.buttonByKey('tv-resume').fire('click')
  await setImmediate()
  assert.equal(ownerPage.screen.calls.filter(c => c.path === '/api/tv/resume').length, 1)
  assert.equal(ownerPage.screen.dialog.open, false, 'it closes, as every sheet that saved')
  assert.equal(toastWords(ownerPage.screen), 'The photos come back from the TV’s own menu by themselves again.')
  assert.doesNotMatch(ownerPage.screen.document.body.textContent, /won't come back/)

  // Pause for 15 min sets pause after server confirms (after 1 s pause cooldown + 600 ms stability).
  ownerPage.screen.advance(1000)
  ownerPage.screen.tick(1000)
  await setImmediate()
  ownerPage.screen.advance(600)
  await ownerPage.openPause()
  assert.equal(ownerPage.screen.buttonByKey('tv-resume').hidden, true)
  ownerPage.screen.buttonByKey('tv-pause:15').fire('click')
  await setImmediate()
  assert.deepEqual(ownerPage.screen.calls.findLast(c => c.path === '/api/tv/pause').data, { minutes: 15 })
  assert.equal(ownerPage.screen.dialog.open, false)
  assert.equal(toastWords(ownerPage.screen), 'The TV can stay in its own menu for 15 minutes.')
  ownerPage.screen.advance(600)
  await ownerPage.openPause()
  assert.match(ownerPage.screen.dialog.textContent, /Hafa TV won't come back by itself for 15 minutes\./)

  // An owner makes them a member: the pause controls go at the next answer.
  ownerPage.screen.setAccess('member', 'tv-apps')
  ownerPage.screen.tick(1000)
  await setImmediate()
  assert.equal(ownerPage.screen.dialog.open, false)
  assert.equal(ownerPage.screen.location.pathname, '/', 'Settings aren’t for them any more')
  assert.equal(ownerPage.screen.buttonByKey('open-pause'), undefined)

  // Member sees pause status when paused, but never sees pause or resume buttons.
  const memberPage = tvActionsPage({
    role: { ...tablet, state: 'active' },
    tvState: { reading: { on: 'vizioHome', app: null, age: 100 }, live: false, pause: { left: 42 * 60_000 } }
  })
  await setImmediate()
  assert.match(memberPage.screen.main.textContent, /Hafa TV won't come back by itself for 42 minutes\./)
  assert.equal(memberPage.screen.buttonByKey('open-pause'), undefined)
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

  // Rule A never greys buttons out for the 600 ms stability window.
  assert.equal(Boolean(yt.disabled), false)
  assert.equal(yt.getAttribute('aria-disabled'), null)

  // Press starting before 600 ms (550 ms) is ignored even if held past 600 ms!
  yt._rect = { left: 10, top: 100, width: 100, height: 48 }
  f.screen.tick(1000)
  await setImmediate()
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

  f.screen.dialog.fire('cancel')

  // User scrolling does NOT reset the 600 ms timer.
  f.screen.scroll(250)
  ret._rect = { left: 10, top: 100 - 250, width: 100, height: 48 }
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  f.screen.scroll(400)
  ret._rect = { left: 10, top: 100 - 400, width: 100, height: 48 }
  ret.fire('pointerdown')
  ret.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/return').length, 1)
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

  // After 600 ms, Cancel works. Somebody who tapped it sees the page behind it, which hasn't moved, so it counts at once.
  f.screen.advance(50) // 600 ms since dialog opened
  cancelBtn.fire('pointerdown')
  cancelBtn.fire('click')
  assert.equal(f.screen.dialog.open, false)

  f.screen.advance(500)
  ret.fire('pointerdown')
  ret.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/return').length, 2)
  f.screen.advance(700)
  f.screen.button('Cancel', f.screen.dialog).fire('click')

  // Button moving on screen (not from scroll) resets its 600 ms timer.
  f.screen.advance(200)
  peacock._rect = { left: 10, top: 300 - 400, width: 100, height: 48 }
  f.screen.tick(1000) // triggers syncAll at pos 300
  await setImmediate()
  f.screen.advance(600)
  peacock._rect = { left: 10, top: 340 - 400, width: 100, height: 48 } // moved down 40 px!
  peacock.fire('pointerdown')
  peacock.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 0)

  // #12: Holding Enter (repeat: true) NEVER sends extra actions.
  f.setTv({ reading: { on: 'vizioHome', app: null, age: 10 }, live: false, busy: false, pause: { left: 60_000 } })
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
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/return').length, 3)
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, opensBefore)

  // Message Post button also obeys Rule A (ignored < 600 ms after its sheet opened, accepted at 600 ms).
  const home = tvPage()
  await setImmediate()
  await home.open('message')
  type(home, 'Hello TV')
  home.screen.dialog.fire('cancel')
  home.screen.buttonByKey('open-message').fire('click')
  await setImmediate()
  const postBtn = home.screen.button('Post')
  const form = home.screen.dialog.querySelector('form')
  const posted = () => home.screen.calls.filter(c => c.path === '/api/settings/message').length
  home.screen.advance(200)
  postBtn.fire('pointerdown')
  assert.equal(postBtn.fire('click'), true, 'so the form is not sent')
  assert.equal(posted(), 0)
  home.screen.advance(600)
  postBtn.fire('pointerdown')
  postBtn.fire('click')
  form.fire('submit')
  await setImmediate()
  assert.equal(posted(), 1)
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
    tvState: { reading: { on: 'vizioHome', app: null, age: 10 }, live: false },
    onTvRequest(path, data) {
      if (path === '/api/tv/return' && mode === 'alreadyLive') {
        return { ticket: { id: '1'.repeat(32), what: 'return', question: false, on: 'hafaTV', app: null, left: 15_000 } }
      }
      if (path === '/api/tv/go' && mode === 'alreadyLive') {
        f.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true })
        return { result: { id: data.ticket, what: 'return', outcome: 'alreadyLive', pauseEnded: false, age: 0 } }
      }
      if (path === '/api/tv/open' && mode === 'off') {
        f.setTv({ reading: { on: 'off', app: null, age: 10 }, live: false, busy: false })
        return { refused: 'off' }
      }
      if (path === '/api/tv/pause' && mode === 'unavail') {
        return { status: 503, error: 'tv-unavailable' }
      }
      if (path === '/api/tv/open' && mode === 'tooSoon') {
        return { refused: 'tooSoon' }
      }
    }
  })
  await setImmediate()
  const feedbackEl = () => ({ textContent: tvSaid(f.screen) })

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

  // 3. Pause "The TV service isn't answering..." cleared as soon as /api/tv answers available: true.
  const pauseErrorEl = () => f.screen.dialog.querySelectorAll('p').find(p => p.className?.includes('tv-pause-error'))
  mode = 'unavail'
  await f.openPause()
  f.screen.buttonByKey('tv-pause:15').fire('click')
  await setImmediate()
  assert.equal(pauseErrorEl().textContent, "The TV controls aren’t working right now. Photos and messages still work.")
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(pauseErrorEl().textContent, '')
  f.screen.dialog.fire('cancel')
  await goTo(f.screen, '/')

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
  const feedbackEl = () => ({ textContent: tvSaid(f.screen) })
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
  const feedbackEl = () => ({ textContent: tvSaid(f.screen) })
  const onNowEl = () => ({ textContent: tvOnNow(f.screen) })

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
  assert.doesNotMatch(f.screen.main.textContent, /Couldn't send it/)
  f.screen.advance(4000)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, '')

  // Other phone opens YouTube -> shows only "YouTube is on." in on-now, NOT "YouTube is open." in feedback.
  f.setTv({ reading: { on: 'app', app: 'YouTube', age: 10 }, live: false, busy: false, last: { id: '3'.repeat(32), what: 'YouTube', outcome: 'opened', pauseEnded: false, age: 20 } })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(onNowEl().textContent, 'YouTube')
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
  const onNowEl = () => ({ textContent: tvOnNow(f.screen) })
  assert.equal(f.screen.main.querySelector('.tv-now').dataset.state, 'waiting')

  // Poll sent, then 4500 ms pass before reply with stateAge 600 arrives -> total 5100 ms > 5000 ms -> unavailable!
  const d1 = Promise.withResolvers()
  held = d1.promise
  f.screen.tick(1000)
  f.screen.advance(4500)
  d1.resolve({
    available: true, stateAge: 600, 
    state: { reading: { on: 'hafaTV', app: null, age: 700 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: null, last: null }
  })
  await setImmediate()
  assert.equal(onNowEl().textContent, 'No photo from the TV yet It shows here when Hafa TV is on.') // One slow answer says nothing about the TV.

  // Poll sent, then 4200 ms pass before reply with stateAge 0 and reading.age 1000 arrives -> reading age 5200 > 5000 -> stale!
  const d2 = Promise.withResolvers()
  held = d2.promise
  f.screen.tick(1000)
  f.screen.advance(4200)
  d2.resolve({
    available: true, stateAge: 0, 
    state: { reading: { on: 'hafaTV', app: null, age: 1000 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: null, last: null }
  })
  await setImmediate()
  assert.equal(onNowEl().textContent, 'Can’t see the TV right now Trying again. It shows here by itself.')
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
  await f.openPause()
  const text = () => f.screen.document.body.textContent

  // 1. Start slow poll capturing unpaused state, then Pause 1 hour succeeds, then old poll resolves -> pause stays!
  const prePausePoll = Promise.withResolvers()
  holdPoll = prePausePoll.promise
  f.screen.tick(1000)
  f.screen.advance(600)
  f.screen.buttonByKey('tv-pause:60').fire('click')
  await setImmediate()
  assert.match(text(), /60 minutes\./)
  prePausePoll.resolve({
    available: true, stateAge: 0, 
    state: { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: null, last: null }
  })
  await setImmediate()
  assert.match(text(), /60 minutes\./)

  // 2. Start slow poll capturing paused state, then Resume succeeds, then old poll resolves -> stays unpaused!
  f.screen.advance(1000)
  f.screen.tick(1000)
  await setImmediate()
  const preResumePoll = Promise.withResolvers()
  holdPoll = preResumePoll.promise
  f.screen.tick(1000)
  f.screen.advance(600)
  f.screen.buttonByKey('tv-resume').fire('click')
  await setImmediate()
  assert.doesNotMatch(text(), /won't come back/)
  preResumePoll.resolve({
    available: true, stateAge: 0, 
    state: { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: { left: 3_600_000 }, last: null }
  })
  await setImmediate()
  assert.doesNotMatch(text(), /won't come back/)

  // 3. Start slow poll capturing pre-go state, then go returns working, then old poll resolves -> stays working!
  f.screen.dialog.fire('cancel')
  await goTo(f.screen, '/')
  const preGoPoll = Promise.withResolvers()
  holdPoll = preGoPoll.promise
  f.screen.tick(1000)
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.match(f.screen.main.textContent, /Opening YouTube…/)
  preGoPoll.resolve({
    available: true, stateAge: 0, 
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
  f.screen.tick(1000)
  await setImmediate()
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
  const feedbackEl = () => ({ textContent: tvSaid(f.screen) })
  const onNowEl = () => ({ textContent: tvOnNow(f.screen) })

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

  // #13: Control server down -> leaves out "Photos and messages still work", and doesn't blame the TV service.
  errMode = 'server-down'
  f.screen.advance(6_000)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(onNowEl().textContent, 'Can’t see the TV right now Can’t reach Hafa TV. Check that you’re on home Wi-Fi.')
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

  // 1. The tap on an app closes its sheet, and the focus is back at the way in, which stays usable meanwhile.
  const apps = () => f.screen.buttonByKey('open-apps')
  apps().focus()
  const dAsk = Promise.withResolvers()
  askHold = dAsk
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  assert.equal(f.screen.dialog.open, false)
  assert.equal(apps().getAttribute('aria-disabled'), null)
  assert.equal(f.screen.document.activeElement, apps())
  const yt = f.screen.buttonByKey('tv-app:YouTube')
  yt.focus()
  assert.equal(yt.getAttribute('aria-disabled'), 'true')
  assert.equal(Boolean(yt.disabled), false)
  dAsk.resolve({ refused: 'tooSoon' })
  await setImmediate()
  assert.equal(yt.getAttribute('aria-disabled'), null)
  assert.equal(f.screen.document.activeElement, yt)
  f.screen.dialog.fire('cancel')

  // 2. A choice in the pause sheet closes it, and the focus is back at the row that opened it.
  await f.openPause()
  const resume = f.screen.buttonByKey('tv-resume')
  resume.focus()
  resume.fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.screen.document.activeElement, f.screen.buttonByKey('open-pause'))
  await goTo(f.screen, '/')

  // 3. Stale reading and transient unavailable keep elements mounted with aria-disabled and preserve focus.
  f.screen.buttonByKey('tv-app:YouTube').focus()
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
  const depth = f.screen.history.length

  f.screen.advance(600)
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.history.length, depth + 1)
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
  assert.equal(f.screen.history.length, depth)
  assert.equal(f.screen.location.hash, '')

  // Escape also pops history cleanly.
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(f.screen.history.length, depth + 1)
  f.screen.dialog.fire('cancel')
  assert.equal(f.screen.history.length, depth)
  assert.equal(f.screen.location.hash, '')

  // Switch also pops history cleanly.
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(f.screen.history.length, depth + 1)
  f.screen.advance(600)
  f.screen.button('Switch', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(f.screen.history.length, depth)
  assert.equal(f.screen.location.hash, '')
})

test('TV rework 1 (#16, #17): status line writes once after YouTube closes, and working without daemon record says may have been sent', async () => {
  // #16: After YouTube opens and then closes, tvFeedback is cleared once and NOT rewritten on subsequent 1 s polls.
  const f1 = tvActionsPage()
  await setImmediate()
  const feedbackEl = f1.screen.main.querySelector('.tv-quiet')
  f1.screen.advance(600)
  f1.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  let writes = 0
  const { replaceChildren } = feedbackEl
  feedbackEl.replaceChildren = (...children) => { writes++; replaceChildren.apply(feedbackEl, children) }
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
  assert.equal(writes, 2)
  for (let i = 0; i < 5; i++) {
    f1.screen.tick(1000)
    await setImmediate()
  }
  assert.equal(feedbackEl.textContent, '')
  assert.equal(writes, 2)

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

test('TV rework 2 (#1): app grid uses rem clamped to 100% and wraps inside buttons so names never spill at 320 px 200% text', () => {
  const css = pageStyle('tv')
  const gridMatch = css.match(/\.tv-app-grid\s*\{([^}]*)\}/s)
  assert.ok(gridMatch, 'missing .tv-app-grid rule')
  assert.match(gridMatch[1], /minmax\(\s*min\(\s*100%\s*,\s*7\.5rem\s*\)\s*,\s*1fr\s*\)/)
  assert.doesNotMatch(gridMatch[1], /minmax\(\s*\d+px\s*,/)
  const btnMatch = css.match(/\.tv-app-button\s*\{([^}]*)\}/s)
  assert.ok(btnMatch, 'missing .tv-app-button rule')
  assert.match(btnMatch[1], /min-width:\s*0/)
  assert.match(btnMatch[1], /overflow-wrap:\s*break-word/, 'a word only breaks when it has no line of its own')
})

test('TV rework 2 (#2): failed ask shows transient message that stays 8 s across good readings', async () => {
  let failMode = null
  const f = tvActionsPage({
    onTvRequest(path) {
      if (path === '/api/tv/open' && failMode === 'tv-unavailable') {
        return { status: 503, error: 'tv-unavailable' }
      }
      if (path === '/api/tv/open' && failMode === 'network') {
        throw new TypeError('Load failed')
      }
    }
  })
  await setImmediate()
  const feedbackEl = () => ({ textContent: tvSaid(f.screen) })

  // 1. 503 tv-unavailable on ask -> "Couldn't send it. Nothing was sent." stays across a good reading 65 ms later, leaves at 8 s.
  failMode = 'tv-unavailable'
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, "Couldn't send it. Nothing was sent.")
  f.screen.advance(65)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, "Couldn't send it. Nothing was sent.")
  f.screen.advance(7934)
  assert.equal(feedbackEl().textContent, "Couldn't send it. Nothing was sent.")
  f.screen.advance(1)
  f.screen.tick(7935)
  assert.equal(feedbackEl().textContent, '')

  // 2. Network failure on ask -> "Couldn't reach Hafa TV. Nothing was sent." stays across a good reading 65 ms later, leaves at 8 s.
  f.screen.tick(1000)
  await setImmediate()
  failMode = 'network'
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, "Couldn't reach Hafa TV. Nothing was sent.")
  f.screen.advance(65)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, "Couldn't reach Hafa TV. Nothing was sent.")
  f.screen.advance(7934)
  assert.equal(feedbackEl().textContent, "Couldn't reach Hafa TV. Nothing was sent.")
  f.screen.advance(1)
  f.screen.tick(7935)
  assert.equal(feedbackEl().textContent, '')
})

test('TV rework 2 (#3): running message becomes Checking what happened when contact is lost and recovers when contact returns', async () => {
  let dropPolls = false
  let lastTicket = null
  const f = tvActionsPage({
    onTvRequest(path, data, { state }) {
      if (path === '/api/tv' && dropPolls) throw new TypeError('Load failed')
      if (path === '/api/tv/go') {
        lastTicket = data.ticket
        const result = { id: data.ticket, what: 'Netflix', outcome: 'working', pauseEnded: false, age: 0 }
        state.last = result
        state.busy = true
        return { result }
      }
    }
  })
  await setImmediate()
  const feedbackEl = () => ({ textContent: tvSaid(f.screen) })

  // Case A: TV service reports unavailable while "Opening Netflix…" is showing -> becomes "Checking what happened…", then recovers to opened.
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:Netflix').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Opening Netflix…')

  f.setAvailable(false)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Checking what happened…')

  f.setAvailable(true)
  f.setTv({
    busy: false,
    reading: { on: 'app', app: 'Netflix', age: 10 },
    live: false,
    last: { id: lastTicket, what: 'Netflix', outcome: 'opened', pauseEnded: false, age: 10 }
  })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Netflix is open.')

  // Case B: control server drops out past 5 s while "Opening Netflix…" is showing -> becomes "Checking what happened…", then recovers to mayHaveSent.
  f.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null })
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:Netflix').fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Opening Netflix…')

  dropPolls = true
  f.screen.advance(5_100)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'Checking what happened…')

  dropPolls = false
  f.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, last: null })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'This may have been sent. Look at the TV before trying again.')
})

test('TV rework 2 (#4): detail=0 click works on first try after earlier touch, and holding Space or Enter 2 s gives exactly one action', async () => {
  const f = tvActionsPage({
    tvState: { reading: { on: 'vizioHome', app: null, age: 100 }, live: false },
    onTvRequest(path, data) {
      if (path === '/api/tv/open') {
        return { refused: 'tooSoon' }
      }
      if (path === '/api/tv/return') {
        return { refused: 'tooSoon' }
      }
    }
  })
  await setImmediate()
  const yt = f.screen.buttonByKey('tv-app:YouTube')
  const nf = f.screen.buttonByKey('tv-app:Netflix')
  const ret = f.screen.buttonByKey('tv-return')

  // 1. Earlier touch on background (no click) followed by voice-control/screen-reader click (detail: 0) works on the FIRST try!
  f.screen.advance(600)
  f.screen.document.body.fire('pointerdown', { target: { closest: () => null } })
  f.screen.document.body.fire('pointerup')
  yt.fire('click', { detail: 0 })
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open' && c.data.app === 'YouTube').length, 1)

  // Also after a dragged-off touch on another button, detail: 0 click works on the FIRST try!
  f.screen.advance(600)
  nf.fire('pointerdown')
  nf.fire('pointerup')
  yt.fire('click', { detail: 0 })
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open' && c.data.app === 'YouTube').length, 2)

  // A detail: 0 click before 600 ms stability is still blocked.
  f.screen.advance(400)
  yt.fire('click', { detail: 0 })
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open' && c.data.app === 'YouTube').length, 2)

  // 2. Holding Space for 2 seconds on a ready button gives EXACTLY ONE action when released.
  f.screen.advance(600)
  const spaceDownPrevented = nf.fire('keydown', { key: ' ', repeat: false })
  assert.equal(spaceDownPrevented, false)
  for (let i = 0; i < 20; i++) {
    f.screen.advance(100)
    const repPrevented = nf.fire('keydown', { key: ' ', repeat: true })
    assert.equal(repPrevented, true)
    if (i === 9) {
      f.screen.tick(1000)
      await setImmediate()
    }
  }
  nf.fire('keyup', { key: ' ' })
  nf.fire('click', { detail: 0 })
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open' && c.data.app === 'Netflix').length, 1)

  // Holding Space starting before 600 ms ready for 2 seconds gives ZERO actions on release.
  f.screen.advance(200)
  const earlySpacePrevented = nf.fire('keydown', { key: ' ', repeat: false })
  assert.equal(earlySpacePrevented, true)
  for (let i = 0; i < 20; i++) {
    f.screen.advance(100)
    nf.fire('keydown', { key: ' ', repeat: true })
  }
  nf.fire('keyup', { key: ' ' })
  nf.fire('click', { detail: 0 })
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open' && c.data.app === 'Netflix').length, 1)

  // 3. Holding Enter for 2 seconds gives EXACTLY ONE action (even with repeat keydowns and stray detail=0 clicks).
  f.screen.advance(600)
  const enterDownPrevented = ret.fire('keydown', { key: 'Enter', repeat: false })
  assert.equal(enterDownPrevented, false)
  ret.fire('click', { detail: 0 })
  await setImmediate()
  for (let i = 0; i < 20; i++) {
    f.screen.advance(100)
    assert.equal(ret.fire('keydown', { key: 'Enter', repeat: true }), true)
    ret.fire('click', { detail: 0 })
  }
  ret.fire('keyup', { key: 'Enter' })
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/return').length, 1)
})

test('TV rework 2 (#5): held press on moved button, held press across TV off+on, are blocked, and a tap 400 ms after a result counts', async () => {
  const f = tvActionsPage()
  await setImmediate()
  const yt = f.screen.buttonByKey('tv-app:YouTube')
  const nf = f.screen.buttonByKey('tv-app:Netflix')

  // 1. Held press on a button that moves while held (tested at +0 ms to exercise !posMoved directly and at +100 ms).
  yt._rect = { left: 10, top: 100, width: 100, height: 48 }
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  yt.fire('pointerdown')
  yt._rect = { left: 10, top: 140, width: 100, height: 48 }
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 0)

  f.screen.advance(600)
  yt.fire('pointerdown')
  f.screen.advance(100)
  yt._rect = { left: 10, top: 180, width: 100, height: 48 }
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 0)

  // 2. Held press while the TV goes off and back on -> blocked even though button is enabled again at release (:493-497).
  f.screen.advance(600)
  yt.fire('pointerdown')
  f.setTv({ reading: { on: 'off', app: null, age: 10 }, live: false })
  f.screen.advance(1000)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(yt.getAttribute('aria-disabled'), 'true')
  f.setTv({ reading: { on: 'hafaTV', app: null, age: 10 }, live: true })
  f.screen.advance(1000)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(yt.getAttribute('aria-disabled'), null)
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 0)

  // 3. A button that was only off while the app opened, in its place, counts 400 ms after the result.
  f.screen.advance(600)
  yt.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 1)
  f.setTv({
    busy: false,
    reading: { on: 'app', app: 'YouTube', age: 10 },
    live: false,
    last: { ...f.getState().last, outcome: 'opened', age: 10 }
  })
  f.screen.advance(1000)
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(400)
  nf.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/open').length, 2)
  f.screen.advance(700)
  f.screen.button('Cancel', f.screen.dialog).fire('click')

  // 4. The pause sheet was opened to choose something, so a quick choice in it counts, also while an app opens.
  // (The second tap of the double tap that opened it doesn't: see "a normal tap in a sheet counts".)
  f.setTv({ busy: true, last: { ...f.getState().last, id: '9'.repeat(32), outcome: 'working' } })
  await goTo(f.screen, '/settings')
  f.screen.buttonByKey('open-pause').fire('click')
  await setImmediate()
  f.screen.advance(410)
  f.setTv({ busy: false })
  f.screen.buttonByKey('tv-pause:15').fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/pause').length, 1)
  assert.equal(f.screen.dialog.open, false)
})

test('TV rework 2 (#6): question opens with top in view and scrolling the dialog does not block tapping Switch', async () => {
  const f = tvActionsPage({
    tvState: { reading: { on: 'app', app: 'Netflix', age: 10 }, live: false }
  })
  await setImmediate()

  // Simulate dialog previously scrolled (or scrolled down by showModal focusing Cancel).
  f.screen.dialog.scrollTop = 160
  f.screen.dialog.scrollLeft = 20
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()

  assert.equal(f.screen.dialog.open, true)
  const cancelBtn = f.screen.button('Cancel', f.screen.dialog)
  const switchBtn = f.screen.button('Switch', f.screen.dialog)
  // First line of question is in view when opened (scrollTop/scrollLeft reset to 0 and Cancel focused with preventScroll).
  assert.equal(f.screen.dialog.scrollTop, 0)
  assert.equal(f.screen.dialog.scrollLeft, 0)
  assert.equal(cancelBtn.lastFocusOptions?.preventScroll, true)

  // Switch sits below the fold at top=620 while dialog is at scrollTop=0.
  switchBtn._rect = { left: 20, top: 620, width: 120, height: 48 }
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)

  // User scrolls the dialog down 180 px and right 24 px, shifting Switch's viewport rect accordingly, then taps immediately.
  f.screen.dialog.scrollTop = 180
  f.screen.dialog.scrollLeft = 24
  switchBtn._rect = { left: -4, top: 440, width: 120, height: 48 }
  switchBtn.fire('pointerdown')
  switchBtn.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/go').length, 1)
})

test('TV rework 2 (#7): pause and resume keep pause buttons off for 1 second before re-enabling', async () => {
  const f = tvActionsPage()
  await setImmediate()
  await f.openPause()
  const pause15 = f.screen.buttonByKey('tv-pause:15')
  const pause60 = f.screen.buttonByKey('tv-pause:60')
  const resume = f.screen.buttonByKey('tv-resume')
  const pauseErrorEl = () => f.screen.dialog.querySelectorAll('p').find(p => p.className?.includes('tv-pause-error'))

  // Tap 15 min -> succeeds, and ALL pause/resume buttons stay aria-disabled for 1 second.
  f.screen.advance(600)
  pause15.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/pause').length, 1)
  assert.equal(pause15.getAttribute('aria-disabled'), 'true')
  assert.equal(pause60.getAttribute('aria-disabled'), 'true')
  assert.equal(resume.getAttribute('aria-disabled'), 'true')

  // At +600 ms and +999 ms, pause buttons are still off -> second choice is ignored with no error.
  f.screen.advance(600)
  assert.equal(pause60.getAttribute('aria-disabled'), 'true')
  pause60.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/pause').length, 1)
  assert.equal(pauseErrorEl().textContent, '')

  f.screen.advance(399)
  pause60.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/pause').length, 1)

  // At +1000 ms, cooldown ends and buttons turn back on; after 600 ms stability, 1 hour works.
  f.screen.advance(1)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(pause60.getAttribute('aria-disabled'), null)
  assert.equal(resume.getAttribute('aria-disabled'), null)
  f.screen.advance(600)
  pause60.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/pause').length, 2)
  assert.deepEqual(f.screen.calls.findLast(c => c.path === '/api/tv/pause').data, { minutes: 60 })

  // Resume also keeps pause buttons off for 1 second.
  f.screen.advance(1000)
  f.screen.tick(1000)
  await setImmediate()
  f.screen.advance(600)
  resume.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/resume').length, 1)
  assert.equal(pause15.getAttribute('aria-disabled'), 'true')
  f.screen.advance(600)
  pause15.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/pause').length, 2)
  f.screen.advance(400)
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(pause15.getAttribute('aria-disabled'), null)
  f.screen.advance(600)
  pause15.fire('click')
  await setImmediate()
  assert.equal(f.screen.calls.filter(c => c.path === '/api/tv/pause').length, 3)
})

test('TV rework 2 (#8): 404 invalid-ticket after control server restart says question is no longer open', async () => {
  const f = tvActionsPage({
    tvState: { reading: { on: 'app', app: 'Netflix', age: 10 }, live: false },
    onTvRequest(path) {
      if (path === '/api/tv/go') return { status: 404, error: 'invalid-ticket' }
    }
  })
  await setImmediate()
  const feedbackEl = () => ({ textContent: tvSaid(f.screen) })

  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  f.screen.advance(600)
  f.screen.button('Switch', f.screen.dialog).fire('click')
  await setImmediate()
  assert.equal(feedbackEl().textContent, 'That question is no longer open. Nothing was sent.')
})

// --- Review page: a press, a picture and a list stay with the photo they came from ---

test('a Space press that began on one picture never decides the picture that replaced it', async () => {
  const a = reviewItem(1)
  const b = { ...a, version: 2 }
  const f = reviewHarness({ next: [a] })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 1)
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(2500)
  const approve = f.screen.buttonByKey('review-approve')
  approve.fire('keydown', { key: ' ', repeat: false })

  // The picture changes in Immich while Space is held, and the new one has been on screen long enough.
  f.setWaiting([b])
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, previewSrc(b))
  reviewStageImgs(f.screen)[0].fire('load')
  f.wait(2500)

  approve.fire('keyup', { key: ' ' })
  await setImmediate() // the browser runs microtasks before it clicks
  approve.fire('click', { detail: 0 })
  await setImmediate()
  assert.deepEqual(f.screen.calls.filter(c => c.path.endsWith('/approve')), [])

  // A fresh press works.
  approve.fire('keydown', { key: ' ', repeat: false })
  approve.fire('keyup', { key: ' ' })
  approve.fire('click', { detail: 0 })
  await setImmediate()
  assert.deepEqual(f.screen.calls.filter(c => c.path.endsWith('/approve')).map(c => c.path), ['/api/review/' + b.id + '/approve'])
})

test('a changed photo gets a new picture address', async () => {
  const p = reviewItem(1)
  const f = reviewHarness({ next: [p] })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 1)
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p.id + '/preview?v=1')
  f.setWaiting([{ ...p, version: 2 }])
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(reviewStageImgs(f.screen)[0].src, '/api/review/' + p.id + '/preview?v=2')
})

test('Undo stays in the banner when it can be tried again', async () => {
  for (const failure of ['busy', 'unreachable', 'gone']) {
    const [a, b] = [reviewItem(1), reviewItem(2)]
    let failing = true
    const f = reviewHarness({
      next: [a, b],
      onRequest(reqPath, _data, h) {
        if (reqPath === '/api/review/' + a.id + '/skip') {
          h.setWaiting([b])
          h.setRowState(a.id, { state: 'approving', version: 2, mine: false, waiting: false })
          return { status: 409, error: 'review-changed', current: { ...a, state: 'approving', version: 2, photo: null, mine: false } }
        }
        if (reqPath === '/api/review/' + a.id + '/back') {
          if (!failing) return { ...a, state: 'waiting', version: 3 }
          if (failure === 'busy') return { status: 503, error: 'photo-checking' }
          if (failure === 'gone') return { status: 404, error: 'not-found' }
          throw new TypeError('Load failed')
        }
      }
    })
    await setImmediate()
    assert.equal(leftToCheck(f.screen), 2)
    f.wait(700)
    f.screen.buttonByKey('review-skip').fire('click')
    await setImmediate()
    saidButton(f.screen).fire('click')
    await setImmediate()
    await setImmediate()
    const banner = saidOf(f.screen)
    const again = saidButton(f.screen)
    if (failure === 'gone') {
      assert.equal(again, undefined, failure)
      continue
    }
    assert.match(banner.textContent, /[Tt]ry again/, failure)
    assert.ok(again, failure)
    failing = false
    again.fire('click')
    await setImmediate()
    assert.equal(f.screen.calls.filter(c => c.path === '/api/review/' + a.id + '/back').length, 2, failure)
    assert.equal(banner.textContent, 'Undone.', failure)
  }
})

test('a lost Undo keeps the focus on Undo, so a second Enter never skips another photo', async () => {
  for (const recheck of ['answers', 'lost']) {
    const [a, b] = [reviewItem(1), reviewItem(2)]
    let lost = false
    const f = reviewHarness({
      next: [a, b],
      onRequest(reqPath, _data, h) {
        if (reqPath === '/api/review/' + a.id + '/skip') {
          h.setWaiting([b])
          h.setRowState(a.id, { state: 'approving', version: 2, mine: false, waiting: false })
          return { status: 409, error: 'review-changed', current: { ...a, state: 'approving', version: 2, photo: null, mine: false } }
        }
        if (reqPath === '/api/review/' + a.id + '/back') {
          lost = recheck === 'lost'
          throw new TypeError('Load failed')
        }
        if (lost && reqPath.startsWith('/api/review?')) throw new TypeError('Load failed')
      }
    })
    await setImmediate()
    assert.equal(leftToCheck(f.screen), 2)
    f.wait(700)
    f.screen.buttonByKey('review-skip').fire('click')
    await setImmediate()
    f.wait(700)
    for (const press of [1, 2]) {
      const undo = saidButton(f.screen)
      if (press === 1) undo.focus()
      assert.equal(f.screen.document.activeElement, undo, recheck + ' press ' + press)
      f.screen.document.activeElement.fire('click')
      await setImmediate()
      await setImmediate()
    }
    assert.equal(f.screen.document.activeElement, saidButton(f.screen), recheck)
    assert.equal(f.screen.calls.filter(c => c.path === '/api/review/' + a.id + '/back').length, 2, recheck)
    assert.deepEqual(f.screen.calls.filter(c => c.path === '/api/review/' + b.id + '/skip'), [], recheck)
  }
})

test('Hide can be tried again when its reply is lost and someone else approved the photo', async () => {
  const [a, b] = [reviewItem(1), reviewItem(2)]
  const photo = { id: 'f'.repeat(32), state: 'shown', version: 1 }
  const f = reviewHarness({
    next: [a, b],
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/' + a.id + '/skip') {
        h.setWaiting([b])
        return { status: 409, error: 'review-changed', current: { ...a, state: 'approved', version: 2, photo, mine: false } }
      }
      if (reqPath === '/api/photos/' + photo.id + '/hide') throw new TypeError('Load failed')
    }
  })
  await setImmediate()
  assert.equal(leftToCheck(f.screen), 2)
  f.wait(700)
  f.screen.buttonByKey('review-skip').fire('click')
  await setImmediate()
  assert.equal(saidButton(f.screen).textContent, 'Hide')
  for (const press of [1, 2]) {
    saidButton(f.screen).fire('click')
    await setImmediate()
    await setImmediate()
    assert.equal(saidButton(f.screen)?.textContent, 'Hide', 'press ' + press)
  }
  assert.equal(f.screen.calls.filter(c => c.path === '/api/photos/' + photo.id + '/hide').length, 2)
})

test('coming back to Skipped reloads the list even while the page is already checking', async () => {
  const [a, b] = [1, 2].map(n => reviewItem(n, { state: 'skipped', version: 2 }))
  let listed = [a]
  let hold = null
  const f = reviewHarness({
    onRequest(reqPath, _data, h) {
      if (reqPath === '/api/review/skipped') return { items: listed, next: null }
      if (hold && reqPath.startsWith('/api/review') && !reqPath.includes('skipped')) return hold.then(() => h.overviewPayload())
    }
  })
  await setImmediate()
  await openSkipped(f.screen)
  await setImmediate()
  let release
  hold = new Promise(resolve => { release = resolve })
  f.screen.tick(3000)
  await setImmediate()
  listed = [b, a]
  f.screen.event('visibilitychange')
  await setImmediate()
  assert.ok(f.screen.buttonByKey('skipped-back:' + b.id))
  release()
  hold = null
  await setImmediate()
})

test('a Skipped list read before Bring back finished never puts the photo back', async () => {
  const [a, b] = [1, 2].map(n => reviewItem(n, { state: 'skipped', version: 2 }))
  let hold = null
  let reads = 0
  const f = reviewHarness({
    skippedPages: [{ items: [a, b], next: null }],
    onRequest(reqPath) {
      if (reqPath !== '/api/review/skipped') return
      reads += 1
      if (hold) return hold.then(() => ({ items: [a, b], next: null }))
    }
  })
  await setImmediate()
  await openSkipped(f.screen)
  await setImmediate()
  await openCheck(f.screen)
  let release
  hold = new Promise(resolve => { release = resolve })
  await openSkipped(f.screen)
  await setImmediate()
  f.screen.buttonByKey('skipped-back:' + a.id).fire('click')
  await setImmediate()
  hold = null
  release()
  await setImmediate()
  await setImmediate()
  assert.equal(reads, 3, 'the old list is thrown away and read again')
  const section = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  assert.equal(section.querySelectorAll('article').length, 1)
  assert.ok(f.screen.buttonByKey('skipped-back:' + b.id))
})

test('Show more still reaches every skipped photo after more than a page of new ones', async () => {
  const skipped = (from, count) => Array.from({ length: count }, (_, i) => reviewItem(from + i, { state: 'skipped', version: 2 }))
  const old = skipped(500, 5)
  const fresh = skipped(100, 61)
  const cursor = '1798099200000-' + reviewUuid(159)
  let many = false
  const f = reviewHarness({
    onRequest(reqPath) {
      if (reqPath === '/api/review/skipped') return many ? { items: fresh.slice(0, 60), next: cursor } : { items: old, next: null }
      if (reqPath === '/api/review/skipped/' + cursor) return { items: [fresh[60], ...old], next: null }
    }
  })
  await setImmediate()
  await openSkipped(f.screen)
  await setImmediate()
  await openCheck(f.screen)
  many = true
  await openSkipped(f.screen)
  await setImmediate()
  f.screen.buttonByKey('review-skipped-more').fire('click')
  await setImmediate()
  const section = f.screen.main.querySelectorAll('section').find(s => s.className === 'review-skipped-section stack')
  assert.equal(section.querySelectorAll('article').length, 66)
  assert.ok(f.screen.buttonByKey('skipped-back:' + fresh[60].id))
})

// The Games page in front of a made-up game server that moves on by itself, and a made-up TV.
function gamesPage({ role = 'owner', rights = ['games'], place, configured = true, on, fake = {}, tv: tvOver = {}, storage, env } = {}) {
  let screen
  const games = fakeGames({ now: () => screen?.now ?? 0, ...fake })
  const tv = {
    reading: { on: 'hafaTV', app: null, age: 10 }, live: true, busy: false, actions: ['return', 'game', 'YouTube', 'Netflix'],
    pause: null, last: null, game: 'ready', ...tvOver
  }
  let tickets = 0
  const f = {
    games, tv, rights, down: false,
    get screen() { return screen },
    calls: path => screen.calls.filter(call => call.path === path),
    writes: () => screen.calls.filter(call => call.data !== undefined && call.path.startsWith('/api/games/') && !call.path.startsWith('/api/games/tv')).map(({ path, data }) => [path.slice(11), data]),
    get: key => screen.buttonByKey(key),
    inDialog: key => screen.dialog.querySelectorAll('[data-control]').find(item => item.dataset.control === key),
    text: () => shown(screen.main),
    said: () => screen.notice.textContent,
    link: () => screen.main.querySelectorAll('a').find(item => item.textContent === 'Play on this phone'),
    async tap(control) {
      assert.ok(control, 'nothing to tap')
      await screen.pass(700)
      press(control)
      await settle()
    },
    // The TV finishes what it was sent.
    finish(outcome, reading) {
      tv.busy = false
      tv.last = { ...tv.last, outcome }
      if (reading) Object.assign(tv, { reading: { app: null, age: 10, ...reading }, live: reading.on === 'hafaTV', game: reading.on === 'game' ? 'on' : 'ready' })
    }
  }
  const live = () => tv.reading.on === 'hafaTV' && tv.live
  const answers = {
    '/api/session': () => ({ id: role, name: 'Test ' + role, role, rights: f.rights, state: 'active', ...(place && { place }), ...(configured && { games: true }) }),
    '/api/games': () => ({
      configured: true, available: true, stateAge: 0, state: games.state(),
      guestUrl: 'https://games.example.test:8756/'
    }),
    '/api/games/tv': () => ({ available: true, stateAge: 0, state: structuredClone(tv) }),
    '/api/games/tv/return': () => ask('return'),
    '/api/tv/game': () => live() ? ask('game') : { refused: 'notLive' },
    '/api/games/tv/go': ({ ticket }) => {
      if (tv.last?.id !== ticket) Object.assign(tv, { busy: true, last: { id: ticket, what: ticket.split('-')[0], outcome: 'working', pauseEnded: false, age: 0 } })
      return { result: { ...tv.last } }
    }
  }
  const ask = what => ({ ticket: { id: what + '-' + ++tickets, what, question: !live(), on: tv.reading.on, app: tv.reading.app, left: 15_000 } })
  screen = page('/games', (path, data, number) => {
    const custom = on?.(path, data, f, number)
    if (custom !== undefined) return custom
    if (f.down) throw Error('offline')
    if (answers[path]) return answers[path](data)
    const { status, body } = games.handle(path.replace('/api/games/', ''), data)
    return status === 200 ? body : { status, ...body }
  }, storage, env)
  f.answer = (path, data) => answers[path](data)
  return f
}

// The words someone can see: nothing that's hidden.
function shown(element) {
  return element.hidden ? '' : element.text + element.children.map(shown).join(' ')
}

function press(control) {
  control.fire('pointerdown', { isPrimary: true })
  control.fire('pointerup', { isPrimary: true })
  control.fire('click', { detail: 1 })
}

async function settle() {
  for (let i = 0; i < 6; i++) await setImmediate()
}

async function openGames(options) {
  const f = gamesPage(options)
  await settle()
  return f
}

const chosenCard = f => f.games.list.filter(({ id }) => f.get('games-choose:' + id).getAttribute('aria-pressed') === 'true').map(({ id }) => id)
const optionKeys = f => f.screen.main.querySelectorAll('[data-control]').map(item => item.dataset.control).filter(key => key.startsWith('games-set:'))
const netflix = { reading: { on: 'app', app: 'Netflix', age: 10 }, live: false }

// A room of `count` players, playing `game` when one is named.
async function inRoom(f, count, game) {
  const room = f.games.openRoom(Array.from({ length: count }, (_, n) => player(n + 1)))
  if (game) {
    f.games.chosen = game
    assert.equal(f.games.handle('start', { game, room: room.id, stage: room.stage }).status, 200)
  }
  await f.screen.pass(1_000)
  return room
}

test('Games stays out of the links when it is not set up, and /games says so', async () => {
  const f = await openGames({ configured: false })
  assert.deepEqual(f.screen.links, ['/', '/photos'])
  assert.match(f.text(), /Games aren’t set up on this Hafa TV yet\./)
  await f.screen.pass(5_000)
  assert.deepEqual([f.calls('/api/games').length, f.calls('/api/games/tv').length], [0, 0])

  const g = await openGames()
  assert.deepEqual(g.screen.links, ['/', '/photos', '/games'])
})

test('twelve picture cards in three groups, the chosen one marked, its settings under it, and nothing marked before the server says so', async () => {
  let gate
  const f = await openGames({ on: path => path === '/api/games/choose' ? gate?.promise : undefined })
  const groups = f.screen.main.querySelectorAll('section').filter(item => item.className === 'games-group')
  assert.deepEqual(groups.map(item => item.querySelector('h2').textContent), ['Little kids', 'Everyone', 'Teens and adults'])
  assert.deepEqual(groups.map(item => item.querySelectorAll('button').map(card => card.dataset.control.slice(13))), [
    ['coconut', 'match', 'splash'], ['canoe', 'sumo', 'draw', 'charades', 'photo'], ['fake', 'imposter', 'likely', 'year']
  ])
  const pictures = f.screen.main.querySelectorAll('img')
  assert.deepEqual([pictures.length, pictures[0].src, pictures[0].alt], [12, '/game-icons/coconut.svg', ''])
  assert.deepEqual(chosenCard(f), ['match'])
  // One choice of cards is no choice, so there's no row for it.
  assert.deepEqual(optionKeys(f), ['short', 'normal', 'long'].map(value => 'games-set:length:' + value).concat('games-set:time:normal', 'games-set:time:relaxed'))
  assert.equal(f.get('games-set:length:normal').getAttribute('aria-pressed'), 'true')

  gate = Promise.withResolvers()
  await f.tap(f.get('games-choose:draw'))
  assert.deepEqual(chosenCard(f), ['match'])
  assert.ok(f.get('games-choose:draw').classes.has('games-waiting'))
  // Play is for the game just tapped, and doesn't wait for the answer: a quick tap on it counts.
  assert.equal(f.get('games-start').getAttribute('aria-disabled'), null)
  gate.resolve(f.games.handle('choose', { game: 'draw' }).body)
  await settle()
  assert.deepEqual(chosenCard(f), ['draw'])
  assert.ok(!f.get('games-choose:draw').classes.has('games-waiting'))
  assert.match(f.text(), /Turns One each Two each/)

  // A picture that can't be had is a letter, and the card still works.
  pictures[0].fire('error')
  assert.equal(f.get('games-choose:coconut').children[0].textContent, 'C')
})

test('a grey card says why in words, and too few players never stops someone choosing', async () => {
  const f = await openGames()
  const card = id => f.get('games-choose:' + id)
  f.games.game('photo').missing = 'photos'
  f.games.game('charades').missing = 'words'
  await f.screen.pass(1_000)
  // Nobody can have joined a room that isn't there.
  assert.ok(!card('sumo').classes.has('games-grey'))
  assert.match(card('sumo').textContent, /2 to 8 players/)

  await inRoom(f, 1)
  assert.ok(card('sumo').classes.has('games-grey'))
  assert.match(card('sumo').textContent, /Needs 2 players/)
  assert.match(card('fake').textContent, /Needs 3 players/)
  assert.match(card('photo').textContent, /Needs photos/)
  f.games.game('photo').short = { more: 3, what: 'photos of 3 more people' }
  await f.screen.pass(1_000)
  assert.match(card('photo').textContent, /Needs photos of 3 more people/)
  assert.match(card('charades').textContent, /Needs words/)
  assert.match(card('match').textContent, /1 to 8 players/)

  await f.tap(card('sumo'))
  assert.deepEqual(chosenCard(f), ['sumo'])
  assert.match(f.text(), /Crab Sumo needs 2 players\./)
  assert.equal(f.get('games-start').getAttribute('aria-disabled'), 'true')
  await f.tap(card('photo'))
  assert.deepEqual(f.writes(), [['choose', { game: 'sumo' }]], 'it isn’t chosen, and says what’s missing instead')
  assert.match(f.screen.dialog.textContent, /needs photos of 3 more people/)

  // More players change words on the cards and never their places.
  const order = f.games.list.map(({ id }) => card(id))
  f.games.room.players.push(player(2), player(3))
  await f.screen.pass(1_000)
  assert.ok(!card('sumo').classes.has('games-grey'))
  assert.deepEqual(f.games.list.map(({ id }) => card(id)), order)
  assert.deepEqual(f.screen.main.querySelectorAll('button').filter(item => item.className === 'games-card'), order)
})

test('a setting for a game someone else just changed away from stays with that game', async () => {
  const f = await openGames()
  await f.screen.pass(700)
  f.games.handle('choose', { game: 'draw' }) // between reading and tapping
  press(f.get('games-set:time:relaxed'))
  await settle()
  assert.deepEqual(f.writes(), [['set', { game: 'match', key: 'time', value: 'relaxed' }]])
  assert.equal(f.said(), 'Someone chose another game first. That setting was saved for Picture Match-Up.')
  assert.deepEqual(chosenCard(f), ['draw'])
  assert.equal(f.get('games-set:time:normal').getAttribute('aria-pressed'), 'true')

  // A server that refuses it instead gets its own words.
  const g = await openGames({ on: path => path === '/api/games/set' ? { status: 409, error: 'game-changed' } : undefined })
  await g.tap(g.get('games-set:time:relaxed'))
  assert.equal(g.said(), "Someone chose another game first. That setting wasn’t changed.")
})

test('Start names the game that was on the page, so nobody starts a game they did not see', async () => {
  const f = await openGames()
  const room = await inRoom(f, 2)
  await f.screen.pass(700)
  f.games.handle('choose', { game: 'draw' })
  press(f.get('games-start'))
  await settle()
  assert.deepEqual(f.writes(), [['start', { game: 'match', room: room.id, stage: 1 }]])
  assert.equal(room.status, 'lobby')
  assert.equal(f.said(), 'Someone chose another game first. Check the game, then start.')
  await f.tap(f.get('games-start'))
  assert.deepEqual([room.status, room.game], ['playing', 'draw'])
})

test('quick taps on settings go one after another, and the last tap on the same thing wins', async () => {
  const gates = []
  const f = await openGames({
    on(path, data, { games }) {
      if (path !== '/api/games/set') return undefined
      const gate = Promise.withResolvers()
      gates.push(() => gate.resolve(games.handle('set', data).body))
      return gate.promise
    }
  })
  await f.screen.pass(700)
  for (const key of ['length:short', 'length:normal', 'time:relaxed', 'length:long']) press(f.get('games-set:' + key))
  await settle()
  assert.equal(gates.length, 1)
  while (gates.length) {
    gates.shift()()
    await settle()
  }
  assert.deepEqual(f.writes().map(([, data]) => data.value), ['short', 'relaxed', 'long'])
  assert.deepEqual(['length:long', 'time:relaxed'].map(key => f.get('games-set:' + key).getAttribute('aria-pressed')), ['true', 'true'])
  assert.equal(f.get('games-start').getAttribute('aria-disabled'), null)
})

test('an answer that began before a tap never undoes it', async () => {
  let slow
  const f = await openGames({
    on(path, _data, { games }) {
      if (path !== '/api/games' || slow !== null) return undefined
      slow = Promise.withResolvers()
      slow.old = games.state()
      return slow.promise
    }
  })
  slow = null
  await f.screen.pass(1_000)
  assert.ok(slow)
  await f.tap(f.get('games-choose:draw'))
  slow.resolve({ configured: true, available: true, stateAge: 0, state: slow.old, guestUrl: null })
  await settle()
  assert.deepEqual(chosenCard(f), ['draw'])
})

test('when two writes overlap, the answer to the older one never replaces the newer one', async () => {
  const slow = Promise.withResolvers()
  const f = await openGames({ on: path => path === '/api/games/choose' ? slow.promise : undefined })
  await inRoom(f, 2, 'match')
  const old = f.games.state()
  await f.tap(f.get('games-choose:draw'))
  await f.tap(f.get('games-end'))
  await f.tap(f.inDialog('games-end-game-confirm'))
  const ended = () => f.get('games-start').textContent === 'Play' && !/Back to photos|Players/.test(f.text())
  assert.ok(ended())
  slow.resolve({ ...old, chosen: 'draw' })
  await settle()
  assert.ok(ended())
})

test('focus on a setting stays on that setting when the TV changes the game, or goes to the chosen card', async () => {
  const f = await openGames()
  f.get('games-set:length:short').focus()
  f.games.chosen = 'draw' // changed on the TV
  await f.screen.pass(1_000)
  assert.equal(f.screen.document.activeElement, f.get('games-set:length:once'))
  f.get('games-set:time:relaxed').focus()
  f.games.chosen = 'splash' // has no time to choose
  await f.screen.pass(1_000)
  assert.equal(f.screen.document.activeElement, f.get('games-choose:splash'))
})

// The screen as narrow as a phone's, for the parts that aren't the same there.
const phoneWide = { matchMedia: query => ({ matches: query.startsWith('(max-width'), addEventListener() {}, removeEventListener() {} }) }

test('on a phone the settings are in a sheet, that follows the game, saves each tap and gives the focus back', async () => {
  const f = await openGames({ env: phoneWide })
  const dialog = () => f.screen.dialog
  assert.match(f.text(), /Picture Match-Up Questions: 8 · Time: Normal *Change/)
  assert.deepEqual(optionKeys(f), [], 'not under the pictures as well')
  await f.tap(f.get('games-settings'))
  assert.equal(dialog().open, true)
  assert.equal(dialog().querySelector('h2').textContent, 'Picture Match-Up')
  await f.tap(f.inDialog('games-set:time:relaxed'))
  assert.deepEqual(f.writes(), [['set', { game: 'match', key: 'time', value: 'relaxed' }]])
  assert.equal(f.inDialog('games-set:time:relaxed').getAttribute('aria-pressed'), 'true')

  f.inDialog('games-set:length:short').focus()
  f.games.chosen = 'draw' // changed on the TV
  await f.screen.pass(1_000)
  assert.equal(dialog().querySelector('h2').textContent, 'Draw and Guess')
  assert.equal(f.screen.document.activeElement, f.inDialog('games-set:length:once'))
  await f.tap(f.inDialog('games-settings-done'))
  assert.equal(dialog().open, false)
  assert.equal(f.screen.document.activeElement, f.get('games-settings'))

  // Nothing to choose, or no games any more: the sheet goes.
  await f.tap(f.get('games-settings'))
  f.games.game('splash').options = []
  f.games.chosen = 'splash'
  await f.screen.pass(1_000)
  assert.equal(dialog().open, false)
  assert.equal(f.get('games-settings').hidden, true)

  // While a game is on there's no bar, so the next game's settings have a button of their own.
  await inRoom(f, 2, 'match')
  await f.tap(f.get('games-next-settings'))
  assert.equal(dialog().querySelector('h2').textContent, 'Picture Match-Up')
  await f.tap(f.inDialog('games-set:length:long'))
  assert.deepEqual(f.writes().at(-1), ['set', { game: 'match', key: 'length', value: 'long' }])
  assert.equal(f.games.room.status, 'playing')
})

test('the groups show one kind of game at a time, and what is chosen stays chosen', async () => {
  const f = await openGames()
  const seen = () => f.games.list.map(({ id }) => id).filter(id => !f.get('games-choose:' + id).parentElement.parentElement.hidden)
  assert.equal(seen().length, 12)
  f.get('segment:little').click()
  assert.deepEqual(seen(), ['coconut', 'match', 'splash'])
  f.get('segment:grown').click()
  assert.deepEqual(seen(), ['fake', 'imposter', 'likely', 'year'])
  await f.screen.pass(2_000)
  assert.equal(seen().length, 4, 'a new look keeps it')
  assert.match(f.text(), /Picture Match-Up/)
  assert.deepEqual([chosenCard(f), f.writes()], [['match'], []])
  f.get('segment:all').click()
  assert.equal(seen().length, 12)
})

test('a game server of another version asks for an update', async () => {
  const f = await openGames({
    on: path => path === '/api/games'
      ? { configured: true, available: false, outdated: true, state: null, guestUrl: null } : undefined
  })
  assert.match(f.text(), /Update Hafa TV to use games\./)
  assert.doesNotMatch(f.text(), /isn't answering|Little kids|Start on the TV/)
})

test('Start on the TV asks first, waits for Hafa TV, then opens the game, and never sends twice', async () => {
  const f = await openGames({ tv: netflix })
  await f.tap(f.get('games-start'))
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /Someone may be watching\. Switch the TV to a game, whatever is on now\?On now: Netflix/)
  assert.equal(f.calls('/api/games/tv/go').length, 0)

  const switchButton = f.inDialog('games-confirm-switch')
  await f.tap(switchButton)
  press(switchButton)
  await settle()
  assert.equal(f.screen.dialog.open, false)
  assert.deepEqual(f.calls('/api/games/tv/go').map(call => call.data.ticket), ['return-1'])
  assert.equal(f.said(), 'Opening on the TV…')

  f.finish('throughHome', { on: 'vizioHome' })
  await f.screen.pass(3_000)
  assert.equal(f.calls('/api/tv/game').length, 0)
  f.finish('throughHome', { on: 'hafaTV' })
  await f.screen.pass(1_000)
  assert.deepEqual(f.calls('/api/games/tv/go').map(call => call.data.ticket), ['return-1', 'game-2'])

  f.finish('opened', { on: 'game' })
  await f.screen.pass(1_000)
  assert.equal(f.said(), 'Games are on the TV now.')
  assert.equal(f.link().href, 'https://games.example.test:8756/')
  assert.equal(f.link().parentElement.hidden, false)
  assert.equal(f.screen.dialog.open, false)
})

test('a game ticket that needs a question is thrown away, because nobody was asked', async () => {
  const f = await openGames({
    on: path => path === '/api/tv/game'
      ? { ticket: { id: 'late', what: 'game', question: true, on: 'app', app: 'Netflix', left: 15_000 } } : undefined
  })
  await f.tap(f.get('games-start'))
  assert.equal(f.calls('/api/tv/game').length, 1)
  assert.equal(f.said(), 'The TV changed first. Nothing was sent.')
  await f.screen.pass(5_000)
  assert.equal(f.calls('/api/games/tv/go').length, 0)
})

test('a lost answer after Switch is asked about once and never more', async () => {
  const f = await openGames({
    tv: netflix,
    on(path) { if (path === '/api/games/tv/go') throw Error('offline') }
  })
  await f.tap(f.get('games-start'))
  await f.tap(f.inDialog('games-confirm-switch'))
  await f.screen.pass(10_000)
  assert.deepEqual(f.calls('/api/games/tv/go').map(call => call.data.ticket), ['return-1', 'return-1'])
  assert.equal(f.calls('/api/tv/game').length, 0)

  // While that second question is still out, looking at the TV again asks nothing more.
  const g = await openGames({
    tv: netflix,
    on(path) {
      if (path !== '/api/games/tv/go') return undefined
      if (g.calls(path).length === 1) throw Error('offline')
      return new Promise(() => {})
    }
  })
  await g.tap(g.get('games-start'))
  await g.tap(g.inDialog('games-confirm-switch'))
  await g.screen.pass(8_000)
  assert.equal(g.calls('/api/games/tv/go').length, 2)
})

test('an answer about Switch that comes after the TV already said how it went never starts the game twice', async () => {
  for (const outcome of ['alreadyLive', 'throughHome', 'lost']) {
    const slow = Promise.withResolvers()
    const f = await openGames({
      tv: netflix,
      on(path, data, { tv }) {
        if (path !== '/api/games/tv/go' || data.ticket !== 'return-1') return undefined
        Object.assign(tv, { busy: true, last: { id: 'return-1', what: 'return', outcome: 'working', pauseEnded: false, age: 0 } })
        return slow.promise
      }
    })
    await f.tap(f.get('games-start'))
    await f.tap(f.inDialog('games-confirm-switch'))
    f.finish('throughHome', { on: 'hafaTV' })
    await f.screen.pass(2_000)
    assert.deepEqual(f.calls('/api/games/tv/go').map(call => call.data.ticket), ['return-1', 'game-2'], outcome)

    if (outcome === 'lost') slow.reject(Error('offline'))
    else slow.resolve({ result: { ...f.tv.last, id: 'return-1', what: 'return', outcome } })
    await f.screen.pass(2_000)
    assert.equal(f.calls('/api/tv/game').length, 1, outcome)
    assert.equal(f.said(), 'Opening on the TV…', outcome)
    f.finish('opened', { on: 'game' })
    await f.screen.pass(1_000)
    assert.equal(f.said(), 'Games are on the TV now.', outcome)
  }
})

test('a start nobody hears back about gives up after 20 seconds and says to look at the TV', async () => {
  let silent = false
  const quiet = path => silent && path === '/api/games/tv' ? { available: false, state: null } : undefined
  const f = await openGames({ tv: netflix, on: quiet })
  await f.tap(f.get('games-start'))
  await f.tap(f.inDialog('games-confirm-switch'))
  silent = true
  await f.screen.pass(19_000)
  assert.equal(f.said(), 'Checking what happened…')
  await f.screen.pass(2_000)
  assert.equal(f.said(), 'This may have been sent. Look at the TV before trying again.')
  silent = false
  f.tv.busy = false
  await f.screen.pass(1_000)
  assert.equal(f.get('games-start').textContent, 'Play')
  assert.equal(f.calls('/api/games/tv/go').length, 1)

  // A slow TV that still says it's working gets more time.
  const g = await openGames({ tv: netflix })
  await g.tap(g.get('games-start'))
  await g.tap(g.inDialog('games-confirm-switch'))
  await g.screen.pass(40_000)
  assert.equal(g.said(), 'Opening on the TV…')
})

test('leaving the page at each step of Start on the TV throws the ticket away', async () => {
  // While the question is being fetched.
  let gate = Promise.withResolvers()
  const asking = await openGames({ tv: netflix, on: path => path === '/api/games/tv/return' ? gate.promise : undefined })
  await asking.tap(asking.get('games-start'))
  asking.screen.event('pagehide')
  gate.resolve({ ticket: { id: 'late', what: 'return', question: true, on: 'app', app: 'Netflix', left: 15_000 } })
  await settle()
  assert.ok(!asking.screen.dialog.open)

  // While the question is open.
  const open = await openGames({ tv: netflix })
  await open.tap(open.get('games-start'))
  assert.equal(open.screen.dialog.open, true)
  const switchButton = open.inDialog('games-confirm-switch')
  await open.screen.pass(700)
  open.screen.event('pagehide')
  assert.equal(open.screen.dialog.open, false)
  press(switchButton)
  await settle()
  assert.equal(open.calls('/api/games/tv/go').length, 0)

  // While waiting for Hafa TV.
  const waiting = await openGames({ tv: netflix })
  await waiting.tap(waiting.get('games-start'))
  await waiting.tap(waiting.inDialog('games-confirm-switch'))
  waiting.finish('throughHome', { on: 'vizioHome' })
  await waiting.screen.pass(1_000)
  waiting.screen.event('pagehide')
  waiting.finish('throughHome', { on: 'hafaTV' })
  await waiting.screen.pass(5_000)
  assert.equal(waiting.calls('/api/tv/game').length, 0)

  // While the game's ticket is being fetched.
  gate = Promise.withResolvers()
  const last = await openGames({ on: path => path === '/api/tv/game' ? gate.promise : undefined })
  await last.tap(last.get('games-start'))
  last.screen.event('pagehide')
  gate.resolve({ ticket: { id: 'late', what: 'game', question: false, on: 'hafaTV', app: null, left: 15_000 } })
  await settle()
  assert.equal(last.calls('/api/games/tv/go').length, 0)
})

test('Start on the TV stops when someone else uses the TV, when 45 seconds run out, and when it cannot return', async () => {
  async function waitForHafa() {
    const f = await openGames({ tv: netflix })
    await f.tap(f.get('games-start'))
    await f.tap(f.inDialog('games-confirm-switch'))
    f.finish('throughHome', { on: 'vizioHome' })
    await f.screen.pass(1_000)
    return f
  }
  const used = await waitForHafa()
  used.tv.reading = { on: 'app', app: 'YouTube', age: 10 }
  await used.screen.pass(1_000)
  assert.equal(used.said(), "Someone opened YouTube. Games weren’t started.")
  const slow = await waitForHafa()
  await slow.screen.pass(46_000)
  assert.equal(slow.said(), "Hafa TV didn’t come back in time. Try again once Hafa TV is on.")
  assert.deepEqual([used, slow].map(f => f.calls('/api/tv/game').length), [0, 0])

  const stuck = await openGames({ tv: { ...netflix, actions: ['game'] } })
  assert.match(stuck.text(), /Press Home on the TV remote first\./)
  await stuck.tap(stuck.get('games-start'))
  assert.equal(stuck.calls('/api/games/tv/return').length + stuck.calls('/api/tv/game').length, 0)
})

test('a button must hold still for 600 ms before it can be pressed, and a pinned one may stay while the page scrolls', async () => {
  // Its start is always refused, so the button stays.
  const f = await openGames({ on: path => path === '/api/games/start' ? { status: 409, error: 'not-now' } : undefined })
  await inRoom(f, 2) // Start on the TV became Start game
  const start = f.get('games-start')
  assert.equal(start.textContent, 'Play')
  f.screen.advance(599)
  press(start)
  await settle()
  assert.equal(f.writes().length, 0)

  // Scrolling moves the page past the bar. The bar stays under the finger, so it still works.
  await f.screen.pass(700)
  start._rect = { left: 10, top: 700, width: 300, height: 52 }
  await f.screen.pass(1_700)
  f.screen.scroll(240)
  press(start)
  await settle()
  assert.equal(f.writes().length, 1)

  // At the end of the page it leaves the bottom of the screen. Still for 600 ms since then is enough.
  await f.screen.pass(900)
  start._rect = { left: 10, top: 600, width: 300, height: 52 }
  f.screen.scroll(900)
  f.screen.event('scroll')
  f.screen.advance(600)
  assert.equal(start.textContent, 'Play')
  press(start)
  await settle()
  assert.equal(f.writes().length, 2)

  // One that isn't pinned moved, whatever moved it.
  await f.screen.pass(700)
  const end = f.get('games-end')
  end._rect = { left: 10, top: 300, width: 100, height: 48 }
  press(end)
  await settle()
  assert.ok(!f.screen.dialog.open)
  await f.tap(end)
  assert.equal(f.screen.dialog.open, true)
})

test('the page never shows anything about the games that is over 5 seconds old', async () => {
  let age = 4_000
  let answer = path => path === '/api/games' ? { configured: true, available: true, stateAge: age, state: f.games.state(), guestUrl: null } : undefined
  const f = gamesPage({ on: path => answer(path) })
  await settle()
  assert.match(f.text(), /Little kids/)
  age = 5_001
  await f.screen.pass(1_000)
  assert.doesNotMatch(f.text(), /isn't answering/)
  assert.match(f.text(), /Checking games…/)
  await f.tap(f.get('games-choose:draw')) // what's still there to see can't be acted on
  await f.tap(f.get('games-set:time:relaxed'))
  assert.equal(f.writes().length, 0)

  age = 0
  await f.screen.pass(1_000)
  answer = path => { if (path === '/api/games') throw Error('offline') }
  await f.screen.pass(4_000)
  assert.match(f.text(), /Little kids/)
  await f.screen.pass(2_000)
  assert.doesNotMatch(f.text(), /Little kids/)
  assert.match(f.text(), /Can’t reach Hafa TV\. Trying again\./)
})

test('End and Remove work however long the question is read while the game moves on', async () => {
  const f = await openGames()
  const room = await inRoom(f, 3, 'draw')
  await f.tap(f.get('games-remove:p3'))
  const before = room.stage
  await f.screen.pass(9_000)
  assert.ok(room.stage >= before + 2, 'the game should have moved on by itself')
  await f.tap(f.inDialog('games-remove-player-confirm'))
  assert.deepEqual(room.players.map(item => item.id), ['p1', 'p2'])
  assert.equal(f.said(), 'Guest 3 removed.')

  await f.tap(f.get('games-end'))
  await f.screen.pass(9_000)
  await f.tap(f.inDialog('games-end-game-confirm'))
  assert.equal(f.games.room, null)
  assert.equal(f.said(), 'The TV goes back to the photos.')
  assert.equal(f.screen.dialog.open, false)
  assert.deepEqual(f.writes(), [['remove', { room: room.id, playerId: 'p3' }], ['end', { room: room.id }]])
})

test('no message on the Games page moves what is below it', async () => {
  const css = pageStyle('games').replace(/\/\*[^]*?\*\//g, '')
  const rule = (selector, from = css) => {
    const start = from.indexOf('\n' + selector + ' {')
    assert.notEqual(start, -1, selector)
    return from.slice(start, from.indexOf('}', start))
  }
  // Messages are in the toast, which lies over the page and above the Start bar.
  assert.match(rule('#notice:not(:empty, .sr-only)', pageStyle('base')), /position: fixed;[^}]* bottom: calc\(var\(--dock\) \+ var\(--raise\)/)
  assert.match(css, /\.games-bar:not\(\[hidden\]\)\) \{ --raise: /)
  // Why Start is off. On a phone the bar is held at its bottom edge and the line comes on top, so Start stays put.
  // Beside the games it stands under Start, in room that's kept for it.
  const phone = css.slice(css.indexOf('@media (max-width: 69.99em) {'))
  assert.match(rule('  .games-bar', phone), /position: fixed;[^}]* bottom: var\(--dock\)/)
  assert.match(rule('  .games-bar > .games-start-hint', phone), /order: -1;/)
  assert.match(css.slice(css.indexOf('@media (min-width: 70em) {')), /\n  \.games-start-hint \{ min-height: 3em; \}/)

  const f = await openGames()
  const before = f.screen.main.querySelectorAll('p').length
  await f.tap(f.get('games-start'))
  f.finish('opened', { on: 'game' })
  f.games.openRoom()
  await f.screen.pass(1_000)
  assert.equal(f.said(), 'Games are on the TV now.')
  const during = f.screen.main.querySelectorAll('p').length
  await f.screen.pass(9_000)
  assert.equal(f.said(), '')
  assert.equal(f.screen.main.querySelectorAll('p').length, during)
  assert.ok(before)
  assert.doesNotMatch(f.text(), /Games are on the TV now/)
  const bar = f.get('games-start').parentElement
  assert.equal(bar.children.at(-1).className, 'games-start-others') // It stands beside Play.
  assert.equal(bar.parentElement.children.at(-1).className, 'details games-start-hint')
})

test('"Skipped." does not stay for the next game', async () => {
  const f = await openGames()
  const room = await inRoom(f, 2, 'match')
  await f.tap(f.get('games-skip'))
  assert.equal(f.said(), 'Skipped.')
  Object.assign(room, { status: 'results', stage: 9 })
  await f.screen.pass(1_000)
  await f.tap(f.get('games-start'))
  assert.equal(room.status, 'playing')
  assert.equal(f.said(), 'Picture Match-Up started.')
})

test('while Remove or End is on its way nothing on the question can be tapped, and it is sent once', async () => {
  for (const [ask, key, sending, command] of [
    ['games-remove:p2', 'games-remove-player', 'Removing…', 'remove'], ['games-end', 'games-end-game', 'Closing…', 'end']
  ]) {
    for (const refused of [false, true]) {
      const slow = Promise.withResolvers()
      const f = await openGames({ on: path => path === '/api/games/' + command ? slow.promise : undefined })
      await inRoom(f, 3, 'draw')
      const words = () => f.screen.dialog.textContent
      await f.tap(f.get(ask))
      const [cancel, confirm] = [f.inDialog(key + '-cancel'), f.inDialog(key + '-confirm')]
      await f.tap(confirm)
      assert.equal(confirm.textContent, sending)
      assert.deepEqual([cancel, confirm].map(item => item.getAttribute('aria-disabled')), ['true', 'true'])
      await f.tap(confirm)
      await f.tap(cancel)
      assert.equal(f.screen.event('keydown', { key: 'Escape' }), true)
      f.screen.dialog.fire('cancel')
      await f.tap(f.get(ask)) // Another question can't open either.
      assert.equal(f.screen.dialog.open, true)
      assert.match(words(), new RegExp(sending))
      assert.equal(f.writes().length, 1)

      slow.resolve(refused ? { status: 409, error: 'unknown-player' } : f.games.state())
      await settle()
      assert.equal(f.screen.dialog.open, false)
      assert.equal(f.said(), refused ? 'That player already left.' : command === 'end' ? 'The TV goes back to the photos.' : 'Guest 2 removed.')
      await f.tap(f.get(ask))
      assert.equal(f.screen.dialog.open, true)
      f.screen.dialog.fire('cancel')
      assert.equal(f.screen.dialog.open, false, 'Escape works again')
    }
  }
})

test('a second tap on a slow Start or Skip sends nothing more', async () => {
  for (const command of ['start', 'skip']) {
    const slow = Promise.withResolvers()
    const f = await openGames({ on: path => path === '/api/games/' + command ? slow.promise : undefined })
    await inRoom(f, 2, command === 'skip' ? 'draw' : undefined)
    await f.tap(f.get('games-' + command))
    await f.tap(f.get('games-' + command))
    assert.equal(f.writes().length, 1, command)
    slow.resolve(f.games.state())
    await settle()
    await f.tap(f.get('games-' + command))
    assert.equal(f.writes().length, 2, command)
  }
})

test('a tap on a message closes it and never reaches what it covers', async () => {
  assert.match(pageStyle('base'), /\n\.toast-shade \{[^}]*pointer-events: auto;/)
  const f = await openGames({ env: { repeats: true } }) // real time for a 600 ms timer
  await inRoom(f, 2, 'match')
  const { notice } = f.screen
  const shade = f.screen.document.body.children.find(item => item.className === 'toast-shade')
  const skip = async () => {
    await f.tap(f.get('games-skip'))
    assert.equal(f.said(), 'Skipped.')
  }
  await skip()
  notice._rect = { left: 4, top: 8, width: 210, height: 61 }
  const before = f.writes().length
  notice.fire('click')
  assert.equal(f.said(), '')
  // The place it had catches the second tap of a double tap, and one aimed at a message that just faded.
  assert.deepEqual([shade.hidden, shade.style.width, shade.style.height], [false, '210px', '61px'])
  await f.screen.pass(500)
  assert.equal(shade.hidden, false)
  await f.screen.pass(100)
  assert.equal(shade.hidden, true)
  assert.equal(f.writes().length, before)

  await skip()
  await f.screen.pass(8_000)
  assert.deepEqual([f.said(), shade.hidden], ['', false])
  await f.screen.pass(600)
  assert.equal(shade.hidden, true)
})

test('after your own Start the page says which game started and goes to the top, and only then', async () => {
  const f = await openGames()
  const room = await inRoom(f, 3)
  f.screen.scroll(900)
  await f.tap(f.get('games-choose:fake'))
  assert.equal(f.screen.scrollY, 900)
  await f.tap(f.get('games-start'))
  assert.deepEqual([room.status, f.said(), f.screen.scrollY], ['playing', 'Fake Answer started.', 0])

  // Somebody else's start, or one that was refused, leaves the page where it is.
  const g = await openGames({ on: path => path === '/api/games/start' ? { status: 409, error: 'needs-players' } : undefined })
  const other = await inRoom(g, 3)
  g.screen.scroll(900)
  await g.tap(g.get('games-start'))
  assert.deepEqual([g.said(), g.screen.scrollY], ['Picture Match-Up needs 1 player.', 900])
  g.games.handle('start', { game: 'match', room: other.id, stage: other.stage })
  await g.screen.pass(1_000)
  assert.equal(g.screen.scrollY, 900)
  assert.doesNotMatch(g.text(), /started/)
})

test('an error goes away when the room appears or changes, or the service is back', async () => {
  // Two owners start at once: the TV is busy with the other one's start.
  const busy = await openGames({ on: path => path === '/api/tv/game' ? { refused: 'busy' } : undefined })
  await busy.tap(busy.get('games-start'))
  assert.equal(busy.said(), 'Opening on the TV…')
  for (let i = 0; i < 8; i++) await busy.screen.pass(1_000)
  assert.equal(busy.calls('/api/tv/game').length, 4, 'it asks a few times, not all at once')
  assert.equal(busy.said(), 'The TV is busy. Try again in a few seconds.')
  await busy.screen.pass(1_000)
  assert.equal(busy.said(), 'The TV is busy. Try again in a few seconds.')
  busy.games.openRoom()
  await busy.screen.pass(1_000)
  assert.equal(busy.said(), '')

  // What a refusal was about shows with the next look. That one doesn't end it. A later change does.
  const late = await openGames({ on: path => path === '/api/games/start' ? { status: 409, error: 'stage-changed' } : undefined })
  const room = await inRoom(late, 2)
  await late.screen.pass(600)
  Object.assign(room, { status: 'playing', game: 'match', stage: 2 })
  press(late.get('games-start'))
  await settle()
  await late.screen.pass(2_000)
  assert.equal(late.said(), 'The game moved on before that tap arrived.')
  Object.assign(room, { status: 'results', stage: 3 })
  await late.screen.pass(1_000)
  assert.equal(late.said(), '')

  const nothing = { configured: true, available: false, state: null, guestUrl: null }
  for (const [down, words] of [
    [path => path === '/api/games' ? nothing : { status: 503, error: 'games-unavailable' }, /^The games service isn’t answering\./],
    [() => { throw TypeError('Load failed') }, /^Can’t reach Hafa TV\. .*This may not have gone through\.$/]
  ]) {
    let away = false
    const f = await openGames({ on: path => away ? down(path) : undefined })
    await inRoom(f, 2)
    await f.screen.pass(600)
    away = true
    press(f.get('games-choose:draw'))
    await settle()
    assert.match(f.said(), words)
    await f.screen.pass(2_000)
    assert.match(f.said(), words)
    away = false
    await f.screen.pass(1_000)
    assert.equal(f.said(), 'Hafa TV is back. Check the game, then try again.')
  }
})

test('the lobby says how phones come in once', async () => {
  const f = await openGames()
  await f.tap(f.get('games-start'))
  f.finish('opened', { on: 'game' })
  f.games.openRoom()
  await f.screen.pass(1_000)
  assert.equal(f.said(), 'Games are on the TV now.')
  assert.match(f.text(), /No players yet\./)
  assert.match(f.text(), /Somebody needs to join first\./)
  assert.equal(f.text().match(/camera at the TV/g).length, 1)
})

// A control server that remembers numbered changes, in front of a TV service that remembers its tickets.
function numberedTv() {
  const answers = new Map()
  const seen = []
  const lose = new Map() // path -> how the next tries go: 'before' never arrives, 'after' loses the answer
  return {
    seen, lose,
    on(path, data, f, number) {
      if (path !== '/api/tv/game' && !path.startsWith('/api/games/tv/')) return undefined
      seen.push([path, data.ticket, number])
      const way = lose.get(path)?.shift()
      if (way === 'before') throw TypeError('Load failed')
      if (!answers.has(number)) answers.set(number, f.answer(path, data))
      if (way === 'after') throw TypeError('Load failed')
      return answers.get(number)
    }
  }
}

test('Start on the TV happens once when its answers get lost, with its ticket and the number of each change', async () => {
  for (const path of ['/api/games/tv/return', '/api/games/tv/go', '/api/tv/game']) {
    for (const ways of [['before'], ['after'], ['after', 'before'], ['after', 'after', 'after'], ['after', 'after', 'after', 'after']]) {
      const name = path + ' ' + ways
      const server = numberedTv()
      const sent = []
      const f = await openGames({ tv: netflix, on: server.on, env: { repeats: true } })
      const { tv } = f
      let { last } = tv
      Object.defineProperty(tv, 'last', { enumerable: true, get: () => last, set(value) { if (value?.id !== last?.id) sent.push(value.id); last = value } })
      server.lose.set(path, [...ways])
      const asked = () => server.seen.filter(([what]) => what === path)
      const goOn = async (ms = 11_000) => { await f.screen.pass(ms); await settle() }

      await f.tap(f.get('games-start'))
      await goOn()
      if (path === '/api/games/tv/return' && ways.length === 4) {
        // Four tries without an answer: only asking was lost, so nothing was sent.
        assert.deepEqual([asked().length, sent], [4, []], name)
        continue
      }
      await f.tap(f.inDialog('games-confirm-switch'))
      await goOn()
      f.finish('throughHome', { on: 'hafaTV' })
      await goOn()
      await goOn()
      if (path === '/api/tv/game' && ways.length === 4) {
        assert.deepEqual([asked().length, sent], [4, ['return-1']], name)
        continue
      }
      f.finish('opened', { on: 'game' })
      f.games.openRoom()
      await goOn(2_000)
      assert.deepEqual(sent, ['return-1', 'game-2'], name)
      assert.equal(f.said(), 'Games are on the TV now.', name)
      // Each try of one change has the same number, and every other change its own.
      const tries = asked().slice(0, Math.min(ways.length + 1, 4))
      assert.equal(new Set(tries.map(([, , number]) => number)).size, 1, name)
      assert.equal(new Set(server.seen.map(([what, ticket, number]) => what + ticket + number)).size,
        new Set(server.seen.map(([, , number]) => number)).size, name)
    }
  }
})

test('an answer that took several tries never puts back how the game was before', async () => {
  let losing = true
  let answer
  const f = await openGames({
    env: { repeats: true },
    on(path, data, { games }) {
      if (path !== '/api/games/choose') return undefined
      answer ??= games.handle('choose', data).body
      if (losing) throw TypeError('Load failed')
      return answer // the one from the first try, as the server remembers it
    }
  })
  await inRoom(f, 2)
  await f.tap(f.get('games-choose:draw'))
  losing = false
  f.games.chosen = 'sumo' // somebody else, right after
  await f.screen.pass(500)
  const shownNow = []
  for (let i = 0; i < 4; i++) {
    await f.screen.pass(300)
    await settle()
    shownNow.push(...chosenCard(f))
  }
  assert.deepEqual(new Set(shownNow), new Set(['sumo']))
  assert.equal(f.writes().length, 2)
})

test('Skip is about the turn on the page, so a late one skips nothing', async () => {
  const f = await openGames({ fake: { moveMs: 60_000 } })
  const room = await inRoom(f, 2, 'draw')
  await f.screen.pass(700)
  room.stage += 1 // the next turn began, and the page hasn't seen it yet
  press(f.get('games-skip'))
  await settle()
  assert.deepEqual(f.writes(), [['skip', { room: room.id, stage: 2 }]])
  assert.equal(room.stage, 3)
  assert.equal(f.said(), 'The game moved on before that tap arrived.')
  await f.tap(f.get('games-skip'))
  assert.equal(room.stage, 4)
  assert.equal(f.said(), 'Skipped.')
})

test('an open question goes away when its room or its player does', async () => {
  const f = await openGames()
  const room = await inRoom(f, 2, 'draw')
  await f.tap(f.get('games-remove:p1'))
  const confirm = f.inDialog('games-remove-player-confirm')
  assert.equal(f.screen.dialog.open, true)

  // That room ends, and the next one has a new p1 in it.
  const next = f.games.openRoom([player(1, { name: 'Somebody else' })])
  await f.screen.pass(1_000)
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.said(), 'That game already ended.')
  await f.tap(confirm)
  assert.deepEqual([next.players.length, f.writes().length], [1, 0])

  await f.tap(f.get('games-remove:p1'))
  next.players = [player(2)]
  await f.screen.pass(1_000)
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.said(), 'That player already left.')

  await f.tap(f.get('games-end'))
  f.games.closeRoom()
  await f.screen.pass(1_000)
  assert.equal(f.screen.dialog.open, false)
  assert.notEqual(room.id, next.id)
})

test('an open question goes away when the games do: not answering, another version, or not set up any more', async () => {
  const nothing = { configured: true, available: false, state: null, guestUrl: null }
  for (const [answer, words] of [
    [nothing, /The games service isn’t answering\./],
    [{ ...nothing, outdated: true }, /Update Hafa TV to use games\./],
    [{ ...nothing, configured: false }, /Games aren’t set up/]
  ]) {
    for (const [ask, sure] of [['games-end', 'games-end-game-confirm'], ['games-remove:p1', 'games-remove-player-confirm']]) {
      let gone = false
      const f = await openGames({ on: path => gone && path === '/api/games' ? answer : undefined })
      await inRoom(f, 2, 'draw')
      await f.tap(f.get(ask))
      const confirm = f.inDialog(sure)
      assert.equal(f.screen.dialog.open, true)
      gone = true
      await f.screen.pass(1_000)
      assert.equal(f.screen.dialog.open, false)
      assert.match(f.text(), words)
      await f.tap(confirm)
      assert.equal(f.writes().length, 0)
    }
  }
})

test('"Games are on the TV now" goes away when the room ends somewhere else', async () => {
  const f = await openGames()
  await f.tap(f.get('games-start'))
  f.finish('opened', { on: 'game' })
  f.games.openRoom()
  await f.screen.pass(1_000)
  assert.equal(f.said(), 'Games are on the TV now.')
  f.games.closeRoom()
  await f.screen.pass(1_000)
  assert.equal(f.said(), '')
  assert.doesNotMatch(f.text(), /camera at the TV|Play on this phone/)
})

test('a room that ended and began again between reading and tapping is left alone', async () => {
  for (const [button, confirm] of [['games-remove:p1', 'games-remove-player-confirm'], ['games-end', 'games-end-game-confirm']]) {
    const f = await openGames()
    const room = await inRoom(f, 1)
    await f.tap(f.get(button))
    await f.screen.pass(700)
    const next = f.games.openRoom([player(1, { name: 'Somebody else' })])
    press(f.inDialog(confirm)) // before the page has looked again
    await settle()
    assert.equal(f.writes()[0][1].room, room.id)
    assert.deepEqual([f.games.room, next.players.length], [next, 1])
    assert.equal(f.said(), 'That game already ended.')
    assert.equal(f.screen.dialog.open, false)
  }
  // Start and Skip too, although the new room is at the very same stage.
  const f = await openGames()
  await inRoom(f, 2)
  await f.screen.pass(700)
  const next = f.games.openRoom([player(1), player(2)])
  press(f.get('games-start'))
  await settle()
  assert.equal(next.status, 'lobby')

  // A finger that was already down on Remove when the rooms changed over removes nobody.
  await f.screen.pass(1_000)
  const remove = f.get('games-remove:p1')
  await f.screen.pass(700)
  remove.fire('pointerdown', { isPrimary: true })
  f.games.openRoom([player(1, { name: 'Somebody else' })])
  await f.screen.pass(1_000)
  remove.fire('pointerup', { isPrimary: true })
  remove.fire('click', { detail: 1 })
  assert.ok(!f.screen.dialog.open)
})

test('right after a game ends the page looks at the TV before it says anything about it', async () => {
  let gate = null
  const f = await openGames({ on: path => path === '/api/games/tv' ? gate?.promise : undefined })
  await inRoom(f, 2, 'draw')
  Object.assign(f.tv, { reading: { on: 'game', app: null, age: 10 }, live: false, game: 'on' })
  await f.screen.pass(30_000)
  const looks = f.calls('/api/games/tv').length
  gate = Promise.withResolvers()
  await f.tap(f.get('games-end'))
  await f.tap(f.inDialog('games-end-game-confirm'))
  assert.equal(f.calls('/api/games/tv').length, looks + 1)
  assert.equal(f.get('games-start').textContent, 'Play')
  assert.doesNotMatch(f.text(), /isn’t answering|camera at the TV|Play on this phone/)

  gate.resolve({ available: true, stateAge: 0, state: structuredClone(f.tv) })
  gate = null
  await settle()
  // A tap on Play already counts. It waits for the TV, and says so.
  await f.tap(f.get('games-start'))
  assert.equal(f.said(), 'The last game is closing on the TV…')
  assert.equal(f.calls('/api/games/tv/return').length + f.calls('/api/tv/game').length, 0)
  Object.assign(f.tv, { reading: { on: 'hafaTV', app: null, age: 10 }, live: true, game: 'ready' })
  await f.screen.pass(1_000)
  assert.equal(f.calls('/api/tv/game').length, 1)
  assert.equal(f.said(), 'Opening on the TV…')
})

test('Play waits for a TV that is busy, takes a left-behind game page away itself, and gives up after a while', async () => {
  const busy = await openGames({ tv: { busy: true } })
  assert.equal(busy.get('games-start').getAttribute('aria-disabled'), null)
  await busy.tap(busy.get('games-start'))
  assert.equal(busy.said(), 'Opening on the TV…')
  busy.tv.busy = false
  await busy.screen.pass(1_000)
  assert.equal(busy.calls('/api/tv/game').length, 1)

  const left = await openGames({ tv: { reading: { on: 'game', app: null, age: 10 }, live: false } })
  await left.tap(left.get('games-start'))
  assert.equal(left.calls('/api/games/tv/return').length, 1)
  assert.equal(left.screen.dialog.open ?? false, false) // Nothing is on that anybody could lose.
  left.finish('throughHome', { on: 'hafaTV' })
  await left.screen.pass(2_000)
  assert.equal(left.calls('/api/tv/game').length, 1)

  const stuck = await openGames({ tv: { reading: { on: 'game', app: null, age: 10 }, live: false, game: 'on' } })
  await stuck.tap(stuck.get('games-start'))
  await stuck.screen.pass(26_000)
  assert.equal(stuck.calls('/api/games/tv/return').length + stuck.calls('/api/tv/game').length, 0)
  assert.match(stuck.said(), /Try again in a few seconds/)
  assert.equal(stuck.get('games-start').getAttribute('aria-disabled'), null)
})

test('after Return the old game page is not taken for the new game, however long the TV still reports it', async () => {
  const f = await openGames({ tv: { reading: { on: 'game', app: null, age: 10 }, live: false },
    on: (path, data, f) => path === '/api/games' ? { ...f.answer(path), passes: true, seat: null } : undefined })
  await f.tap(f.get('games-start'))
  f.finish('throughHome')
  await f.screen.pass(12_000)
  assert.equal(f.said(), 'Opening on the TV…')
  assert.equal(f.calls('/api/tv/game').length, 0)
  Object.assign(f.tv, { reading: { on: 'hafaTV', app: null, age: 10 }, live: true })
  await f.screen.pass(1_000)
  assert.equal(f.calls('/api/tv/game').length, 1)

  // A page that shows up later is a new game: somebody took the remote.
  const remote = await openGames({ tv: { reading: { on: 'game', app: null, age: 10 }, live: false } })
  await remote.tap(remote.get('games-start'))
  remote.finish('throughHome')
  await remote.screen.pass(1_000)
  Object.assign(remote.tv, { reading: { on: 'web', app: null, age: 10 } })
  await remote.screen.pass(1_000)
  Object.assign(remote.tv, { reading: { on: 'game', app: null, age: 10 } })
  await remote.screen.pass(1_000)
  assert.equal(remote.said(), 'Games are on the TV now.')
})

test('after an opening nobody confirmed, Play looks at the TV again before it asks again', async () => {
  const f = await openGames()
  await f.tap(f.get('games-start'))
  assert.equal(f.calls('/api/tv/game').length, 1)
  // The TV service's own look at the TV is older than its answer.
  f.finish('unconfirmed', { on: 'hafaTV', age: 3_000 })
  await f.screen.pass(1_500)
  assert.equal(f.calls('/api/tv/game').length + f.calls('/api/games/tv/return').length, 1)
  Object.assign(f.tv, { reading: { on: 'game', app: null, age: 10 }, live: false })
  await f.screen.pass(1_500)
  assert.deepEqual([f.calls('/api/tv/game').length, f.calls('/api/games/tv/return').length], [1, 1])
})

test('Play right after choosing a game counts, however quick', async () => {
  const slow = Promise.withResolvers()
  const f = await openGames({ on: path => path === '/api/games/choose' ? slow.promise : undefined })
  await f.screen.pass(700)
  press(f.get('games-choose:canoe'))
  press(f.get('games-start'))
  await settle()
  assert.equal(f.get('games-start').textContent, 'Opening on the TV…')
  assert.equal(f.calls('/api/tv/game').length, 1)
  press(f.get('games-start')) // The second tap of a double tap.
  await settle()
  assert.equal(f.calls('/api/tv/game').length, 1)
})

test('with passes, whoever reads the page counts as a player and nobody hears that everyone is away', async () => {
  const f = await openGames({ on: (path, data, f) => path === '/api/games' ? { ...f.answer(path), passes: true, seat: f.games.room ? 'p1' : null } : undefined })
  const room = await inRoom(f, 1)
  room.players[0] = { ...room.players[0], connected: false, away: true }
  await f.screen.pass(1_000)
  assert.doesNotMatch(f.text(), /away|Needs 1 player|Play on this phone/i)
  assert.match(f.text(), /This phone/)
  assert.equal(f.get('games-start').textContent, 'Back to the game')
  assert.match(shown(f.get('games-choose:sumo')), /Needs 2 players/)
  assert.match(shown(f.get('games-choose:canoe')), /1 to 8 players/)
  await f.tap(f.get('games-choose:fake'))
  assert.match(f.text(), /2 more people needed: they point their camera at the TV\./)
  assert.equal(f.get('games-start').getAttribute('aria-disabled'), null)
  Object.assign(room, { status: 'playing', game: 'canoe' })
  await f.screen.pass(1_000)
  assert.equal(f.get('games-start').textContent, 'Back to the game')
})

test('away from home Play says that the games are played on the home Wi-Fi', async () => {
  const f = await openGames({ place: 'away', on: (path, data, f) => path === '/api/games' ? { ...f.answer(path), passes: true, seat: null } : undefined })
  assert.equal(f.get('games-start').textContent, 'Open on the TV')
  assert.match(f.text(), /Games are played on the home Wi-Fi\./)
  await inRoom(f, 0)
  assert.equal(f.get('games-start').textContent, 'Play at home')
  assert.match(f.text(), /Games are played on the home Wi-Fi\./)
  await f.tap(f.get('games-start'))
  assert.equal(f.calls('/api/games/pass').length, 0)
})

test('the turn names only someone who is there, and nothing jumps between turns', async () => {
  const f = await openGames({ fake: { moveMs: 60_000 } })
  const room = await inRoom(f, 3, 'draw')
  assert.match(f.text(), /Drawing now: *Guest 1/)
  room.players.shift() // gone, but still the turn's player
  await f.screen.pass(1_000)
  assert.doesNotMatch(f.text(), /Guest 1/)
  assert.match(f.text(), /Next turn soon\./)
  room.turnPlayerId = null // the answer is on the screen
  room.canSkip = false
  await f.screen.pass(1_000)
  assert.match(f.text(), /Next turn soon\./)
  assert.equal(f.get('games-skip').hidden, false)
  assert.equal(f.get('games-skip').getAttribute('aria-disabled'), 'true')

  // A game without turns has no line, and says what Skip does.
  room.game = 'match'
  room.canSkip = true
  await f.screen.pass(1_000)
  assert.doesNotMatch(f.text(), /Next turn/)
  assert.equal(f.get('games-skip').textContent, 'Skip')
})

test('names are plain text in their own direction everywhere, and an empty one is the animal', async () => {
  const name = '<img src=x onerror=alert(1)>'
  const f = await openGames()
  const room = await inRoom(f, 3, 'draw')
  Object.assign(room.players[0], { name })
  Object.assign(room.players[1], { name: 'שלום' })
  room.players[2].name = ''
  room.turnPlayerId = 'p1'
  await f.screen.pass(1_000)
  const alone = (root, text) => root.querySelectorAll('bdi').filter(item => item.textContent === text).length
  assert.equal(f.screen.main.querySelectorAll('img').length, 13) // the cards, and the game that's on
  assert.equal(alone(f.screen.main, name), 2) // its row, and the turn
  assert.equal(alone(f.screen.main, 'Monkey'), 1)
  assert.equal(f.get('games-remove:p2').getAttribute('aria-label'), 'Remove \u2068שלום\u2069')
  await f.tap(f.get('games-remove:p2'))
  assert.equal(f.screen.dialog.querySelector('h2').textContent, 'Remove שלום?')
  assert.equal(alone(f.screen.dialog, 'שלום'), 2) // the title and the words under it
  await f.tap(f.inDialog('games-remove-player-confirm'))
  assert.equal(f.said(), 'שלום removed.')
  assert.equal(alone(f.screen.notice, 'שלום'), 1)
})

test('the largest possible state fits on the page', async () => {
  const state = largestState()
  const f = gamesPage({
    on: path => path === '/api/games'
      ? { configured: true, available: true, stateAge: 0, state, guestUrl: 'https://games.example.test:8756/' } : undefined
  })
  await settle()
  assert.equal(f.screen.main.querySelectorAll('li').length, 8)
  assert.equal(optionKeys(f).length, 20)
  assert.equal(f.screen.main.querySelectorAll('button').filter(item => item.className === 'games-card').length, 12)
  assert.match(f.text(), /999999 pts/)
})

test('a game that is on keeps its rows, buttons and focus while scores and turns change', async () => {
  const f = await openGames()
  const room = await inRoom(f, 2, 'draw')
  const remove = f.get('games-remove:p2')
  const all = () => f.screen.main.querySelectorAll('[data-control]')
  const before = all()
  remove.focus()
  room.players[0].score = 50
  await f.screen.pass(12_000)
  assert.equal(f.screen.document.activeElement, remove)
  assert.deepEqual(all(), before)
  assert.match(f.text(), /50 pts/)
  assert.match(f.text(), /Changes apply to the next game\./)

  // Its row goes with the player, and focus moves to the next one.
  room.players.pop()
  await f.screen.pass(1_000)
  assert.equal(f.screen.document.activeElement, f.get('games-remove:p1'))
})

test('results keep the order they come in, and Play again only for the same game', async () => {
  const f = await openGames({ role: 'member' })
  const room = await inRoom(f, 0)
  assert.match(f.text(), /Point your phone’s camera at the TV to join\./)
  assert.equal(f.get('games-start').textContent, 'Play')
  assert.match(f.text(), /Somebody needs to join first\./)
  room.players = [player(2, { score: 250, place: 1 }), player(1, { score: 100, place: 2 }), player(3, { score: 1, connected: false })]
  Object.assign(room, { status: 'results', game: 'match', stage: 9 })
  await f.screen.pass(1_000)
  assert.deepEqual(f.screen.main.querySelectorAll('li').map(item => item.dataset.playerId), ['p2', 'p1', 'p3'])
  assert.match(f.text(), /Picture Match-Up Results/)
  assert.match(f.text(), /1 pt\b/)
  assert.equal(f.get('games-start').textContent, 'Play again')
  await f.tap(f.get('games-choose:draw'))
  assert.equal(f.get('games-start').textContent, 'Play')
  await f.tap(f.get('games-start'))
  assert.deepEqual(f.writes().at(-1), ['start', { game: 'draw', room: room.id, stage: 9 }])
  assert.equal(room.status, 'playing')
  assert.equal(f.get('games-start').parentElement.parentElement.hidden, true)

  // The switch is for all of it: a member who starts a game can also skip, remove and end.
  for (const key of ['games-skip', 'games-end', 'games-remove:p1']) assert.ok(f.get(key), key)
})

test('results show the places the game gave, ties included, also when points say otherwise', async () => {
  const f = await openGames()
  const room = await inRoom(f, 5, 'match')
  const rows = () => f.screen.main.querySelectorAll('li').map(item => item.querySelectorAll('strong')[0].children.map(part => part.textContent).join(''))
  assert.deepEqual(rows(), ['Guest 1', 'Guest 2', 'Guest 3', 'Guest 4', 'Guest 5'])
  room.players = [
    player(3, { score: 10, place: 1 }), player(1, { score: 90, place: 2 }), player(5, { score: 0, place: 2 }),
    player(2, { score: 400, place: 4 }), player(4, { score: 500 })
  ]
  Object.assign(room, { status: 'results', stage: 9 })
  await f.screen.pass(1_000)
  assert.deepEqual(rows(), ['#1 Guest 3', '#2 Guest 1', '#2 Guest 5', '#4 Guest 2', 'Guest 4'])
  assert.match(f.text(), /500 pts/)

  // The places go when the next game starts.
  Object.assign(room, { status: 'playing', stage: 10, players: room.players.map(item => ({ ...item, place: null })) })
  await f.screen.pass(1_000)
  assert.ok(rows().every(row => !row.includes('#')))
})

test('a game without points shows only names, in the order they come, and points come back with the next game', async () => {
  const f = await openGames()
  const room = await inRoom(f, 3, 'likely')
  const rows = () => f.screen.main.querySelectorAll('li').map(item => item.querySelectorAll('strong')[0].textContent)
  const nothing = status => {
    assert.doesNotMatch(f.text(), /\bpts?\b|#\d|null|Scores/, status)
    assert.match(f.text(), /Players/, status)
  }
  room.players = [player(2, { score: null }), player(1, { score: null }), player(3, { score: null })]
  await f.screen.pass(1_000)
  nothing('playing')
  Object.assign(room, { status: 'results', stage: 9 })
  await f.screen.pass(1_000)
  nothing('results')
  assert.match(f.text(), /Who's Most Likely To Results/)
  assert.deepEqual(rows(), ['Guest 2', 'Guest 1', 'Guest 3'])
  assert.ok(f.get('games-remove:p1'))

  Object.assign(room, { game: 'match', players: [player(3, { score: 5, place: 1 }), player(1, { score: 0, place: 2 })] })
  await f.screen.pass(1_000)
  assert.match(f.text(), /Scores/)
  assert.match(f.text(), /5 pts/)
  assert.match(f.text(), /0 pts/)
  assert.deepEqual(rows(), ['#1 Guest 3', '#2 Guest 1'])
})

test('a sign-in that is lost on the Games page is looked for again, and Games comes back by itself', async () => {
  let lost = false
  const f = await openGames({ on: path => !lost ? undefined
    : path === '/api/session' ? { state: 'signed-out' } : { status: 403, error: 'access-denied' } })
  await inRoom(f, 2, 'draw')
  await f.tap(f.get('games-end'))
  lost = true
  await f.screen.pass(1_000)
  assert.match(f.text(), /Been here before on this phone\?/)
  assert.equal(f.screen.dialog.open, false)
  const asked = f.calls('/api/games').length
  lost = false
  await f.screen.pass(1_000)
  assert.match(f.text(), /Drawing now: /)
  assert.ok(f.get('games-end'))
  assert.ok(f.calls('/api/games').length > asked)
  assert.equal(f.writes().length, 0)
})

const links = f => f.screen.links

test('somebody with only “Start games” brings the TV from another app to a game, on addresses that need nothing else', async () => {
  const f = await openGames({ role: 'member', tv: netflix })
  assert.deepEqual(links(f), ['/', '/photos', '/games'])
  await f.tap(f.get('games-start'))
  await f.tap(f.inDialog('games-confirm-switch'))
  f.finish('throughHome', { on: 'hafaTV' })
  await f.screen.pass(2_000)
  f.finish('opened', { on: 'game' })
  await inRoom(f, 2, 'draw')
  await f.tap(f.get('games-end'))
  await f.tap(f.inDialog('games-end-game-confirm'))
  assert.equal(f.games.room, null)
  assert.deepEqual([...new Set(f.screen.calls.map(call => call.path))].sort(), [
    '/api/games', '/api/games/end', '/api/games/tv', '/api/games/tv/go', '/api/games/tv/return', '/api/session', '/api/tv/game'
  ])
})

test('the away page says where phones join, beside the same link, and the home page does not', async () => {
  for (const place of [undefined, 'home', 'away']) {
    const f = await openGames({ role: 'member', place })
    const line = () => f.text().split('Phones join on the home Wi-Fi.').length - 1
    assert.equal(line(), 0, 'nothing to join yet')
    await inRoom(f, 2)
    assert.equal(line(), place === 'away' ? 1 : 0, String(place))
    assert.equal(f.link().href, 'https://games.example.test:8756/')
    assert.equal(f.link().parentElement.hidden, false)
    await f.tap(f.get('games-start'))
    assert.equal(f.games.room.status, 'playing', 'starting works the same')
    assert.equal(line(), place === 'away' ? 1 : 0)
  }
})

test('without “Start games” Games is only the way into a room that is open', async () => {
  const went = []
  const answer = { passes: true, room: null, seat: null, configured: true, available: true, guestUrl: 'https://games.example.test:8756/' }
  let gate
  const f = await openGames({
    role: 'member', rights: ['photos', 'uploads', 'tv'],
    on: path => path === '/api/games/room' ? { ...answer } : path === '/api/games/pass' ? gate.promise : undefined
  })
  f.screen.location.assign = address => went.push(address)
  const join = () => f.get('games-join')
  assert.deepEqual(links(f), ['/', '/photos', '/games'])
  assert.match(f.text(), /No game is open on the TV right now\. When somebody opens one, you can join it here\./)
  assert.equal(f.get('games-start'), undefined)

  answer.room = { id: 'r1', status: 'lobby', game: 'canoe', title: 'Canoe Race' }
  await f.screen.pass(2_000)
  assert.match(f.text(), /Games are open on the TV Tap to join with this phone\. Join the game/)
  gate = Promise.withResolvers()
  await f.tap(join())
  assert.equal(join().textContent, 'Getting you in…')
  await f.tap(join())
  gate.resolve({ pass: 'y'.repeat(32) })
  await settle()
  assert.deepEqual(f.writes(), [['pass', { room: 'r1', guest: false }]])
  assert.deepEqual(went, ['https://games.example.test:8756/#pass=' + 'y'.repeat(32)])
  await f.screen.pass(10_000)
  Object.assign(answer, { seat: 'p1', room: { ...answer.room, status: 'playing' } })
  await f.screen.pass(2_000)
  assert.match(f.text(), /Canoe Race You’re in\. Back to the game/)

  // Nothing of running the games was asked for.
  assert.deepEqual([...new Set(f.screen.calls.map(call => call.path).filter(path => path.startsWith('/api/games')))], ['/api/games/room', '/api/games/pass'])
  Object.assign(answer, { passes: false, seat: null })
  await f.screen.pass(2_000)
  assert.match(f.text(), /You need the four letters from the TV\. +Play on this phone/)
})

test('Join asks once more when the games are busy, says why not, and leaves nothing running behind', async () => {
  const went = []
  let reply
  const f = await openGames({
    role: 'member', rights: [],
    on: path => path === '/api/games/room' ? {
      passes: true, room: { id: 'r1', status: 'lobby', game: 'canoe', title: 'Canoe Race' }, seat: null, configured: true, available: true, guestUrl: 'https://games.example.test:8756/'
    } : path === '/api/games/pass' ? reply() : undefined
  })
  f.screen.location.assign = address => went.push(address)
  const join = () => f.get('games-join')
  const asked = () => f.calls('/api/games/pass').length

  let busy = 1
  reply = () => busy-- > 0 ? { status: 503, error: 'games-unavailable' } : { pass: 'y'.repeat(32) }
  await f.tap(join())
  await f.screen.pass(600)
  assert.deepEqual([asked(), went.length], [2, 1])

  // Back from the play page. The wait from before mustn't end the next one.
  await f.screen.pass(5_000)
  f.screen.event('pageshow', { persisted: true })
  await settle()
  assert.equal(join().textContent, 'Join the game')
  const slow = Promise.withResolvers()
  reply = () => slow.promise
  await f.tap(join())
  await f.screen.pass(6_000)
  assert.deepEqual([join().textContent, f.said()], ['Getting you in…', ''])
  slow.resolve({ status: 409, error: 'stage-changed' })
  await settle()
  assert.equal(f.said(), 'A new game just began. Tap again.')
  assert.equal(join().textContent, 'Join the game')

  busy = 2
  reply = () => ({ status: 503, error: 'games-unavailable' })
  const before = asked()
  await f.tap(join())
  await f.screen.pass(600)
  assert.equal(asked(), before + 2)
  assert.equal(f.said(), 'The games service isn’t answering. Try again in a moment.')
})

test('whoever goes to another tab while Join is on its way stays there and hears nothing of it', async () => {
  for (const answer of [{ pass: 'y'.repeat(32) }, { status: 409, error: 'stage-changed' }, null]) {
    const went = []
    const slow = Promise.withResolvers()
    const f = await openGames({
      role: 'member', rights: [],
      on: path => path === '/api/games/room' ? {
        passes: true, room: { id: 'r1', status: 'lobby', game: 'canoe', title: 'Canoe Race' }, seat: null, configured: true, available: true, guestUrl: 'https://games.example.test:8756/'
      } : path === '/api/games/pass' ? slow.promise : undefined
    })
    f.screen.location.assign = address => went.push(address)
    await f.tap(f.get('games-join'))
    assert.equal(f.get('games-join').textContent, 'Getting you in…')
    await f.screen.tab('/')
    if (answer) slow.resolve(answer)
    await settle()
    await f.screen.pass(20_000)
    assert.deepEqual([went, f.said()], [[], ''], JSON.stringify(answer))
    await f.screen.tab('/games')
    assert.equal(f.get('games-join').textContent, 'Join the game')
  }
})

test('Games closes with its question when “Start games” is turned off, and opens by itself when it is on again', async () => {
  const f = await openGames({ role: 'member', on: path => path === '/api/games' && !f?.rights.length ? { status: 403, error: 'access-denied', access: 'member' }
    : path === '/api/games/room' ? { configured: true, available: true, room: null, guestUrl: null, passes: true, seat: null } : undefined })
  await inRoom(f, 2, 'draw')
  await f.tap(f.get('games-end'))
  assert.equal(f.screen.dialog.open, true)
  f.rights = []
  f.screen.setAccess('member')
  await f.screen.pass(1_000)
  await settle()
  assert.equal(f.screen.dialog.open, false)
  assert.match(f.text(), /Somebody who can manage can let you start games too, under People\./)
  assert.match(f.screen.notice.textContent, /You can’t start games any more\./)
  assert.deepEqual(links(f), ['/', '/photos', '/games'])
  const looks = f.calls('/api/games').length
  f.rights = ['games']
  f.screen.setAccess('member games')
  await f.screen.pass(3_000)
  await settle()
  assert.ok(f.calls('/api/games').length > looks)
  assert.match(f.text(), /Drawing now: /)
  assert.deepEqual(links(f), ['/', '/photos', '/games'])
  assert.deepEqual([f.games.room.status, f.writes()], ['playing', []])
})

test('a change refused in the moment “Start games” was off frees its question and says it did not happen', async () => {
  const f = await openGames({ role: 'member', on: path => path === '/api/games/end'
    ? { error: 'access-denied', status: 403, access: 'member games' } : undefined })
  await inRoom(f, 2, 'draw')
  await f.tap(f.get('games-end'))
  await f.tap(f.inDialog('games-end-game-confirm'))
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.said(), "Couldn’t update the game. Try again.")
  assert.ok(f.get('games-end'))
  assert.notEqual(f.get('games-end').getAttribute('aria-disabled'), 'true')
})

test('TV page reports A game is on when reading.on is game or state.game is on', async () => {
  const screen = page('/tv', reqPath => {
    if (reqPath === '/api/session') return { ...owner, games: true }
    if (reqPath === '/api/settings') {
      return { seconds: 8, secondsVersion: 1, message: null, messageVersion: 1, published: true, serverTime: 1_700_000_000_000 }
    }
    if (reqPath === '/api/tv') {
      return {
        available: true,
        stateAge: 0,
        state: {
          reading: { on: 'game', app: null, age: 10 },
          live: false,
          busy: false,
          actions: ['return', 'game', 'YouTube'],
          pause: null,
          last: null,
          game: 'on'
        }
      }
    }
    assert.fail(reqPath)
  })
  await setImmediate()
  assert.equal(tvOnNow(screen), 'Games')
})

// The control server's answers for photos in games, with made-up names.
function gamesHarness(photos, { role = owner, onGames } = {}) {
  const requests = []
  const h = albumsHarness({
    path: '/photos', role, photos,
    onRequest(path, data, state) {
      const [, id, action] = /^\/api\/photos\/([0-9a-f]{32})\/(games|games-remove)$/.exec(path) ?? []
      if (!action) return
      requests.push({ id, action, data })
      const target = state.photos.find(photo => photo.id === id)
      const apply = () => {
        const current = target.game
        if ((current?.version ?? 0) !== data.version) {
          return { status: 409, error: 'game-photo-changed', current: structuredClone(current) }
        }
        const { version, ...fields } = data
        target.game = action === 'games' ? { ...fields, version: version + 1, state: 'preparing' } : null
        return { id, game: structuredClone(target.game) }
      }
      return onGames ? onGames({ id, action, data, target, apply }) : apply()
    }
  })
  return { ...h, requests }
}
const gamePhoto = (number, extra = {}) => ({ ...albumPhoto(number), game: null, takenYear: null, ...extra })
const inputs = p => p.dialog.querySelectorAll('input')

test('an owner uses a photo in games with the year from its date, edits it, and takes it out again', async () => {
  const f = gamesHarness([gamePhoto(1, { takenYear: 2004 })])
  const p = f.screen
  await settled()
  const { id } = f.getPhotos()[0]
  openMore(p, { id })
  p.button('Use in games', p.dialog).click()
  assert.equal(p.dialog.open, true)
  const [name, year] = inputs(p)
  assert.equal(year.value, '2004')
  assert.match(p.dialog.textContent, /From the photo’s date\. Change it if this is a picture of an older photo\./)

  // Nothing is sent until the kind and a name are there.
  p.dialog.querySelector('form').fire('submit')
  assert.match(p.dialog.textContent, /Choose Person, Place or Event\./)
  p.button('Place', p.dialog).click()
  assert.match(p.dialog.textContent, /Where is it\?/)
  assert.doesNotMatch(p.dialog.textContent, /Choose Person, Place or Event\./) // Answered, so it goes.
  p.dialog.querySelector('form').fire('submit')
  assert.match(p.dialog.textContent, /Enter a name with 1 to 30 characters\./)
  name.value = '  Lantern   Cove '
  name.fire('input')
  assert.doesNotMatch(p.dialog.textContent, /Enter a name with/)
  for (const wrong of ['98', '19x8']) {
    year.value = wrong
    p.dialog.querySelector('form').fire('submit')
    assert.match(p.dialog.textContent, /Enter a year like 1998, or choose Not sure\./)
  }
  assert.deepEqual(f.requests, [])
  year.value = '1987'
  p.dialog.querySelector('form').fire('submit')
  p.dialog.querySelector('form').fire('submit') // A second tap while it's saving does nothing.
  await settled()
  assert.deepEqual(f.requests, [{ id, action: 'games', data: { version: 0, kind: 'place', name: 'Lantern Cove', year: 1987 } }])
  assert.equal(p.dialog.open, false)
  assert.equal(p.notice.textContent, 'Added to the games.')
  openMore(p, { id })
  assert.match(p.dialog.textContent, /Lantern Cove · 1987Getting it ready for the games…/)

  f.getPhotos()[0].game.state = 'ready'
  p.tick(3000)
  await settled()
  assert.match(p.dialog.textContent, /Lantern Cove · 1987In the games\./, 'also while it’s open')
  p.button('Edit', p.dialog).click()
  assert.deepEqual(inputs(p).map(input => input.value), ['Lantern Cove', '1987'])
  assert.equal(p.button('Place', p.dialog).getAttribute('aria-pressed'), 'true')
  p.button('Not sure', p.dialog).click()
  assert.equal(p.button('Not sure', p.dialog).getAttribute('aria-pressed'), 'true')
  p.dialog.querySelector('form').fire('submit')
  await settled()
  assert.deepEqual(f.requests.at(-1).data, { version: 1, kind: 'place', name: 'Lantern Cove', year: null })
  openMore(p, { id })
  assert.match(p.dialog.textContent, /Lantern Cove · year not sure/)

  p.button('Take out of games', p.dialog).click()
  await settled()
  assert.deepEqual(f.requests.at(-1), { id, action: 'games-remove', data: { version: 2 } })
  assert.equal(p.notice.textContent, 'Taken out of the games.')
  assert.ok(p.button('Use in games', p.dialog))
})

test('several photos go into the games one after another', async () => {
  const f = gamesHarness([
    gamePhoto(1, { takenYear: 1999 }), gamePhoto(2), gamePhoto(3, { takenYear: 2011 }),
    gamePhoto(4, { state: 'hidden' }), gamePhoto(5, { fileMissing: true }),
    gamePhoto(6, { game: { kind: 'person', name: 'Captain Test', year: 1960, version: 1, state: 'ready' } })
  ])
  const p = f.screen
  await settled()
  const ids = f.getPhotos().map(photo => photo.id)
  const image = () => p.dialog.querySelector('img').src
  openGamePhotos(p)
  assert.match(p.dialog.textContent, /1 person, 0 places, 0 events\. A game needs at least 4 different names of one kind\./)
  p.button('Go through 3 photos', p.dialog).click()
  assert.match(p.dialog.textContent, /3 to go\./)
  assert.equal(image(), '/api/photos/' + ids[0] + '/full')
  assert.equal(inputs(p)[1].value, '1999')

  // A name used before is one tap, and the kind stays for the next photo.
  p.button('Person', p.dialog).click()
  p.button('Captain Test', p.dialog).click()
  p.button('Save and next', p.dialog)
  p.dialog.querySelector('form').fire('submit')
  await settled()
  assert.deepEqual(f.requests, [{ id: ids[0], action: 'games', data: { version: 0, kind: 'person', name: 'Captain Test', year: 1999 } }])
  assert.match(p.dialog.textContent, /1 added\. 2 to go\./)
  assert.equal(image(), '/api/photos/' + ids[1] + '/full')
  assert.deepEqual(inputs(p).map(input => input.value), ['', ''])
  assert.equal(p.button('Person', p.dialog).getAttribute('aria-pressed'), 'true')
  assert.equal(p.button('Not sure', p.dialog).getAttribute('aria-pressed'), 'true')

  p.button('Skip', p.dialog).click()
  assert.match(p.dialog.textContent, /Last one\./)
  assert.equal(image(), '/api/photos/' + ids[2] + '/full')
  inputs(p)[0].value = 'Aunt Example'
  p.dialog.querySelector('form').fire('submit')
  await settled()
  assert.equal(f.requests.at(-1).data.year, 2011)
  assert.match(p.dialog.textContent, /You’ve gone through every photo on the TV\./)
  assert.match(p.dialog.textContent, /2 people/)
  p.button('Go through skipped photos again', p.dialog).click()
  assert.equal(image(), '/api/photos/' + ids[1] + '/full')
  p.button('Done', p.dialog).click()
  assert.equal(p.dialog.open, false)
  assert.equal(p.document.activeElement, p.buttonByKey('photo-filter'))
})

test('a lost reply is settled by trying again, and another owner’s change is never replaced unseen', async () => {
  let lose = true
  const f = gamesHarness([gamePhoto(1)], {
    onGames({ apply }) {
      const reply = apply()
      if (!lose) return reply
      lose = false
      throw TypeError('Load failed')
    }
  })
  const p = f.screen
  await settled()
  const { id } = f.getPhotos()[0]
  openMore(p, { id })
  p.button('Use in games', p.dialog).click()
  p.button('Event', p.dialog).click()
  inputs(p)[0].value = 'Kite Day'
  p.dialog.querySelector('form').fire('submit')
  await settled()
  assert.equal(p.dialog.open, true)
  assert.match(p.dialog.textContent, /Couldn’t confirm whether this was saved\. Try again\./)
  p.dialog.querySelector('form').fire('submit')
  await settled()
  assert.equal(p.dialog.open, false)
  assert.equal(f.getPhotos()[0].game.version, 1)

  openMore(p, { id })
  p.button('Edit', p.dialog).click()
  inputs(p)[0].value = 'Kite Morning'
  Object.assign(f.getPhotos()[0].game, { name: 'Boat Day', year: 1975, version: 2 })
  p.dialog.querySelector('form').fire('submit')
  await settled()
  assert.match(p.dialog.textContent, /Someone else just saved “Boat Day · 1975”\. Save again to replace it\./)
  assert.equal(inputs(p)[0].value, 'Kite Morning')
  assert.equal(f.getPhotos()[0].game.name, 'Boat Day')
  p.dialog.querySelector('form').fire('submit')
  await settled()
  assert.equal(f.getPhotos()[0].game.name, 'Kite Morning')

  lose = true
  openMore(p, { id })
  p.button('Take out of games', p.dialog).click()
  await settled()
  assert.match(p.dialog.textContent, /Couldn’t confirm whether this was saved/)
  p.button('Take out of games', p.dialog).click()
  await settled()
  assert.equal(p.notice.textContent, 'Taken out of the games.')
})

test('a hidden photo can only be taken out of the games', async () => {
  const game = { kind: 'person', name: 'Captain Test', year: null, version: 3, state: 'resting' }
  const f = gamesHarness([gamePhoto(1, { state: 'hidden', game }), gamePhoto(2)])
  const p = f.screen
  await settled()
  openMore(p, f.getPhotos()[0])
  assert.match(p.dialog.textContent, /Captain Test · year not sureNot in the games while it’s hidden\./)
  assert.ok(p.button('Take out of games', p.dialog))
  assert.equal(p.dialog.querySelectorAll('button').some(item => item.textContent === 'Edit'), false)

  // The same from the overview: nothing to fill in that couldn't be saved.
  p.dialog.fire('cancel')
  closePhoto(p)
  openGamePhotos(p)
  p.dialog.querySelectorAll('button').find(item => item.className === 'game-photo-row').click()
  assert.match(p.dialog.textContent, /Captain Test · year not sureNot in the games while it’s hidden\./)
  assert.deepEqual(inputs(p), [])
  assert.deepEqual(p.dialog.querySelectorAll('button').map(item => item.textContent).filter(Boolean), ['Cancel', 'Take out of games'])
  p.button('Take out of games', p.dialog).click()
  await settled()
  assert.equal(f.getPhotos()[0].game, null)
  assert.equal(p.dialog.open, false)
})

test('answers stay as they were sent while a photo is being saved', async () => {
  const reply = Promise.withResolvers()
  const f = gamesHarness([
    gamePhoto(1), gamePhoto(2), gamePhoto(3, { game: { kind: 'person', name: 'Captain Test', year: 1960, version: 1, state: 'ready' } })
  ], { onGames: ({ apply }) => reply.promise.then(apply) })
  const p = f.screen
  await settled()
  openGamePhotos(p)
  p.button('Go through 2 photos', p.dialog).click()
  p.button('Person', p.dialog).click()
  const [name, year] = inputs(p)
  name.value = 'Aunt Example'
  year.value = '1999'
  p.dialog.querySelector('form').fire('submit')
  for (const [input, sent] of [[name, 'Aunt Example'], [year, '1999']]) {
    input.value += '7'
    input.fire('input')
    assert.equal(input.value, sent)
  }
  for (const label of ['Captain Test', 'Not sure', 'Place']) p.button(label, p.dialog).click()
  assert.deepEqual([name.value, year.value], ['Aunt Example', '1999'])
  assert.equal(p.button('Person', p.dialog).getAttribute('aria-pressed'), 'true')
  reply.resolve()
  await settled()
  assert.match(p.dialog.textContent, /1 added\. Last one\./)
  name.value = 'Coach'
  name.fire('input')
  assert.equal(name.value, 'Coach')
})

test('members, and a Hafa TV without a folder for games, see nothing about games', async () => {
  for (const options of [{ role: { ...owner, role: 'member' } }, {}]) {
    const f = gamesHarness([albumPhoto(1)], options)
    const p = f.screen
    await settled()
    p.buttonByKey('photo-filter').click()
    assert.doesNotMatch(p.dialog.textContent, /games/i)
    p.dialog.fire('cancel')
    openPhoto(p, f.getPhotos()[0])
    p.buttonByKey('photo-menu:' + f.getPhotos()[0].id)?.click()
    const games = p.document.body.querySelectorAll('section').filter(item => !item.hidden && /games/i.test(item.textContent))
    assert.deepEqual(games, [])
  }
})

test('losing owner access while saving closes the dialog', async () => {
  const f = gamesHarness([gamePhoto(1)], { onGames: () => ({ status: 403, error: 'access-denied' }) })
  const p = f.screen
  await settled()
  openMore(p, f.getPhotos()[0])
  p.button('Use in games', p.dialog).click()
  p.button('Person', p.dialog).click()
  inputs(p)[0].value = 'Captain Test'
  f.setSession({ ...owner, role: 'member' })
  p.dialog.querySelector('form').fire('submit')
  await settled()
  assert.equal(p.dialog.open, false)
})

test('taking a photo out says so itself when the games couldn’t be updated, also after a lost reply', async () => {
  const game = { kind: 'person', name: 'Captain Test', year: null, version: 3, state: 'ready' }
  for (const lose of [false, true]) {
    let lost = false
    const f = gamesHarness([gamePhoto(1, { game })], {
      onGames({ apply }) {
        const reply = { ...apply(), gamesBehind: true }
        if (!lose || lost) return reply
        lost = true
        throw TypeError('Load failed')
      }
    })
    const p = f.screen
    await settled()
    openMore(p, f.getPhotos()[0])
    p.button('Take out of games', p.dialog).focus()
    p.button('Take out of games', p.dialog).click()
    await settled()
    if (lose) {
      p.button('Take out of games', p.dialog).click()
      await settled()
    }
    assert.equal(toastWords(p), 'Taken out, but the games couldn’t be updated. A game may still show it for up to 10 minutes.')
    assert.equal(p.document.activeElement, p.button('Use in games', p.dialog))
  }
})

test('a reply that arrives after the page moved on opens nothing', async () => {
  const reply = Promise.withResolvers()
  const f = gamesHarness([gamePhoto(1)], { onGames: ({ apply }) => reply.promise.then(apply) })
  const p = f.screen
  await settled()
  openGamePhotos(p)
  p.button('Add 1 photo', p.dialog).click()
  p.button('Event', p.dialog).click()
  inputs(p)[0].value = 'Kite Day'
  p.dialog.querySelector('form').fire('submit')
  p.tab('/albums')
  await settled()
  assert.equal(p.dialog.open, false)
  reply.resolve()
  await settled()
  assert.equal(p.dialog.open, false)
})

test('the page says so when the games couldn’t be updated, and stops once they are', async () => {
  let gamesBehind = true
  const f = albumsHarness({
    path: '/photos', photos: [gamePhoto(1)],
    onRequest: (path, _data, state) => path === '/api/photos' ? { ...state.photosPayload(), ...(gamesBehind && { gamesBehind }) } : undefined
  })
  const p = f.screen
  await settled()
  assert.match(p.strip.textContent, /^The games couldn’t be updated\./)
  gamesBehind = false
  p.tick(3000)
  await settled()
  assert.equal(p.strip.textContent, '')
})

// A small server for the photo tools: it keeps the photos and answers like the real one.
function photoTools(items, { role = owner, albums = [], mode = 'all', env } = {}) {
  const library = new Map(items.map(item => [item.id, { albums: [], ...item }]))
  const answers = [] // What the next changes get instead: an error, or a function that runs first.
  const listOf = state => [...library.values()].filter(item => item.state === state)
    .sort((a, b) => b.added - a.added || (a.id < b.id ? 1 : -1)).map(({ before: _before, ...item }) => structuredClone(item))
  const albumList = () => albums.map(album => ({ onTv: false, version: 1, ...album,
    photos: [...library.values()].filter(item => item.albums.includes(album.id)).length }))
  const goes = { hide: ['shown', 'hidden'], restore: ['hidden', 'shown'], delete: [null, 'deleted'], undelete: ['deleted', null], remove: ['deleted', 'gone'] }
  function move(action, { id, version }) {
    const item = library.get(id)
    const [from, to] = goes[action]
    if (!item) return action === 'remove' ? ['already', { id }] : ['failed', { id }]
    const answer = () => ({ id, state: item.state, version: item.version })
    if (item.state === to) return ['already', answer()]
    if (item.version !== version || (from && item.state !== from)) return ['failed', answer()]
    if (action === 'remove') { library.delete(id); return ['changed', { id }] }
    if (action === 'delete') Object.assign(item, { was: item.state, daysLeft: 30 })
    item.state = to ?? item.was
    item.version++
    return ['changed', answer()]
  }
  const tools = { holdLists: null } // Lists wait there when it's an array.
  const numbers = []
  const answered = new Map() // Like the server: the same number gets the same answer.
  const line = { losesAnswers: false, losesLists: false }
  const screen = page('/photos', (path, data, number) => {
    if (data) numbers.push([path, number])
    if (path === '/api/session') return role
    if (path === '/api/review') return { immich: 'not-set-up', paused: null, checking: false, waiting: 0, approving: 0, next: [], recent: [] }
    if (path === '/api/review/skipped') return { items: [], next: null }
    if (path.startsWith('/api/photos/receipt/')) return { received: false }
    if (path === '/api/photos') {
      if (line.losesLists) throw new TypeError('offline')
      if (tools.holdLists) return new Promise(resolve => tools.holdLists.push(resolve)).then(lists)
      return lists()
    }
    function lists() {
      if (!can(role, 'photos')) return { shown: listOf('shown') }
      return Object.fromEntries([...['shown', 'hidden', 'waiting', 'skipped', 'deleted'].map(state => [state, listOf(state)]),
        ['albums', albumList()], ['choice', { mode, version: 4 }]])
    }
    if (!answered.has(number)) {
      const answer = answers.shift()
      const reply = (typeof answer === 'function' ? answer(path, data, changes) : answer) ?? changes(path, data)
      if (reply.error) return reply
      answered.set(number, reply)
    }
    if (line.losesAnswers) throw new TypeError('offline')
    return answered.get(number)
  }, new Map(), env)
  function changes(path, data) {
    const many = /^\/api\/photos\/many\/(\w+)$/.exec(path)
    if (many) {
      const reply = { changed: [], already: [], failed: [] }
      for (const item of data.photos) { const [list, value] = move(many[1], item); reply[list].push(value) }
      return reply
    }
    if (path === '/api/albums/create') {
      albums.push({ id: albums.length.toString(16).padStart(32, 'c'), name: data.name })
      return { albums: albumList(), choice: { mode, version: 4 }, created: albums.at(-1).id }
    }
    const album = /^\/api\/albums\/(\w+)\/photos$/.exec(path)?.[1]
    if (album) {
      const changed = []
      for (const id of data.add) if (!library.get(id).albums.includes(album)) { library.get(id).albums.push(album); changed.push(id) }
      for (const id of data.remove) if (library.get(id).albums.includes(album)) {
        library.get(id).albums = library.get(id).albums.filter(other => other !== album)
        changed.push(id)
      }
      return { albums: albumList(), choice: { mode, version: 4 }, ignored: 0, changed }
    }
    const [, id, action] = /^\/api\/photos\/(\w{32})\/(\w+)$/.exec(path)
    if (action === 'turn') {
      const item = library.get(id)
      item.turned = ((item.turned ?? 0) + (data.to === 'right' ? 1 : 3)) % 4 || undefined
      item.version++
      return { id, state: item.state, version: item.version }
    }
    if (action === 'taken') {
      const item = library.get(id)
      const { taken, takenHow } = item
      const answer = () => ({ id, state: item.state, version: item.version, ...(item.taken && { taken: item.taken, takenHow: item.takenHow }) })
      if (item.version !== data.version || (data.undo && item.before?.version !== data.version)) return { status: 409, error: 'photo-changed', current: answer() }
      if (data.undo) Object.assign(item, item.before, { before: null })
      else Object.assign(item, { taken: data.taken ?? undefined, takenHow: data.taken ? 'person' : undefined, before: { taken, takenHow, version: item.version + 1 } })
      item.version = data.version + 1
      return answer()
    }
    const [list, value] = move(action, { id, version: data.version })
    return list === 'changed' ? value : { status: 409, error: 'photo-changed', current: value }
  }
  const settle = async () => { for (let i = 0; i < 8; i++) await setImmediate() }
  return Object.assign(tools, {
    screen, library, answers, line, settle,
    changes: () => screen.calls.filter(call => call.data),
    sentNumbers: path => numbers.filter(([sent]) => sent === path).map(([, number]) => number),
    async tap(control) { assert.ok(control, 'nothing to tap'); assert.ok(!control.disabled, 'disabled'); control.fire('click'); await settle() },
    key: key => screen.document.body.querySelectorAll('[data-control]').find(item => item.dataset.control === key),
    async show(name) { await this.tap(this.key('photo-filter')); await this.tap(this.key('photo-filter:' + name)) },
    ask: label => screen.button(label, screen.dialog),
    tiles: () => grid(screen).children.map(tile => tile.dataset.photo),
    count: () => screen.document.body.querySelectorAll('p').find(item => item.className === 'photo-select-count').textContent,
    // The last button of a "for good" question works after a second.
    async deleteForGood() {
      assert.ok(this.ask('Delete for good').disabled)
      await screen.pass(1000)
      await this.tap(this.ask('Delete for good'))
    },
    async select(...photos) {
      await this.tap(this.key('select-photos'))
      for (const { id } of photos) await this.tap(this.key('pick:' + id))
    }
  })
}
const several = (count, more) => Array.from({ length: count }, (_, index) => ({ ...photo(index + 1), ...more?.(index) }))

test('choosing photos counts them, changes them in one request, and Undo puts exactly those back', async () => {
  const f = photoTools(several(5))
  await f.settle()
  const [a, b, c] = [...f.library.values()]
  const before = f.tiles()
  assert.equal(f.key('pick:' + a.id), undefined)
  await f.select(a, c)
  assert.equal(f.count(), '2 selected')
  assert.equal(f.key('pick:' + a.id).attributes.get('aria-pressed'), 'true')
  assert.equal(f.key('pick:' + b.id).attributes.get('aria-pressed'), 'false')
  assert.match(f.key('pick:' + a.id).attributes.get('aria-label'), /^Photo \d, added December 3$/)
  await f.tap(f.key('pick:' + a.id))
  assert.equal(f.count(), '1 selected')
  await f.tap(f.key('select-all'))
  assert.equal(f.count(), '5 selected')
  await f.tap(f.key('select-all'))
  assert.equal(f.count(), 'Tap photos to select them')
  assert.ok(f.key('selected:hide').disabled)
  await f.tap(f.key('pick:' + a.id))
  await f.tap(f.key('pick:' + c.id))
  await f.tap(f.key('selected:hide'))
  assert.deepEqual(f.changes().at(-1), { path: '/api/photos/many/hide', data: { photos: [{ id: c.id, version: 1 }, { id: a.id, version: 1 }] } })
  assert.equal(f.changes().length, 1)
  assert.deepEqual(f.tiles(), before, 'hidden ones stay where they are')
  assert.deepEqual([a, b, c].map(({ id }) => f.key('open-photo:' + id).classes.has('photo-dim')), [true, false, true])
  assert.equal(f.key('pick:' + b.id), undefined, 'choosing is over')
  assert.equal(toastWords(f.screen), '2 photos hidden.')
  await f.tap(f.screen.button('Undo', feedback(f.screen)))
  assert.deepEqual(f.changes().at(-1), { path: '/api/photos/many/restore', data: { photos: [{ id: c.id, version: 2 }, { id: a.id, version: 2 }], allowEmpty: true } })
  assert.deepEqual(f.tiles(), before, 'everything is where it was')
  assert.equal(toastWords(f.screen), '2 photos brought back.')
})

test('hiding more than 20 asks, deleting always does, and says what happens to photos from the library', async () => {
  const f = photoTools(several(30, index => ({ ...(index < 2 && { fromLibrary: true }) })))
  await f.settle()
  const all = [...f.library.values()]
  await f.select(...all.slice(2, 22))
  await f.tap(f.key('selected:hide'))
  assert.equal(f.changes().length, 1, '20 go at once')
  await f.tap(f.screen.button('Undo', feedback(f.screen)))
  await f.select(...all.slice(2, 23))
  await f.tap(f.key('selected:hide'))
  assert.equal(f.changes().length, 2)
  assert.match(f.screen.dialog.textContent, /Hide 21 photos\?.*bring them back any time/)
  await f.tap(f.ask('Cancel'))
  assert.equal(f.count(), '21 selected')
  await f.tap(f.key('select-all'))
  await f.tap(f.key('selected:hide'))
  assert.match(f.screen.dialog.textContent, /TV will show the plain background/)
  await f.tap(f.ask('Cancel'))
  await f.tap(f.key('select-all'))

  await f.tap(f.key('pick:' + all[0].id))
  await f.tap(f.key('selected:delete'))
  assert.match(f.screen.dialog.textContent, /Delete this photo\?.*Recently deleted for 30 days.*This only removes it from Hafa TV\. It stays in your photo library\./)
  await f.tap(f.ask('Cancel'))
  await f.tap(f.key('pick:' + all[5].id))
  await f.tap(f.key('selected:delete'))
  assert.match(f.screen.dialog.textContent, /Delete 2 photos\?.*1 of them stays in your photo library/)
  assert.equal(f.changes().length, 2)
  await f.tap(f.ask('Delete'))
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.library.get(all[0].id).state, 'deleted')
  assert.equal(toastWords(f.screen), '2 photos moved to Recently deleted.')
  await f.tap(f.screen.button('Undo', feedback(f.screen)))
  assert.equal(f.library.get(all[0].id).state, 'shown')
})

test('photos somebody else changed meanwhile are listed, and can be tried again', async () => {
  const f = photoTools(several(4))
  await f.settle()
  const [a, b, c, d] = [...f.library.values()]
  await f.select(a, b, c, d)
  f.answers.push(() => { b.version++; f.library.delete(c.id); d.state = 'deleted'; d.version++; d.daysLeft = 30 })
  await f.tap(f.key('selected:hide'))
  await f.tap(f.ask('Hide'))
  assert.match(f.screen.dialog.textContent, /Couldn’t hide 3 photos.*The other photo was hidden\./)
  const lines = f.screen.dialog.querySelectorAll('li').map(line => line.textContent).sort()
  assert.deepEqual(lines, ['Someone deleted it for good.', 'Someone deleted it. It’s in Recently deleted.', 'Someone else changed it just now.'])
  await f.tap(f.ask('Try again'))
  assert.deepEqual(f.changes().at(-1).data.photos, [{ id: b.id, version: 2 }])
})

test('when nothing would be left on the TV the server asks too, and saying yes sends it again', async () => {
  const f = photoTools(several(3))
  await f.settle()
  const [a] = [...f.library.values()]
  await f.select(a)
  f.answers.push({ status: 409, error: 'nothing-to-show' })
  await f.tap(f.key('selected:hide'))
  assert.match(f.screen.dialog.textContent, /No photos would play/)
  assert.equal(a.state, 'shown')
  await f.tap(f.ask('Do it anyway'))
  assert.deepEqual(f.changes().at(-1).data, { photos: [{ id: a.id, version: 1 }], allowEmpty: true })
  assert.equal(f.screen.dialog.open, false)
  assert.equal(a.state, 'hidden')
})

test('without an answer the photos stay chosen, and nothing claims it worked', async () => {
  const f = photoTools(several(3))
  await f.settle()
  const [a, b] = [...f.library.values()]
  await f.select(a, b)
  f.answers.push(() => { throw new TypeError('offline') })
  await f.tap(f.key('selected:hide'))
  await f.screen.pass(4000)
  await f.settle()
  assert.match(feedback(f.screen).textContent, /may not have gone through/)
  assert.deepEqual([a.state, f.count()], ['shown', '2 selected'])
  await f.tap(f.key('selected:hide'))
  assert.deepEqual([a.state, b.state], ['hidden', 'hidden'])
})

test('Recently deleted shows the days left, brings back, and deletes for good only after asking', async () => {
  const f = photoTools([photo(9), ...[12, 1, 0].map((daysLeft, index) => ({ ...photo(index + 1, 'deleted'), was: index ? 'hidden' : 'shown', daysLeft, ...(index === 2 && { fromLibrary: true }) }))])
  await f.settle()
  assert.equal(f.tiles().length, 1, 'deleted photos show nowhere else')
  assert.equal(f.key('empty-deleted').hidden, true)
  await f.show('deleted')
  const [, a, b, c] = [...f.library.values()]
  for (const [item, words] of [[a, '12 days left'], [b, '1 day left'], [c, 'Goes today']]) assert.equal(f.key('open-photo:' + item.id).textContent, words)
  openPhoto(f.screen, b)
  assert.match(viewerOf(f.screen).textContent, /Recently deleted · 1 day left/)
  assert.equal(toggle(f.screen, b).textContent, 'Bring back')
  await f.tap(toggle(f.screen, b))
  assert.equal(b.state, 'hidden')
  assert.equal(toastWords(f.screen), 'Photo brought back. It’s in Hidden, as before.')
  await f.tap(f.screen.button('Undo'))
  assert.equal(b.state, 'deleted', 'Undo deletes it again')
  if (viewerOf(f.screen)) closePhoto(f.screen)

  openPhoto(f.screen, a)
  assert.deepEqual(['turn:', 'photo-menu:', 'album:'].map(key => f.key(key + a.id)), [undefined, undefined, undefined], 'a deleted photo is not turned or filed')
  await f.tap(f.key('remove:' + a.id))
  assert.match(f.screen.dialog.textContent, /Delete this photo for good\?This can’t be undone\./)
  assert.ok(f.library.has(a.id))
  await f.deleteForGood()
  assert.ok(!f.library.has(a.id))
  assert.equal(toastWords(f.screen), 'Photo deleted for good.')
  assert.equal(f.screen.notice.querySelectorAll('button').length, 0, 'and no Undo')
  if (viewerOf(f.screen)) closePhoto(f.screen)

  await f.tap(f.key('empty-deleted'))
  assert.match(f.screen.dialog.textContent, /Delete 2 photos for good\?/)
  await f.deleteForGood()
  assert.deepEqual(f.changes().at(-1).data.photos.map(({ id }) => id).sort(), [b.id, c.id])
  assert.match(f.screen.main.textContent, /stay here for 30 days/)
  assert.equal(f.library.size, 1)
})

test('an open photo offers everything for it, and says who added it', async () => {
  const f = photoTools([{ ...photo(1), addedBy: 'Ana', fromLibrary: true }, photo(2), photo(3, 'hidden')], { albums: [{ id: 'a'.repeat(32), name: 'Beach' }] })
  await f.settle()
  const [a, b, c] = [...f.library.values()]
  const viewer = openPhoto(f.screen, a)
  assert.match(viewer.textContent, /Added by Ana from your photo library on December 3, 2026/)
  assert.match(viewer.attributes.get('aria-label'), /Added by Ana/)
  const offered = () => viewer.querySelectorAll('div').find(item => item.className === 'viewer-actions').children.map(item => item.textContent)
  assert.deepEqual(offered(), ['Show on TV', 'Hide', 'Album', 'Turn', 'More'])
  await f.tap(f.key('photo-menu:' + a.id))
  assert.match(f.screen.dialog.textContent, /Added by Ana from your photo library on December 3, 2026/)
  assert.deepEqual(['left', 'delete'].map(key => !!f.key(`menu-${key}:${a.id}`)), [true, true])
  const link = f.key('download:' + a.id)
  assert.equal(link.href, '/api/photos/' + a.id + '/full')
  assert.match(link.download, /^hafa-tv-2026-12-03-.*\.jpg$/)
  f.screen.dialog.fire('cancel')
  await f.tap(f.key('turn:' + a.id))
  assert.deepEqual(f.changes().at(-1), { path: photoPath(a, 'turn'), data: { version: 1, to: 'right' } })
  assert.ok(grid(f.screen).querySelectorAll('img').some(image => image.src === '/api/photos/' + a.id + '/thumb?turned=1'), 'a turned picture has another address')
  assert.ok(viewer.querySelectorAll('img').some(image => image.src === '/api/photos/' + a.id + '/full?turned=1'))
  assert.match(toastWords(f.screen), /The TV shows it this way too/)

  openMore(f.screen, b)
  await f.tap(f.key('menu-delete:' + b.id))
  assert.equal(f.screen.document.activeElement.textContent, 'Cancel')
  await f.tap(f.ask('Delete'))
  assert.equal(b.state, 'deleted')
  assert.equal(toastWords(f.screen), 'Photo moved to Recently deleted.')
  await f.tap(f.screen.button('Undo'))
  assert.equal(b.state, 'shown')
  assert.equal(f.screen.location.hash, '#photo=' + b.id)
  closePhoto(f.screen)

  await f.show('hidden')
  openPhoto(f.screen, c)
  assert.deepEqual(offered(), ['Bring back', 'Album', 'Turn', 'More'])
  await f.tap(f.key('change:' + c.id))
  assert.equal(c.state, 'shown')
})

test('many photos go into an album, a new one too, and out again, each with Undo', async () => {
  const beach = { id: 'a'.repeat(32), name: 'Beach' }
  const f = photoTools(several(3, index => ({ albums: index ? [] : [beach.id] })), { albums: [beach] })
  await f.settle()
  const [a, b, c] = [...f.library.values()]
  await f.select(b, c)
  assert.ok(f.key('selected:remove-from-album').disabled, 'none of them is in an album')
  await f.tap(f.key('pick:' + a.id))
  await f.tap(f.key('selected:add-to-album'))
  await f.tap(f.key('pick-album:' + beach.id))
  assert.equal(toastWords(f.screen), '2 photos added to Beach. 1 was already there.')
  await f.tap(f.screen.button('Undo', feedback(f.screen)))
  assert.deepEqual([a, b, c].map(item => item.albums.length), [1, 0, 0], 'the one that was there before stays')

  await f.select(a, b)
  await f.tap(f.key('selected:add-to-album'))
  f.screen.dialog.querySelector('input').value = 'Summer'
  await f.tap(f.ask('Create and add'))
  assert.equal(toastWords(f.screen), '2 photos added to Summer.')
  await f.select(a, b)
  await f.tap(f.key('selected:remove-from-album'))
  f.answers.push({ status: 409, error: 'nothing-to-show', current: { choice: { mode: 'albums', version: 7 }, albums: [] } })
  await f.tap(f.key('pick-album:' + beach.id))
  assert.match(f.screen.dialog.textContent, /No photos would play/)
  await f.tap(f.ask('Do it anyway'))
  assert.deepEqual(f.changes().at(-1).data, { add: [], remove: [b.id, a.id], allowEmpty: true, choiceVersion: 7 })
  assert.equal(toastWords(f.screen), 'Photo removed from Beach.')
})

// The page asks four times before it says that no answer came.
const giveUp = async f => {
  for (const ms of [600, 2500, 7000]) await f.screen.pass(ms)
  await f.settle()
}

test('a new album whose answer got lost is not made twice, and the photos go into it and no other', async () => {
  const albums = []
  const f = photoTools(several(2), { albums, env: { repeats: true } })
  await f.settle()
  const [a] = [...f.library.values()]
  await f.select(a)
  await f.tap(f.key('selected:add-to-album'))
  f.screen.dialog.querySelector('input').value = 'Summer'
  f.line.losesAnswers = true
  albums.push({ id: 'b'.repeat(32), name: 'Aunt’s, made by somebody else just now' })
  await f.tap(f.ask('Create and add'))
  await giveUp(f)
  assert.match(f.screen.dialog.textContent, /may not have gone through|Hafa TV is back/)
  await f.screen.pass(3000)
  assert.match(f.screen.dialog.textContent, /Hafa TV is back\. Check what’s shown here first, then try again\./)
  f.line.losesAnswers = false
  await f.tap(f.ask('Create and add'))
  const numbers = f.sentNumbers('/api/albums/create')
  assert.equal(numbers.length, 5)
  assert.equal(new Set(numbers).size, 1, 'the server knows it is the same album')
  assert.equal(toastWords(f.screen), 'Photo added to Summer.')
  assert.deepEqual(a.albums, [albums.find(({ name }) => name === 'Summer').id])
})

test('tapping again after a lost answer still offers Undo for what the first try changed', async () => {
  const beach = { id: 'a'.repeat(32), name: 'Beach' }
  for (const fresh of [false, true]) {
    const f = photoTools(several(2), { albums: [beach], env: { repeats: true } })
    await f.settle()
    const [a, b] = [...f.library.values()]
    await f.select(a, b)
    await f.tap(f.key('selected:add-to-album'))
    f.line.losesAnswers = f.line.losesLists = true
    await f.tap(f.key('pick-album:' + beach.id))
    await giveUp(f)
    assert.deepEqual([a.albums, b.albums], [[beach.id], [beach.id]])
    if (fresh) {
      f.line.losesLists = false
      await f.screen.pass(3000)
      await f.settle()
    }
    f.line.losesAnswers = f.line.losesLists = false
    await f.tap(f.key('pick-album:' + beach.id))
    const numbers = f.sentNumbers('/api/albums/' + beach.id + '/photos')
    assert.equal(new Set(numbers).size, fresh ? 2 : 1, 'a newer list makes it a new change')
    if (fresh) assert.equal(feedback(f.screen).textContent, '2 were already there.')
    else {
      assert.equal(toastWords(f.screen), '2 photos added to Beach.')
      assert.ok(f.screen.button('Undo', feedback(f.screen)))
    }
  }
})

test('a question can be closed while its change is on the way, and the page still says how it ended', async () => {
  for (const works of [true, false]) {
    const f = photoTools(several(3), { env: { repeats: true } })
    await f.settle()
    const [a] = [...f.library.values()]
    await f.select(a)
    await f.tap(f.key('selected:delete'))
    f.line.losesAnswers = true
    await f.tap(f.ask('Delete'))
    await f.tap(f.ask('Close'))
    assert.equal(f.screen.dialog.open, false)
    if (works) f.line.losesAnswers = false
    await giveUp(f)
    if (works) assert.equal(toastWords(f.screen), 'Photo moved to Recently deleted.')
    else assert.match(f.screen.notice.textContent, /This may not have gone through\./)
  }
})

test('an earlier line with Undo is away while photos are selected, and still there while another change runs', async () => {
  const f = photoTools(several(4))
  await f.settle()
  const [a, b] = [...f.library.values()]
  openMore(f.screen, a)
  await f.tap(f.key('menu-delete:' + a.id))
  await f.tap(f.ask('Delete'))
  closePhoto(f.screen)
  const line = () => f.screen.notice.children.slice(1).map(child => child.textContent) // after its icon
  assert.deepEqual(line(), ['Photo moved to Recently deleted.', 'Undo'])
  await f.select(b)
  assert.deepEqual([line(), feedback(f.screen).textContent], [[], ''])
  await f.tap(f.key('select-cancel'))
  assert.deepEqual(line(), ['Photo moved to Recently deleted.', 'Undo'], 'still time to undo it')

  openPhoto(f.screen, b)
  await f.tap(f.key('album:' + b.id))
  f.screen.dialog.querySelector('input').value = 'Beach'
  let during
  f.answers.push(undefined, () => { during = line() })
  await f.tap(f.ask('Create and add'))
  assert.deepEqual(during, ['Photo moved to Recently deleted.', 'Undo'], 'a tap on it waits its turn')
})

// The next change is answered only when the test calls what this gives, with an error or with nothing.
function holdNext(f) {
  const gate = Promise.withResolvers()
  f.answers.push((path, data, changes) => gate.promise.then(error => error ?? changes(path, data)))
  return async error => { gate.resolve(error); await f.settle() }
}
const sentPhotos = f => f.changes().map(({ path, data }) => [path.split('/').at(-1), ...(data.photos ?? []).map(({ id }) => id)])

test('hiding one photo after the other on a slow connection hides each of them, in turn', async () => {
  const f = photoTools(several(5))
  await f.settle()
  const [e, d, c, b, a] = [...f.library.values()] // As they lie in the library: a first.
  const release = [holdNext(f), holdNext(f), holdNext(f)]
  const next = () => f.tap(f.key('viewer-after'))
  openPhoto(f.screen, a)
  await f.tap(f.key('change:' + a.id))
  await next()
  assert.equal(f.key('change:' + b.id).textContent, 'Hide')
  await f.tap(f.key('change:' + b.id))
  assert.equal(f.key('change:' + b.id).textContent, 'Hiding…', 'its button says so at once')
  await f.tap(f.key('change:' + b.id))
  await next()
  await f.tap(f.key('change:' + c.id))
  assert.deepEqual(sentPhotos(f), [['hide', a.id]], 'one at a time')
  await release[0]()
  assert.deepEqual(sentPhotos(f), [['hide', a.id], ['hide', b.id]])
  assert.equal(f.screen.location.hash, '#photo=' + c.id, 'the photo somebody looks at stays')
  assert.equal(f.key('change:' + c.id).textContent, 'Hiding…')
  assert.equal(toastWords(f.screen), 'Photo hidden.')
  await f.tap(f.screen.button('Undo', f.screen.notice))
  assert.equal(f.screen.notice.querySelectorAll('button').length, 0, 'it was tapped, so it’s gone')
  await release[1]()
  await release[2]()
  assert.deepEqual(sentPhotos(f), [['hide', a.id], ['hide', b.id], ['hide', c.id], ['restore', a.id]], 'and none of them twice')
  assert.deepEqual([a, b, c, d, e].map(({ state }) => state), ['shown', 'hidden', 'hidden', 'shown', 'shown'])
  assert.equal(new Set(f.sentNumbers('/api/photos/many/hide')).size, 3, 'each has its own number')
  assert.equal(f.screen.location.hash, '#photo=' + a.id, 'the photo that came back is there to see')
})

test('Undo, turning, deleting and choosing several wait their turn too', async () => {
  const f = photoTools(several(5))
  await f.settle()
  const [e, d, c, b, a] = [...f.library.values()]
  openPhoto(f.screen, a)
  await f.tap(f.key('change:' + a.id))
  const undo = f.screen.button('Undo', f.screen.notice)
  const release = holdNext(f)
  await f.tap(f.key('turn:' + b.id))
  await f.tap(undo)
  await f.tap(f.key('viewer-after'))
  openMore(f.screen, c)
  await f.tap(f.key('menu-delete:' + c.id))
  await f.tap(f.ask('Delete'))
  assert.ok(f.screen.button('Deleting…', f.screen.dialog), 'the question says it’s on its way')
  await f.tap(f.ask('Close'))
  closePhoto(f.screen)
  await f.select(d, e)
  await f.tap(f.key('selected:hide'))
  assert.equal(f.count(), 'Hiding 2 photos…')
  assert.deepEqual(sentPhotos(f).map(([what]) => what), ['hide', 'turn'])
  f.answers.push(undefined, undefined)
  const releaseLast = holdNext(f)
  await release()
  await f.settle()
  assert.deepEqual(sentPhotos(f).map(([what]) => what), ['hide', 'turn', 'restore', 'delete', 'hide'])
  assert.equal(f.count(), 'Hiding 2 photos…', 'until its own turn is done')
  await releaseLast()
  assert.deepEqual([a, b, c, d, e].map(({ state }) => state), ['shown', 'shown', 'deleted', 'hidden', 'hidden'])
  assert.equal(b.turned, 1)
  assert.equal(f.key('select-cancel').parentElement.parentElement.hidden, true, 'choosing is over')
})

test('a change that fails doesn’t hold up the next, and one photo that was changed twice isn’t somebody else’s', async () => {
  const f = photoTools(several(3))
  await f.settle()
  const [c, b, a] = [...f.library.values()]
  let release = holdNext(f)
  openPhoto(f.screen, a)
  await f.tap(f.key('change:' + a.id))
  await f.tap(f.key('viewer-after'))
  await f.tap(f.key('turn:' + b.id))
  assert.equal(f.key('turn:' + b.id).textContent, 'Turning…')
  await release({ status: 503, error: 'try-again' })
  assert.deepEqual([a.state, b.turned], ['shown', 1])
  closePhoto(f.screen)
  // Hidden, and deleted with another one before that answer is here.
  release = holdNext(f)
  openPhoto(f.screen, a)
  await f.tap(f.key('change:' + a.id))
  closePhoto(f.screen)
  await f.select(a, c)
  await f.tap(f.key('selected:delete'))
  await f.tap(f.ask('Delete'))
  await release()
  await f.settle()
  assert.deepEqual([a.state, c.state], ['deleted', 'deleted'])
})

test('of several changes to one photo that wait, each goes with the version the last one left', async () => {
  const sent = []
  const gates = []
  const [mine] = several(1)
  const changes = photoChangesAlone({
    now: () => ({ list: null, photos: [mine] }), isCurrent: () => true, changeNumber: randomUUID, applied() {}, say() {}, onBusy() {}, reload: async () => {},
    problem: {}, onAccessLost() {},
    api(path, { version }) {
      sent.push(version)
      return new Promise(resolve => gates.push(() => resolve({ id: mine.id, state: 'shown', version: version + 1 })))
    }
  })
  const answerNext = async () => { gates.shift()(); await settle() }
  changes.turn({ ...mine, version: 1 }, 'right')
  changes.turn({ ...mine, version: 1 }, 'right')
  await settle()
  await answerNext()
  changes.turn({ ...mine, version: 2 }, 'right') // The list knows of the first one by now.
  await answerNext()
  await answerNext()
  assert.deepEqual(sent, [1, 2, 3])
  // What somebody else did in between stays somebody else's.
  changes.turn({ ...mine, version: 7 }, 'right')
  await settle()
  await answerNext()
  changes.turn({ ...mine, version: 5 }, 'right')
  await settle()
  assert.deepEqual(sent, [1, 2, 3, 7, 5])
})

test('choosing goes on when a photo that isn’t chosen was changed', async () => {
  const f = photoTools(several(3))
  await f.settle()
  const [c, b, a] = [...f.library.values()]
  const release = holdNext(f)
  openPhoto(f.screen, a)
  await f.tap(f.key('change:' + a.id))
  closePhoto(f.screen)
  await f.select(b, c)
  await release()
  assert.equal(a.state, 'hidden')
  assert.equal(f.count(), '2 selected')
  assert.equal(f.key('select-cancel').parentElement.parentElement.hidden, false)
})

test('what still waits isn’t sent once the right to change photos is gone', async () => {
  const f = photoTools(several(3))
  await f.settle()
  const [, b, a] = [...f.library.values()]
  const release = holdNext(f)
  openPhoto(f.screen, a)
  await f.tap(f.key('change:' + a.id))
  await f.tap(f.key('viewer-after'))
  await f.tap(f.key('change:' + b.id))
  f.screen.setAccess('member', 'uploads')
  await release()
  assert.deepEqual(sentPhotos(f), [['hide', a.id]])
})

test('hiding one photo of an album after the other does each, too', async () => {
  const [a1, gates] = [albumId(1), []]
  const photos = [1, 2, 3].map(number => albumPhoto(number, 'shown', { albums: [a1] }))
  const f = albumsHarness({ albums: [{ id: a1, name: 'Family' }], photos, onRequest(path) {
    if (path.startsWith('/api/photos/many/') || path.endsWith('/photos') && path.startsWith('/api/albums/')) gates.push(path)
  } })
  await setImmediate()
  f.screen.buttonByKey('open:' + a1).fire('click')
  const shown = grid(f.screen).children.map(tile => tile.dataset.photo)
  openPhoto(f.screen, { id: shown[0] })
  for (const [index, key] of ['change:', 'take-out:'].entries()) {
    f.screen.buttonByKey(key + shown[index]).fire('click')
    if (!index) f.screen.buttonByKey('viewer-after').fire('click')
  }
  assert.match(f.screen.buttonByKey('take-out:' + shown[1]).textContent, /Taking out…/)
  for (let i = 0; i < 4; i++) await settled()
  assert.deepEqual(gates, ['/api/photos/many/hide', '/api/albums/' + a1 + '/photos'])
})

test('a link to the skipped photos opens the library for somebody who may not see them', async () => {
  for (const opened of [false, true]) {
    const f = framePage(opened ? '/photos' : '/photos#skipped', { role: { id: 'kid', name: 'Kid', role: 'member', rights: [], state: 'active' } })
    await settle()
    if (opened) {
      await f.tab('/')
      f.p.history.pushState(null, '', '/photos#skipped')
      f.p.event('popstate')
      await settle()
    }
    assert.equal(f.p.location.pathname + f.p.location.hash, '/photos')
    assert.doesNotMatch(f.p.main.textContent, /No skipped photos/)
    assert.equal(grid(f.p).children.length, 2)
  }
})

test('a photo in the games whose file is missing can still be taken out of them', async () => {
  const game = { kind: 'place', name: 'Lantern Cove', year: null, version: 1, state: 'resting' }
  const f = gamesHarness([gamePhoto(1, { fileMissing: true, game }), gamePhoto(2, { fileMissing: true }), gamePhoto(3)])
  await settled()
  const p = f.screen
  openPhoto(p, f.getPhotos()[1])
  assert.equal(p.buttonByKey('photo-menu:' + f.getPhotos()[1].id), undefined, 'nothing more to do with this one')
  closePhoto(p)
  openMore(p, f.getPhotos()[0])
  assert.match(p.dialog.textContent, /Lantern Cove/)
  assert.ok(p.button('Take out of games', p.dialog))
})

test('the last deleted photo that’s brought back or removed closes, and the page stays Photos', async () => {
  for (const [key, question] of [['change:'], ['remove:', true]]) {
    const f = photoTools([photo(1, 'deleted'), photo(2)], { env: { lateBack: true } })
    await f.settle()
    f.screen.tab('/')
    await f.settle()
    f.screen.tab('/photos')
    await f.settle()
    await f.show('deleted')
    openPhoto(f.screen, photo(1))
    await f.tap(f.key(key + photo(1).id))
    if (question) await f.deleteForGood()
    await f.settle()
    assert.equal(f.screen.location.pathname + f.screen.location.hash, '/photos', key)
    assert.equal(viewerOf(f.screen), undefined)
    // And the next photo closes as usual.
    await f.show('all')
    openPhoto(f.screen, photo(2))
    closePhoto(f.screen)
    closePhoto(f.screen)
    await f.settle()
    assert.equal(f.screen.location.pathname + f.screen.location.hash, '/photos')
    assert.equal(viewerOf(f.screen), undefined)
  }
})

test('sending photos from TV shows the whole library from its top, and choosing none leaves it as it was', async () => {
  const f = photoTools([photo(1, 'hidden'), photo(2)])
  const { screen } = f
  await f.settle()
  screen.scroll(740)
  screen.tab('/')
  await f.settle()
  await f.tap(screen.main.querySelector('.tv-doors').children[0])
  assert.equal(screen.location.pathname, '/photos')
  pickFiles(screen, [])
  await f.settle()
  assert.equal(screen.scrollY, 740, 'nothing was chosen')
  await f.show('hidden')
  assert.equal(f.key('photo-filter').textContent, 'Hidden')
  pickFiles(screen, [synthFile('beach.jpg')])
  await f.settle()
  assert.equal(f.key('photo-filter').textContent, 'Filter')
  assert.deepEqual(f.tiles(), [photo(2).id, photo(1).id])
  assert.equal(screen.scrollY, 0)
  screen.scroll(740)
  pickFiles(screen, [synthFile('hill.jpg')])
  await f.settle()
  assert.equal(screen.scrollY, 0)
})

test('sending photos into an album leaves the page where it is, and the library’s filter is back to normal', async () => {
  const beach = { id: 'a'.repeat(32), name: 'Beach' }
  const f = photoTools([photo(1, 'hidden'), { ...photo(2), albums: [beach.id] }], { albums: [beach] })
  await f.settle()
  await f.show('hidden')
  f.screen.tab('/albums')
  await f.settle()
  await f.tap(f.key('open:' + beach.id))
  f.screen.scroll(200)
  await f.tap(f.key('album-send-new'))
  pickFiles(f.screen, [synthFile('beach.jpg')])
  await f.settle()
  assert.equal(f.screen.location.pathname, '/albums')
  assert.equal(f.screen.scrollY, 200)
  f.screen.tab('/photos')
  await f.settle()
  assert.equal(f.key('photo-filter').textContent, 'Filter')
  assert.equal(f.key('photo-filter').getAttribute('aria-pressed'), 'false')
})

test('the button that deletes for good is never where the finger just was, and waits a second', async () => {
  // Where the buttons of a question land, by their order and the space above them: next to each other
  // on a wide screen, one under the other on a small phone.
  const wide = 400
  const small = 200
  for (const { width, finger, order, space = [] } of [
    { width: wide, finger: [210, 300, 60, 46], order: ['Delete for good', 'Cancel'] },
    { width: wide, finger: [0, 300, 60, 46], order: ['Cancel', 'Delete for good'] },
    { width: small, finger: [0, 354, 200, 46], order: ['Delete for good', 'Cancel'] },
    { width: small, finger: [0, 292, 200, 46], order: ['Cancel', 'Delete for good'] },
    { width: small, finger: [0, 320, 200, 40], order: ['Cancel', 'Delete for good'], space: ['32px', '0px'] },
    { width: small, finger: [0, 350, 200, 12], order: ['Delete for good', 'Cancel'], space: ['0px', '16px'] },
    { width: small, finger: [0, 600, 200, 46], order: ['Cancel', 'Delete for good'] }
  ]) {
    for (const way of ['empty-deleted', 'remove', 'selected:remove']) {
      const f = photoTools([{ ...photo(1, 'deleted'), was: 'shown', daysLeft: 4 }, photo(2)])
      await f.settle()
      await f.show('deleted')
      const [a] = [...f.library.values()]
      if (way === 'remove') openPhoto(f.screen, a)
      if (way === 'selected:remove') await f.select(a)
      const { button } = f.screen
      const opener = f.key(way === 'remove' ? 'remove:' + a.id : way)
      const rect = ([left, top, width, height]) => ({ left, top, width, height, right: left + width, bottom: top + height })
      const Element = Object.getPrototypeOf(opener)
      Object.defineProperty(Element, 'style', { get() { return this.ownStyle ??= {} } })
      Element.getBoundingClientRect = function () {
        if (this === opener) return rect(this.isConnected ? finger : [0, 0, 0, 0])
        const actions = this.parentElement
        const index = actions?.className === 'actions' && f.screen.dialog.contains(actions) ? actions.children.indexOf(this) : -1
        if (index < 0) return rect([0, 0, 0, 0])
        const down = 300 + ((parseInt(actions.style.marginTop) || 0) - (parseInt(actions.style.marginBottom) || 0)) / 2 // A question is in the middle of the screen.
        return rect(width === wide ? [index * 200, down, 190, 46] : [0, down + index * 54, 200, 46])
      }
      opener.fire('click')
      const where = [way, width, ...finger].join(' ')
      const forGood = button('Delete for good', f.screen.dialog)
      assert.deepEqual(forGood.parentElement.children.map(child => child.textContent), order, where)
      assert.deepEqual([forGood.parentElement.style.marginTop, forGood.parentElement.style.marginBottom].filter(Boolean), space, where)
      const [place, tapped] = [forGood.getBoundingClientRect(), rect(finger)]
      assert.ok(place.left >= tapped.right || place.right <= tapped.left || place.top >= tapped.bottom || place.bottom <= tapped.top, where)
      assert.equal(f.screen.document.activeElement.textContent, 'Cancel')
      // A second tap in the same place, wherever it lands.
      await f.screen.pass(800)
      assert.ok(forGood.disabled, where)
      await f.screen.pass(200)
      assert.ok(!forGood.disabled, where)
      assert.equal(f.changes().length, 0)
    }
  }
})

test('no page asks to delete one photo at the address where an older server deletes for good', async () => {
  for (const name of readdirSync(new URL('public/', import.meta.url))) {
    if (name.endsWith('.js')) assert.doesNotMatch(readFileSync(new URL('public/' + name, import.meta.url), 'utf8'), /['}]\/delete/, name)
  }
  const ways = {
    async menu(f, { id }) {
      openMore(f.screen, { id })
      await f.tap(f.key('menu-delete:' + id))
      await f.tap(f.ask('Delete'))
    },
    async missing(f, photo) { // Its picture is gone, so Delete stands in the place of Hide.
      photo.fileMissing = true
      await f.screen.pass(3000)
      openPhoto(f.screen, photo)
      await f.tap(f.key('delete:' + photo.id))
      await f.tap(f.ask('Delete'))
    },
    async undo(f, photo) {
      photo.state = 'deleted'
      photo.was = 'shown'
      await f.screen.pass(3000)
      await f.show('deleted')
      openPhoto(f.screen, photo)
      await f.tap(toggle(f.screen, photo))
      f.screen.calls.length = 0
      await f.tap(f.screen.button('Undo'))
    }
  }
  const old = () => ({ status: 404, error: 'not-found' }) // As the server from before many photos.
  for (const [name, way] of Object.entries(ways)) {
    const f = photoTools(several(2))
    await f.settle()
    const [a] = [...f.library.values()]
    const { version } = a
    await way(f, a)
    assert.deepEqual(f.changes().at(-1), { path: '/api/photos/many/delete', data: name === 'undo'
      ? { photos: [{ id: a.id, version: version + 1 }], allowEmpty: true } : { photos: [{ id: a.id, version }] } }, name)
    assert.equal(a.state, 'deleted', name)
    assert.ok(f.changes().every(({ path }) => !/[0-9a-f]{32}.delete/.test(path)), name)

    const g = photoTools(several(2))
    await g.settle()
    const [b] = [...g.library.values()]
    g.answers.push(...(name === 'undo' ? [undefined] : []), old)
    await way(g, b)
    assert.match(name === 'undo' ? toastWords(g.screen) : g.screen.dialog.textContent, /Hafa TV changed while this page was open\. Reload the page and try again\./, name)
    assert.ok(g.library.has(b.id))
  }
  // Somebody else was faster, or it's gone for good.
  const f = photoTools(several(3))
  await f.settle()
  const [a, b] = [...f.library.values()]
  f.answers.push(() => { a.state = 'deleted'; a.version++; a.daysLeft = 30 }, () => { f.library.delete(b.id) })
  await ways.menu(f, a)
  assert.equal(toastWords(f.screen), 'Photo moved to Recently deleted.')
  assert.equal(f.screen.notice.querySelectorAll('button').length, 0, 'not this person’s to undo')
  await ways.menu(f, b)
  assert.equal(toastWords(f.screen), 'Couldn’t delete the photo. Someone deleted it for good.')
})

test('deleting one photo that turns out to be the last one playing asks again and says so', async () => {
  const f = photoTools(several(2))
  await f.settle()
  const [a, b] = [...f.library.values()]
  openMore(f.screen, a)
  await f.tap(f.key('menu-delete:' + a.id))
  assert.doesNotMatch(f.screen.dialog.textContent, /plain background/)
  f.answers.push(() => { b.state = 'hidden'; b.version++; return { status: 409, error: 'nothing-to-show' } })
  await f.tap(f.ask('Delete'))
  assert.equal(a.state, 'shown')
  assert.equal(f.screen.dialog.open, true)
  assert.equal(f.changes().at(-1).data.allowEmpty, undefined)
  assert.match(f.screen.dialog.textContent, /No photos would play/)
  await f.tap(f.ask('Do it anyway'))
  assert.equal(f.changes().at(-1).data.allowEmpty, true)
  assert.equal(a.state, 'deleted')
  assert.equal(f.screen.dialog.open, false)
})

test('a turned photo shows the new way even when the list can’t be loaded afterwards', async () => {
  const f = photoTools(several(2))
  await f.settle()
  const [a] = [...f.library.values()]
  const address = () => grid(f.screen).querySelectorAll('img').map(image => image.src).find(src => src.includes(a.id))
  f.line.losesLists = true
  openMore(f.screen, a)
  await f.tap(f.key('menu-left:' + a.id))
  assert.match(address(), /thumb\?turned=3$/)
  await f.screen.pass(12_000) // It gives up on the list.
  await f.settle()
  await f.tap(f.key('turn:' + a.id))
  assert.match(address(), /thumb$/)
})

test('a member who may edit photos has all of it but Delete now and Empty, and an open page follows a change', async () => {
  const role = { ...tablet, state: 'active', rights: ['photos'] }
  const f = photoTools([...several(3), { ...photo(9, 'deleted'), was: 'shown', daysLeft: 4 }], { role })
  await f.settle()
  const [a, b, , gone] = [...f.library.values()]
  await f.select(a)
  await f.tap(f.key('selected:delete'))
  await f.tap(f.ask('Delete'))
  assert.equal(a.state, 'deleted')
  await f.show('deleted')
  assert.equal(f.key('empty-deleted').hidden, true)
  openPhoto(f.screen, gone)
  assert.equal(f.key('change:' + gone.id).textContent, 'Bring back')
  assert.equal(f.key('remove:' + gone.id), undefined)
  closePhoto(f.screen)
  await f.tap(f.key('select-photos'))
  assert.equal(f.key('selected:remove'), undefined)
  f.screen.event('keydown', { key: 'Escape' })

  // An owner is made a member while the question is open: nothing goes for good.
  role.role = 'owner'
  f.screen.setAccess('owner')
  await f.screen.pass(3000)
  await f.settle()
  assert.equal(f.key('empty-deleted').hidden, false)
  await f.tap(f.key('empty-deleted'))
  f.answers.push(() => {
    role.role = 'member'
    f.screen.setAccess('member', 'photos')
    return { status: 403, error: 'access-denied', access: accessLine(role) }
  })
  await f.deleteForGood()
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.library.size, 4)
  assert.equal(f.key('empty-deleted').hidden, true)

  // And without the switch the tools go away, also in the middle of choosing.
  await f.show('all')
  await f.select(b)
  role.rights = []
  f.screen.setAccess('member')
  await f.screen.pass(3000)
  await f.settle()
  assert.equal(f.key('pick:' + b.id), undefined)
  assert.equal(f.key('select-photos').hidden, true)
  openPhoto(f.screen, b)
  assert.ok(f.key('download:' + b.id))
  assert.equal(f.key('photo-menu:' + b.id), undefined)
  assert.equal(f.key('change:' + b.id), undefined)
  assert.deepEqual(f.tiles().sort(), [...f.library.values()].filter(({ state }) => state === 'shown').map(({ id }) => id).sort())
})

test('dragging sideways chooses everything on the way, and up and down stays scrolling', async () => {
  const f = photoTools(several(8))
  await f.settle()
  await f.tap(f.key('select-photos'))
  const ids = f.tiles()
  f.screen.document.elementFromPoint = x => ({ closest: () => ({ dataset: { photo: ids[Math.floor(x / 100)] } }) })
  const send = (name, x, y, more) => {
    const detail = { pointerId: 1, isPrimary: true, pointerType: 'touch', clientX: x, clientY: y, ...more }
    if (name === 'pointerdown') grid(f.screen).fire(name, detail)
    else f.screen.event(name, detail)
  }
  const chosen = () => ids.map((id, index) => f.key('pick:' + id).attributes.get('aria-pressed') === 'true' ? index : null).filter(index => index !== null)
  send('pointerdown', 150, 300)
  send('pointermove', 152, 340)
  send('pointercancel', 152, 340)
  assert.deepEqual(chosen(), [])
  send('pointerdown', 150, 300)
  send('pointermove', 180, 300)
  send('pointermove', 550, 300)
  assert.deepEqual(chosen(), [1, 2, 3, 4, 5])
  send('pointermove', 350, 300)
  assert.deepEqual(chosen(), [1, 2, 3], 'going back lets go again')
  send('pointerup', 350, 300)
  f.key('pick:' + ids[3]).fire('click')
  assert.deepEqual(chosen(), [1, 2, 3], 'letting go is not a tap')
  await f.screen.pass(1)
  send('pointerdown', 250, 300)
  send('pointermove', 280, 300)
  send('pointerup', 280, 300)
  assert.deepEqual(chosen(), [1, 3], 'starting on a chosen photo takes photos out')

  // A photo that comes while the finger is down isn't on the way. What's chosen stays.
  await f.screen.pass(1)
  send('pointerdown', 450, 300)
  send('pointermove', 550, 300)
  const late = { ...photo(9), added: 1, albums: [] }
  f.library.set(late.id, late)
  await f.screen.pass(3000)
  await f.settle()
  assert.equal(f.key('pick:' + late.id), undefined, 'nothing moves under the finger')
  f.screen.document.elementFromPoint = () => ({ closest: () => ({ dataset: { photo: late.id } }) })
  send('pointermove', 850, 300)
  assert.deepEqual(chosen(), [1, 3, 4, 5])
  send('pointerup', 850, 300)
  f.screen.event('keydown', { key: 'Escape' })
  assert.equal(f.key('pick:' + ids[0]), undefined)
  await f.screen.pass(4000)
  await f.settle()
  assert.ok(f.key('open-photo:' + late.id), 'it comes once choosing is over')
})

test('the order turns around and is kept, and a member can look but not change', async () => {
  const f = photoTools(several(3, index => ({ added: 1_800_000_000_000 + index })))
  await f.settle()
  const newest = f.tiles()
  await f.tap(f.key('photo-filter'))
  await f.tap(f.key('segment:oldest'))
  assert.deepEqual(f.tiles(), newest.toReversed())
  assert.equal([...f.screen.storage].find(([key]) => key.endsWith(':order'))[1], 'oldest')

  const m = photoTools(several(2), { role: { ...tablet, state: 'active' } })
  await m.settle()
  const [a] = [...m.library.values()]
  await m.tap(m.key('photo-filter'))
  assert.ok(m.key('segment:oldest'))
  assert.equal(m.key('photo-filter:hidden'), undefined)
  m.screen.dialog.fire('cancel')
  assert.equal(m.key('select-photos').hidden, true)
  await m.tap(m.key('open-photo:' + a.id))
  assert.ok(m.key('download:' + a.id))
  for (const key of ['change:', 'album:', 'turn:', 'photo-menu:', 'delete:']) assert.equal(m.key(key + a.id), undefined)
})

test('the way to the second address is under This phone and People, only when there is one, and never above the photos', async () => {
  // The page, and the sheet "This phone" behind the initial on Home.
  const text = app => app.main.textContent + app.dialog.textContent
  const phone = app => app.buttonByKey('this-phone').click()
  const respond = place => path => path === '/api/session' ? { ...owner, ...(place && { place }) }
    : path === '/api/devices' ? overview() : path === '/api/photos' ? { shown: [], hidden: [] } : {}
  for (const path of ['/', '/devices']) {
    const app = page(path, respond())
    await settle()
    assert.doesNotMatch(text(app), /Tailscale|away from home/i, path)
  }
  const kept = new Map()
  const home = page('/', respond('home'), kept)
  await settle()
  assert.doesNotMatch(home.main.textContent, /Tailscale|away from home/)
  const later = page('/', respond('home'), kept)
  await settle()
  assert.doesNotMatch(text(later), /away from home/)
  phone(later)
  assert.match(later.dialog.textContent, /Use this away from home/)
  const devices = page('/devices', respond('home'), kept)
  await settle()
  assert.match(devices.main.textContent, /Use this away from home/)
  const member = page('/', path => path === '/api/session' ? { ...tablet, state: 'active', place: 'home' } : { shown: [] }, kept)
  await settle()
  phone(member)
  assert.match(member.dialog.textContent, /Test tablet.*Use this away from home/, 'a member has no People page')
  const nowhere = page('/', respond())
  await settle()
  phone(nowhere)
  assert.doesNotMatch(text(nowhere), /Tailscale|away from home/i)
})

test('going to the second address asks about Tailscale first, then opens the link once', async () => {
  let answer = { error: 'away-off', status: 503 }
  const link = 'https://away.example.test/across#synthetic'
  const app = page('/devices', path => path === '/api/session' ? { ...owner, place: 'home' }
    : path === '/api/devices' ? overview() : path === '/api/crossing' ? answer : {})
  app.location.assign = to => { app.went = to }
  await settle()
  app.buttonByKey('cross').click()
  assert.match(app.dialog.textContent, /Is Tailscale on\?/)
  assert.equal(app.calls.filter(call => call.path === '/api/crossing').length, 0)
  const send = () => app.dialog.firstChild.fire('submit')
  send()
  await settle()
  assert.match(app.dialog.textContent, /isn’t connected to Tailscale right now/)
  assert.equal(app.went, undefined)
  answer = { link, expires: 0 }
  send()
  await settle()
  assert.equal(app.went, link)
})

test('arriving with a link asks first, then signs in, clears the link and says what to bookmark', async () => {
  let signedIn = false, lost = 0
  const numbers = new Set()
  const link = { name: 'Kid tablet', already: false, here: null }
  const respond = (path, data, number) => {
    if (path === '/api/session') return signedIn ? { ...owner, place: 'away' } : { state: 'signed-out', place: 'away' }
    if (path === '/api/cross-preview') return link
    if (path === '/api/join-cookie') return signedIn ? { error: 'already-approved', status: 409 } : {}
    if (path === '/api/cross') {
      assert.deepEqual(data, { secret: 'synthetic' })
      numbers.add(number)
      signedIn = true
      if (lost++ < 4) throw new TypeError('Failed to fetch')
      return { device: 'owner' }
    }
    return { shown: [], hidden: [] }
  }
  const app = page('/across#synthetic', respond, new Map(), { repeats: true })
  const sent = path => app.calls.filter(call => call.path === path)
  await settle()
  assert.match(app.main.textContent, /Use this as Kid tablet\?.*Did somebody else send you this link\? Then close this page/)
  assert.equal(app.main.querySelectorAll('button').length, 1)
  assert.deepEqual([...new Set(app.calls.map(call => call.path))], ['/api/cross-preview'], 'nothing is signed in before the yes')
  assert.equal(app.location.hash, '#synthetic', 'a reload asks again')
  // The answer gets lost, also each time the page sends it again by itself. Another tap finds out how it went.
  app.button('Yes, sign in', app.main).click()
  await settle()
  await app.pass(12_000)
  await settle()
  assert.match(app.main.textContent, /Can’t reach Hafa TV\. Check that you’re on home Wi-Fi, or that Tailscale is on\. This may not have gone through/)
  app.button('Yes, sign in', app.main).click()
  await settle(); await settle()
  assert.equal(app.location.pathname + app.location.hash, '/')
  assert.match(app.main.textContent, /You’re signed in here too.*Save this page on your phone/)
  assert.equal(sent('/api/cross').length, 5)
  assert.equal(numbers.size, 1, 'every try is the same change')

  link.already = true
  const known = page('/across#synthetic', respond)
  await settle()
  assert.equal(known.location.pathname, '/')
  assert.doesNotMatch(known.main.textContent, /signed in here too|Use this as/, 'there is nothing to ask')

  const finished = page('/across#synthetic', path => path === '/api/cross-preview' ? { error: 'link-finished', status: 404 } : { state: 'signed-out', place: 'away' })
  await settle()
  assert.match(finished.main.textContent, /This link is finished.*once, for 2 minutes/)
  assert.equal(finished.location.hash, '')
})

test('a browser that is another device here is told so, and can switch or stay', async () => {
  for (const choice of ['Switch', 'Stay Living room tablet']) {
    let now = { ...tablet, state: 'active', place: 'away' }
    const app = page('/across#synthetic', path => path === '/api/session' ? now
      : path === '/api/cross-preview' ? { name: 'Kid tablet', already: false, here: 'Living room tablet' }
        : path === '/api/cross' ? (now = { ...owner, place: 'away' }, { device: 'owner' }) : { shown: [], hidden: [] })
    await settle()
    assert.match(app.main.textContent, /Switch to Kid tablet\?.*this phone is Living room tablet now.*Living room tablet stays under People/)
    app.button(choice, app.main).click()
    await settle(); await settle()
    const paths = app.calls.map(call => call.path)
    assert.equal(paths.includes('/api/cross'), choice === 'Switch')
    assert.ok(!paths.includes('/api/join-cookie'), 'it keeps its cookie')
    assert.equal(app.location.pathname + app.location.hash, '/')
    assert.equal(/signed in here too/.test(app.main.textContent), choice === 'Switch')
  }
})

test('the only owner’s browser is told why it can’t switch', async () => {
  const app = page('/across#synthetic', path => path === '/api/cross-preview' ? { name: 'Kid tablet', already: false, here: 'Kitchen laptop' }
    : path === '/api/cross' ? { error: 'only-owner-here', status: 409 } : { shown: [], hidden: [] })
  await settle()
  app.button('Switch', app.main).click()
  await settle()
  assert.match(app.main.textContent, /only phone or computer that can manage.*nobody could manage people any more\. Let somebody else manage first/)
  assert.ok(app.button('Stay Kitchen laptop', app.main))
})

test('without a connection the page says what to check at each address', async () => {
  const words = async (path, storage, answers = () => {}) => {
    const app = page(path, name => answers(name) ?? Promise.reject(new TypeError('Failed to fetch')), storage, { })
    await settle(); await app.pass(2000); await settle()
    return app.main.textContent
  }
  const home = /Check that you’re on home Wi-Fi\./, away = /Can’t reach Hafa TV\. Check that Tailscale is on\./
  assert.match(await words('/', new Map()), home)
  assert.match(await words('/across#synthetic', new Map()), /home Wi-Fi, or that Tailscale is on\./)
  // The away page remembers which one it is, for the next time it opens without a connection.
  const kept = new Map()
  const app = page('/photos', path => path === '/api/session' ? { ...owner, place: 'away' } : { shown: [], hidden: [] }, kept)
  await settle()
  assert.equal(app.main.querySelector('h1').textContent, 'Photos')
  assert.match(await words('/', kept), away)
})

test('an invite says which address it works at', async () => {
  for (const [place, kind, message] of [['home', 'Works on home Wi-Fi', /Open this on the home Wi-Fi/], ['away', 'Works with Tailscale', /Turn on Tailscale and open this/]]) {
    let invites = [{ ...invitation, id: 'older', place: place === 'home' ? 'away' : 'home' }]
    const app = page('/devices', path => {
      if (path === '/api/session') return { ...owner, place }
      if (path === '/api/invites') {
        invites = [{ ...invitation, place }, ...invites]
        return { id: 'invite', secret, expires: invitation.expires, name: null }
      }
      return overview({ invites })
    })
    await settle()
    assert.match(app.main.textContent, new RegExp('Ends .* · ' + (place === 'home' ? 'Works with Tailscale' : 'Works on home Wi-Fi')))
    inviteForm(app).fire('submit')
    await settle()
    assert.match(app.dialog.textContent, new RegExp(kind + '\\.'))
    const sms = app.dialog.querySelectorAll('a').find(anchor => anchor.textContent === 'Message')
    assert.match(decodeURIComponent(sms.href), message)
  }
})

// Devices with people who really change, like on the server.
function peoplePage({ people = [owner, tablet], path = '/devices', onRequest, storage, env } = {}) {
  let devices = structuredClone(people)
  const f = {
    get devices() { return devices },
    set(id, patch) { devices = devices.map(device => device.id === id ? { ...device, ...patch } : device) },
    remove(id) { devices = devices.filter(device => device.id !== id) }
  }
  f.p = page(path, async (reqPath, data, number) => {
    const override = await onRequest?.(reqPath, data, f, number)
    if (override !== undefined) return override
    if (reqPath === '/api/session') return owner
    if (reqPath === '/api/devices') return overview({ devices: structuredClone(devices) })
    if (reqPath === '/api/devices/right') {
      f.set(data.id, { rights: withRight(devices.find(device => device.id === data.id).rights, data.right, data.on) })
      return { status: 204 }
    }
    if (reqPath === '/api/devices/role') { f.set(data.id, { role: data.role, ...(data.role === 'member' && { rights: familyRights }) }); return { status: 204 } }
    if (reqPath === '/api/devices/remove') { f.remove(data.id); return { status: 204 } }
    assert.fail(reqPath)
  }, storage, env)
  f.right = right => f.p.buttonByKey('person:right:' + right)
  f.state = right => f.right(right).getAttribute('aria-checked')
  f.said = () => toastWords(f.p)
  f.undo = () => f.p.notice.querySelectorAll('button')[0]
  f.sent = reqPath => f.p.calls.filter(call => call.path === reqPath).map(call => call.data)
  return f
}
const specialOf = f => f.p.main.querySelector('.special')
const answered = async () => { for (let i = 0; i < 5; i++) await setImmediate() }

test('tapping a person shows their switches, and one tap saves one switch and says so', async () => {
  const f = peoplePage({ people: [owner, { ...tablet, rights: [] }] })
  await answered()
  assert.match(f.p.main.textContent, /Test tabletFamily · Sends photos/)
  assert.match(f.p.main.textContent, /Test ownerCan manage · You/)
  f.p.buttonByKey('person:tablet').fire('click')
  assert.equal(f.p.location.hash, '#device=tablet')
  assert.equal(f.p.document.activeElement.textContent, 'Test tablet')
  assert.match(f.p.main.textContent, /Last seen/)
  assert.match(f.p.main.textContent, /Special rightsChanged/, 'not what Family usually has')
  for (const right of ['tv-remote', 'games', 'uploads', 'photos', 'tv']) {
    const control = f.right(right)
    assert.equal(control.getAttribute('role'), 'switch')
    assert.equal(control.getAttribute('aria-checked'), 'false')
    const byId = id => [...control.querySelectorAll('span'), ...control.querySelectorAll('strong')].find(part => part.id === id)
    assert.ok(byId(control.getAttribute('aria-labelledby')).textContent)
    for (const id of control.getAttribute('aria-describedby').split(' ')) assert.ok(byId(id).textContent, id)
  }
  f.right('photos').fire('click')
  assert.equal(f.right('photos').getAttribute('aria-busy'), 'true')
  assert.equal(f.state('photos'), 'true')
  f.right('photos').fire('click') // Still on its way.
  await answered()
  assert.deepEqual(f.sent('/api/devices/right'), [{ id: 'tablet', right: 'photos', on: true }])
  assert.equal(f.said(), 'Saved. Test tablet can now edit photos and albums.')
  assert.equal(f.state('photos'), 'true')
  assert.equal(f.right('photos').getAttribute('aria-busy'), 'false')
  f.right('photos').fire('click')
  await answered()
  assert.equal(f.said(), 'Saved. Test tablet can’t edit photos and albums any more.')
  assert.equal(f.state('photos'), 'false')
  f.right('games').fire('click')
  await answered()
  f.p.buttonByKey('person-back').fire('click')
  assert.equal(f.p.location.hash, '')
  assert.equal(f.p.document.activeElement, f.p.buttonByKey('person:tablet'))
  assert.match(f.p.main.textContent, /Test tabletFamily · Sends photos and starts games/)
})

test('a list from before the tap never moves the switch back while it saves', async () => {
  const answer = Promise.withResolvers()
  const f = peoplePage({ people: [owner, { ...tablet, rights: [] }], onRequest: path => path === '/api/devices/right' ? answer.promise : undefined })
  await answered()
  f.p.buttonByKey('person:tablet').fire('click')
  f.right('games').fire('click')
  await f.p.pass(3000)
  assert.equal(f.state('games'), 'true')
  f.set('tablet', { role: 'owner', name: 'New name' }) // Somebody else, meanwhile. It waits for the answer too.
  await f.p.pass(3000)
  assert.equal(f.p.main.querySelectorAll('h1').at(-1).textContent, 'Test tablet')
  answer.resolve({ status: 204 })
  await answered()
  assert.equal(f.p.main.querySelectorAll('h1').at(-1).textContent, 'New name')
})

test('letting somebody manage or making them Family asks first, and the only one who can manage stays that', async () => {
  const f = peoplePage()
  await answered()
  f.p.buttonByKey('person:owner').fire('click')
  assert.equal(f.p.buttonByKey('person:role:member').hidden, true)
  assert.equal(f.p.buttonByKey('remove:owner').hidden, true)
  assert.match(f.p.main.textContent, /Nobody else can manage\. Let somebody else manage before/)
  f.p.buttonByKey('person-back').fire('click')

  f.p.buttonByKey('person:tablet').fire('click')
  assert.equal(f.p.buttonByKey('person:role:member').hidden, true, 'they are one already')
  f.p.buttonByKey('person:role:owner').fire('click')
  assert.match(f.p.dialog.textContent, /Let Test tablet manage\?.*including you/)
  f.p.button('Back', f.p.dialog).fire('click')
  assert.deepEqual(f.sent('/api/devices/role'), [])
  f.p.buttonByKey('person:role:owner').fire('click')
  f.p.button('Let them manage', f.p.dialog).fire('click')
  await answered()
  assert.deepEqual(f.sent('/api/devices/role'), [{ id: 'tablet', role: 'owner' }])
  assert.equal(f.p.notice.textContent, 'Test tablet can manage now.')
  assert.equal(f.p.buttonByKey('person:role:owner').hidden, true)
  assert.equal(specialOf(f).hidden, true, 'there’s nothing to switch')

  f.p.buttonByKey('person:role:member').fire('click')
  assert.match(f.p.dialog.textContent, /Make Test tablet Family\?.*Invites they made are cancelled/)
  f.p.dialog.querySelector('form').fire('submit')
  await answered()
  assert.deepEqual(f.sent('/api/devices/role').at(-1), { id: 'tablet', role: 'member' })
  assert.equal(specialOf(f).hidden, false)
  assert.match(specialOf(f).textContent, /Special rightsNone/, 'they get what Family has')
})

test('what earlier members could do on the TV shows as partly, and Undo brings it back', async () => {
  const f = peoplePage()
  await answered()
  f.p.buttonByKey('person:tablet').fire('click')
  const tv = f.right('tv-remote')
  assert.equal(tv.getAttribute('role'), 'checkbox')
  assert.equal(tv.getAttribute('aria-checked'), 'mixed')
  assert.match(tv.textContent, /Partly on: .*Turn this on for the rest\./)
  tv.fire('click')
  await answered()
  assert.equal(tv.getAttribute('role'), 'switch')
  assert.equal(f.state('tv-remote'), 'true')
  assert.equal(f.undo().textContent, 'Undo')
  await f.p.pass(60_000)
  f.undo().click()
  await answered()
  assert.deepEqual(f.sent('/api/devices/right').map(call => [call.right, call.on]), [['tv-remote', true], ['tv-apps', true]])
  assert.equal(f.state('tv-remote'), 'mixed')
  assert.equal(f.undo(), undefined)
})

test('the way back to partly stays while the TV switch is turned on and off', async () => {
  const f = peoplePage()
  await answered()
  f.p.buttonByKey('person:tablet').fire('click')
  const tap = async right => { f.right(right).fire('click'); await answered() }
  await tap('tv-remote')
  assert.deepEqual(f.undo().textContent, 'Undo')
  await tap('tv-remote')
  assert.equal(f.state('tv-remote'), 'false')
  assert.deepEqual(f.undo().textContent, 'As it was before')
  await tap('tv-remote')
  assert.deepEqual([f.state('tv-remote'), Boolean(f.undo())], ['true', true])
  await tap('games') // It says what was saved last, and that isn't about the TV.
  assert.equal(f.undo(), undefined)
  await tap('tv-remote')
  assert.deepEqual([f.state('tv-remote'), Boolean(f.undo())], ['false', true])
  f.undo().click()
  await answered()
  assert.deepEqual([f.state('tv-remote'), f.undo()], ['mixed', undefined])
  assert.equal(f.said(), 'Saved. This is how it was before.')
})

test('the way back to partly is gone once somebody else changed what they can do', async () => {
  const f = peoplePage()
  await answered()
  f.p.buttonByKey('person:tablet').fire('click')
  f.right('tv').fire('click')
  await answered()
  f.set('tablet', { rights: [] })
  await f.p.pass(3000)
  await answered()
  assert.equal(f.undo(), undefined)
  f.right('tv').fire('click')
  await answered()
  assert.equal(f.state('tv'), 'true')
  assert.equal(f.undo(), undefined)
})

test('a switch whose answer got lost says whether it was saved once the server answers again', async () => {
  for (const arrives of [true, false]) {
    let cut = true
    const f = peoplePage({ people: [owner, { ...tablet, rights: [] }], onRequest(path, data, f) {
      if (!cut || path === '/api/session') return
      if (path === '/api/devices/right') {
        if (arrives) f.set('tablet', { rights: ['games'] })
        throw new TypeError('offline')
      }
      if (f.p?.calls.some(call => call.path === '/api/devices/right')) throw new TypeError('offline')
    } })
    await answered()
    f.p.buttonByKey('person:tablet').fire('click')
    f.right('games').fire('click')
    await answered()
    assert.match(f.said(), /Checking whether that was saved/)
    await f.p.pass(6000)
    assert.match(f.said(), /Checking whether that was saved/)
    cut = false
    for (let i = 0; i < 8 && /Checking/.test(f.said()); i++) await f.p.pass(1000)
    assert.equal(f.said(), arrives ? 'Saved. Test tablet can now start games.' : '“Start games” wasn’t saved. Try again.')
    assert.equal(f.state('games'), String(arrives))
  }
})

test('a switch and a new role are sent again with the same number when only the answer got lost', async () => {
  const numbers = []
  const f = peoplePage({ env: { repeats: true }, people: [owner, { ...tablet, rights: [] }], onRequest(path, data, f, number) {
    if (!data) return
    numbers.push(number)
    if (numbers.length % 4) { // Saved the first time. The fourth try gets the answer.
      f.set('tablet', path.endsWith('/role') ? { role: data.role } : { rights: ['photos'] })
      throw new TypeError('Load failed')
    }
    return { status: 204 }
  } })
  await answered()
  f.p.buttonByKey('person:tablet').fire('click')
  f.right('photos').fire('click')
  await answered()
  await f.p.pass(3000) // Meanwhile the list has been read again.
  assert.match(f.p.document.body.textContent, /Trying again…/)
  assert.equal(f.right('photos').getAttribute('aria-busy'), 'true')
  await f.p.pass(8000)
  assert.equal(f.said(), 'Saved. Test tablet can now edit photos and albums.')
  f.p.buttonByKey('person:role:owner').fire('click')
  f.p.button('Let them manage', f.p.dialog).fire('click')
  await answered()
  await f.p.pass(11_000)
  await answered()
  assert.equal(f.p.notice.textContent, 'Test tablet can manage now.')
  assert.deepEqual([numbers.length, new Set(numbers.slice(0, 4)).size, new Set(numbers.slice(4)).size, new Set(numbers).size], [8, 1, 1, 2])
})

test('somebody who leaves the person or closes the question before the answer still hears how it went', async () => {
  for (const [end, wanted] of [
    [answer => answer.resolve({ status: 204 }), /^Saved\. Test tablet can now start games\.$/],
    [answer => answer.resolve({ status: 429, error: 'slow-down' }), /^Wait a minute and try again\.$/],
    [answer => answer.reject(new TypeError('Load failed')), /Can’t reach Hafa TV.*“Start games” for Test tablet may not have been saved\.$/]
  ]) {
    const answer = Promise.withResolvers()
    const f = peoplePage({ onRequest: path => path === '/api/devices/right' ? answer.promise : undefined })
    await answered()
    f.p.buttonByKey('person:tablet').fire('click')
    f.right('games').fire('click')
    f.p.buttonByKey('person-back').fire('click')
    const reads = f.p.calls.filter(call => call.path === '/api/devices').length
    end(answer)
    await answered()
    assert.match(f.p.notice.textContent, wanted)
    assert.ok(f.p.calls.filter(call => call.path === '/api/devices').length > reads, 'and the list is read again')
  }
  for (const [role, label] of [['owner', 'Let them manage'], ['member', 'Make Family']]) {
    const answer = Promise.withResolvers()
    const f = peoplePage({ people: [owner, { ...tablet, role: role === 'owner' ? 'member' : 'owner' }],
      onRequest: path => path === '/api/devices/role' ? answer.promise : undefined })
    await answered()
    f.p.buttonByKey('person:tablet').fire('click')
    f.p.buttonByKey('person:role:' + role).fire('click')
    const question = f.p.dialog.firstChild
    if (role === 'owner') f.p.button(label, question).fire('click')
    else question.fire('submit')
    f.p.button('Back', question).fire('click')
    answer.reject(new TypeError('Load failed'))
    await answered()
    assert.match(f.p.notice.textContent, /Can’t reach Hafa TV.*This may not have gone through\./)
    assert.equal(f.p.buttonByKey('person:role:' + role).hidden, false)
  }
})

test('several switches without an answer are each looked up afterwards', async () => {
  let cut = true
  const f = peoplePage({ people: [owner, { ...tablet, rights: ['tv-apps'] }], onRequest(path, data, f) {
    if (path === '/api/devices/right' && cut) {
      if (data.right === 'tv-remote') f.set('tablet', { rights: ['tv-remote'] })
      throw new TypeError('Load failed')
    }
    if (cut && f.p?.calls.some(call => call.path === '/api/devices/right')) throw new TypeError('Load failed')
  } })
  const retry = async () => {
    cut = false
    for (let i = 0; i < 8 && /Checking/.test(f.said()); i++) await f.p.pass(1000)
  }
  await answered()
  f.p.buttonByKey('person:tablet').fire('click')
  for (const right of ['photos', 'games', 'tv-remote']) f.right(right).fire('click')
  await answered()
  await retry()
  assert.equal(f.said(), '“Edit photos and albums” and “Start games” weren’t saved. Try again.')
  assert.deepEqual(['photos', 'games', 'tv-remote'].map(f.state), ['false', 'false', 'true'])

  // The earlier state can still be brought back when only the answer got lost.
  f.set('tablet', { rights: ['tv-apps'] })
  await f.p.pass(3000)
  cut = true
  f.right('tv-remote').fire('click')
  await answered()
  await retry()
  assert.equal(f.said(), 'Saved. Test tablet can now use the TV.')
  assert.equal(f.undo().textContent, 'Undo')
})

test('an invite asked for again after no answer is the same one only with the same switches', async () => {
  const numbers = []
  const f = peoplePage({ onRequest(path, data, f, number) {
    if (path !== '/api/invites') return
    numbers.push(number)
    throw new TypeError('Load failed')
  } })
  await answered()
  const form = inviteForm(f.p)
  const ask = async () => {
    form.fire('submit')
    await answered()
  }
  await ask()
  const first = numbers.length
  await ask()
  assert.equal(new Set(numbers).size, 1)
  inSheet(f.p, 'invite:right:uploads').fire('click')
  await ask()
  assert.ok(first > 0)
  assert.equal(new Set(numbers).size, 2)
})

test('an open person page follows other owners, survives a reload, and closes when the person is gone', async () => {
  const f = peoplePage({ path: '/devices#device=tablet', people: [owner, { ...tablet, rights: [] }] })
  await answered()
  assert.equal(f.state('photos'), 'false')
  f.set('tablet', { rights: ['photos'], name: 'Test phone' })
  await f.p.pass(3000)
  assert.equal(f.state('photos'), 'true')
  assert.equal(f.p.main.querySelectorAll('h1').at(-1).textContent, 'Test phone')
  f.remove('tablet')
  await f.p.pass(3000)
  assert.equal(f.p.notice.textContent, 'That person was removed.')
  assert.equal(f.p.location.hash, '')
  assert.ok(f.p.buttonByKey('person:owner'))
})

test('after a person and back, coming back to People from another tab says People again', async () => {
  const f = framePage('/devices', { devices: { devices: [owner, tablet] } })
  const { p } = f
  await settle()
  p.buttonByKey('person:tablet').fire('click')
  assert.equal(p.document.title, 'Test tablet · Hafa TV')
  p.buttonByKey('person-back').fire('click')
  assert.equal(p.document.title, 'People · Hafa TV')
  assert.equal(p.document.activeElement, p.buttonByKey('person:tablet'), 'back where they were in the list')
  await f.tab('/')
  await f.tab('/devices')
  assert.equal(p.document.title, 'People · Hafa TV')
  assert.equal(p.document.activeElement.textContent, 'People')
})

test('an invite that ends tomorrow says today once it is tomorrow, and whoever is on it stays there', async () => {
  let now = new Date(2030, 0, 10, 21, 0).getTime()
  class Clock extends Date {
    constructor(...time) { super(...time.length ? time : [now]) }
    static now() { return now }
  }
  const expires = new Date(2030, 0, 11, 20, 0).getTime()
  const f = peoplePage({ onRequest: path => path === '/api/devices' ? overview({ invites: [{ ...invitation, expires }] }) : undefined })
  f.p.world.Date = Clock
  await answered()
  const row = openInvite(f.p)
  assert.match(row.textContent, /Ends tomorrow at/)
  await f.p.pass(3000)
  assert.equal(openInvite(f.p), row, 'nothing new, so nothing is drawn again')
  row.focus()
  now = new Date(2030, 0, 11, 8, 0).getTime()
  await f.p.pass(3000)
  assert.match(openInvite(f.p).textContent, /Ends today at/)
  assert.equal(f.p.document.activeElement, openInvite(f.p))
})

test('a page that is left says nothing more about a switch nobody looks up any longer', async () => {
  for (const isAnswered of [true, false]) { // Before the page is left, or only after it.
    const answer = Promise.withResolvers()
    let cut = false
    const f = peoplePage({ people: [owner, { ...tablet, rights: [] }], onRequest: path => {
      if (path === '/api/devices/right') return answer.promise
      if (cut && path === '/api/devices') throw new TypeError('offline')
    } })
    await answered()
    f.p.buttonByKey('person:tablet').fire('click')
    f.right('games').fire('click')
    cut = true
    const lose = async () => {
      answer.reject(new TypeError('Load failed'))
      await answered()
    }
    if (isAnswered) {
      await lose()
      assert.match(f.said(), /Checking whether that was saved/)
    }
    f.p.event('pagehide')
    if (!isAnswered) await lose()
    cut = false
    f.p.event('pageshow', { persisted: true })
    await f.p.pass(6000)
    assert.doesNotMatch(f.said(), /Checking/)
  }
})

test('an invite carries the special rights that were chosen, and the next one starts as Family again', async () => {
  const invites = []
  const f = peoplePage({ onRequest: (path, data) => {
    if (path !== '/api/invites') return
    invites.push(data)
    return { ...invitation, secret }
  } })
  await answered()
  let form = inviteForm(f.p)
  const right = name => inSheet(f.p, 'invite:right:' + name)
  const on = () => ['tv-remote', 'games', 'uploads', 'photos', 'tv'].filter(name => right(name).getAttribute('aria-checked') === 'true')
  assert.deepEqual(on(), ['tv-remote', 'games'])
  assert.match(f.p.dialog.textContent, /They use the TV, and start games\..*Special rightsNone/)
  right('uploads').fire('click')
  right('tv-remote').fire('click')
  assert.deepEqual(on(), ['games', 'uploads'])
  assert.match(f.p.dialog.textContent, /Special rightsChanged/)
  // It's still chosen after a reload.
  const again = peoplePage({ storage: f.p.storage })
  await answered()
  inviteForm(again.p)
  assert.equal(inSheet(again.p, 'invite:right:tv-remote').getAttribute('aria-checked'), 'false')
  form.fire('submit')
  await answered()
  form = inviteForm(f.p)
  assert.deepEqual(on(), ['tv-remote', 'games'])
  inSheet(f.p, 'segment:owner').fire('click')
  assert.ok(f.p.dialog.querySelector('.special').classes.has('special-away'), 'nothing to switch for somebody who can do everything')
  assert.match(f.p.dialog.textContent, /They can do everything/)
  inSheet(f.p, 'segment:owner').fire('click')
  form.fire('submit')
  await answered()
  assert.deepEqual(invites, [{ role: 'member', rights: ['uploads', 'games'] }, { role: 'owner' }])
})

test('an open page follows a changed right at the next answer, says it once, and keeps what was typed', async () => {
  const member = { ...tablet, state: 'active' }
  const f = tvPage({}, { role: member })
  await answered()
  const p = f.screen
  await f.open('message')
  const typed = p.dialog.querySelector('textarea')
  typed.value = 'Dinner at six'
  typed.fire('input')
  p.setAccess('member', 'tv')
  await p.pass(3000)
  assert.equal(p.notice.textContent, 'Somebody changed what you can do here. You can now change how the TV looks, change the volume and turn the TV on and off.')
  assert.equal(p.dialog.open, true)
  assert.equal(p.dialog.querySelector('textarea'), typed)
  assert.equal(typed.value, 'Dinner at six')
  assert.ok(p.buttonByKey('tv-key:volumeUp'), 'and what came with the right is there')
  const writes = p.notice.textWrites
  await p.pass(3000)
  assert.equal(p.notice.textWrites, writes, 'said once')

  // Off: the message closes by itself, On again: it's back, with the text.
  member.rights = []
  p.setAccess('member')
  await p.pass(3000)
  await answered()
  assert.match(p.notice.textContent, /You can’t change how the TV looks or use the TV any more\./)
  assert.equal(p.dialog.open, false)
  assert.equal(p.buttonByKey('open-message'), undefined)
  assert.deepEqual(p.links, ['/', '/photos'])
  const settings = () => p.calls.filter(({ path }) => path === '/api/settings' || path === '/api/tv').length
  const before = settings()
  await p.pass(20_000)
  assert.equal(settings(), before, 'nothing is asked that this person may not know')
  member.rights = ['tv-remote']
  p.setAccess('member', 'tv-remote')
  await p.pass(6000)
  await answered()
  await f.open('message')
  assert.equal(p.dialog.querySelector('textarea').value, 'Dinner at six')
})

test('somebody who is removed while a page tells them to ask for more is told that instead', async () => {
  let me = { ...tablet, state: 'active', rights: [] }
  const p = page('/check', path => path === '/api/session' ? me : { status: 503, error: 'try-again' })
  await answered()
  assert.match(p.main.textContent, /Somebody who can manage can turn on “Edit photos and albums” for you under People/)
  me = { state: 'removed' }
  await p.pass(3000)
  await answered()
  assert.equal(p.main.querySelector('h1').textContent, 'Your access ended')
})

test('an answer that was overtaken by a newer one doesn’t bring back the old rights', async () => {
  const slow = Promise.withResolvers()
  const f = tvPage({}, { role: { ...tablet, state: 'active' }, onPost: path => path.endsWith('/clear') ? slow.promise : undefined })
  f.setState({ message: { text: 'Hello', until: f.getState().serverTime + 3_600_000 } })
  await answered()
  const p = f.screen
  await f.open('message')
  p.button('Clear').fire('click') // Asked with the old rights, answered last.
  p.setAccess('member', 'photos', 'tv')
  await p.pass(3000)
  const told = p.notice.textContent
  assert.match(told, /You can now edit photos and albums/)
  const writes = p.notice.textWrites
  p.lateAccess('member', 'tv-apps')
  slow.resolve({ status: 503, error: 'try-again' })
  await answered()
  assert.equal(p.notice.textWrites, writes)
  assert.equal(p.main.querySelectorAll('nav').some(item => !item.hidden), false) // Remote has no choice of albums.
  p.tab('/photos')
  await answered()
  assert.ok(p.main.querySelectorAll('a').some(a => a.href === '/albums'), 'Albums opens now')
})

test('turning on photo editing on an open Photos page keeps the photos and the place', async () => {
  const member = { ...tablet, state: 'active', rights: [] }
  const photo = { id: 'a'.repeat(32), state: 'shown', version: 1, added: 1, onTV: true, inRotation: true }
  let editing = false
  const p = page('/photos', path => {
    if (path === '/api/session') return member
    if (path === '/api/photos') {
      return editing ? { shown: [{ ...photo, albums: [], plays: true }], hidden: [], waiting: [], skipped: [], albums: [], choice: { mode: 'all', version: 1 } }
        : { shown: [photo] }
    }
    if (path.startsWith('/api/review')) return { available: false }
    assert.fail(path)
  })
  await answered()
  const [tile] = grid(p).children
  const rows = () => {
    p.buttonByKey('photo-filter').fire('click')
    const names = p.dialog.querySelectorAll('[data-control]').map(control => control.dataset.control).filter(name => name.startsWith('photo-filter:'))
    p.dialog.fire('cancel')
    return names
  }
  const tools = () => [!p.buttonByKey('select-photos').hidden, rows().includes('photo-filter:hidden')]
  assert.deepEqual(tools(), [false, false])
  editing = true
  p.setAccess('member', 'photos')
  await p.pass(3000)
  await answered()
  assert.equal(grid(p).children[0], tile)
  assert.deepEqual(tools(), [true, true])
  editing = false
  p.setAccess('member')
  await p.pass(3000)
  await answered()
  assert.equal(grid(p).children[0], tile)
  assert.deepEqual(tools(), [false, false])
  assert.equal(p.notice.textContent, 'Somebody changed what you can do here. You can’t edit photos and albums any more.')
})

test('a line about what this device can do goes once the device is removed', async () => {
  let me = { ...owner, state: 'active' }
  const p = page('/devices', path => path === '/api/session' ? me : me.state === 'removed' ? { error: 'access-denied', access: null }
    : path === '/api/photos' ? { shown: [] } : overview())
  await answered()
  me = { ...me, role: 'member', rights: [] }
  p.setAccess('member')
  await p.pass(3000)
  await answered()
  assert.match(p.notice.textContent, /^You’re Family now\./)
  me = { state: 'removed' }
  await p.pass(3000)
  await answered()
  assert.equal(p.main.querySelector('h1').textContent, 'Your access ended')
  assert.equal(p.notice.textContent, '')
})

test('somebody who can’t manage any more loses the drafts of People but not of Albums', async () => {
  const storage = new Map([['hafa-control:owner:owner:invite-name', 'Sam'], ['hafa-control:albums:owner:name', 'Summer'],
    ['hafa-control:owner:somebody:invite-name', 'Not mine']])
  let me = owner
  const p = page('/devices', path => path === '/api/session' ? me : path === '/api/photos' ? { shown: [] } : overview(), storage)
  await answered()
  assert.equal(storage.has('hafa-control:owner:somebody:invite-name'), false)
  assert.equal(storage.get('hafa-control:owner:owner:invite-name'), 'Sam')
  me = { ...owner, role: 'member', rights: ['uploads'] }
  p.setAccess('member', 'uploads')
  await p.pass(3000)
  await answered()
  assert.equal(p.location.pathname, '/')
  assert.equal(p.main.querySelector('h1').textContent, 'Living room TV')
  assert.equal(p.notice.textContent, 'You’re Family now. You can see photos and add new ones.')
  assert.deepEqual([...storage.keys()].filter(key => /:(?:owner|albums):/.test(key)), ['hafa-control:albums:owner:name'])

  // Also on a page that stays open.
  const kept = new Map([['hafa-control:owner:owner:invite-name', 'Sam']])
  const photosPage = page('/photos', path => path === '/api/session' ? owner : path === '/api/photos' ? { shown: [] } : { available: false }, kept)
  await answered()
  assert.equal(kept.has('hafa-control:owner:owner:invite-name'), true)
  photosPage.setAccess('member', 'uploads')
  await photosPage.pass(3000)
  assert.equal(kept.has('hafa-control:owner:owner:invite-name'), false)
})

test('an approved phone that opens an invite is told it’s in already', async () => {
  for (const [who, wanted] of [
    [{ ...tablet, state: 'active' }, 'This device is already in. Somebody who can manage can change what it may do, under People.'],
    [owner, 'This device can already manage.']
  ]) {
    const p = page('/join#' + secret, path => path === '/api/session' ? who : path === '/api/photos' ? { shown: [] } : assert.fail(path))
    await answered()
    assert.equal(p.location.href, 'https://example.test/')
    assert.equal(p.notice.textContent, wanted)
    assert.equal(p.calls.some(call => call.path.startsWith('/api/join')), false, 'the invite is still good for somebody else')
  }
})

const allKeys = ['powerOff', 'volumeUp', 'volumeDown', 'mute', 'home', 'back', 'up', 'down', 'left', 'right', 'ok', 'input']

function remotePage({ keys = allKeys, answer = () => ({ key: 'sent' }), ...options } = {}) {
  const f = tvActionsPage({
    ...options,
    tvState: { ...(keys && { keys }), ...options.tvState }, // An older server sends none.
    onTvRequest: (path, data) => path === '/api/tv/key' ? answer(data.key) : undefined
  })
  // What isn't on the page is under More buttons.
  const isShown = el => { for (; el; el = el.parentElement) if (el.hidden) return false; return true }
  const key = name => {
    const find = () => f.screen.buttonByKey('tv-key:' + name)
    const more = f.screen.buttonByKey('more-buttons')
    if (!find() && more && isShown(more) && !f.screen.dialog.open) {
      more.fire('click')
      f.screen.advance(600)
    }
    return find()
  }
  return {
    ...f, key,
    pressed: () => f.screen.calls.filter(call => call.path === '/api/tv/key').map(call => call.data.key),
    shown: () => ['powerOn', ...allKeys].filter(name => key(name) && isShown(key(name))),
    off: name => key(name).getAttribute('aria-disabled') === 'true',
    says: () => f.screen.dialog.open ? f.screen.dialog.querySelector('.more-said').textContent : tvSaid(f.screen),
    onNow: () => tvOnNow(f.screen),
    async poll(patch) {
      if (patch) f.setTv(patch)
      await f.screen.pass(2000)
      await setImmediate()
    }
  }
}
const readingOf = (on, app = null, age = 100) => ({ on, app, age })

test('the remote shows only the keys this TV has, only to whoever may control the TV', async () => {
  const some = remotePage({ keys: ['powerOff', 'volumeUp', 'volumeDown'] })
  await setImmediate()
  assert.deepEqual(some.shown(), ['powerOff', 'volumeUp', 'volumeDown'])
  assert.equal(some.key('volumeUp').textContent, 'Louder')

  for (const f of [remotePage({ keys: null }), remotePage({ keys: [] }), remotePage({ role: { ...tablet, state: 'active' } })]) {
    await setImmediate()
    assert.deepEqual(f.shown(), [])
    assert.equal(f.key('ok'), undefined)
  }

  // The right comes and goes while the page is open.
  const member = remotePage({ role: { ...tablet, state: 'active', rights: ['tv-remote'] } })
  await setImmediate()
  assert.deepEqual(member.shown(), allKeys)
  member.screen.setAccess('member', 'tv-apps')
  await member.poll()
  assert.equal(member.key('ok'), undefined)
  member.screen.setAccess('member', 'tv-remote')
  await member.poll()
  assert.deepEqual(member.shown(), allKeys)
})

test('a TV that is off offers one thing, and nothing can be pressed while nobody answers for it', async () => {
  const f = remotePage()
  await setImmediate()
  f.setTv({ reading: readingOf('off'), live: false, keys: ['powerOn'] })
  for (let i = 0; i < 30 && !f.screen.main.querySelector('.tv-now').contains(f.screen.buttonByKey('tv-key:powerOn')); i++) await f.screen.pass(100)
  assert.equal(f.onNow(), 'The TV is off')
  f.key('powerOn').fire('click')
  await setImmediate()
  assert.deepEqual(f.pressed(), [], 'a second tap on TV off lands here')
  assert.ok(f.shown().includes('powerOn') && !f.off('powerOn'))
  assert.ok(allKeys.every(f.off), 'the others keep their place, and wait')
  f.screen.dialog.fire('cancel')
  await f.screen.pass(700)
  f.key('powerOn').fire('click')
  await setImmediate()
  assert.deepEqual(f.pressed(), ['powerOn'])
  assert.equal(f.says(), 'Turning the TV on…')
  // While it starts it can't be reached for a moment.
  await f.poll({ reading: readingOf('unreachable'), keys: [] })
  assert.equal(f.onNow(), 'Turning the TV on…', 'and not that somebody should look at the plug')
  assert.equal(f.says(), 'Turning the TV on…')
  assert.equal(f.key('powerOn'), undefined)
  await f.poll({ reading: readingOf('vizioHome'), keys: allKeys })
  assert.equal(f.says(), '')
  assert.deepEqual(f.shown(), allKeys)

  await f.poll({ reading: readingOf('unreachable'), keys: [] })
  assert.equal(f.onNow(), 'Can’t reach the TV Check that the TV is plugged in. This page keeps trying.')
  assert.ok(allKeys.every(f.off), 'the keys stay where they are, and wait')
  await f.poll({ reading: readingOf('otherInput'), keys: allKeys })
  assert.equal(f.says(), '')
  assert.ok(allKeys.every(name => (f.key(name).dataset.steady !== undefined) === (name !== 'powerOff')))
  assert.equal(f.onNow(), 'Something plugged in For the photos, tap More buttons, then TV menu.')
  assert.ok(!f.off('ok'))

  await f.poll({ busy: true })
  assert.equal(f.says(), 'The TV is busy for a moment.')
  assert.ok(f.off('ok') && f.off('powerOff') && f.off('home'))
  assert.ok(!f.off('volumeUp') && !f.off('mute'))
  f.key('ok').fire('click')
  f.key('mute').fire('click')
  await setImmediate()
  assert.deepEqual(f.pressed(), ['powerOn', 'mute'])

  f.setAvailable(false)
  await f.poll()
  assert.ok(allKeys.every(f.off))
  assert.equal(f.onNow(), "Can’t see the TV right now The TV controls aren’t working right now. Photos and messages still work.")
  f.key('mute').fire('click')
  await setImmediate()
  assert.deepEqual(f.pressed(), ['powerOn', 'mute'])
})

test('one tap is one key, a lost answer is never sent again, and the page says what the TV did', async () => {
  let reply = () => ({ key: 'sent' })
  const f = remotePage({ answer: () => reply() })
  await setImmediate()
  const press = async name => { f.key(name).fire('click'); for (let i = 0; i < 4; i++) await setImmediate() }
  await press('ok')
  assert.equal(f.says(), '')
  const cases = [
    [() => ({ key: 'notTaken' }), "The TV didn't take it."],
    [() => ({ key: 'mayHaveSent' }), "The TV didn't answer. Look at it before you press again."],
    [() => { throw TypeError('Load failed') }, 'No answer from Hafa TV. Look at the TV before you press again.'],
    [() => { throw new DOMException('Too slow', 'TimeoutError') }, 'No answer from Hafa TV. Look at the TV before you press again.'],
    [() => ({ refused: 'busy' }), 'The TV is busy. Try again in a few seconds.'],
    [() => ({ refused: 'off' }), 'The TV is off.'],
    [() => ({ refused: 'unreachable' }), "Can't reach the TV. Nothing was sent."],
    [() => ({ refused: 'notListed' }), "This TV's remote doesn't have that key here."],
    [() => ({ refused: 'failed' }), "Couldn't send it. Nothing was sent."],
    [() => ({ error: 'tv-unavailable', status: 503 }), "The TV controls aren’t working right now. Nothing was sent."],
    [() => ({ error: 'slow-down', status: 429 }), 'That was a lot at once. Wait a minute and try again.']
  ]
  let presses = 1
  for (const [answer, text] of cases) {
    reply = answer
    await press('back')
    await f.screen.pass(5000) // Long enough for every repeat the page makes for other changes.
    assert.equal(f.says(), text)
    assert.equal(f.pressed().length, ++presses, text)
    await f.screen.pass(4000)
    assert.equal(f.says(), '')
  }
  reply = () => ({ key: 'notTaken' })
  await press('ok')
  reply = () => ({ key: 'sent' })
  await press('ok')
  assert.equal(f.says(), '', 'a key that works clears the old line')
})

test('quick taps follow each other in order, but none waits long or outlives a failure', async () => {
  const answers = []
  const f = remotePage({ answer: () => { const d = Promise.withResolvers(); answers.push(d); return d.promise } })
  const settle = async () => { for (let i = 0; i < 4; i++) await setImmediate() }
  await settle()
  for (const name of ['down', 'down', 'right', 'ok', 'left', 'left', 'left']) f.key(name).fire('click')
  await settle()
  assert.deepEqual(f.pressed(), ['down'], 'one at a time')
  for (let i = 0; i < 5; i++) { answers[i]?.resolve({ key: 'sent' }); await settle() }
  assert.deepEqual(f.pressed(), ['down', 'down', 'right', 'ok', 'left'], 'four may wait')

  for (const name of ['up', 'up', 'up']) f.key(name).fire('click')
  await settle()
  answers.at(-1).resolve({ key: 'mayHaveSent' })
  await settle()
  assert.equal(f.pressed().length, 6, 'the rest is dropped when nobody knows what the TV did')

  f.key('up').fire('click')
  f.key('ok').fire('click')
  await settle()
  await f.screen.pass(1200)
  assert.equal(f.says(), 'Sending…')
  answers.at(-1).resolve({ key: 'sent' })
  await settle()
  assert.equal(f.pressed().length, 7, 'an OK from a second ago would press something else by now')
  assert.equal(f.says(), '')

  f.key('down').fire('click')
  f.key('powerOff').fire('click')
  f.key('ok').fire('click')
  await settle()
  await f.poll({ reading: readingOf('off'), live: false, keys: ['powerOn'] })
  answers.at(-1).resolve({ key: 'sent' })
  await settle()
  assert.deepEqual(f.pressed().slice(7), ['down'], 'a key that went away is not pressed any more')
})

test('holding the volume repeats with the answers and stops with the finger, a lost answer or the page', async () => {
  let slow = null
  let reply = { key: 'sent' }
  const f = remotePage({ answer: () => slow ? slow.promise : reply })
  await setImmediate()
  const up = f.key('volumeUp')
  const count = () => f.pressed().length
  const down = (more = {}) => up.fire('pointerdown', { button: 0, clientX: 50, clientY: 50, ...more })
  const lift = () => { up.fire('pointerup'); up.fire('click', { detail: 1 }) }

  down()
  await f.screen.pass(100)
  lift()
  await setImmediate()
  assert.equal(count(), 1, 'a tap is one step')

  down()
  await f.screen.pass(1000)
  const during = count()
  assert.ok(during >= 5 && during <= 8, 'steps: ' + during)
  lift()
  await f.screen.pass(1000)
  assert.equal(count(), during, 'nothing after letting go, and the hold is no extra tap')
  up.fire('click', { detail: 0 })
  await setImmediate()
  assert.equal(count(), during + 1, 'the keyboard still works')

  // A slow TV gets the next step only after it answered.
  slow = Promise.withResolvers()
  down()
  await f.screen.pass(3000)
  assert.equal(count(), during + 2)
  lift()
  slow.resolve({ key: 'sent' })
  slow = null
  await f.screen.pass(1000)
  assert.equal(count(), during + 2)

  let before = count()
  for (const [end, why] of [
    [() => up.fire('pointercancel'), 'scrolling'],
    [() => up.fire('pointermove', { clientX: 50, clientY: 90 }), 'moving away'],
    [() => f.screen.event('blur'), 'leaving'],
    [() => f.screen.event('visibilitychange'), 'hiding']
  ]) {
    down()
    await f.screen.pass(100)
    end()
    await f.screen.pass(1000)
    assert.equal(count(), before, why)
    down()
    await f.screen.pass(400)
    end()
    assert.ok(count() > before)
    before = count()
    await f.screen.pass(1000)
    assert.equal(count(), before, why)
  }

  reply = { key: 'mayHaveSent' }
  down()
  await f.screen.pass(3000)
  assert.equal(count(), before + 1, 'a lost answer ends it')
  lift()
  reply = { key: 'sent' }
  down({ button: 2 })
  await f.screen.pass(1000)
  assert.equal(count(), before + 1, 'not with the other mouse button')

  // Other keys never repeat.
  f.key('down').fire('pointerdown', { button: 0, clientX: 0, clientY: 0 })
  await f.screen.pass(2000)
  assert.equal(count(), before + 1)
})

test('every arrow of the remote has its own place', () => {
  const css = pageStyle('tv')
  const pad = css.match(/\n\.remote-pad \{([^}]*)\}/)[1]
  assert.doesNotMatch(pad, /grid-template:/, 'the short form drops everything when it holds a repeat()')
  const areas = pad.match(/grid-template-areas: ([^;]*);/)[1].match(/\w+/g)
  assert.deepEqual(areas, ['up', 'left', 'ok', 'right', 'down'])
  for (const area of areas) assert.ok(css.includes(`.remote-pad-${area} { grid-area: ${area};`), area)
})

test('leaving the TV page or losing the right stops the remote at once', async () => {
  const f = remotePage()
  await setImmediate()
  f.key('volumeUp').fire('pointerdown', { button: 0, clientX: 0, clientY: 0 })
  await f.screen.pass(400)
  f.screen.setAccess('member', 'tv-apps')
  await f.poll()
  const count = f.pressed().length
  assert.equal(f.key('volumeUp'), undefined)
  await f.screen.pass(2000)
  assert.equal(f.pressed().length, count)
})

test('TV theme: one tap saves, another device\'s change is said, and it goes away with the TV switch', async () => {
  let conflict = false
  const f = tvPage({ theme: 'auto', themeVersion: 1 }, {
    onPost(path, data) {
      if (path !== '/api/settings/theme') return undefined
      if (conflict) {
        conflict = false
        f.setState({ theme: 'auto', themeVersion: 3 })
        return { status: 409, error: 'settings-changed', current: f.getState() }
      }
      f.setState({ theme: data.theme, themeVersion: f.getState().themeVersion + 1 })
      return f.getState()
    }
  })
  await setImmediate()
  await f.open('theme')
  const choice = name => f.screen.dialog.querySelectorAll('button').find(item => item.textContent.startsWith(name))
  const pressed = () => ['By date', 'Christmas', 'New Year', 'None'].filter(name => choice(name).attributes.get('aria-pressed') === 'true')
  assert.deepEqual(pressed(), ['By date'])
  assert.match(f.screen.dialog.textContent, /Christmas is up from December 1 to 26/)

  f.screen.advance(600)
  choice('Christmas').fire('click')
  await setImmediate()
  assert.deepEqual(f.screen.calls.at(-1).data, { theme: 'christmas', version: 1 })
  assert.equal(f.screen.dialog.open, false, 'it closes, as every sheet that saved')
  assert.equal(toastWords(f.screen), 'Theme saved.')
  await f.open('theme')
  assert.deepEqual(pressed(), ['Christmas'])
  assert.match(choice('New Year').textContent, /fireworks.*“Happy New Year”/)

  conflict = true
  f.screen.advance(600)
  choice('None').fire('click')
  await setImmediate()
  assert.deepEqual(pressed(), ['By date'])
  assert.match(f.screen.dialog.textContent, /Someone else just changed the theme/)
  f.screen.advance(600)
  choice('None').fire('click')
  await setImmediate()
  assert.deepEqual(f.screen.calls.at(-1).data, { theme: 'none', version: 3 })
  assert.equal(f.screen.dialog.open, false)
  await f.open('theme')
  assert.deepEqual(pressed(), ['None'])

  f.setState({ theme: undefined, themeVersion: undefined })
  f.screen.tick(3000)
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.screen.buttonByKey('open-theme').hidden, true)
})

const gameMark = (name, more) => ({ kind: 'person', name, year: 1987, version: 7, state: 'ready', ...more })
const gamesSection = f => f.screen.document.body.querySelectorAll('section').find(section => !section.hidden && /^Games/.test(section.textContent))

test('a member who may edit photos uses them in games, and nothing about games stays when the right is taken away', async () => {
  const role = { ...tablet, state: 'active', rights: ['photos'] }
  const f = photoTools(several(2, () => ({ plays: true, game: null, takenYear: null })), { role })
  const [a, b] = [...f.library.values()]
  a.game = gameMark('Auntie Test')
  await f.settle()
  await f.tap(f.key('photo-filter'))
  assert.ok(f.key('game-photos'))
  f.screen.dialog.fire('cancel')
  openMore(f.screen, a)
  assert.match(gamesSection(f).textContent, /Auntie Test · 1987In the games\./)
  await f.tap(f.key('game-use'))
  f.answers.push(() => {
    role.rights = []
    f.screen.setAccess('member')
    f.line.losesLists = true // So nothing newer takes the names off the page.
    return { status: 403, error: 'access-denied', access: accessLine(role) }
  })
  f.screen.dialog.querySelector('form').fire('submit')
  await f.settle()
  assert.equal(f.screen.dialog.open, false)
  assert.equal(viewerOf(f.screen), undefined)
  assert.equal(gamesSection(f), undefined)
  assert.doesNotMatch(f.screen.main.textContent, /Auntie Test/)
  await f.tap(f.key('photo-filter'))
  assert.equal(f.key('game-photos'), undefined)
  assert.ok(b)
})

test('a deleted photo is out of the games on the page too, and bringing it back doesn’t say otherwise', async () => {
  const f = photoTools(several(2, () => ({ plays: true, game: gameMark('Captain Test'), takenYear: null })))
  await f.settle()
  const [a] = [...f.library.values()]
  openMore(f.screen, a)
  assert.match(gamesSection(f).textContent, /Captain Test/)
  f.line.losesLists = true // What the page says until it can ask for the list again.
  await f.tap(f.key('menu-delete:' + a.id))
  await f.tap(f.ask('Delete'))
  assert.equal(a.state, 'deleted')
  await f.tap(f.screen.button('Undo'))
  assert.equal(a.state, 'shown')
  assert.equal(f.screen.location.hash, '#photo=' + a.id)
  openMore(f.screen, a)
  assert.equal(gamesSection(f)?.textContent.includes('Captain Test') ?? false, false)
})

test('the question before deleting says when a photo leaves the games too', async () => {
  const f = photoTools(several(5, index => ({ plays: true, game: index < 3 ? gameMark('Captain ' + index) : null, takenYear: null })))
  await f.settle()
  const all = [...f.library.values()]
  const said = () => f.screen.dialog.querySelectorAll('p').map(line => line.textContent).filter(text => /games/.test(text))
  const one = 'It leaves the games too, and has to be chosen for them again if you bring it back.'
  for (const [photos, text] of [
    [[all[0]], one], [[all[3]], null], [all.slice(3), null],
    [all.slice(2, 4), 'The photo chosen for the games leaves those too, and has to be chosen again if you bring it back.'],
    [all.slice(0, 4), 'The 3 photos chosen for the games leave those too, and have to be chosen again if you bring them back.']
  ]) {
    await f.select(...photos)
    await f.tap(f.key('selected:delete'))
    assert.match(f.screen.dialog.textContent, /Delete/)
    assert.deepEqual(said(), text ? [text] : [])
    await f.tap(f.ask('Cancel'))
    f.screen.event('keydown', { key: 'Escape' })
    await f.settle()
  }
  // From one photo.
  for (const [photo, text] of [[all[0], one], [all[4], null]]) {
    openMore(f.screen, photo)
    await f.tap(f.key('menu-delete:' + photo.id))
    assert.deepEqual(said(), text ? [text] : [])
    await f.tap(f.ask('Cancel'))
    closePhoto(f.screen)
  }
  assert.deepEqual(f.changes(), [])
})

test('/photos#games opens the photos for games, once, and only for somebody who may choose them', async () => {
  for (const may of [true, false]) {
    const f = framePage('/photos#games', {
      role: may ? owner : { id: 'kid', name: 'Kid', role: 'member', rights: [], state: 'active' },
      photos: [{ ...photo(1), plays: true, ...(may ? { game: null } : {}) }]
    })
    await settle()
    assert.equal(Boolean(f.p.dialog.open), may)
    if (may) assert.match(f.p.dialog.textContent, /Photos for games/)
    assert.equal(f.p.location.hash, '')
  }
  // With Photos open already, only what's behind the # changes.
  const f = framePage('/photos', { photos: [{ ...photo(1), plays: true, game: null }] })
  await settle()
  assert.equal(Boolean(f.p.dialog.open), false)
  f.p.location.hash = '#games'
  f.p.event('hashchange')
  await settle()
  assert.match(f.p.dialog.textContent, /Photos for games/)
  assert.equal(f.p.location.hash, '')
})

test('Photos for games shows a turned photo the way it’s turned', async () => {
  const f = photoTools(several(2, index => ({ plays: true, turned: index ? 3 : undefined, game: index ? gameMark('Captain Test') : null, takenYear: null })))
  await f.settle()
  const [, b] = [...f.library.values()]
  openGamePhotos(f.screen)
  const image = () => f.screen.dialog.querySelector('img').src
  assert.equal(image(), '/api/photos/' + b.id + '/thumb?turned=3')
  await f.tap(f.screen.dialog.querySelectorAll('button').find(item => item.className === 'game-photo-row'))
  assert.equal(image(), '/api/photos/' + b.id + '/full?turned=3')
})

// --- The frame: tabs, Back, the toast and the sheet ---

// A whole small Hafa TV behind the page, so every tab opens.
function framePage(path = '/', { role = owner, photos = [photo(1), photo(2)], albums = [], choice = { mode: 'all', version: 1 }, devices = {}, on, env, storage } = {}) {
  const f = { role, gone: false }
  f.p = page(path, (address, data, number) => {
    const special = on?.(address, data, number)
    if (special !== undefined) return special
    if (address === '/api/session') return f.gone ? { state: 'removed' } : f.role
    if (f.gone) return { status: 403, error: 'access-denied' }
    if (address === '/api/photos') return { shown: photos, hidden: [], waiting: [], skipped: [], albums, choice }
    if (address === '/api/review') return { immich: 'ok', paused: null, checking: false, waiting: 2, approving: 0, next: [], recent: [] }
    if (address === '/api/devices') return overview(devices)
    if (address === '/api/now') {
      return nowOnTv({ photos: photos.filter(item => item.onTV).map(({ id, version }) => ({ id, version, state: 'shown' })), age: photos.some(item => item.onTV) ? 0 : null })
    }
    if (address === '/api/settings') return { seconds: 8, secondsVersion: 1, theme: 'auto', themeVersion: 1, message: null, messageVersion: 1, published: true, serverTime: 0 }
    return { status: 503, error: 'try-again' }
  }, storage, env)
  f.heading = () => f.p.main.querySelectorAll('h1').find(item => {
    for (let element = item; element; element = element.parentElement) if (element.hidden) return false
    return true
  })?.textContent
  f.tab = async path => { f.p.tab(path); await settle() }
  return f
}

test('going round the tabs loads nothing again, says where somebody is, and Back goes the same way back', async () => {
  const f = framePage('/')
  const { p } = f
  await settle()
  assert.equal(f.heading(), 'Living room TV')
  const seen = []
  for (const [path, title] of [['/photos', 'Photos'], ['/devices', 'People'], ['/settings', 'Settings'], ['/', 'Living room TV']]) {
    await f.tab(path)
    assert.equal(f.heading(), title)
    assert.equal(p.document.title, title + ' · Hafa TV')
    assert.equal(p.document.activeElement.textContent, title, 'a screen reader hears where it is')
    assert.deepEqual(p.nav.querySelectorAll('a').filter(link => link.getAttribute('aria-current')).map(link => link.href), [path === '/photos' ? path : '/'], 'People and Settings are behind TV')
    seen.push(title)
  }
  assert.equal(p.calls.filter(call => call.path === '/api/session').length, 1)
  for (const title of ['Settings', 'People', 'Photos', 'Living room TV']) {
    p.history.back()
    await settle()
    assert.equal(f.heading(), title)
  }
})

test('Photos keeps its photos and its place while another tab is open, and what was being sent goes on', async () => {
  const f = framePage('/photos', { photos: Array.from({ length: 30 }, (_, index) => photo(index + 1)) })
  const { p } = f
  await settle()
  const tiles = [...grid(p).children]
  pickFiles(p, [synthFile('beach.jpg')])
  await settle()
  assert.equal(p.uploads.length, 1)
  p.scroll(740)
  for (const path of ['/', '/settings', '/devices']) {
    await f.tab(path)
    assert.equal(p.scrollY, 0, 'another tab starts at its top')
    assert.equal(p.uploads[0].aborted, false)
  }
  p.uploads[0].progress(400, 1000)
  await f.tab('/photos')
  assert.equal(p.scrollY, 740)
  assert.ok(grid(p).children.every((tile, index) => tile === tiles[index]), 'the same tiles, so no blank moment')
  assert.equal(uploadRows(p).length, 1)
  assert.deepEqual([p.uploads.length, p.uploads[0].aborted], [1, false])
})

test('a hidden screen asks for nothing, and asks again as soon as somebody comes back', async () => {
  const f = framePage('/devices')
  const { p } = f
  await settle()
  await f.tab('/')
  await f.tab('/settings')
  const asked = path => p.calls.filter(call => call.path === path).length
  const both = () => [asked('/api/settings'), asked('/api/tv')]
  await f.tab('/photos')
  const [settings, tv] = both()
  await p.pass(20_000)
  assert.deepEqual(both(), [settings, tv])
  await f.tab('/settings')
  assert.deepEqual(both(), [settings + 1, tv + 1])
  await f.tab('/')
  assert.deepEqual(both(), [settings + 2, tv + 2])
})

test('an old link to a photo still opens it', async () => {
  const f = framePage('/#photo=' + photo(2).id)
  await settle()
  assert.equal(f.p.location.pathname + f.p.location.hash, '/photos#photo=' + photo(2).id)
  assert.ok(viewerOf(f.p))
})

test('an old link to a photo works in a page that’s already open', async () => {
  const f = framePage('/')
  await settle()
  f.p.history.pushState(null, '', '/#photo=' + photo(2).id)
  f.p.event('hashchange', {})
  await settle()
  assert.equal(f.p.location.pathname + f.p.location.hash, '/photos#photo=' + photo(2).id)
  assert.ok(viewerOf(f.p))
})

test('a member who can’t see hidden photos has no filter, and nothing on TV or in Albums says browser, tick or bookmark', async () => {
  const kid = photoTools([photo(1), photo(2)], { role: { ...tablet, state: 'active' } })
  await kid.settle()
  assert.equal(kid.key('photo-filter').hidden, true)
  const editor = photoTools([photo(1), photo(2, 'hidden')])
  await editor.settle()
  assert.equal(editor.key('photo-filter').hidden, false)

  const f = homePage()
  await f.start()
  assert.equal(f.over(), 'Hide this photo,Message', 'both have their word')
  const albums = framePage('/albums')
  await settle()
  for (const p of [f.p, albums.p]) assert.doesNotMatch(p.main.textContent, /browser|bookmark|\btick/i)
})

test('nothing private stays on any tab once the device is removed, and Back brings none of it back', async () => {
  const f = framePage('/photos', { devices: { devices: [owner, { ...tablet, name: 'Private name' }] } })
  const { p } = f
  await settle()
  await f.tab('/devices')
  assert.match(p.main.textContent, /Private name/)
  await f.tab('/')
  assert.match(p.main.textContent, /Private name/, 'still there, only hidden')
  f.gone = true
  await p.pass(3000)
  await settle()
  const nothing = () => {
    assert.doesNotMatch(p.main.textContent, /Private name/)
    assert.equal(p.main.querySelectorAll('img').length, 0)
    assert.equal(p.nav.hidden, true)
    assert.equal(f.heading(), 'Your access ended')
  }
  nothing()
  p.history.back()
  await settle()
  nothing()
})

test('a screen somebody may not use any more goes away at once, also while another tab shows', async () => {
  const f = framePage('/devices', { devices: { devices: [owner, { ...tablet, name: 'Private name' }] } })
  const { p } = f
  await settle()
  await f.tab('/')
  assert.match(p.main.textContent, /Private name/)
  f.role = { ...owner, role: 'member', rights: [] }
  p.setAccess('member')
  await p.pass(5000)
  await settle()
  assert.doesNotMatch(p.main.textContent, /Private name/)
  assert.deepEqual(p.links, ['/', '/photos'])
  p.history.back()
  await settle()
  assert.equal(f.heading(), 'Living room TV')
  assert.equal(p.location.pathname, '/')
})

test('the numbers on the tabs are what waits, and they are said in words', async () => {
  const f = framePage('/', { devices: { waiting: [waiting] } })
  const { p } = f
  await settle()
  const label = path => p.nav.querySelectorAll('a').find(link => link.href === path).getAttribute('aria-label')
  assert.equal(label('/photos'), 'Photos, 2 to check')
  assert.match(p.main.querySelector('.tv-quiet').textContent, /Somebody wants to join/, 'they wait right now, the photos can')
  const me = p.buttonByKey('this-phone')
  assert.equal(me.getAttribute('aria-label'), 'This phone, people and settings, 1 waiting to join')
  me.focus()
  me.click()
  assert.match(p.dialog.textContent, /Test owner.*Can manage · Does everything.*People and invites.*Settings/)
  p.dialog.querySelectorAll('button').find(item => /People and invites/.test(item.textContent)).click()
  await settle()
  assert.deepEqual([p.dialog.open, f.heading()], [false, 'People'])
})

test('the number of photos to check is whole or not there, whichever screen is opened first', async () => {
  for (const path of ['/', '/photos', '/check', '/albums', '/tv', '/games', '/devices']) {
    const seen = new Set()
    let answerReview
    const f = framePage(path, {
      on(address) {
        if (address === '/api/photos') return { shown: [photo(1)], hidden: [], waiting: [{ ...photo(2), state: 'waiting' }], skipped: [], albums: [], choice: { mode: 'all', version: 1 } }
        if (address === '/api/review') {
          return new Promise(resolve => { answerReview = () => resolve({ immich: 'ok', paused: null, checking: false, waiting: 2, approving: 0, next: [], recent: [] }) })
        }
      }
    })
    const look = () => seen.add(f.p.nav.querySelectorAll('a').find(link => link.href === '/photos').getAttribute('aria-label'))
    await settle()
    look()
    answerReview()
    await settle()
    look()
    assert.deepEqual([...seen], [null, 'Photos, 3 to check'], path)
  }
})

test('when the library doesn’t answer, the photos that were sent still count', async () => {
  const f = framePage('/tv', {
    on(address) {
      if (address === '/api/photos') return { shown: [], hidden: [], waiting: [{ ...photo(2), state: 'waiting' }], skipped: [], albums: [], choice: { mode: 'all', version: 1 } }
      if (address === '/api/review') return { status: 503, error: 'try-again' }
    }
  })
  await settle()
  assert.equal(f.p.nav.querySelectorAll('a').find(link => link.href === '/photos').getAttribute('aria-label'), 'Photos, 1 to check')
})

test('on a laptop the bar has this device, and People only once', async () => {
  const f = framePage('/', {
    photos: [{ ...photo(1), onTV: true }, photo(2)], env: { laptop: true },
    on: address => address === '/api/tv' ? { available: true, stateAge: 0, state: { reading: readingOf('hafaTV'), live: true, busy: false, actions: ['return'], keys: [], pause: null, last: null } } : undefined
  })
  const { p } = f
  await settle()
  const me = p.nav.querySelectorAll('button').find(item => item.className === 'bar-me')
  assert.match(me.textContent, /Test owner/)
  me.focus()
  me.click()
  assert.match(p.dialog.textContent, /Test owner.*Can manage · Does everything/)
  assert.equal(p.dialog.textContent.match(/People and invites/g).length, 1)
  p.dialog.fire('cancel')
  assert.equal(p.document.activeElement, me)
  assert.match(pageStyle('tv'), /@media \(min-width: 52\.5em\) \{[^@]*\.home-me \{ display: none; \}/)
})

test('on a laptop somebody reads line by line what they can do', async () => {
  for (const [rights, wanted] of [
    [[], /Family · Here you can:See the photos and send your ownSomebody who can manage can change this/],
    [['uploads', 'photos', 'tv', 'games'], /See the photos and add your ownEdit photos and albumsUse the TVChange how the TV looksStart gamesSettingsSomebody who can manage/],
    [['tv-apps'], /send your ownOpen apps on the TV, and put up a messageSomebody who can manage/]
  ]) {
    const { p } = framePage('/', { role: { ...tablet, state: 'active', rights }, env: { laptop: true } })
    await settle()
    p.nav.querySelectorAll('button').find(item => item.className === 'bar-me').click()
    assert.match(p.dialog.textContent, wanted)
  }
})

test('a member with no switches has TV and Photos, and is told whom to ask for the rest', async () => {
  const f = framePage('/', { role: { ...tablet, state: 'active', rights: [] } })
  const { p } = f
  await settle()
  assert.deepEqual(p.links, ['/', '/photos'])
  assert.doesNotMatch(p.main.textContent, /Apps|Message|to check/)
  assert.equal(p.main.querySelector('.tv-dock').hidden, true)
  p.buttonByKey('this-phone').click()
  assert.match(p.dialog.textContent, /Test tablet.*Family · Here you can:.*See the photos and send your own.*Somebody who can manage can change this under People/)
  assert.doesNotMatch(p.dialog.textContent, /People and invites/)
  assert.equal(p.calls.some(call => ['/api/review', '/api/devices'].includes(call.path)), false)
})

test('the toast has one place, keeps its Undo, and moves into an open sheet and out again', async () => {
  const [a, b] = [photo(1), photo(2)]
  const f = photoTools([a, b])
  await f.settle()
  const { notice, dialog, document } = f.screen
  openMore(f.screen, a)
  await f.tap(f.key('menu-delete:' + a.id))
  await f.tap(f.ask('Delete'))
  assert.equal(notice.parentElement, document.body)
  assert.deepEqual([notice.dataset.tone, toastWords(f.screen)], ['info', 'Photo moved to Recently deleted.'])
  assert.ok(f.screen.button('Undo', notice))
  openMore(f.screen, b)
  assert.ok(dialog.contains(notice), 'behind a sheet nobody could tap Undo')
  await f.tap(dialog.children[1]) // Close
  assert.equal(notice.parentElement, document.body)
  assert.ok(f.screen.button('Undo', notice))
  await f.screen.pass(10_000)
  assert.equal(notice.textContent, '')
})

test('a sheet closes with its button, Escape and a tap beside it, gives the focus back, and stays while it sends', async () => {
  const f = framePage('/devices', { devices: { invites: [invitation] } })
  const { p } = f
  await settle()
  const opener = openInvite(p)
  const { dialog } = p
  dialog.getBoundingClientRect = () => ({ left: 0, right: 390, top: 400, bottom: 844 })
  const open = () => { opener.focus(); opener.fire('click') }
  const closed = how => {
    assert.equal(dialog.open, false, how)
    assert.equal(p.document.activeElement, opener, how)
  }
  open()
  const x = dialog.children[1]
  assert.equal(x.getAttribute('aria-label'), 'Close')
  x.click()
  closed('the button')

  open()
  dialog.fire('cancel')
  closed('Escape')

  const beside = () => {
    dialog.fire('pointerdown', { target: dialog, clientX: 100, clientY: 100 })
    dialog.fire('click', { target: dialog, clientX: 100, clientY: 100 })
  }
  open()
  beside()
  assert.equal(dialog.open, true, 'the second tap of the double tap that opened it')
  p.advance(500)
  dialog.fire('pointerdown', { target: dialog, clientX: 100, clientY: 500 })
  dialog.fire('click', { target: dialog, clientX: 100, clientY: 500 })
  assert.equal(dialog.open, true, 'a tap on the sheet itself')
  beside()
  closed('a tap beside it')

  open()
  p.advance(500)
  dialog.fire('input')
  beside()
  assert.equal(dialog.open, true, 'something was typed')
})

// --- Photos: the grid, one photo over the whole screen, and sending ---

test('photos stand under the day they were added, in Guam’s time', async () => {
  const { world } = page('/', () => ({ state: 'signed-out' }))
  // A Wednesday, at one in the night in Guam. In London it's still Tuesday.
  const now = Date.UTC(2026, 11, 15, 15)
  const at = (day, hour = 12) => Date.UTC(2026, 11, day, hour - 10) // An hour in Guam.
  const times = [now, at(16, 0), at(15, 23), at(14), at(13, 23), at(7), at(6, 23), at(1), Date.UTC(2026, 10, 3), Date.UTC(2025, 11, 3)]
  const groups = world.photoGroups(times.map((added, index) => ({ id: index, added })), now)
  assert.deepEqual(JSON.parse(JSON.stringify(groups.map(({ title, photos }) => [title, photos.map(({ id }) => id)]))), [
    ['Today', [0, 1]], ['Yesterday', [2]], ['This week', [3]], ['Last week', [4, 5]], ['December', [6, 7]], ['November', [8]], ['December 2025', [9]]
  ])
  await settle()
})

test('a whole day is chosen at once, and Shift takes everything in between', async () => {
  const f = photoTools(several(6, index => ({ added: Date.UTC(2020, index < 2 ? 1 : 2, 3 + index) })))
  await f.settle()
  assert.deepEqual(f.screen.main.querySelectorAll('h2').map(title => title.textContent), ['March 2020', 'February 2020'])
  assert.equal(f.key('pick-group:2020-3').hidden, true)
  await f.tap(f.key('select-photos'))
  await f.tap(f.key('pick-group:2020-3'))
  assert.equal(f.count(), '4 selected')
  assert.equal(f.key('pick-group:2020-3').textContent, 'Select none')
  await f.tap(f.key('pick-group:2020-3'))
  assert.equal(f.count(), 'Tap photos to select them')
  const ids = f.tiles()
  f.key('pick:' + ids[1]).fire('click')
  f.key('pick:' + ids[4]).fire('click', { shiftKey: true })
  assert.equal(f.count(), '4 selected')
})

test('holding a photo begins choosing with it, and scrolling or a member’s finger doesn’t', async () => {
  const f = photoTools(several(3))
  await f.settle()
  const [first] = f.tiles()
  const hold = (screen, id) => {
    screen.document.elementFromPoint = () => ({ closest: () => ({ dataset: { photo: id } }) })
    grid(screen).fire('pointerdown', { pointerId: 1, isPrimary: true, pointerType: 'touch', clientX: 50, clientY: 300 })
  }
  const lift = screen => screen.event('pointerup', { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 300 })
  hold(f.screen, first)
  f.screen.event('pointermove', { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 340 })
  await f.screen.pass(600)
  assert.equal(f.key('pick:' + first), undefined, 'that was scrolling')
  lift(f.screen)
  hold(f.screen, first)
  await f.screen.pass(450)
  assert.equal(f.count(), '1 selected')
  lift(f.screen)
  f.key('pick:' + first).fire('click') // As a phone sends after a long press.
  assert.equal(f.count(), '1 selected', 'letting go is not a tap')

  const m = photoTools(several(3), { role: { ...tablet, state: 'active' } })
  await m.settle()
  hold(m.screen, m.tiles()[0])
  await m.screen.pass(600)
  assert.ok(m.key('open-photo:' + m.tiles()[0]))
})

test('a photo over the whole screen goes on by key, arrow and swipe, stops at the ends, and closes on Escape or a pull down', async () => {
  const f = photoTools(several(3))
  await f.settle()
  const { screen } = f
  const ids = f.tiles()
  const viewer = openPhoto(screen, { id: ids[0] })
  const at = () => ids.indexOf(screen.location.hash.slice('#photo='.length))
  const entries = screen.history.length
  assert.ok(f.key('viewer-before').disabled)
  assert.match(viewer.textContent, /1 of 3/)
  screen.event('keydown', { key: 'ArrowRight' })
  assert.equal(at(), 1)
  f.key('viewer-after').fire('click')
  assert.equal(at(), 2)
  screen.event('keydown', { key: 'ArrowRight' })
  assert.equal(at(), 2, 'the last one')
  assert.ok(f.key('viewer-after').disabled)
  const stage = viewer.querySelectorAll('div').find(item => item.className === 'viewer-stage')
  stage.clientWidth = 390
  const swipe = (dx, dy, zoom) => {
    const finger = { pointerId: 4, isPrimary: true, pointerType: 'touch' }
    if (zoom) screen.world.window.visualViewport = { scale: 2 }
    stage.fire('pointerdown', { ...finger, clientX: 200, clientY: 300 })
    for (const part of [.3, 1]) screen.event('pointermove', { ...finger, clientX: 200 + dx * part, clientY: 300 + dy * part })
    screen.advance(400)
    screen.event('pointerup', { ...finger, type: 'pointerup', clientX: 200 + dx, clientY: 300 + dy })
    delete screen.world.window.visualViewport
  }
  swipe(180, 10)
  assert.equal(at(), 1)
  swipe(-30, 5)
  assert.equal(at(), 1, 'too short')
  swipe(-180, 5, true)
  assert.equal(at(), 1, 'moving around in a photo that’s zoomed in')
  assert.equal(screen.history.length, entries, 'Back always goes to the grid')
  swipe(5, 200)
  assert.equal(viewerOf(screen), undefined)
  assert.equal(screen.document.activeElement, f.key('open-photo:' + ids[1]), 'at the photo that was open last')
  openPhoto(screen, { id: ids[1] })
  screen.event('keydown', { key: 'Escape' })
  assert.equal(viewerOf(screen), undefined)
})

test('nothing over the page stays when somebody goes to another tab or loses access', async () => {
  const f = framePage('/photos')
  const { p } = f
  await settle()
  openPhoto(p, photo(1))
  p.history.back()
  assert.equal(viewerOf(p), undefined)
  openPhoto(p, photo(1))
  await f.tab('/')
  assert.equal(viewerOf(p), undefined)
  assert.notEqual(p.main.inert, true)
  await f.tab('/photos')
  openPhoto(p, photo(2))
  pickFiles(p, [synthFile('private.jpg')])
  await settle()
  assert.equal(sendingStrip(p).hidden, false)
  f.gone = true
  await p.pass(3000)
  await settle()
  assert.equal(viewerOf(p), undefined)
  assert.equal(sendingStrip(p), undefined)
  assert.equal(p.uploads[0].aborted, true)
  assert.equal(p.document.body.querySelectorAll('img').length, 0)
})

test('sending goes on while another tab is open, in one line that opens the list, and says once how it ended', async () => {
  const f = framePage('/photos')
  const { p } = f
  await settle()
  assert.equal(sendingStrip(p).hidden, true)
  pickFiles(p, [synthFile('one.jpg'), synthFile('two.jpg'), synthFile('old.jpg'), synthFile('clip.mov', 1000, 'video/quicktime')])
  await settle()
  await f.tab('/')
  const line = () => sendingStrip(p).textContent
  assert.equal(line(), '0 of 4 are in')
  p.uploads[0].respond(200, { photo: photo(11) })
  await settle()
  assert.equal(line(), '1 of 4 are in')
  p.uploads[1].respond(200, { photo: photo(12) })
  await settle()
  p.uploads[2].respond(200, { photo: photo(1) }) // It was there before.
  await settle()
  assert.equal(p.uploads.length, 3, 'a video isn’t sent')
  assert.equal(line(), '3 of 4 are in · 1 video couldn’t be sent')
  assert.equal(sendingStrip(p).dataset.tone, 'problem')
  assert.equal(p.location.pathname, '/')
  sendingStrip(p).fire('click')
  assert.equal(p.location.pathname, '/', 'it opens over whatever is there')
  assert.deepEqual(uploadRows(p).map(row => row.dataset.state), ['problem', 'done', 'done', 'done'])
  assert.match(sendingList(p).textContent, /3 of 4 are in\.1 video couldn’t be sent\. 1 was there already\./)
  assert.match(uploadRows(p)[3].textContent, /Already there/)
  assert.match(uploadRows(p)[0].textContent, /That’s a video\. Hafa TV shows photos only\./)
  assert.equal(uploadRows(p)[0].querySelectorAll('button').length, 0)
})

test('a member hears that somebody checks the photos first', async () => {
  const f = framePage('/photos', { role: { ...tablet, state: 'active', rights: ['uploads'] } })
  const { p } = f
  await settle()
  pickFiles(p, [synthFile('one.jpg'), synthFile('two.jpg')])
  await settle()
  for (const index of [0, 1]) {
    p.uploads[index].respond(202, { message: 'Sent to be checked' })
    await settle()
  }
  assert.equal(sendingStrip(p).textContent, '2 photos sent. Somebody checks them before they show on the TV')
  assert.match(sendingList(p).textContent, /^2 photos sent\. Somebody checks them before they show on the TV\./)
  assert.equal(p.button('See them').hidden, true, 'there is nothing to see yet')
  p.button('Done').fire('click')
  assert.equal(sendingStrip(p).hidden, true)

  // Also when an answer has the photo in it: choosing albums takes the photos right.
  pickFiles(p, [synthFile('three.jpg')])
  await settle()
  p.uploads[2].respond(200, { photo: photo(41) })
  await settle()
  assert.equal(toastWords(p), 'Photo added.')
  assert.equal(p.notice.querySelectorAll('button').length, 0)
})

test('photos sent straight into an album are filed together, from any page, and a problem keeps its own Try again', async () => {
  const album = { id: albumId(1), name: 'Lantern walk' }
  const filed = []
  let refuse = true
  const f = framePage('/', {
    on(address, data) {
      if (address !== '/api/albums/' + album.id + '/photos') return
      if (refuse) { refuse = false; return { status: 503, error: 'try-again' } }
      filed.push(data)
      return { albums: [{ ...album, version: 1, photos: 2 }], choice: { mode: 'all', version: 1 }, ignored: 0, changed: data.add }
    }
  })
  const { p } = f
  await settle()
  p.world.addPhotos({ album })
  assert.equal(p.location.pathname, '/', 'nobody leaves the page')
  assert.equal(uploadPickers(p)[0].clicks, 1, 'within the tap')
  pickFiles(p, [synthFile('one.jpg'), synthFile('two.jpg')])
  await settle()
  for (const index of [0, 1]) {
    p.uploads[index].respond(200, { photo: photo(21 + index) })
    await settle()
  }
  assert.deepEqual(filed, [])
  assert.equal(sendingStrip(p).textContent, 'Both photos are in · 2 not in the album')
  assert.match(uploadRows(p)[0].textContent, /Added, but not to the album yet/)
  p.button('Try again', uploadRows(p)[0]).fire('click')
  await settle()
  assert.deepEqual(filed, [{ add: [photo(21).id, photo(22).id], remove: [] }])
  assert.match(uploadRows(p)[0].textContent, /Added to Lantern walk/)
  assert.equal(sendingStrip(p).textContent, 'Both photos are in')
  assert.match(sendingList(p).textContent, /2 photos added to Lantern walk\./)
})

test('three hundred photos at once and more while they go: none is thrown away, and the line counts them', async () => {
  const f = framePage('/photos')
  const { p } = f
  await settle()
  pickFiles(p, Array.from({ length: 300 }, (_, index) => synthFile(index + '.jpg')))
  await settle()
  assert.equal(sendingStrip(p).textContent, '0 of 300 are in')
  pickFiles(p, Array.from({ length: 20 }, (_, index) => synthFile('more' + index + '.jpg')))
  await settle()
  for (let index = 0; index < 320; index++) {
    assert.equal(sendingStrip(p).textContent, index + ' of 320 are in')
    p.uploads[index].respond(200, { photo: photo(1000 + index) })
    await settled()
  }
  assert.equal(p.uploads.length, 320)
  assert.equal(sendingStrip(p).textContent, 'All 320 photos are in')
  assert.equal(sendingStrip(p).dataset.tone, 'done')
  // Choosing again after that is a new list.
  pickFiles(p, [synthFile('x.jpg'), synthFile('y.jpg')])
  await settle()
  assert.equal(sendingStrip(p).textContent, '0 of 2 are in')
})

test('with no space left it stops at once, says why, and one tap goes on', async () => {
  const { screen } = gallery([])
  await settled()
  pickFiles(screen, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settled()
  screen.uploads[0].respond(507, { error: 'photo-storage-full' })
  await settled()
  screen.tick(3000)
  await settled()
  assert.equal(screen.uploads.length, 1)
  assert.equal(sendingStrip(screen).textContent, 'Stopped · 0 of 2 are in')
  assert.match(uploadRows(screen)[0].textContent, /Hafa TV is full\. Somebody has to make room first\./)
  screen.button('Try all again').fire('click')
  await settled()
  assert.equal(screen.uploads.length, 2)
})

test('a skipped photo goes back to To check from the library', async () => {
  const f = photoTools([photo(1), photo(2, 'skipped')])
  await f.settle()
  const skipped = [...f.library.values()][1]
  f.answers.push(() => {
    Object.assign(skipped, { state: 'waiting', version: 2 })
    return { id: skipped.id, state: 'waiting', version: 2 }
  })
  await f.show('skipped')
  assert.deepEqual(f.tiles(), [skipped.id])
  openPhoto(f.screen, skipped)
  assert.equal(toggle(f.screen, skipped).textContent, 'Move to check')
  await f.tap(toggle(f.screen, skipped))
  assert.deepEqual(f.changes(), [{ path: photoPath(skipped, 'reconsider'), data: { version: 1 } }])
  assert.equal(toastWords(f.screen), 'Moved to To check.')
  assert.equal(viewerOf(f.screen), undefined)
})

test('after a cut connection one tap sends everything again, and a list somebody is done with can be cleared', async () => {
  const arrived = new Set()
  const f = gallery([photo(1)], { receipt: id => arrived.has(id) ? { photo: photo(31) } : { received: false } })
  const { screen } = f
  await setImmediate()
  pickFiles(screen, ['a.jpg', 'b.jpg', 'c.jpg', 'd.txt'].map(name => synthFile(name)))
  await setImmediate()
  screen.uploads[0].fail('error')
  await setImmediate()
  assert.equal(screen.uploads.length, 1, 'the rest waits')
  assert.equal(sendingStrip(screen).textContent, 'Trying again soon · 0 of 4 are in')
  assert.deepEqual(uploadRows(screen).map(row => row.dataset.state), ['problem', 'ready', 'ready', 'ready'])
  assert.match(uploadRows(screen)[1].textContent, /Not sent yet/)
  sendingList(screen)
  screen.button('Try all again').fire('click')
  await settled()
  assert.notEqual(screen.uploads[1].path, screen.uploads[0].path, 'one photo that keeps failing never holds up the rest')
  screen.uploads[1].fail('error')
  await settled()
  assert.equal(screen.uploads.length, 2, 'still cut: nothing else is tried')
  arrived.add(screen.uploads[0].path.split('/').at(-1)) // The first one was there after all.
  screen.button('Try all again').fire('click')
  await settled()
  screen.uploads[2].respond(200, { photo: photo(33) })
  await settled()
  screen.uploads[3].respond(415, { error: 'unsupported-photo' })
  await settled()
  assert.equal(screen.uploads[4].path, screen.uploads[1].path, 'sent again under its own number')
  screen.uploads[4].respond(200, { photo: photo(32) })
  await settled()
  assert.equal(screen.uploads.length, 5)
  assert.deepEqual(uploadRows(screen).map(row => row.dataset.state), ['problem', 'done', 'done', 'done'])
  assert.equal(sendingStrip(screen).textContent, '3 of 4 are in · 1 couldn’t be sent')
  screen.button('Done').fire('click')
  assert.equal(screen.dialog.open, false)
  assert.equal(sendingStrip(screen).hidden, true)
  assert.equal(screen.storage.has('hafa-control:photos:owner:uploads'), false)
})

// What the grid and the line above it say.
const onGrid = screen => [photoCountText(screen), ...grid(screen).children.map(tile =>
  [tile.attributes.get('aria-label'), tile.classes.has('photo-dim'), tile.textContent].join('|'))]

test('a page that hears nothing changed looks and works as after a whole list, also after a change and a cut connection', async () => {
  const walk = async oldServer => {
    const [a, b, c] = [photo(1), photo(2), photo(3)].map(item => ({ ...item, onTV: false, inRotation: true }))
    let cut = false
    const env = { oldServer }
    const f = gallery([c, b, a], { env })
    const { screen } = f
    const { fetch } = screen.world
    screen.world.fetch = async (path, options) => {
      if (cut && path === '/api/photos') throw new TypeError('Failed to fetch')
      return fetch(path, options)
    }
    const seen = []
    const look = async (ms = 3000) => {
      await screen.pass(ms)
      await settled()
      seen.push([...onGrid(screen), screen.strip.textContent, toastWords(screen)])
    }
    await settled()
    await look()
    await look()
    // Another photo is on the TV, and that's all.
    f.library.set(a.id, { ...a, onTV: true })
    await look()
    // A change of this page is there at once, and the next answers don't take it back.
    openPhoto(screen, b)
    toggle(screen, b).fire('click')
    await settled()
    f.confirm(b, 'hide')
    await settled()
    if (viewerOf(screen)) closePhoto(screen)
    await look()
    await look()
    await look()
    // No connection for a while. The list stays, and nothing changed meanwhile.
    cut = true
    await look(8000)
    cut = false
    await look(8000)
    await look()
    // Somebody else changes something while there's none.
    cut = true
    await look(8000)
    f.library.set(c.id, { ...c, state: 'hidden', version: 2 })
    cut = false
    await look(8000)
    await look()
    return { seen, lists: screen.lists }
  }
  const [marked, whole] = [await walk(false), await walk(true)]
  assert.deepEqual(marked.seen, whole.seen)
  assert.equal(whole.lists.length, 0)
  assert.equal(marked.lists[0], 'first')
  assert.equal(marked.lists.filter(kind => kind === 'first').length, 1, 'a cut connection doesn’t cost the list')
  assert.equal(marked.lists.filter(kind => kind === 'whole').length, 2, 'one for each change')
  assert.ok(marked.lists.filter(kind => kind === 'same').length > 8)
  assert.match(marked.seen[2].join(), /on the TV now/)
  assert.match(marked.seen[5].join(), /hidden/)
})

test('all screens share the kept list, and it goes when somebody’s rights change', async () => {
  const f = framePage('/photos', { role: { ...tablet, state: 'active', rights: ['tv-apps', 'photos'] } })
  const { p } = f
  await settle()
  await f.tab('/albums')
  await settle()
  assert.deepEqual([p.lists[0], new Set(p.lists.slice(1))], ['first', new Set(['same'])])
  p.setAccess('member', 'tv-apps')
  await p.pass(6000)
  await settle()
  await f.tab('/photos')
  await p.pass(3000)
  await settle()
  const after = p.lists.slice(p.lists.indexOf('whole'))
  assert.equal(after[1], 'first', 'the kept list went: ' + p.lists.join())
  assert.equal(after.at(-1), 'same')
})

// --- Home ---

// Home with a TV behind it. `f.now` is what the TV told the page, `f.tv` what Hafa TV reads from the TV itself.
function homePage({ role = owner, photos = [{ ...photo(1), state: 'shown' }], age = 0, reading = readingOf('hafaTV'), actions = ['return', 'YouTube', 'Netflix'], keys = ['powerOff'], on, env, storage, path = '/' } = {}) {
  const f = { now: { photos: photos.map(({ id, version, state }) => ({ id, version, state })), age }, tv: { reading, live: reading.on === 'hafaTV', busy: false, actions, keys, pause: null, last: null } }
  const frame = framePage(path, {
    role, env, storage,
    on(address, data) {
      const special = on?.(address, data, f)
      if (special !== undefined) return special
      if (address === '/api/now') {
        const known = on?.('/api/tv', undefined, f, { inNow: true }) ?? { available: true, stateAge: 0, state: structuredClone(f.tv) }
        const may = role.role === 'owner' || ['tv', 'tv-remote', 'tv-apps'].some(right => role.rights?.includes(right)) // As the server does.
        const answer = tv => ({ ...nowOnTv(f.now), ...(may && 'available' in tv && { tv }) })
        return known.then ? known.then(answer) : answer(known)
      }
      if (address === '/api/tv') return { available: true, stateAge: 0, state: structuredClone(f.tv) }
      if (address === '/api/tv/key') return { key: 'sent' }
    }
  })
  const { p } = frame
  const first = name => p.main.querySelectorAll('.' + name)[0]
  return Object.assign(f, {
    p, settle,
    // The words are there when there's no picture.
    title: () => first('tv-now-other').hidden ? '' : first('tv-now-name').textContent,
    line: () => first('tv-now-other').hidden ? '' : first('tv-now-line').textContent,
    badge: () => first('live').hidden ? '' : first('live-badge').textContent,
    seen: () => f.title() + f.line() + f.badge(),
    said: () => tvSaid(p),
    doors: () => first('tv-doors').children.map(item => item.textContent),
    images: () => p.main.querySelectorAll('.live-layer').flatMap(layer => layer.querySelectorAll('img')),
    over: () => [...first('tv-now-actions').children, ...first('tv-now-pills').children].map(item => item.textContent).join(),
    key: name => p.buttonByKey(name),
    asked: path => p.calls.filter(call => call.path === path).length,
    async loaded() { for (const image of f.images()) image.fire('load'); await settle() },
    async start() { await settle(); await f.loaded(); p.advance(600) },
    async tap(control) { p.advance(600); control.fire('click'); await settle() }
  })
}

test('TV says nothing about the TV before it knows, and then says it all at once', async () => {
  let answer
  const f = homePage({ on: address => address === '/api/now' && !answer ? new Promise(resolve => { answer = resolve }) : undefined })
  await f.settle()
  assert.equal(f.seen(), '')
  assert.equal(f.p.main.querySelector('.tv-now').dataset.state, 'waiting')
  assert.equal(f.over(), 'Message')
  answer(nowOnTv(f.now))
  await f.settle()
  assert.deepEqual([f.seen(), f.over()], ['On the TV now', 'Hide this photo,Message'])
  assert.equal(f.images()[0].src, '/api/photos/' + photo(1).id + '/full')
})

test('TV changes with the TV: the old picture stays until the new one is there', async () => {
  const f = homePage()
  await f.start()
  const [before] = f.images()
  f.now = { photos: [{ id: photo(2).id, version: 1, state: 'shown' }], age: 0 }
  await f.p.pass(3000)
  assert.deepEqual(f.images().map(image => image === before), [false, true], 'the new one comes in front of the old one')
  assert.equal(f.p.main.querySelectorAll('.live-open')[0].href, '/photos#photo=' + photo(1).id, 'a tap opens what’s there to see')
  await f.loaded()
  assert.equal(f.p.main.querySelectorAll('.live-open')[0].href, '/photos#photo=' + photo(2).id)
  await f.p.pass(1000)
  assert.equal(f.images().includes(before), false)
})

test('TV never calls an old report “on now”', async () => {
  const f = homePage({ age: 180_000, on: address => address === '/api/tv' ? { available: false, state: null } : undefined })
  await f.settle()
  await f.p.pass(2000)
  assert.deepEqual([f.title(), f.badge()], ['Can’t see the TV right now', ''])
  assert.equal(f.line(), 'The TV controls aren’t working right now. Photos and messages still work.')

  const g = homePage()
  await g.start()
  assert.equal(g.badge(), 'On the TV now')
  g.now = { ...g.now, age: 16_000 }
  await g.p.pass(3000)
  assert.equal(g.badge(), 'Seen a moment ago')
})

test('coming back to TV asks about the picture at once, and guesses nothing meanwhile', async () => {
  let hold = false
  const waiting = []
  const f = homePage({ on: address => hold && address === '/api/now' ? new Promise(resolve => waiting.push(resolve)) : undefined })
  await f.start()
  f.p.tab('/devices')
  await f.settle()
  await f.p.pass(30_000)
  hold = true
  f.p.tab('/')
  await f.settle()
  assert.equal(waiting.length, 1, 'it doesn’t wait for its next turn')
  assert.deepEqual([f.title(), f.badge()], ['', ''])
  assert.equal(f.images().length, 1, 'the picture stays')
  hold = false
  waiting[0](nowOnTv(f.now))
  await f.settle()
  assert.deepEqual([f.title(), f.badge()], ['', 'On the TV now'])
})

test('coming back to TV while another look is on its way still asks about the picture right after it', async () => {
  let hold = false
  const waiting = []
  const f = homePage({ role: { ...owner, place: 'away' }, on: address => hold && address === '/api/review' ? new Promise(resolve => waiting.push(resolve)) : undefined })
  await f.start()
  f.p.tab('/devices')
  await f.settle()
  hold = true
  for (let second = 0; second < 40 && !waiting.length; second++) await f.p.pass(1000)
  assert.equal(waiting.length, 1, 'the numbers are being asked for')
  hold = false
  const asked = f.asked('/api/now')
  f.p.tab('/')
  await f.settle()
  waiting[0]({ immich: 'ok', paused: null, checking: false, waiting: 2, approving: 0, next: [], recent: [] })
  await f.settle()
  assert.equal(f.asked('/api/now'), asked + 1)
})

test('away from home the page asks less often, and Home doesn’t doubt the picture in between', async () => {
  const f = homePage({ role: { ...owner, place: 'away' }, age: 4_000 })
  await f.start()
  for (let second = 0; second < 45; second++) {
    await f.p.pass(1000)
    assert.equal(f.badge(), 'On the TV now', 'after ' + second + ' seconds')
  }
  assert.ok(f.asked('/api/now') <= 4, 'it may go over mobile data')
})

test('TV says in words what else is on, and offers the way back only where it works', async () => {
  const cases = [
    [{ reading: readingOf('app', 'Netflix') }, 'Netflix', '', 'Back to photos'],
    [{ reading: readingOf('game'), game: 'on' }, 'Games', '', 'Join,Back to photos'],
    [{ reading: readingOf('vizioHome') }, 'The TV’s own menu', 'The photos come back by themselves.', 'Back to photos'],
    [{ reading: readingOf('otherInput') }, 'Something plugged in', 'Switch it back with the TV remote.', ''],
    [{ reading: readingOf('off'), keys: ['powerOn'] }, 'The TV is off', '', 'Turn on'],
    [{ reading: readingOf('needsPairing') }, 'Can’t reach the TV', 'It has to be connected to Hafa TV again. Tell somebody who can manage.', '']
  ]
  const f = homePage({ role: { ...owner, games: true } })
  await f.start()
  const usual = f.tv
  for (const [patch, title, line, over] of cases) {
    f.tv = { ...usual, live: false, ...patch }
    f.now = { ...f.now, age: 5_000 } // The photo page told this just before it went away.
    await f.p.pass(3000)
    assert.deepEqual([f.title(), f.line(), f.over(), f.badge()], [title, line, over, ''])
  }
  f.now = { ...f.now, age: 60_000 }
  f.tv = { ...usual, live: false, reading: { on: 'unreachable', app: null, age: null }, keys: [] }
  await f.p.pass(3000)
  assert.deepEqual([f.title(), f.over()], ['Can’t reach the TV', ''])
})

test('Back to photos on Home asks before it leaves something, and goes back only then', async () => {
  const f = homePage({
    reading: readingOf('app', 'Netflix'), age: 60_000,
    on(address, data) {
      if (address === '/api/tv/return') return { ticket: { id: 'a'.repeat(32), what: 'return', question: true, on: 'app', app: 'Netflix', left: 15_000 } }
      if (address === '/api/tv/go') return { result: { id: data.ticket, what: 'return', outcome: 'working', pauseEnded: false, age: 0 } }
    }
  })
  await f.start()
  await f.tap(f.key('tv-return'))
  assert.equal(f.p.dialog.open, true)
  assert.match(f.p.dialog.textContent, /Someone may be watching.*On now: Netflix/)
  assert.equal(f.asked('/api/tv/go'), 0)
  await f.tap(f.p.button('Switch', f.p.dialog))
  assert.equal(f.asked('/api/tv/go'), 1)
})

test('hiding from TV hides the photo that is there to see, once, and Undo brings it back', async () => {
  const f = homePage({ on(address, data) {
    if (address.startsWith('/api/photos/many/')) {
      const state = address.endsWith('hide') ? 'hidden' : 'shown'
      f.now = { photos: [{ id: data.photos[0].id, version: data.photos[0].version + 1, state }], age: 0 }
      return { changed: [{ ...photo(1), state, version: data.photos[0].version + 1 }], failed: [] }
    }
  } })
  await f.settle()
  assert.equal(f.key('live-hide').getAttribute('aria-disabled'), 'true', 'the photo hasn’t come yet')
  await f.start()
  await f.tap(f.key('live-hide'))
  await f.tap(f.key('live-hide'))
  const sent = () => f.p.calls.filter(call => call.path.startsWith('/api/photos/many/'))
  assert.deepEqual(sent(), [{ path: '/api/photos/many/hide', data: { photos: [{ id: photo(1).id, version: photo(1).version }] } }])
  assert.equal(toastWords(f.p), 'Photo hidden.')
  assert.equal(f.badge(), 'Hidden. It leaves the TV in a moment')
  f.p.button('Undo', f.p.notice).fire('click')
  await f.settle()
  assert.deepEqual([sent().at(-1).path, sent().at(-1).data.photos[0].version], ['/api/photos/many/restore', photo(1).version + 1])
  assert.equal(toastWords(f.p), 'Photo restored.')
})

test('a photo that changes under a finger is not the one that gets hidden', async () => {
  const f = homePage()
  await f.start()
  f.now = { photos: [{ id: photo(2).id, version: 1, state: 'shown' }], age: 0 }
  await f.p.pass(3000)
  await f.loaded()
  f.key('live-hide').fire('click')
  await f.settle()
  assert.equal(f.p.calls.some(call => call.path.startsWith('/api/photos/many/')), false)
})

test('hiding the last photo from Home asks first', async () => {
  const f = homePage({ on(address, data) {
    if (address === '/api/photos/many/hide') return data.allowEmpty ? { changed: [{ ...photo(1), state: 'hidden' }], failed: [] } : { status: 409, error: 'nothing-to-show' }
  } })
  await f.start()
  await f.tap(f.key('live-hide'))
  assert.match(f.p.dialog.textContent, /No photos would play/)
  await f.tap(f.p.button('Do it anyway', f.p.dialog))
  assert.equal(f.p.calls.filter(call => call.path === '/api/photos/many/hide').at(-1).data.allowEmpty, true)
  assert.equal(f.p.dialog.open, false)
})

test('TV off is sent once, never by a quick second tap, and never again by itself', async () => {
  const f = homePage()
  await f.start()
  const sent = () => f.p.calls.filter(call => call.path === '/api/tv/key').map(call => call.data.key)
  const power = f.key('tv-key:powerOff')
  assert.equal(power.textContent, 'TV off')
  power.fire('click')
  power.fire('click')
  await f.settle()
  assert.deepEqual(sent(), ['powerOff'])
  assert.equal(f.said(), 'Turning the TV off…')
  f.tv = { ...f.tv, reading: readingOf('off'), live: false, keys: ['powerOn'] }
  const turnOn = () => f.key('tv-key:powerOn')
  for (let i = 0; i < 40 && !turnOn(); i++) await f.p.pass(100)
  assert.equal(turnOn().textContent, 'Turn on')
  assert.doesNotMatch(f.said(), /Turning/, 'it’s off, as the card says')
  turnOn().fire('click') // It has only just come.
  await f.settle()
  assert.deepEqual(sent(), ['powerOff'])
  await f.tap(turnOn())
  assert.deepEqual(sent(), ['powerOff', 'powerOn'])

  let answer
  const slow = homePage({ on: address => address === '/api/tv/key' ? new Promise(resolve => { answer = resolve }) : undefined })
  await slow.start()
  await slow.tap(slow.key('tv-key:powerOff'))
  await slow.tap(slow.key('tv-key:powerOff'))
  await slow.p.pass(800)
  assert.deepEqual([slow.asked('/api/tv/key'), slow.said()], [1, 'Sending…'])
  answer({ key: 'notTaken' })
  await slow.settle()
  assert.equal(slow.said(), 'The TV didn\'t take it.')

  const lost = homePage({ on: address => { if (address === '/api/tv/key') throw new TypeError('Failed to fetch') } })
  await lost.start()
  await lost.tap(lost.key('tv-key:powerOff'))
  assert.match(lost.said(), /Look at the TV before you press again/)
  lost.tv = { ...lost.tv, reading: readingOf('off'), live: false, keys: ['powerOn'] }
  await lost.p.pass(3000)
  assert.equal(lost.title(), 'The TV is off', 'it did go off')
  await lost.p.pass(20_000)
  assert.equal(lost.asked('/api/tv/key'), 1)
})

test('Apps on Home opens a sheet with what the TV service offers now, and a tap there closes it', async () => {
  const f = homePage({ on(address, data) {
    if (address === '/api/tv/open') return { ticket: { id: 'a'.repeat(32), what: data.app, question: false, on: 'hafaTV', app: null, left: 15_000 } }
    if (address === '/api/tv/go') return { result: { id: data.ticket, what: 'Netflix', outcome: 'working', pauseEnded: false, age: 0 } }
  } })
  await f.start()
  await f.tap(f.key('open-apps'))
  const apps = () => f.p.dialog.querySelectorAll('.tv-app-button').map(item => item.textContent)
  assert.deepEqual(apps(), ['YouTube', 'Netflix'])
  await f.tap(f.p.button('Netflix', f.p.dialog))
  assert.equal(f.p.dialog.open, false)
  assert.equal(f.asked('/api/tv/go'), 1)
  assert.equal(f.p.document.activeElement, f.key('open-apps'))
})

test('TV shows each person what they may use, and asks for nothing else', async () => {
  const member = (...rights) => ({ ...tablet, state: 'active', rights })
  const cases = [ // The doors, what may be done about the photo, and whether the volume is there.
    [member(), ['Add photos'], '', false],
    [member('photos'), ['Add photos'], 'Hide this photo', false],
    [member('tv-apps'), ['Add photos', 'Apps'], 'Message', false],
    [member('tv-remote', 'games'), ['Add photos', 'Apps'], 'Message', true],
    [member('tv'), ['Add photos', 'Apps'], 'Message', true],
    [owner, ['Add photos', 'Apps'], 'Hide this photo,Message', true]
  ]
  for (const [role, doors, over, volume] of cases) {
    const f = homePage({ role, keys: allKeys, on: address => address === '/api/settings' && role !== owner && !role.rights.includes('tv')
      ? { message: null, messageVersion: 1, published: true, serverTime: 0 } : undefined })
    await f.start()
    await f.p.pass(6000)
    const who = JSON.stringify(role.rights ?? 'owner')
    assert.deepEqual([f.doors(), f.over(), !f.p.main.querySelector('.tv-dock').hidden], [doors, over, volume], who)
    const mayAsk = doors.includes('Apps')
    assert.deepEqual([f.asked('/api/tv') > 0, f.asked('/api/settings') > 0], [mayAsk, mayAsk], who)
  }
})

test('Settings are for whoever may change how the TV looks, and everybody else lands on TV', async () => {
  const member = (...rights) => ({ ...tablet, state: 'active', rights })
  for (const [role, rows] of [
    [member('tv-remote', 'games'), null],
    [member('tv'), ['open-theme', 'open-speed', 'photo-dates', 'open-pause']],
    [owner, ['open-plays', 'open-theme', 'open-speed', 'photo-dates', 'open-pause']]
  ]) {
    const f = homePage({ role, path: '/settings', on: address => address === '/api/settings'
      ? { seconds: 8, secondsVersion: 1, dates: true, datesVersion: 1, theme: 'auto', themeVersion: 1, message: null, messageVersion: 1, published: true, serverTime: 0 } : undefined })
    await f.settle()
    await f.p.pass(3000)
    const who = JSON.stringify(role.rights ?? 'owner')
    assert.equal(f.p.location.pathname, rows ? '/settings' : '/', who)
    if (rows) assert.deepEqual(f.p.main.querySelectorAll('.list-row').filter(row => !row.hidden).map(row => row.dataset.control), rows, who)
  }
})

test('What plays in Settings says it in short and leads to the albums', async () => {
  const f = homePage({ path: '/settings' })
  f.now = { ...f.now, plays: { mode: 'albums', count: 1200, albums: ['Beach days', 'Grandma’s garden', 'School'] } }
  await f.settle()
  await f.p.pass(3000)
  const row = f.key('open-plays')
  assert.deepEqual([row.textContent, row.href], ['What plays3 albums', '/albums'])
})

test('TV says so when no photos play, and when Hafa TV doesn’t answer', async () => {
  const f = homePage({ photos: [], age: null })
  f.now = { ...f.now, plays: { mode: 'all', count: 0, albums: [] } }
  await f.start()
  await f.p.pass(3000)
  assert.deepEqual([f.title(), f.line()], ['No photos are playing', 'The TV shows a plain background.'])

  const g = homePage({ on: address => ['/api/now', '/api/tv'].includes(address) ? { status: 503, error: 'try-again' } : undefined })
  await g.settle()
  await g.p.pass(5000)
  assert.equal(g.title(), 'Can’t see the TV right now')
  assert.doesNotMatch(g.seen(), /On the TV now|No photo/)
})

// --- Show on TV ---

// Photos, or an album, with a server and a TV behind it. `f.live` is what /api/tv/showing says, `f.tv` what the TV is doing.
function showPage({ role = owner, photos = [1, 2, 3].map(number => ({ ...photo(number), state: 'shown' })), refused, on, env, path = '/photos', albums, choice } = {}) {
  const f = {
    live: null, refused, sent: [], down: false, report: 0,
    tv: { reading: readingOf('hafaTV'), live: true, busy: false, actions: ['return', 'YouTube', 'Netflix'], keys: ['powerOff'], pause: null, last: null }
  }
  const frame = framePage(path, {
    role, photos, albums, choice, env,
    on(address, data, number) {
      const special = on?.(address, data, f, number)
      if (special !== undefined) return special
      if (address === '/api/tv/show') {
        if (f.down) throw Error('offline')
        f.sent.push(data.photo)
        if (f.refused) return { refused: f.refused }
        f.live = { request: 'request-' + f.sent.length, photo: data.photo, state: 'sent', age: 0 }
        return { sent: f.live }
      }
      if (address === '/api/tv/showing') {
        if (f.down) throw Error('offline')
        return { show: f.live }
      }
      if (address === '/api/tv') return { available: true, stateAge: 0, state: structuredClone(f.tv) }
      if (address === '/api/tv/key') return { key: 'sent' }
      if (address === '/api/now') {
        if (f.down) throw Error('offline')
        return { ...nowOnTv({ age: f.report }), showing: f.tv.reading.on === 'hafaTV' && f.tv.live, tv: { available: true, stateAge: 0, state: structuredClone(f.tv) } }
      }
    }
  })
  const { p } = frame
  return Object.assign(f, {
    p, frame, photos, albums,
    button: (item = photos[0]) => p.buttonByKey('show-now:' + item.id),
    says: item => f.button(item)?.textContent,
    asked: path => p.calls.filter(call => call.path === path).length,
    async state(state) { f.live = { ...f.live, state }; await f.pass(3100) },
    async pass(ms) { await p.pass(ms); await settle() },
    async tap(control) { p.advance(1000); control.fire('click'); await settle() },
    async open(item = photos[0]) { await settle(); openPhoto(p, item); await settle() }
  })
}

test('Show on TV is there for whoever controls the TV, on a photo the TV may show', async () => {
  const kinds = [{ ...photo(1), state: 'shown' }, { ...photo(2), state: 'shown', fileMissing: true }]
  const member = rights => ({ id: 'someone', name: 'Kid', role: 'member', rights, state: 'active' })
  for (const [role, first, second] of [
    [owner, 'Show on TV,Hide,Album,Turn,More', 'Album,Delete'], [member(['tv']), 'Show on TV,Download', ''], [member(['tv-apps']), 'Download', ''],
    [member(['photos']), 'Hide,Album,Turn,More', 'Album,Delete'], [member([]), 'Download', '']
  ]) {
    const f = showPage({ role, photos: kinds })
    const offered = () => viewerOf(f.p).querySelector('.viewer-actions').children.map(item => item.textContent).join()
    await f.open()
    assert.equal(offered(), first)
    f.p.buttonByKey('viewer-after').fire('click')
    await settle()
    assert.equal(offered(), second, 'a missing file can’t go on the TV')
    assert.equal(f.asked('/api/tv/showing'), 0, 'nobody asked for anything')
  }
  const g = photoTools([photo(1, 'hidden'), photo(2, 'waiting'), photo(3, 'deleted'), photo(4, 'skipped')])
  await g.settle()
  for (const [filter, number] of [['hidden', 1], ['deleted', 3], ['skipped', 4]]) {
    filterTo(g.screen, filter)
    await g.settle()
    openPhoto(g.screen, photo(number))
    assert.equal(g.key('show-now:' + photo(number).id), undefined, filter)
    closePhoto(g.screen)
  }
})

test('with the TV in the bar, turning right is in More for a phone, and Hide stays', async () => {
  const f = showPage()
  await f.open()
  const [first] = f.photos
  const named = (key, name) => f.p.buttonByKey(key + first.id).className.split(' ').includes(name)
  assert.ok(named('turn:', 'viewer-wide'))
  for (const key of ['show-now:', 'change:', 'album:', 'photo-menu:']) assert.equal(named(key, 'viewer-wide'), false)
  f.p.buttonByKey('photo-menu:' + first.id).fire('click')
  assert.equal(inSheet(f.p, 'menu-right:' + first.id).className, 'photo-narrow')
  const g = showPage({ role: { id: 'helper', name: 'Kid', role: 'member', rights: ['photos'], state: 'active' } })
  await g.open()
  assert.doesNotMatch(g.p.buttonByKey('turn:' + first.id).className, /viewer-wide/)
  g.p.buttonByKey('photo-menu:' + first.id).fire('click')
  assert.equal(inSheet(g.p, 'menu-right:' + first.id), undefined, 'it’s in the bar')
  assert.match(pageStyle('photos'), /@media \(max-width: 39\.99em\) \{ \.viewer-wide \{ display: none/)
  assert.match(pageStyle('photos'), /@media \(min-width: 40em\) \{ \.photo-menu-list > \.photo-narrow \{ display: none/)
})

test('one tap sends the photo, the button follows it, and it only says “on” when the TV did', async () => {
  const answer = Promise.withResolvers()
  let held = true
  const f = showPage({ on: address => address === '/api/tv/show' && held ? answer.promise : undefined })
  await f.open()
  await f.tap(f.button())
  assert.equal(f.says(), 'Sending to the TV…', 'at once, before any answer')
  assert.equal(f.button().getAttribute('aria-disabled'), 'true')
  assert.equal(f.button().children[1].dataset.room, 'Sending to the TV…', 'its place is kept from the start')
  held = false
  f.live = { request: 'one', photo: f.photos[0].id, state: 'sent', age: 0 }
  answer.resolve({ sent: { ...f.live, state: 'on' } })
  await settle()
  assert.equal(f.says(), 'Sending to the TV…', 'the answer to the tap alone isn’t the TV’s word')
  await f.pass(2100)
  assert.equal(f.says(), 'Sending to the TV…')
  await f.state('on')
  assert.equal(f.says(), 'On the TV now')
  assert.match(f.button().className, /viewer-lit/)
  assert.ok(viewerOf(f.p).querySelectorAll('.sr-only').some(item => item.textContent === 'On the TV now'), 'a screen reader hears it')
  for (let i = 0; i < 3; i++) await f.tap(f.button())
  assert.equal(f.asked('/api/tv/show'), 1, 'a second tap does nothing')
  await f.state('over')
  assert.equal(f.says(), 'Show on TV')
  assert.equal(toastWords(f.p), '')
  await f.tap(f.button())
  assert.equal(f.asked('/api/tv/show'), 2, 'and then it can be sent again')
})

test('a quick second tap while it’s on its way sends nothing more', async () => {
  const f = showPage()
  await f.open()
  await f.tap(f.button())
  for (let i = 0; i < 3; i++) await f.tap(f.button())
  assert.equal(f.asked('/api/tv/show'), 1)
})

test('it asks about the photo at a calm pace, only while it’s on its way or on, and only while somebody looks at it', async () => {
  const f = showPage()
  const { p } = f
  const during = async (ms = 9000) => {
    const before = f.asked('/api/tv/showing')
    await f.pass(ms)
    return f.asked('/api/tv/showing') - before
  }
  await f.open()
  assert.equal(await during(), 0)
  await f.tap(f.button())
  assert.equal(await during(3000), 3)
  await f.state('on')
  assert.equal(await during(), 3)
  closePhoto(p)
  await settle()
  assert.equal(await during(), 0, 'the photo closed')
  await f.open()
  assert.ok(await during() >= 3, 'opened again, and it’s still on')
  assert.equal(f.says(), 'On the TV now')
  p.document.visibilityState = 'hidden'
  p.event('visibilitychange')
  assert.ok(await during() <= 1)
  assert.equal(await during(), 0, 'the screen is off')
  assert.equal(f.says(), 'Show on TV', 'by now nobody knows')
  p.document.visibilityState = 'visible'
  p.event('visibilitychange')
  await f.pass(100)
  assert.equal(f.says(), 'On the TV now')
  await f.frame.tab('/')
  assert.equal(await during(), 0, 'another tab')
  await f.frame.tab('/photos')
  await f.open()
  assert.ok(await during() >= 3)
  await f.state('over')
  assert.equal(await during(), 0)
})

test('without the right the button goes, and the page stops asking', async () => {
  const f = showPage()
  await f.open()
  await f.tap(f.button())
  await f.state('on')
  f.p.setAccess('member', 'photos')
  await f.pass(3100)
  const before = f.asked('/api/tv/showing')
  await f.pass(9000)
  assert.equal(f.button(), undefined)
  assert.equal(f.asked('/api/tv/showing'), before)
  assert.ok(viewerOf(f.p), 'the photo stays open')
})

test('the TV that didn’t show it is said, and it can be tried again', async () => {
  const f = showPage()
  await f.open()
  await f.tap(f.button())
  f.live = { ...f.live, state: 'missed' }
  await f.pass(1100)
  assert.equal(f.says(), 'Show on TV')
  assert.equal(toastWords(f.p), 'The TV didn’t show it. Try again.')
  await f.tap(f.button())
  assert.equal(f.sent.length, 2)
  f.live = null // The server started again and knows of nothing.
  await f.pass(1100)
  assert.equal(toastWords(f.p), 'The TV didn’t show it. Try again.')
})

test('another photo replaces the one on the TV, and going from one to the other mixes nothing up', async () => {
  const f = showPage()
  const [a, b] = f.photos
  await f.open(a)
  await f.tap(f.button(a))
  await f.state('on')
  f.p.buttonByKey('viewer-after').fire('click')
  await settle()
  assert.equal(f.says(b), 'Show on TV', 'this one isn’t on')
  f.p.buttonByKey('viewer-before').fire('click')
  await settle()
  assert.equal(f.says(a), 'Show on TV', 'not from before')
  await f.pass(0)
  assert.equal(f.says(a), 'On the TV now')
  f.p.buttonByKey('viewer-after').fire('click')
  await settle()
  await f.tap(f.button(b))
  assert.deepEqual(f.sent, [a.id, b.id])
  assert.equal(f.says(b), 'Sending to the TV…')
  await f.state('on')
  assert.equal(f.says(b), 'On the TV now')
  f.p.buttonByKey('viewer-before').fire('click')
  await settle()
  assert.equal(f.says(a), 'Show on TV')
  // Somebody else shows another one.
  f.p.buttonByKey('viewer-after').fire('click')
  f.live = { request: 'theirs', photo: f.photos[2].id, state: 'on', age: 0 }
  await f.pass(3100)
  assert.equal(f.says(b), 'Show on TV')
  assert.equal(toastWords(f.p), '')
})

test('photos go to the TV one after the other, and only the last one tapped still goes', async () => {
  const answers = []
  const f = showPage({ on(address, data, f) {
    if (address !== '/api/tv/show') return
    const answer = Promise.withResolvers()
    answers.push({ photo: data.photo, give() {
      f.live = { request: 'r' + answers.length, photo: data.photo, state: 'sent', age: 0 }
      answer.resolve({ sent: f.live })
    } })
    return answer.promise
  } })
  const [a, b, c] = f.photos
  await f.open(a)
  await f.tap(f.button(a))
  for (const item of [b, c]) {
    f.p.buttonByKey('viewer-after').fire('click')
    await settle()
    await f.tap(f.button(item))
    assert.equal(f.says(item), 'Sending to the TV…')
  }
  assert.deepEqual(answers.map(({ photo }) => photo), [a.id], 'nothing overtakes the first one')
  answers[0].give()
  await settle()
  assert.deepEqual(answers.map(({ photo }) => photo), [a.id, c.id])
  answers[1].give()
  await settle()
  await f.state('on')
  assert.equal(f.says(c), 'On the TV now')
})

test('a lost answer sends the same change again, and nothing says “on” without an answer', async () => {
  const numbers = []
  const f = showPage({ env: { repeats: true }, on(address, data, f, number) {
    if (address === '/api/tv/show' && numbers.push(number) < 3) throw Error('offline')
  } })
  await f.open()
  await f.tap(f.button())
  assert.equal(f.says(), 'Sending to the TV…')
  await f.pass(3200)
  assert.equal(numbers.length, 3)
  assert.equal(new Set(numbers).size, 1, 'the server knows it’s the same one')
  assert.equal(f.sent.length, 1)
  await f.state('on')
  assert.equal(f.says(), 'On the TV now')
  f.down = true
  await f.pass(9000)
  assert.equal(f.says(), 'Show on TV', 'nobody knows any more')
  f.down = false
  await f.pass(3100)
  assert.equal(f.says(), 'On the TV now')
})

test('without a connection nothing in Photos says that a photo is on the TV', async () => {
  let gone = false
  const f = showPage({
    photos: [{ ...photo(1), state: 'shown', onTV: true, inRotation: true }, { ...photo(2), state: 'shown' }],
    on(address) { if (gone && address === '/api/photos') throw Error('offline') }
  })
  await f.open()
  const title = () => viewerOf(f.p).querySelectorAll('strong')[0].textContent
  assert.equal(title(), 'On the TV now')
  assert.match(grid(f.p).textContent, /On the TV/)
  gone = true
  await f.pass(3100)
  assert.equal(title(), 'Plays on the TV')
  assert.doesNotMatch(grid(f.p).textContent, /On the TV/)
  gone = false
  await f.pass(3100)
  assert.equal(title(), 'On the TV now')
})

test('no answer at all is said as it is', async () => {
  const f = showPage()
  await f.open()
  f.down = true
  await f.tap(f.button())
  await settle()
  assert.equal(f.says(), 'Show on TV')
  assert.equal(toastWords(f.p), 'No answer from Hafa TV. Look at the TV before you try again.')
  assert.equal(f.asked('/api/tv/showing'), 0)

  const g = showPage()
  await g.open()
  await g.tap(g.button())
  g.down = true
  await g.pass(20_000)
  assert.equal(g.says(), 'Sending to the TV…')
  await g.pass(6000)
  assert.equal(g.says(), 'Show on TV')
  assert.match(toastWords(g.p), /No answer from Hafa TV/)
})

test('each refusal says why, and that nothing was sent', async () => {
  const f = showPage()
  await f.open()
  const refusals = [
    ['otherInput', 'The TV is on another input. Switch it back with the TV remote. The photo wasn’t sent.'],
    ['unreachable', "Can't reach the TV. Trying again. The photo wasn’t sent."],
    ['needsPairing', "The TV needs pairing again. That's done on the Mac mini. The photo wasn’t sent."],
    ['busy', 'The TV is busy. Try again in a few seconds. The photo wasn’t sent.'],
    ['notShowing', "Hafa TV isn't showing photos right now. The photo wasn’t sent."],
    ['photoHidden', "This photo is hidden, so it can't go on the TV."],
    ['photoDeleted', 'This photo was deleted.'],
    ['photoWaiting', "This photo hasn't been checked yet."],
    ['photoMissing', "This photo's file is missing. Send it again."]
  ]
  for (const [why, text] of refusals) {
    f.refused = why
    await f.tap(f.button())
    assert.equal(toastWords(f.p), text)
    assert.equal(f.says(), 'Show on TV')
  }
  assert.equal(f.asked('/api/tv/showing'), 0)
  for (const [answer, text] of [
    [{ status: 503, error: 'tv-unavailable' }, 'The TV controls aren’t working right now. The photo wasn’t sent.'],
    [{ status: 429, error: 'slow-down' }, 'Wait a minute and try again.'],
    [{ status: 404, error: 'photo-not-found' }, 'This photo is no longer available.']
  ]) {
    const g = showPage({ on: address => address === '/api/tv/show' ? answer : undefined })
    await g.open()
    await g.tap(g.button())
    assert.deepEqual([toastWords(g.p), g.says()], [text, 'Show on TV'])
  }
})

test('a photo that’s refused leaves the one that is on as it was', async () => {
  const f = showPage()
  const [a, b] = f.photos
  await f.open(a)
  await f.tap(f.button(a))
  await f.state('on')
  f.p.buttonByKey('viewer-after').fire('click')
  f.refused = 'busy'
  await f.tap(f.button(b))
  assert.equal(f.says(b), 'Show on TV')
  f.p.buttonByKey('viewer-before').fire('click')
  await f.pass(100)
  assert.equal(f.says(a), 'On the TV now')

  // Longer ago than anybody can be sure of, it asks as soon as the photo is there again.
  f.p.buttonByKey('viewer-after').fire('click')
  await f.pass(10_000)
  f.p.buttonByKey('viewer-before').fire('click')
  await settle()
  assert.equal(f.says(a), 'Show on TV')
  await f.pass(0)
  assert.equal(f.says(a), 'On the TV now')

  // This time nobody knows whether the TV got the other one.
  f.p.buttonByKey('viewer-after').fire('click')
  f.down = true
  await f.tap(f.button(b))
  f.p.buttonByKey('viewer-before').fire('click')
  await settle()
  assert.equal(f.says(a), 'Show on TV')
})

// `first` may answer before the made-up TV does.
function otherOnTv({ first, ...extra } = {}) {
  let result = null
  const f = showPage({ refused: 'notLive', on(address, data, f) {
    const special = first?.(address, data, f)
    if (special !== undefined) return special
    if (address === '/api/tv/return') return { ticket: { id: 'a'.repeat(32), what: 'return', question: true, on: 'app', app: 'Netflix', left: 15_000 } }
    if (address !== '/api/tv/go') return
    result = { id: data.ticket, what: 'return', outcome: 'working', pauseEnded: false, age: 0 }
    f.tv = { ...f.tv, busy: true, last: result }
    return { result }
  }, ...extra })
  f.tv = { ...f.tv, reading: readingOf('app', 'Netflix'), live: false }
  f.done = (more = {}) => { f.tv = { ...f.tv, busy: false, live: true, reading: readingOf('hafaTV'), last: { ...result, outcome: 'opened', age: 10, ...more } } }
  return f
}

test('with something else on, one question switches the TV and shows this photo', async () => {
  const f = otherOnTv()
  const { p } = f
  await f.open()
  await f.tap(f.button())
  assert.match(p.dialog.textContent, /Switch the TV and show this photo\?Someone may be watching.*On now: Netflix/)
  assert.equal(f.asked('/api/tv/go'), 0, 'nothing before the answer')
  assert.equal(toastWords(p), '', 'the question is all there is to read')
  await f.tap(p.button('Switch', p.dialog))
  assert.equal(f.asked('/api/tv/go'), 1)
  assert.equal(p.dialog.open, false)
  assert.equal(p.location.hash, '#photo=' + f.photos[0].id)
  assert.ok(viewerOf(p), 'the photo is still open')
  await f.pass(1100)
  assert.equal(toastWords(p), 'Going back to the photos…')
  f.done()
  f.refused = null
  await f.pass(1100)
  assert.equal(toastWords(p), '')
  assert.deepEqual([f.sent.length, f.says()], [2, 'Sending to the TV…'], 'the photo goes by itself')
  await f.state('on')
  assert.equal(f.says(), 'On the TV now')
  const asked = f.asked('/api/tv')
  await f.pass(20_000)
  assert.equal(f.asked('/api/tv'), asked, 'it only reads the TV as long as it needs to')
  assert.equal(f.asked('/api/tv/return'), 1, 'and there was one question')
})

test('for Family the question about the switch stays when another right of theirs changes', async () => {
  const f = otherOnTv({ role: { ...tablet, state: 'active', rights: ['tv-remote', 'games'] } })
  await f.open()
  await f.tap(f.button())
  assert.match(f.p.dialog.textContent, /Switch the TV and show this photo/)
  f.p.setAccess('member', 'tv-remote')
  await f.pass(3000)
  assert.equal(f.p.dialog.open, true)
  f.p.setAccess('member', 'games')
  await f.pass(3000)
  assert.equal(f.p.dialog.open, false, 'and goes with the right itself')
})

test('after the switch it waits until the photos play and sends the photo once, or gives up in words', async () => {
  for (const [ready, words] of [
    [f => { f.report = 0 }], [() => {}, /^Hafa TV isn't showing photos right now\. The photo wasn’t sent\.$/],
    [f => { f.down = true }, /^No answer from Hafa TV\. The photo wasn’t sent\.$/]
  ]) {
    const f = otherOnTv()
    const { p } = f
    await f.open()
    await f.tap(f.button())
    await f.tap(p.button('Switch', p.dialog))
    f.done()
    f.report = null
    f.refused = null
    await f.pass(6000)
    assert.deepEqual([f.says(), f.sent.length], ['Sending to the TV…', 1])
    ready(f)
    let said = ''
    for (let second = 0; second < 40; second++) {
      await f.pass(1000)
      said ||= toastWords(p)
    }
    assert.deepEqual([p.dialog.open, f.asked('/api/tv/return')], [false, 1])
    assert.equal(f.sent.length, words ? 1 : 2)
    if (words) assert.match(said, words)
    if (words) assert.equal(f.says(), 'Show on TV')
    const asked = p.calls.length
    if (words) await f.pass(2000)
    if (words) assert.ok(p.calls.slice(asked).every(call => call.path === '/api/photos'), 'and that’s the end of it')
  }
})

test('a report from before the switch says nothing about now, nor does an app that was still there a moment ago', async () => {
  const f = otherOnTv()
  await f.open()
  await f.tap(f.button())
  await f.tap(f.p.button('Switch', f.p.dialog))
  f.done()
  f.refused = null
  f.report = 14_000
  await f.pass(1000)
  f.tv = { ...f.tv, reading: readingOf('app', 'Netflix', 4000), live: false }
  await f.pass(1000)
  assert.deepEqual([f.says(), f.sent.length, toastWords(f.p)], ['Sending to the TV…', 1, ''])
  f.done()
  f.report = 100
  await f.pass(1100)
  assert.equal(f.sent.length, 2)
})

test('a look that gets no answer doesn’t make the wait longer', async () => {
  let hang = false
  const f = otherOnTv({ first: address => hang && address === '/api/now' ? new Promise(() => {}) : undefined })
  await f.open()
  await f.tap(f.button())
  await f.tap(f.p.button('Switch', f.p.dialog))
  f.done()
  f.report = null
  await f.pass(35_000)
  assert.equal(f.says(), 'Sending to the TV…')
  hang = true
  await f.pass(5000)
  assert.deepEqual([f.says(), f.sent.length, toastWords(f.p)], ['Show on TV', 1, 'No answer from Hafa TV. The photo wasn’t sent.'])
})

test('an answer that took long doesn’t make what it says newer', async () => {
  // Each says something from a moment before Switch, and comes three seconds after it was asked for.
  for (const late of ['report', 'photo', 'app']) {
    const f = otherOnTv({ first(address, data, f) {
      if (!f.slow || address !== (late === 'photo' ? '/api/tv/showing' : '/api/now') || f.slow++ > 1) return
      const state = { ...f.tv, ...(late === 'app' && { last: { id: 'b'.repeat(32), what: 'YouTube', outcome: 'opened', pauseEnded: false, age: 2000 } }) }
      const answer = late === 'photo' ? { show: { request: 'theirs', photo: f.photos[1].id, state: 'on', age: 2000 } }
        : { ...nowOnTv({ age: late === 'report' ? 2000 : null }), showing: true, tv: { available: true, stateAge: 0, state: structuredClone(state) } }
      return new Promise(resolve => f.p.world.setTimeout(() => resolve(answer), 3000))
    } })
    await f.open()
    await f.tap(f.button())
    await f.tap(f.p.button('Switch', f.p.dialog))
    f.done()
    f.refused = null
    if (late === 'report') f.report = null
    f.slow = 1
    for (let step = 0; step < 100 && f.slow < 2; step++) await f.pass(50)
    assert.equal(f.slow, 2, 'it asked')
    await f.pass(3050)
    assert.deepEqual([toastWords(f.p), f.sent.length], ['', late === 'photo' ? 2 : 1], late)
    f.report = 0
    await f.pass(2000)
    assert.equal(f.sent.length, 2, late)
  }
})

test('how the switch went decides, and not the sentence about it', async () => {
  for (const result of [{ pauseEnded: true }, { outcome: 'alreadyLive' }, { outcome: 'throughHome' }]) {
    const f = otherOnTv()
    await f.open()
    await f.tap(f.button())
    await f.tap(f.p.button('Switch', f.p.dialog))
    f.done(result)
    f.refused = null
    await f.pass(2200)
    assert.deepEqual([f.sent.length, f.says()], [2, 'Sending to the TV…'])
  }
  // Somebody else had the photos back before the question came.
  const g = otherOnTv({ on(address, data, f) {
    if (address !== '/api/tv/return') return
    f.tv = { ...f.tv, live: true, reading: readingOf('hafaTV') }
    f.refused = null
    return { refused: 'alreadyOpen' }
  } })
  await g.open()
  await g.tap(g.button())
  await g.pass(1100)
  assert.deepEqual([Boolean(g.p.dialog.open), g.sent.length], [false, 2])

  const f = otherOnTv()
  await f.open()
  await f.tap(f.button())
  await f.tap(f.p.button('Switch', f.p.dialog))
  f.done({ outcome: 'unconfirmed' })
  f.refused = null
  await f.pass(3000)
  assert.deepEqual([f.sent.length, f.says(), toastWords(f.p)], [1, 'Show on TV', 'Sent to the TV, not confirmed. Look at the TV before trying again.'])
})

test('a phone that was locked meanwhile sends nothing later on', async () => {
  const f = otherOnTv()
  let clock = 1_000_000
  f.p.world.Date = class extends Date { static now() { return clock } }
  await f.open()
  await f.tap(f.button())
  await f.tap(f.p.button('Switch', f.p.dialog))
  f.done()
  f.report = null
  await f.pass(1100)
  f.p.document.visibilityState = 'hidden'
  f.p.event('visibilitychange')
  const asked = f.p.calls.length
  await f.pass(3000)
  assert.equal(f.p.calls.length, asked)
  clock += 600_000
  f.report = 0
  f.refused = null
  f.p.document.visibilityState = 'visible'
  f.p.event('visibilitychange')
  await f.pass(3000)
  assert.deepEqual([f.sent.length, f.says(), toastWords(f.p)], [1, 'Show on TV', 'That took too long. The photo wasn’t sent.'])
})

test('locked right after Switch, while the TV is still switching, the photo doesn’t go on the TV much later', async () => {
  for (const [minutes, sent] of [[10, 1], [0, 2]]) {
    const f = otherOnTv()
    let clock = 1_000_000
    f.p.world.Date = class extends Date { static now() { return clock } }
    await f.open()
    await f.tap(f.button())
    await f.tap(f.p.button('Switch', f.p.dialog))
    f.p.document.visibilityState = 'hidden'
    f.p.event('visibilitychange')
    clock += minutes * 60_000 + 5000
    f.done()
    f.refused = null
    f.p.document.visibilityState = 'visible'
    f.p.event('visibilitychange')
    await f.pass(3000)
    assert.equal(f.sent.length, sent)
    if (minutes) assert.deepEqual([f.says(), toastWords(f.p)], ['Show on TV', 'That took too long. The photo wasn’t sent.'])
  }
})

test('from the tap until the question is there the button is busy, so a second tap sends nothing', async () => {
  let hold = false
  const looks = []
  const f = otherOnTv({ on(address, data, f) {
    if (address === '/api/tv/return') return { ticket: { id: 'a'.repeat(32), what: 'return', question: true, on: 'app', app: 'Netflix', left: 15_000 } }
    if (address === '/api/tv' && hold) return new Promise(resolve => looks.push(() => resolve({ available: true, stateAge: 0, state: structuredClone(f.tv) })))
  } })
  await f.open()
  hold = true
  await f.tap(f.button())
  looks.shift()() // What's on. Then the page looks once more before it asks.
  await settle()
  assert.equal(toastWords(f.p), 'Checking the TV…')
  assert.equal(f.says(), 'Sending to the TV…')
  await f.tap(f.button())
  assert.equal(f.sent.length, 1)
  hold = false
  looks.shift()()
  await settle()
  assert.match(f.p.dialog.textContent, /Switch the TV/)
  assert.equal(f.says(), 'Show on TV')
  await f.tap(f.p.button('Cancel', f.p.dialog))
  assert.equal(f.says(), 'Show on TV')
})

test('while the page looks why the TV refused, closing the photo keeps it quiet, and a phone that was removed leaves', async () => {
  const look = Promise.withResolvers()
  const f = otherOnTv({ on: address => address === '/api/tv' ? look.promise : undefined })
  f.tv.actions = []
  await f.open()
  await f.tap(f.button())
  f.p.buttonByKey('viewer-back').fire('click')
  look.resolve({ available: true, stateAge: 0, state: structuredClone(f.tv) })
  await settle()
  assert.equal(toastWords(f.p), '')

  const g = otherOnTv({ on(address, data, g) {
    if (address !== '/api/tv') return
    g.frame.gone = true
    return { status: 403, error: 'access-denied' }
  } })
  await g.open()
  await g.tap(g.button())
  await settle()
  assert.equal(viewerOf(g.p), undefined)
  assert.equal(toastWords(g.p), '')
})

// The page of Ana's phone with the real server behind it, limits and all, and a made-up TV. One clock for both.
async function realShow(t) {
  const folders = makeFolders()
  const [ana, ben] = [person('Ana'), person('Ben')]
  const photos = oldLibrary(folders, { count: 4, stateOf: () => 'shown', people: [ana, ben] })
  const tv = await tvService(t, folders.statusDir)
  Object.assign(tv.reading, { on: 'app', app: 'Netflix', live: false })
  const began = Date.now()
  let p = null
  const clock = () => p?.now ?? 0
  const control = await startControl(configuration(folders), { now: () => began + clock(), ran: clock })
  t.after(async () => {
    await control.close()
    rmSync(folders.root, { recursive: true, force: true })
  })
  let busy = 0
  p = page('/photos', async (path, data, number) => {
    busy++
    try {
      const reply = await askServer(control, ana, path, data, number && { 'Hafa-Change': number })
      return { ...reply.data, status: reply.status }
    } finally { busy-- }
  })
  const f = {
    p, tv, photos, ana, ben, playing: false,
    ask: (who, path, data) => askServer(control, who, path, data),
    async quiet() { for (let calm = 0; calm < 8; calm = busy ? 0 : calm + 1) await setImmediate() },
    // The TV tells every second which photo it shows, as long as its photos play.
    report() {
      if (!f.playing) return
      const { setId, photos: playing, show } = parseManifest(readFileSync(join(folders.publishedDir, 'manifest.json')))
      const path = join(folders.statusDir, 'now.json')
      writeFileSync(path, serializeNowStatus({ setId, photos: [show?.photo ?? playing[0]], updatedAt: began + clock() }), { mode: 0o640 })
      chmodSync(path, 0o640)
    },
    async pass(seconds) {
      for (let step = 0; step < seconds * 4; step++) {
        if (step % 4 === 0) f.report()
        await p.pass(250)
        await f.quiet()
      }
    },
    async tap(control) { p.advance(1000); control.fire('click'); await f.quiet() },
    button: (item = photos[0]) => p.buttonByKey('show-now:' + item.id),
    count: path => p.calls.filter(call => call.path === path).length,
    showing: async () => (await f.ask(ben, '/api/tv/showing')).data.show,
    async start() {
      await f.quiet()
      openPhoto(p, photos[0])
      await f.quiet()
      await f.tap(f.button())
    },
    async switch() {
      await f.pass(1)
      await f.tap(p.button('Switch', p.dialog))
      await f.pass(1)
      tv.arrive()
      await f.pass(2)
    }
  }
  return f
}

test('with the real server: photos that take a while to play cost no TV actions, and then the photo is on', async t => {
  const f = await realShow(t)
  await f.start()
  await f.switch()
  await f.pass(11)
  assert.equal(f.button().textContent, 'Sending to the TV…')
  assert.equal(f.count('/api/tv/show'), 1)
  const pause = await f.ask(f.ana, '/api/tv/show', { photo: f.photos[1].id })
  assert.deepEqual([pause.status, pause.data], [200, { refused: 'notShowing' }], 'this phone can still use the TV')
  f.playing = true
  await f.pass(5)
  assert.deepEqual([f.count('/api/tv/show'), f.button().textContent], [2, 'On the TV now'])
  assert.equal((await f.showing()).photo, f.photos[0].id)
})

test('with the real server: closing the photo, the next one or another tab ends the wait', async t => {
  for (const leave of [
    f => f.p.buttonByKey('viewer-back').fire('click'), f => f.p.buttonByKey('viewer-before').fire('click'), f => f.p.tab('/devices')
  ]) {
    const f = await realShow(t)
    await f.start()
    await f.switch()
    leave(f)
    await f.quiet()
    f.playing = true
    await f.pass(4)
    assert.equal(await f.showing(), null, 'nobody wants that photo any more')
    assert.equal(f.count('/api/tv/show'), 1)
    assert.equal(toastWords(f.p), '')
  }
})

test('with the real server: what somebody else started or sent since Switch stays on, and the page says what it is', async t => {
  const other = async (f, path, data) => (await f.ask(f.ben, path, data)).data
  const open = async (f, app) => other(f, '/api/tv/go', { ticket: (await other(f, '/api/tv/open', { app })).ticket.id })
  for (const [start, said] of [
    [async f => { f.playing = true; f.report(); assert.ok((await other(f, '/api/tv/show', { photo: f.photos[2].id })).sent) }, 'Somebody just sent another photo to the TV.'],
    [f => open(f, 'YouTube'), 'Somebody just opened YouTube on the TV.'],
    [f => Object.assign(f.tv.reading, { on: 'app', app: 'Netflix', live: false }), 'Netflix is on.'],
    [f => Object.assign(f.tv.reading, { game: 'on' }), 'A game is on.']
  ]) {
    const f = await realShow(t)
    await f.start()
    await f.switch()
    await start(f)
    await f.pass(2)
    assert.equal(toastWords(f.p), said + ' The photo wasn’t sent.')
    Object.assign(f.tv.reading, hafaTv, { game: 'ready' })
    f.playing = true
    await f.pass(4)
    assert.equal(f.count('/api/tv/show'), 1, said)
    assert.equal(f.button().textContent, 'Show on TV')
    assert.notEqual((await f.showing())?.photo, f.photos[0].id)
  }
})

test('with the real server: closing the photo while the TV is being checked asks nothing over the library', async t => {
  const f = await realShow(t)
  await f.quiet()
  openPhoto(f.p, f.photos[0])
  await f.quiet()
  f.p.advance(1000)
  f.button().fire('click')
  for (let i = 0; i < 2000 && toastWords(f.p) !== 'Checking the TV…'; i++) await setImmediate()
  assert.equal(toastWords(f.p), 'Checking the TV…')
  f.p.buttonByKey('viewer-back').fire('click')
  await f.pass(3)
  assert.deepEqual([f.p.dialog.open ?? false, toastWords(f.p), f.count('/api/tv/go')], [false, '', 0])
  assert.equal(viewerOf(f.p), undefined)
})

test('Cancel and Back leave the TV alone, and the photo open', async () => {
  for (const leave of [f => f.tap(f.p.button('Cancel', f.p.dialog)), async f => { f.p.history.back(); await settle() }]) {
    const f = otherOnTv()
    await f.open()
    await f.tap(f.button())
      assert.equal(f.p.location.hash, '#confirm')
    await leave(f)
    assert.equal(f.p.dialog.open, false)
    assert.equal(f.p.location.hash, '#photo=' + f.photos[0].id)
    assert.ok(viewerOf(f.p))
    await f.pass(2000)
    const asked = f.asked('/api/tv')
    await f.pass(9000)
    assert.deepEqual([f.asked('/api/tv/go'), f.asked('/api/tv')], [0, asked])
    // Forward leads to the question’s address once more. The question is gone, and the photo stays.
    await forwardToQuestion(f)
    await settle()
    assert.ok(viewerOf(f.p))
  }
})

test('the question goes with the right to the TV, and with the tab', async () => {
  const f = otherOnTv()
  await f.open()
  await f.tap(f.button())
  f.p.setAccess('member', 'photos')
  await f.pass(3100)
  assert.equal(f.p.dialog.open, false)
  assert.ok(viewerOf(f.p))
  assert.equal(f.p.location.hash, '#photo=' + f.photos[0].id)
  const asked = f.asked('/api/tv')
  await f.pass(9000)
  assert.equal(f.asked('/api/tv'), asked)

  // Another right that goes is no reason to close it, and the photo's own sheets are the same the other way round.
  const k = otherOnTv({ role: { id: 'kid', name: 'Kid', role: 'member', rights: ['tv', 'photos', 'games'], state: 'active' } })
  await k.open()
  await k.tap(k.button())
  k.p.setAccess('member', 'tv', 'photos')
  await k.pass(3100)
  assert.match(k.p.dialog.textContent, /Switch the TV/)
  assert.equal(k.p.dialog.open, true)
  await k.tap(k.p.button('Cancel', k.p.dialog))
  k.p.buttonByKey('photo-menu:' + k.photos[0].id).fire('click')
  k.p.setAccess('member', 'photos')
  await k.pass(3100)
  assert.equal(k.p.dialog.open, true, 'the “…” of a photo has nothing to do with the TV')
  k.p.setAccess('member')
  await k.pass(3100)
  assert.equal(k.p.dialog.open, false)

  const g = otherOnTv()
  await g.open()
  await g.tap(g.button())
  await g.frame.tab('/')
  assert.equal(g.p.dialog.open, false)
  assert.equal(g.asked('/api/tv/go'), 0)

  const h = otherOnTv()
  await h.open()
  await h.tap(h.button())
  assert.equal(h.p.dialog.open, true)
  await h.frame.tab('/')
  assert.equal(h.p.dialog.open, false, 'it’s about a photo nobody sees any more')
  await h.frame.tab('/photos')
  await h.open()
  await h.tap(h.button())
  await h.tap(h.p.button('Switch', h.p.dialog))
  await h.frame.tab('/devices')
  h.done()
  await h.frame.tab('/photos')
  await h.pass(3000)
  assert.equal(toastWords(h.p), '', 'what was sent stays sent, and Photos no longer follows it')
  assert.equal(h.sent.length, 2, 'and the photo doesn’t go to the TV behind somebody’s back')
})

test('a pause that was or wasn’t saved is said above the tabs once its sheet is closed', async () => {
  for (const [on, reply, said] of [
    [false, { pause: { left: 900_000 } }, 'The TV can stay in its own menu for 15 minutes.'], [false, { refused: 'failed' }, 'That didn’t save. Try again.'],
    [false, { status: 503, error: 'tv-unavailable' }, 'The TV controls aren’t working right now. Photos and messages still work.'],
    [true, { pause: null }, 'The photos come back from the TV’s own menu by themselves again.'], [true, { status: 429, error: 'slow-down' }, 'Wait a minute and try again.']
  ]) {
    const answer = Promise.withResolvers()
    const f = homePage({ path: '/settings', on: address => ['/api/tv/pause', '/api/tv/resume'].includes(address) ? answer.promise : undefined })
    if (on) f.tv.pause = { left: 900_000 }
    await f.start()
    await f.tap(f.key('open-pause'))
    await f.tap(f.key(on ? 'tv-resume' : 'tv-pause:15'))
    f.p.dialog.fire('cancel')
    await settle()
    assert.deepEqual([f.p.dialog.open, toastWords(f.p)], [false, ''])
    answer.resolve(reply)
    await settle()
    assert.equal(toastWords(f.p), said)
  }
})

test('Back to photos is offered only where it works', async () => {
  const f = otherOnTv()
  f.tv.actions = []
  await f.open()
  await f.tap(f.button())
  assert.equal(toastWords(f.p), 'Netflix is on. The photo wasn’t sent. Press Home on the TV remote first.')
  assert.equal(f.p.notice.querySelectorAll('button').length, 0)
  const g = otherOnTv({ on: address => address === '/api/tv' ? { status: 503, error: 'tv-unavailable' } : undefined })
  await g.open()
  await g.tap(g.button())
  assert.match(toastWords(g.p), /^Press Home on the TV remote first\./)
})

test('a TV that’s off is said, with Turn on where the page can do it, as one key', async () => {
  const f = showPage({ refused: 'off' })
  f.tv = { ...f.tv, reading: readingOf('off'), live: false, keys: ['powerOn'] }
  await f.open()
  await f.tap(f.button())
  assert.equal(toastWords(f.p), 'The TV is off. The photo wasn’t sent.')
  await f.tap(f.p.button('Turn on', f.p.notice))
  assert.deepEqual(f.p.calls.filter(call => call.path === '/api/tv/key').map(call => call.data.key), ['powerOn'])
  assert.equal(toastWords(f.p), 'Turning the TV on…')
  await f.pass(20_000)
  assert.equal(f.sent.length, 1, 'the photo doesn’t go by itself')
  f.tv.keys = []
  await f.tap(f.button())
  assert.equal(toastWords(f.p), 'The TV is off. Turn it on with the TV remote. The photo wasn’t sent.')
  assert.equal(f.p.notice.querySelectorAll('button').length, 0)
})

// The same, in an album that isn't what plays now.
function showInAlbum(make = showPage, extra = {}) {
  const [album, playing] = [albumId(1), albumId(2)]
  const f = make({
    path: '/albums#album=' + album,
    albums: [{ id: album, name: 'Beach days', version: 1, onTv: false, photos: 3, leaves: 0 }, { id: playing, name: 'Garden', version: 1, onTv: true, photos: 1, leaves: 1 }],
    choice: { mode: 'albums', version: 1 },
    photos: [1, 2, 3].map(number => ({ ...photo(number), state: 'shown', albums: [album], plays: false })),
    ...extra
  })
  return Object.assign(f, {
    album,
    title: () => viewerOf(f.p).querySelectorAll('strong')[0].textContent,
    offered: () => viewerOf(f.p).querySelector('.viewer-actions').children.map(item => item.textContent).join(),
    place: (item = f.photos[0]) => f.p.location.pathname + f.p.location.hash === '/albums#album=' + album + '&photo=' + item.id && Boolean(viewerOf(f.p))
  })
}

test('a photo in an album has Show on TV first, for whoever controls the TV, and Turn moves to More on a phone', async () => {
  const member = (...rights) => ({ id: 'someone', name: 'Kid', role: 'member', rights, state: 'active' })
  for (const [role, first] of [[owner, 'Show on TV,Take out,Hide,Turn,More'], [member('photos', 'tv'), 'Show on TV,Take out,Hide,Turn,More'], [member('photos'), 'Take out,Hide,Turn,More']]) {
    const f = showInAlbum(showPage, { role })
    const tv = first.startsWith('Show')
    await f.open()
    assert.equal(f.offered(), first)
    const { id } = f.photos[0]
    for (const [key, wide] of [['take-out:', false], ['change:', false], ['turn:', tv], ['photo-menu:', false]]) {
      assert.equal(f.p.buttonByKey(key + id).className.split(' ').includes('viewer-wide'), wide, key)
    }
    f.p.buttonByKey('photo-menu:' + id).fire('click')
    assert.equal(inSheet(f.p, 'menu-right:' + id)?.className, tv ? 'photo-narrow' : undefined)
  }
  const kinds = [{ state: 'hidden' }, { state: 'shown', fileMissing: true }].map((extra, index) => ({ ...photo(index + 1), albums: [albumId(1)], ...extra }))
  const g = showInAlbum(showPage, { photos: kinds })
  for (const item of kinds) {
    await g.open(item)
    assert.equal(g.button(item), undefined)
    g.p.buttonByKey('viewer-back').fire('click')
    await settle()
  }
})

test('from an album a photo that doesn’t play goes on the TV with one tap, and the words above it agree', async () => {
  const f = showInAlbum()
  await f.open()
  assert.equal(f.title(), 'Isn’t playing now')
  await f.tap(f.button())
  assert.deepEqual([f.says(), f.title(), f.sent], ['Sending to the TV…', 'Isn’t playing now', [f.photos[0].id]])
  await f.pass(1100)
  f.live = { ...f.live, state: 'on' }
  await f.pass(1100)
  assert.deepEqual([f.says(), f.title()], ['On the TV now', 'On the TV now'], 'also before the list says so')
  await f.state('over')
  assert.deepEqual([f.says(), f.title(), toastWords(f.p)], ['Show on TV', 'Isn’t playing now', ''])
  assert.ok(f.place())
})

test('leaving the album or its photo while it’s on its way stops the asking, and coming back finds it again', async () => {
  const f = showInAlbum()
  const during = async (ms = 9000) => {
    const before = f.asked('/api/tv/showing')
    await f.pass(ms)
    return f.asked('/api/tv/showing') - before
  }
  await f.open()
  await f.tap(f.button())
  assert.equal(await during(3000), 3)
  f.p.buttonByKey('viewer-before').fire('click') // The newest is first here.
  await settle()
  assert.equal(f.says(f.photos[1]), 'Show on TV')
  assert.equal(await during(), 0, 'another photo')
  f.p.buttonByKey('viewer-after').fire('click')
  await settle()
  assert.ok(await during(2000) > 0, 'back at the one that was sent')
  f.p.buttonByKey('viewer-back').fire('click')
  await settle()
  f.p.buttonByKey('album-back').fire('click')
  await settle()
  assert.equal(f.p.location.hash, '')
  assert.equal(await during(), 0, 'all albums')
  assert.equal(toastWords(f.p), '')
  f.live = { ...f.live, state: 'on' }
  f.p.location.hash = '#album=' + f.album
  f.p.event('hashchange', {})
  await f.open()
  await f.pass(1100)
  assert.equal(f.says(), 'On the TV now')
  assert.equal(f.sent.length, 1)
  await f.frame.tab('/')
  assert.equal(await during(), 0, 'another tab')
})

test('from an album, with something else on, it asks its question there, and the album and the photo stay', async () => {
  const f = showInAlbum(otherOnTv)
  const { p } = f
  await f.open()
  await f.tap(f.button())
  assert.equal(p.location.pathname + p.location.hash, '/albums#confirm')
  await f.pass(7000) // The list comes twice meanwhile.
  assert.equal(p.dialog.open, true)
  assert.match(p.dialog.textContent, /Switch the TV and show this photo\?Someone may be watching.*On now: Netflix/)
  assert.ok(viewerOf(p))
  assert.equal(f.frame.heading(), 'Beach days')
  assert.equal(p.location.hash, '#confirm', 'and the address is still the question’s')
  await f.tap(p.button('Switch', p.dialog))
  assert.ok(f.place())
  await f.pass(1100)
  assert.equal(toastWords(p), 'Going back to the photos…')
  f.done()
  f.refused = null
  await f.pass(1100)
  assert.equal(f.sent.length, 2, 'the photo goes by itself')
  assert.equal(f.says(), 'Sending to the TV…')
  p.buttonByKey('viewer-back').fire('click')
  await settle()
  assert.equal(p.location.hash, '#album=' + f.album)
  assert.equal(viewerOf(p), undefined)
})

test('from an album, Cancel, Back and Forward leave the TV alone and the photo open', async () => {
  for (const leave of [f => f.tap(f.p.button('Cancel', f.p.dialog)), async f => { f.p.history.back(); await settle() }]) {
    const f = showInAlbum(otherOnTv)
    await f.open()
    await f.tap(f.button())
      await leave(f)
    assert.equal(f.p.dialog.open, false)
    assert.ok(f.place())
    await f.pass(9000)
    assert.equal(f.asked('/api/tv/go'), 0)
    await forwardToQuestion(f)
    await f.pass(3100)
    assert.ok(viewerOf(f.p), 'the question is gone, and the photo stays')
    assert.equal(f.frame.heading(), 'Beach days')
  }
})

test('an album deleted by somebody else while the question is open is said once the question is answered', async () => {
  const f = showInAlbum(otherOnTv)
  const { p } = f
  await f.open()
  await f.tap(f.button())
  f.albums.splice(0, 1)
  await f.pass(3100)
  assert.equal(p.dialog.open, true)
  assert.equal(p.location.hash, '#confirm')
  await f.tap(p.button('Cancel', p.dialog))
  assert.equal(p.location.hash, '')
  assert.equal(f.frame.heading(), 'Albums')
  assert.equal(viewerOf(p), undefined)
  assert.equal(toastWords(p), 'That album is no longer there.')
})

test('in an album the button and its question go with the right to the TV, and with the tab', async () => {
  const f = showInAlbum()
  await f.open()
  await f.tap(f.button())
  await f.state('on')
  f.p.setAccess('member', 'photos')
  await f.pass(3100)
  const before = f.asked('/api/tv/showing')
  await f.pass(9000)
  assert.equal(f.button(), undefined)
  assert.equal(f.asked('/api/tv/showing'), before)
  assert.ok(f.place(), 'the photo stays open')

  const g = showInAlbum(otherOnTv)
  await g.open()
  await g.tap(g.button())
  g.p.setAccess('member', 'photos')
  await g.pass(3100)
  assert.equal(g.p.dialog.open, false)
  assert.ok(g.place())
  assert.equal(g.button(), undefined)

  const h = showInAlbum(otherOnTv)
  await h.open()
  await h.tap(h.button())
  assert.equal(h.p.dialog.open, true)
  await h.frame.tab('/')
  assert.equal(h.p.dialog.open, false, 'it’s about a photo nobody sees any more')
})

test('whoever may no longer change albums is back at all of them, only to look, without its photo, the question and the asking', async () => {
  const f = showInAlbum(otherOnTv, { role: { id: 'kid', name: 'Kid', role: 'member', rights: ['tv', 'photos'], state: 'active' } })
  await f.open()
  await f.tap(f.button())
  assert.equal(f.p.dialog.open, true)
  f.p.setAccess('member', 'tv')
  await f.pass(3100)
  assert.equal(viewerOf(f.p), undefined)
  assert.equal(f.p.dialog.open, false)
  assert.ok(f.p.buttonByKey('open:' + albumId(1)))
  assert.equal(f.p.buttonByKey('album-create'), undefined)
  assert.equal(f.p.location.hash, '')
  const asked = f.asked('/api/tv')
  await f.pass(9000)
  assert.equal(f.asked('/api/tv'), asked, 'nobody reads the TV for it any more')
  assert.equal(f.asked('/api/tv/go'), 0)
  f.p.setAccess('member', 'tv', 'photos')
  await f.pass(3100)
  assert.deepEqual([f.p.location.pathname + f.p.location.hash, f.frame.heading(), f.p.dialog.open], ['/albums', 'Albums', false])
})

test('in an album the TV’s right and the screen coming on again count at once, also while the list is slow', async () => {
  let slow = false
  const on = address => slow && address === '/api/photos' ? new Promise(() => {}) : undefined
  const f = showInAlbum(showPage, { on })
  await f.open()
  await f.tap(f.button())
  await f.state('on')
  slow = true
  f.p.document.visibilityState = 'hidden'
  f.p.event('visibilitychange')
  await f.pass(10_000)
  f.p.document.visibilityState = 'visible'
  f.p.event('visibilitychange')
  await f.pass(100)
  assert.equal(f.says(), 'On the TV now')

  slow = false
  const g = showInAlbum(showPage, { on, env: { laptop: true } }) // There the left side asks what's on, too.
  await g.open()
  slow = true
  await g.pass(3100)
  g.p.setAccess('member', 'photos')
  for (let i = 0; i < 60 && !/You’re Family now/.test(g.p.notice.textContent); i++) await g.pass(100)
  assert.match(g.p.notice.textContent, /You’re Family now/)
  assert.equal(g.button(), undefined)
  assert.ok(g.place())
})

test('without a connection nothing in an album says that a photo is on the TV', async () => {
  let gone = false
  const f = showInAlbum(showPage, {
    photos: [{ ...photo(1), state: 'shown', onTV: true, plays: true, inRotation: true, albums: [albumId(1)] }],
    on(address) { if (gone && address === '/api/photos') throw Error('offline') }
  })
  await f.open()
  assert.equal(f.title(), 'On the TV now')
  assert.match(grid(f.p).textContent, /On the TV/)
  gone = true
  await f.pass(3100)
  assert.equal(f.title(), 'Plays on the TV')
  assert.doesNotMatch(grid(f.p).textContent, /On the TV/)
  gone = false
  await f.pass(3100)
  assert.equal(f.title(), 'On the TV now')
})

const closings = {
  Cancel: f => f.tap(f.p.button('Cancel', f.p.dialog)),
  X: f => f.tap(f.p.dialog.querySelectorAll('button').find(item => item.className === 'sheet-close')),
  Escape: async f => { f.p.dialog.fire('cancel'); await settle() },
  Back: async f => { f.p.history.back(); await settle() }
}

test('the question can be asked again at once after it was closed, in Photos and in an album', async () => {
  for (const make of [otherOnTv, () => showInAlbum(otherOnTv)]) {
    for (const [way, closeIt] of Object.entries(closings)) {
      const f = make()
      await f.open()
      for (let i = 0; i < 3; i++) {
        await f.tap(f.button())
              assert.equal(f.p.dialog.open, true, way + ' ' + i)
        assert.equal(f.p.location.hash, '#confirm')
        await closeIt(f)
        assert.equal(f.p.dialog.open, false, way)
        assert.equal(toastWords(f.p), '')
      }
      assert.equal(f.asked('/api/tv/return'), 3)
      const asked = f.asked('/api/tv')
      await f.pass(5000)
      assert.equal(f.asked('/api/tv'), asked, 'and the TV isn’t read any more')
    }
  }
})

test('coming back to a photo that was on the TV asks at once, and says “on” only after that answer', async () => {
  const away = {
    'another photo': [f => f.p.buttonByKey('viewer-after').fire('click'), f => f.p.buttonByKey('viewer-before').fire('click')],
    'the photo closed': [f => closePhoto(f.p), f => f.open()],
    Home: [f => f.frame.tab('/'), async f => { await f.frame.tab('/photos'); await f.open() }],
    'the screen off': [f => { f.p.document.visibilityState = 'hidden'; f.p.event('visibilitychange') }, f => { f.p.document.visibilityState = 'visible'; f.p.event('visibilitychange') }]
  }
  for (const [name, [go, back]] of Object.entries(away)) {
    for (const [album, still] of [[false, false], [false, true], [true, false], [true, true]]) {
      if (album && name === 'Home') continue // From there Albums opens with all albums.
      const where = name + (album ? ', in an album' : '')
      let hold = null
      const on = address => hold && address === '/api/tv/showing' ? hold.promise : undefined
      const f = album ? showInAlbum(showPage, { on }) : showPage({ on })
      if (album) f.photos.reverse() // The newest is first there.
      await f.open()
      await f.tap(f.button())
      await f.state('on')
      assert.equal(f.says(), 'On the TV now')
      await go(f)
      await settle()
      await f.pass(1000)
      if (!still) f.live = { ...f.live, state: 'over' }
      hold = Promise.withResolvers()
      const before = f.asked('/api/tv/showing')
      await back(f)
      await settle()
      await f.pass(0)
      assert.equal(f.asked('/api/tv/showing'), before + 1, where + ': asked at once')
      assert.equal(f.says(), 'Show on TV', where + ': not from before')
      hold.resolve({ show: f.live })
      hold = null
      await settle()
      assert.equal(f.says(), still ? 'On the TV now' : 'Show on TV', where)
      assert.equal(toastWords(f.p), '')
    }
  }
})

test('an answer that was asked for before somebody left doesn’t count when they’re back', async () => {
  let hold = null
  const f = showPage({ on: address => hold && address === '/api/tv/showing' ? hold.promise : undefined })
  await f.open()
  await f.tap(f.button())
  await f.state('on')
  const old = hold = Promise.withResolvers()
  await f.pass(3000)
  hold = null
  const before = { show: { ...f.live } }
  f.p.buttonByKey('viewer-after').fire('click')
  await settle()
  f.live = { ...f.live, state: 'over' }
  f.p.buttonByKey('viewer-before').fire('click')
  await settle()
  old.resolve(before)
  await settle()
  assert.equal(f.says(), 'Show on TV')
  await f.pass(0)
  assert.equal(f.says(), 'Show on TV')
})

test('a look from before somebody left that fails much later says nothing', async () => {
  let hold = null
  const f = showPage({ on: address => hold && address === '/api/tv/showing' ? hold.promise : undefined })
  await f.open()
  await f.tap(f.button())
  const old = hold = Promise.withResolvers()
  await f.pass(1100)
  hold = null
  f.p.buttonByKey('viewer-after').fire('click')
  await f.pass(26_000)
  f.live = { ...f.live, state: 'on' }
  old.reject(Error('offline'))
  await settle()
  assert.equal(toastWords(f.p), '')
  f.p.buttonByKey('viewer-before').fire('click')
  await f.pass(0)
  assert.equal(f.says(), 'On the TV now')
})

test('when the list says the TV moved on, the button doesn’t say “on” any longer', async () => {
  let hold = false
  const f = showPage({ on: address => hold && address === '/api/tv/showing' ? new Promise(() => {}) : undefined })
  await f.open()
  await f.tap(f.button())
  f.photos[0].onTV = true
  await f.state('on')
  await f.pass(3000)
  assert.equal(f.says(), 'On the TV now')
  hold = true
  f.photos[0].onTV = false
  await f.pass(3100)
  assert.equal(f.says(), 'Show on TV')
})

test('coming back long after a photo was sent never finds a dead “Sending”', async () => {
  let hold = null
  const f = showPage({ on: address => hold && address === '/api/tv/showing' ? hold.promise : undefined })
  await f.open()
  await f.tap(f.button())
  f.p.buttonByKey('viewer-after').fire('click')
  await f.pass(3000)
  f.p.buttonByKey('viewer-before').fire('click')
  await settle()
  assert.equal(f.says(), 'Sending to the TV…', 'it may still be on its way')
  f.p.buttonByKey('viewer-after').fire('click')
  await f.pass(16_000)
  f.live = { ...f.live, state: 'missed' }
  hold = Promise.withResolvers()
  const before = f.asked('/api/tv/showing')
  f.p.buttonByKey('viewer-before').fire('click')
  await settle()
  await f.pass(0)
  assert.equal(f.asked('/api/tv/showing'), before + 1)
  assert.equal(f.says(), 'Show on TV')
  assert.notEqual(f.button().getAttribute('aria-disabled'), 'true')
  hold.resolve({ show: f.live })
  hold = null
  await settle()
  assert.deepEqual([f.says(), toastWords(f.p)], ['Show on TV', 'The TV didn’t show it. Try again.'])

  // Unless somebody else has just sent the same one.
  await f.tap(f.button())
  f.p.buttonByKey('viewer-after').fire('click')
  await f.pass(16_000)
  f.live = { ...f.live, request: 'theirs', state: 'sent' }
  f.p.buttonByKey('viewer-before').fire('click')
  await f.pass(0)
  assert.equal(f.says(), 'Sending to the TV…')
})

test('a photo deleted elsewhere while the question is open leaves the address to the question, and Back is right afterwards', async () => {
  const rights = async f => { f.p.setAccess('member', 'photos'); await f.pass(3100) }
  const Switch = f => f.tap(f.p.button('Switch', f.p.dialog))
  for (const album of [false, true]) {
    for (const [way, closeIt] of Object.entries({ ...closings, Switch, rights })) {
      for (const last of [false, true]) {
        const where = [album ? 'album' : 'Photos', way, last ? 'the last one' : 'one of three'].join(', ')
        const extra = { env: { lateBack: true } }
        if (last) extra.photos = [{ ...photo(1), state: 'shown', albums: [albumId(1)] }]
        const f = album ? showInAlbum(otherOnTv, extra) : otherOnTv(extra)
        const { p } = f
        await settle()
        const [list, depth] = [p.location.pathname + p.location.hash, p.history.length]
        await f.open()
        await f.tap(f.button())
              const [gone] = f.photos.splice(0, 1)
        await f.pass(3500)
        assert.equal(p.location.hash, '#confirm', where)
        assert.equal(p.dialog.open, true, where)
        await closeIt(f)
        await settle()
        assert.equal(p.dialog.open, false, where)
        const open = viewerOf(p)
        assert.equal(Boolean(open), !last, where)
        assert.doesNotMatch(p.location.hash, new RegExp(gone.id), where)
        if (!last) {
          assert.match(p.location.hash, new RegExp('photo=(' + f.photos.map(({ id }) => id).join('|') + ')$'), where)
          assert.equal(p.history.length, depth + 1, where)
          p.history.back()
          await settle()
        }
        assert.equal(viewerOf(p), undefined, where)
        assert.deepEqual([p.location.pathname + p.location.hash, p.history.length], [list, depth], where + ': back at the photos, with nothing left over')
      }
    }
  }
})

// --- Small things around photos ---

test('Tab and the arrows still find the photos after the one they stopped at is gone', async () => {
  const f = framePage('/photos', { role: { ...tablet, state: 'active', rights: [] }, photos: [1, 2, 3].map(number => photo(number)), on(address) {
    if (address === '/api/photos') return { shown: f.shown.map(({ id, state, version, added }) => ({ id, state, version, added, inRotation: true, onTV: false })) }
  } })
  f.shown = [1, 2, 3].map(number => photo(number))
  const { p } = f
  await settle()
  const tiles = () => grid(p).children
  const stops = () => tiles().filter(tile => tile.tabIndex === 0).map(tile => tile.dataset.photo)
  const ids = tiles().map(tile => tile.dataset.photo)
  tiles()[1].focus()
  tiles()[1].fire('click')
  closePhoto(p)
  await settle()
  assert.deepEqual([stops(), p.document.activeElement.dataset.photo], [[ids[1]], ids[1]])
  f.shown = f.shown.filter(({ id }) => id !== ids[1])
  await p.pass(3100)
  assert.equal(tiles()[1].getAttribute('aria-hidden'), 'true', 'its place stays')
  assert.deepEqual([stops(), p.document.activeElement.dataset.photo], [[ids[2]], ids[2]])
  // The focus is somewhere else now, and stays there. The last one goes, so it's the one before.
  p.nav.querySelectorAll('a')[0].focus()
  f.shown = f.shown.filter(({ id }) => id !== ids[2])
  await p.pass(3100)
  assert.deepEqual(stops(), [ids[0]])
  assert.equal(p.document.activeElement, p.nav.querySelectorAll('a')[0])
})

test('a group that comes in on top is first for the viewer and for Shift, too', async () => {
  const day = 86_400_000
  const now = Date.now()
  const f = photoTools([1, 2].map(number => ({ ...photo(number), added: now - 40 * day + number })))
  await f.settle()
  const fresh = { ...photo(3), albums: [], added: now }
  f.library.set(fresh.id, fresh)
  await f.screen.pass(3100)
  await f.settle()
  const seen = grid(f.screen).children.map(tile => tile.dataset.photo)
  assert.deepEqual(seen, [photo(3), photo(2), photo(1)].map(({ id }) => id))
  openPhoto(f.screen, photo(3))
  assert.match(viewerOf(f.screen).textContent, /1 of 3/)
  await f.tap(f.key('viewer-after'))
  assert.equal(f.screen.location.hash, '#photo=' + photo(2).id)
  closePhoto(f.screen)
  await f.select(photo(3))
  f.key('pick:' + photo(2).id).fire('click', { shiftKey: true })
  assert.equal(f.count(), '2 selected')
})

test('a photo that goes while it slides in is passed over', async () => {
  for (const [count, gone, at] of [[3, [1], 2], [2, [1], 0], [2, [0, 1], null]]) {
    const f = photoTools(several(count), { env: { motion: true } })
    await f.settle()
    const ids = f.tiles()
    openPhoto(f.screen, { id: ids[0] })
    f.key('viewer-after').fire('click')
    assert.equal(f.screen.location.hash, '#photo=' + ids[0], 'it still slides')
    for (const index of gone) f.library.delete(ids[index])
    f.screen.event('visibilitychange') // The list comes before the slide ends.
    await f.settle()
    await f.screen.pass(300)
    await f.settle()
    assert.equal(f.screen.location.hash, at === null ? '' : '#photo=' + ids[at])
    assert.equal(Boolean(viewerOf(f.screen)), at !== null)
    if (at !== null) f.key('viewer-before').fire('click')
  }
})

test('what became of a photo isn’t said on another tab', async () => {
  for (const [answer, words] of [[{ refused: 'busy' }, /The TV is busy/], [{ status: 503, error: 'tv-unavailable' }, /aren’t working right now/]]) {
    for (const leaves of [false, true]) {
      const late = Promise.withResolvers()
      const f = showPage({ on: address => address === '/api/tv/show' ? late.promise : undefined })
      await f.open()
      await f.tap(f.button())
      if (leaves) await f.frame.tab('/devices')
      late.resolve(answer)
      await f.pass(100)
      if (leaves) assert.equal(toastWords(f.p), '')
      else assert.match(toastWords(f.p), words)
      if (!leaves) continue
      await f.frame.tab('/photos')
      await f.open()
      assert.equal(f.says(), 'Show on TV')
      await f.tap(f.button())
      await f.pass(100)
      assert.match(toastWords(f.p), words, 'back here it says it again')
    }
  }
})

test('photos chosen while the ones before go into their album are sent after that', async () => {
  const album = { id: albumId(1), name: 'Lantern walk' }
  const gate = Promise.withResolvers()
  const f = framePage('/photos', { on(address, data) {
    if (address === '/api/albums/' + album.id + '/photos') return gate.promise.then(() => ({ albums: [{ ...album, version: 1, photos: 1 }], choice: { mode: 'all', version: 1 }, ignored: 0, changed: data.add }))
  } })
  const { p } = f
  await settle()
  p.world.addPhotos({ album })
  pickFiles(p, [synthFile('one.jpg')])
  await settle()
  p.uploads[0].respond(200, { photo: photo(21) })
  await settle()
  pickFiles(p, [synthFile('two.jpg')])
  await settle()
  assert.equal(p.uploads.length, 1)
  gate.resolve()
  await settle()
  assert.equal(p.uploads.length, 2)
  p.uploads[1].respond(200, { photo: photo(22) })
  await settle()
  assert.equal(sendingStrip(p).textContent, 'Both photos are in')
  assert.match(sendingList(p).textContent, /2 photos added to Lantern walk/)
})

test('a photo that can’t go into the album yet isn’t said to be in it', async () => {
  const album = { id: albumId(1), name: 'Lantern walk' }
  const sent = [photo(1), { ...photo(2), state: 'waiting' }, { ...photo(3), state: 'skipped' }]
  const states = new Map(sent.map(item => [item.id, item.state]))
  const inIt = new Set([sent[0].id]) // This one was in the album all along.
  const f = framePage('/tv', { on(address, data) {
    if (address === '/api/photos') return { shown: [sent[0]], hidden: [], waiting: [sent[1]], skipped: [sent[2]], albums: [], choice: { mode: 'all', version: 1 } }
    if (address.startsWith('/api/photos/receipt/')) return { photo: sent[p.uploads.findIndex(({ path }) => path.endsWith(address.split('/').at(-1)))] }
    if (address !== '/api/albums/' + album.id + '/photos') return
    const may = data.add.filter(id => states.get(id) === 'shown')
    const changed = may.filter(id => !inIt.has(id))
    changed.forEach(id => inIt.add(id))
    return { albums: [{ ...album, version: 1, photos: inIt.size }], choice: { mode: 'all', version: 1 }, ignored: data.add.length - may.length, changed }
  } })
  const { p } = f
  await settle()
  p.world.addPhotos({ album })
  await settle()
  pickFiles(p, sent.map((_, index) => synthFile(index + '.jpg')))
  await settle()
  for (const [index, item] of sent.entries()) {
    p.uploads[index].respond(200, { photo: item })
    await settle()
  }
  assert.equal(sendingStrip(p).textContent, 'All 3 photos are in · 2 not in the album')
  const rows = () => uploadRows(p).map(row => row.textContent)
  assert.match(rows()[2], /Added to Lantern walk/)
  assert.match(rows()[0], /Already there\. Somebody checks it first, so it isn’t in the album yet\./)
  assert.match(rows()[1], /not in the album yet\. It was skipped/)
  for (const row of [0, 1]) assert.doesNotMatch(rows()[row], /Added to/)
})

test('a change that got lost but went through isn’t called somebody else’s by the one that waited', async () => {
  const theirs = {
    nobody() {},
    'somebody else turned it, and mine never came': a => { a.version++; a.turned = 3 },
    'somebody else hid it and brought it back after mine': a => { a.version += 2 }
  }
  for (const [first, went, others] of [['turn:', true, 'nobody'], ['change:', true, 'nobody'],
    ['turn:', false, 'somebody else turned it, and mine never came'], ['turn:', true, 'somebody else hid it and brought it back after mine']]) {
    const f = photoTools(several(3))
    await f.settle()
    const [c, , a] = [...f.library.values()]
    const gate = Promise.withResolvers()
    f.answers.push((path, data, changes) => gate.promise.then(() => {
      if (went) changes(path, data)
      theirs[others](a)
      throw new TypeError('offline')
    }))
    openPhoto(f.screen, a)
    await f.tap(f.key(first + a.id))
    closePhoto(f.screen)
    await f.select(a, c)
    await f.tap(f.key('selected:delete'))
    await f.tap(f.ask('Delete'))
    gate.resolve()
    await f.settle()
    await f.settle()
    const mine = others === 'nobody'
    assert.deepEqual([a.state, c.state], [mine ? 'deleted' : 'shown', 'deleted'], first + others)
    assert.equal(/Someone else changed it/.test(f.screen.dialog.textContent), !mine, first + others)
  }
})

test('the last photo of an album that somebody else takes out during the question leaves the album empty', async () => {
  const f = showInAlbum(otherOnTv, { photos: [{ ...photo(1), state: 'shown', albums: [albumId(1)] }], env: { lateBack: true } })
  const { p } = f
  await f.open()
  await f.tap(f.button())
  f.photos[0].albums = []
  await f.pass(3100)
  assert.equal(viewerOf(p), undefined)
  await f.tap(p.button('Cancel', p.dialog))
  await settle()
  assert.equal(p.location.hash, '#album=' + f.album)
  assert.equal(p.buttonByKey('open-photo:' + photo(1).id), undefined)
  assert.match(p.main.textContent, /No photos in this album yet/)
})

// Forward in the browser, to the question that was closed.
async function forwardToQuestion(f) {
  f.p.history.pushState({ tvConfirm: true }, '', f.p.location.pathname + '#confirm')
  f.p.event('hashchange', {})
  await settle()
}

test('Forward to a question that’s closed leads nowhere, and the address and Back stay right', async () => {
  for (const album of [false, true]) {
    const f = album ? showInAlbum(otherOnTv, { env: { lateBack: true } }) : otherOnTv({ env: { lateBack: true } })
    const { p } = f
    await settle()
    const list = p.location.pathname + p.location.hash
    const newest = album ? f.photos[2] : f.photos[0]
    await f.open(newest)
    const [address, depth] = [p.location.hash, p.history.length]
    await f.tap(f.button(newest))
      p.event('hashchange', {}) // The browser may tell late.
    await settle()
    assert.deepEqual([p.dialog.open, p.location.hash], [true, '#confirm'])
    await f.tap(p.button('Cancel', p.dialog))
    await forwardToQuestion(f)
    assert.deepEqual([p.location.hash, p.history.length, Boolean(viewerOf(p))], [address, depth, true])
    p.buttonByKey('viewer-after').fire('click')
    await settle()
    assert.equal(p.location.hash, address.replace(newest.id, f.photos[1].id), 'it goes on with the photo')
    p.buttonByKey('viewer-back').fire('click')
    await settle()
    assert.deepEqual([p.location.pathname + p.location.hash, viewerOf(p)], [list, undefined])
    // From another tab straight to it.
    await f.frame.tab('/')
    p.history.pushState(null, '', list.split('#')[0] + '#confirm')
    p.event('popstate', {})
    await settle()
    assert.equal(p.location.hash, '')
    assert.equal(f.frame.heading(), album ? 'Albums' : 'Photos')
    p.history.pushState(null, '', '/#confirm')
    p.event('popstate', {})
    await settle()
    assert.deepEqual([p.location.pathname, f.frame.heading()], ['/', 'Living room TV'], 'another page’s address is its own')
  }
})

test('whoever may no longer change photos while the question is open is back at the photos, and can ask again', async () => {
  const f = otherOnTv({ role: { id: 'kid', name: 'Kid', role: 'member', rights: ['tv', 'photos'], state: 'active' } })
  const { p } = f
  await f.open()
  await f.tap(f.button())
  assert.equal(p.dialog.open, true)
  p.setAccess('member', 'tv')
  await f.pass(3100)
  assert.deepEqual([p.dialog.open, p.location.pathname + p.location.hash, viewerOf(p)], [false, '/photos', undefined])
  await f.open()
  assert.equal(p.location.hash, '#photo=' + f.photos[0].id)
  await f.tap(f.button())
  assert.equal(p.dialog.open, true)
})

test('a button of the open photo stays the same one under a finger while its photo changes', async () => {
  const f = showPage()
  await f.open()
  const id = f.photos[0].id
  const row = () => [...viewerOf(f.p).querySelector('.viewer-actions').children]
  const before = row()
  const pressed = f.button()
  await f.tap(pressed)
  assert.equal(pressed.textContent, 'Sending to the TV…')
  await f.state('on')
  f.photos[0].onTV = true
  await f.pass(3100)
  assert.ok(row().every((item, index) => item === before[index]))
  assert.deepEqual([pressed.textContent, pressed.className.includes('viewer-lit'), pressed.getAttribute('aria-disabled')], ['On the TV now', true, null])
  await f.state('over')
  await f.tap(pressed)
  assert.equal(f.sent.length, 2, 'and it works')
  // What means something else is another button, also for the next photo.
  f.p.buttonByKey('viewer-after').fire('click')
  await settle()
  assert.ok(row().every(item => !before.includes(item)))
  const g = showInAlbum()
  await g.open()
  const [take, away] = ['take-out:', 'change:'].map(key => g.p.buttonByKey(key + id))
  let out = 0
  let parent = take.parentElement
  Object.defineProperty(take, 'parentElement', { get: () => parent, set(next) { if (!next) out++; parent = next } })
  Object.assign(g.photos[0], { state: 'hidden', version: 2 })
  await g.pass(3100)
  assert.equal(out, 0, 'not even for a moment')
  assert.equal(g.p.buttonByKey('take-out:' + id), take)
  assert.equal(g.p.buttonByKey('change:' + id).textContent, 'Bring back')
  assert.notEqual(g.p.buttonByKey('change:' + id), away)
  const h = showPage({ role: { id: 'kid', name: 'Kid', role: 'member', rights: ['tv'], state: 'active' } })
  await h.open()
  const download = h.p.buttonByKey('download:' + id)
  await h.tap(h.button())
  assert.equal(h.p.buttonByKey('download:' + id), download)
  h.photos[0].turned = 1
  await h.state('on')
  await h.pass(3100)
  assert.match(h.p.buttonByKey('download:' + id).href, /turned=1/)
})

test('after the phone wakes, nothing says “On the TV now” from the list before', async () => {
  for (const [album, early] of [[false, false], [true, false], [false, true]]) {
    const gates = []
    let slow = false
    const on = address => slow && address === '/api/photos' ? new Promise(resolve => gates.push(resolve)) : undefined
    const items = [{ ...photo(1), state: 'shown', onTV: true, plays: true, inRotation: true, albums: [albumId(1)] }]
    const f = album ? showInAlbum(showPage, { on, photos: items }) : showPage({ on, photos: items })
    const title = () => viewerOf(f.p).querySelectorAll('strong')[0].textContent
    await f.open()
    assert.equal(title(), 'On the TV now')
    slow = true
    await f.pass(3100) // One look is on its way when it goes to sleep.
    assert.equal(gates.length, 1)
    f.p.document.visibilityState = 'hidden'
    f.p.event('visibilitychange')
    const answer = { shown: items, hidden: [], waiting: [], skipped: [], albums: album ? f.albums : [], choice: { mode: 'all', version: 1 } }
    if (early) { // It still comes in before the phone is really asleep.
      gates[0](structuredClone(answer))
      await settle()
    }
    f.p.advance(600_000)
    f.p.document.visibilityState = 'visible'
    f.p.event('visibilitychange')
    await settle()
    assert.equal(title(), 'Plays on the TV')
    assert.doesNotMatch(grid(f.p).textContent, /On the TV/)
    assert.equal(gates.length, 2, 'it asks anew')
    if (!early) gates[0](structuredClone(answer))
    await settle()
    assert.equal(title(), 'Plays on the TV', 'the look from before doesn’t count')
    gates[1](structuredClone(answer))
    await settle()
    assert.equal(title(), 'On the TV now')
    assert.match(grid(f.p).textContent, /On the TV/)
  }
})

test('what’s said about an earlier change never takes the place of a newer one with its Undo', async () => {
  for (const first of ['turn', 'undo']) {
    const gates = []
    const f = photoTools(several(3), { mode: 'albums' })
    await f.settle()
    const [, b, a] = [...f.library.values()]
    openPhoto(f.screen, a)
    if (first === 'undo') {
      await f.tap(f.key('change:' + a.id))
      a.plays = false
    }
    f.holdLists = gates
    if (first === 'turn') await f.tap(f.key('turn:' + a.id))
    else await f.tap(f.screen.button('Undo', f.screen.notice))
    assert.equal(gates.length, 1, 'its list is on the way')
    assert.equal(a.state, 'shown')
    if (first === 'undo') { closePhoto(f.screen); openPhoto(f.screen, b) } else { f.key('viewer-after').fire('click'); await f.settle() }
    await f.tap(f.key('change:' + b.id))
    assert.equal(b.state, 'hidden')
    assert.equal(toastWords(f.screen), 'Photo hidden.')
    f.holdLists = null
    for (const open of gates) open()
    await f.settle()
    assert.equal(toastWords(f.screen), 'Photo hidden.')
    await f.tap(f.screen.button('Undo', f.screen.notice))
    assert.equal(b.state, 'shown')
  }
})

// --- When somebody may do less, or more, on an open page ---

test('what a person may no longer know goes with the right, also without a new answer, and a late answer never brings it back', async () => {
  for (const [sheet, words] of [['live-hide', 'This photo'], ['open-message', null]]) { // Photos, and one that stays.
    let cut = false
    let late = null
    const f = homePage({ env: { laptop: true }, on(address, data, f) {
      if (late === null && cut === 'soon' && address === '/api/now') return new Promise(resolve => { late = resolve })
      if (cut === true) throw new TypeError('Failed to fetch')
    } })
    const plays = { mode: 'albums', count: 9, albums: ['Private album'] }
    f.now = { ...f.now, plays }
    await f.start()
    const { p } = f
    if (sheet === 'live-hide') await hideTooSoon(f)
    else await f.tap(f.key(sheet))
    if (words) assert.match(p.dialog.textContent, new RegExp(words))
    cut = 'soon' // One look is on its way when the right goes.
    for (let i = 0; i < 40 && !late; i++) await p.pass(100)
    assert.ok(late)
    p.setAccess('member', 'tv')
    for (let i = 0; i < 40 && !/Somebody changed|You’re Family now/.test(p.notice.textContent); i++) await p.pass(100)
    cut = true
    const nothing = when => {
      assert.doesNotMatch(p.main.textContent + p.nav.textContent, /Private album/, when)
      assert.equal(p.dialog.open, !words, when)
    }
    nothing('at once')
    p.lateAccess('owner')
    late(nowOnTv(f.now))
    await f.settle()
    nothing('after the late answer')
    await p.pass(5000)
    assert.doesNotMatch(p.main.textContent + p.nav.textContent, /Private album/, 'and without a connection')
  }
})

test('the numbers for whoever checks photos and lets people in go with the right', async () => {
  const f = framePage('/', { devices: { waiting: [waiting] } })
  const { p } = f
  await settle()
  const numbers = () => p.nav.querySelectorAll('a').map(link => link.getAttribute('aria-label')).join() + p.main.textContent
  assert.match(numbers(), /Photos, 2 to check.*Somebody wants to join/)
  f.role = { ...owner, role: 'member', rights: ['tv'] }
  p.setAccess('member', 'tv')
  await p.pass(3000)
  assert.doesNotMatch(numbers(), /to check|wants to join/)
  // With the right back nobody sees the old numbers first.
  f.role = { ...owner, role: 'member', rights: ['photos'] }
  p.setAccess('member', 'photos')
  for (let i = 0; i < 40 && !/You can now edit photos/.test(p.notice.textContent); i++) {
    assert.doesNotMatch(numbers(), /to check/)
    await p.pass(100)
  }
  assert.match(p.notice.textContent, /You can now edit photos/)
  assert.doesNotMatch(numbers(), /to check/)
})

test('an answer made before somebody got a right is asked for again', async () => {
  let hold = false
  let late = null
  const f = homePage({ env: { laptop: true }, role: { ...tablet, state: 'active', rights: [] }, on(address) {
    if (hold && !late && address === '/api/now') return new Promise(resolve => { late = resolve })
  } })
  f.now = { ...f.now, plays: { mode: 'albums', count: 9, albums: undefined } }
  await f.start()
  const { p } = f
  p.tab('/photos')
  await f.settle()
  p.tab('/')
  hold = true
  for (let i = 0; i < 40 && !late; i++) await p.pass(100)
  const before = structuredClone(f.now)
  f.now = { ...f.now, plays: { ...f.now.plays, albums: ['Beach days'] } }
  p.setAccess('member', 'photos')
  p.tab('/photos') // Its list is the first answer with the new right.
  await f.settle()
  p.tab('/')
  assert.match(p.notice.textContent, /You can now edit photos/)
  const asked = f.asked('/api/now')
  p.lateAccess('member')
  late(nowOnTv(before))
  await f.settle()
  assert.equal(f.asked('/api/now') > asked, true)
})

test('a list without the photos to check never makes half a number once somebody may check them', async () => {
  let editing = false
  const f = framePage('/photos', { role: { ...tablet, state: 'active', rights: [] }, on(address) {
    if (address === '/api/photos') return editing ? { status: 503, error: 'try-again' } : { shown: [photo(1)] }
  } })
  const { p } = f
  await settle()
  await f.tab('/')
  editing = true
  p.setAccess('member', 'photos')
  for (let i = 0; i < 400; i++) {
    await p.pass(100)
    assert.doesNotMatch(p.main.textContent, /2 photos to check/)
  }
  assert.ok(p.calls.some(call => call.path === '/api/review'))
})

test('without the TV switch the left side says at once no more what’s on', async () => {
  const f = homePage({ path: '/photos', env: { laptop: true }, reading: readingOf('app', 'Netflix'), age: 60_000 })
  await f.settle()
  const { p } = f
  await p.pass(1000)
  assert.match(besideWords(p), /Netflix/)
  p.setAccess('member', 'photos')
  for (let i = 0; i < 40 && !/You’re Family now/.test(p.notice.textContent); i++) await p.pass(100)
  assert.match(p.notice.textContent, /You’re Family now/)
  assert.doesNotMatch(besideWords(p), /Netflix/)
  assert.doesNotMatch(p.main.textContent, /Netflix/)
})

test('a sheet closes when its right goes, stays for another one, and one that names none closes with any', async () => {
  const everything = ['photos', 'uploads', 'tv', 'games']
  const take = async (f, right) => {
    const rights = everything.filter(item => item !== right)
    f.p.setAccess('member', ...rights)
    const said = f.p.notice.textWrites
    for (let i = 0; i < 40 && f.p.notice.textWrites === said; i++) await f.p.pass(100)
  }
  const start = async (key, options) => {
    const f = homePage({
      role: { ...tablet, state: 'active', rights: everything },
      path: ['open-theme', 'open-speed', 'open-pause'].includes(key) ? '/settings' : '/', ...options
    })
    await f.start()
    await f.p.pass(6000)
    if (key === 'live-hide') await hideTooSoon(f)
    else await f.tap(f.key(key))
    assert.equal(f.p.dialog.open, true, key)
    return f
  }
  for (const [key, right, other] of [['live-hide', 'photos', 'tv'], ['open-apps', 'tv', 'photos'],
    ['open-message', 'tv', 'photos'], ['open-theme', 'tv', 'photos'], ['open-speed', 'tv', 'games'], ['open-pause', 'tv', 'games']]) {
    const gone = await start(key)
    await take(gone, right)
    assert.equal(gone.p.dialog.open, false, key + ' without ' + right)
    assert.notEqual(gone.p.document.activeElement, undefined)
    const kept = await start(key)
    await take(kept, other)
    assert.equal(kept.p.dialog.open, true, key + ' without ' + other)
  }
  const f = await start('tv-return', { reading: readingOf('app', 'Netflix'), age: 60_000, on(address, data, f) {
    if (address === '/api/tv/return') return { ticket: { id: 'a'.repeat(32), what: 'return', question: true, on: 'app', app: 'Netflix', left: 15_000 } }
  } })
  await take(f, 'games')
  assert.equal(f.p.dialog.open, false)
  assert.equal(f.asked('/api/tv/go'), 0)
})

test('a photo hidden from TV stays hidden and keeps its Undo when the look after it fails', async () => {
  let hidden = false
  const f = homePage({ on(address, data) {
    if (address === '/api/photos/many/hide') {
      hidden = true
      return { changed: [{ ...photo(1), state: 'hidden', version: 2 }], failed: [] }
    }
    if (hidden && address === '/api/now') throw new TypeError('Failed to fetch')
  } })
  await f.start()
  await f.tap(f.key('live-hide'))
  assert.equal(toastWords(f.p), 'Photo hidden.')
  assert.ok(f.p.button('Undo', f.p.notice))
  assert.equal(f.badge(), 'Hidden. It leaves the TV in a moment')
  assert.equal(f.key('live-hide').getAttribute('aria-disabled'), 'true')

  // The last photo, after the question. And a look that began before it still says “shown”.
  hidden = false
  const g = homePage({ on(address, data) {
    if (address === '/api/photos/many/hide') return data.allowEmpty ? { changed: [{ ...photo(1), state: 'hidden', version: 2 }], failed: [] } : { status: 409, error: 'nothing-to-show' }
  } })
  await g.start()
  await g.tap(g.key('live-hide'))
  await g.tap(g.p.button('Do it anyway', g.p.dialog))
  await g.p.pass(3000)
  assert.equal(g.p.dialog.open, false)
  assert.equal(g.badge(), 'Hidden. It leaves the TV in a moment')
})

test('somebody who can manage and makes themselves Family reads what they can do now', async () => {
  const f = peoplePage({ people: [owner, { ...tablet, role: 'owner' }], onRequest(path, data, f) {
    if (path !== '/api/devices/role') return
    f.p.setAccess('member', 'uploads')
    return { status: 204 }
  } })
  await answered()
  f.p.buttonByKey('person:owner').fire('click')
  f.p.buttonByKey('person:role:member').fire('click')
  f.p.dialog.querySelectorAll('form')[0].fire('submit')
  await answered()
  assert.equal(f.p.notice.textContent, 'You’re Family now. You can see photos and add new ones.')
  assert.equal(f.p.location.pathname, '/')
})

test('“this phone” follows what somebody may do while it’s open', async () => {
  const f = framePage('/', { role: { ...tablet, state: 'active', rights: ['games'] } })
  const { p } = f
  await settle()
  p.buttonByKey('this-phone').click()
  assert.match(p.dialog.textContent, /Start games/)
  assert.doesNotMatch(p.dialog.textContent, /Edit photos/)
  p.setAccess('member', 'photos')
  await p.pass(3000)
  assert.equal(p.dialog.open, true)
  assert.match(p.dialog.textContent, /Edit photos and albums/)
  assert.doesNotMatch(p.dialog.textContent, /Start games/)
  assert.equal(p.document.activeElement.textContent, 'Test tablet')
  p.setAccess('owner')
  await p.pass(3000)
  assert.match(p.dialog.textContent, /Can manage · Does everything.*People and invites.*Settings/)
  assert.doesNotMatch(p.dialog.textContent, /can change this/)
})

test('the buttons in the title rows of Albums and People are made the same way', async () => {
  const f = framePage('/albums')
  await settle()
  await f.tab('/devices')
  for (const key of ['album-create', 'invite-open']) assert.equal(f.p.buttonByKey(key).className, 'primary pill', key)
  assert.match(pageStyle('base'), /:is\(\.pill, \.photo-add\) \{[^}]*border-radius: var\(--r-pill\)/)
  assert.doesNotMatch(pageStyle('people') + pageStyle('albums'), /\.(?:pill|album-pill|people-heading button) \{[^}]*border-radius/)
})

// --- The first use ---

// A tap as a phone sends it: through the page's own rule for double taps first, then to the button.
function phoneTap(p, control, { x = 200, y = 600 } = {}) {
  const at = { target: { closest: () => control }, clientX: x, clientY: y, isPrimary: true, pointerType: 'touch', detail: 1, timeStamp: p.world.performance.now() }
  let stopped = false
  const stop = () => { stopped = true }
  p.event('pointerdown', at)
  p.event('click', { ...at, preventDefault: stop, stopImmediatePropagation: stop })
  if (!stopped) control.fire('click', at)
  return !stopped
}

// What a button looks like while it waits. A fake page has no animations of its own.
function watchLooks(p) {
  Object.getPrototypeOf(p.main).animate = function (frames, { duration }) {
    this.pale = { opacity: frames[0].opacity, until: p.world.performance.now() + duration }
    return { cancel: () => { this.pale = null } }
  }
  return control => Boolean(control.pale && control.pale.opacity < 1 && control.pale.until > p.world.performance.now())
}

test('a normal tap in a sheet counts: a speed and Save right after it opened, a theme, a pause and how long a message stays', async () => {
  const f = homePage({ path: '/settings', on: (address, data, home) => {
    if (address === '/api/settings/speed') return { ...settings, seconds: data.seconds, secondsVersion: 2 }
    if (address === '/api/settings/theme') return { ...settings, theme: data.theme, themeVersion: 2 }
    if (address === '/api/tv/pause') { home.tv.pause = { left: 60_000 }; return { pause: home.tv.pause } }
  } })
  const settings = { seconds: 8, secondsVersion: 1, theme: 'auto', themeVersion: 1, message: null, messageVersion: 1, published: true, serverTime: 0 }
  const { p } = f
  await f.start()
  const sent = path => p.calls.filter(call => call.path === path).map(call => call.data)

  p.advance(1000)
  assert.equal(phoneTap(p, f.key('open-speed')), true)
  p.advance(120)
  assert.equal(phoneTap(p, f.key('tv-speed:15')), false, 'the second tap of the double tap that opened it')
  p.advance(410)
  assert.equal(phoneTap(p, f.key('tv-speed:15')), true, 'even where the row was')
  assert.equal(p.dialog.querySelector('input').value, '15')
  p.advance(120)
  assert.equal(phoneTap(p, f.key('tv-save-speed'), { y: 630 }), true, 'Save is just under it')
  await f.settle()
  assert.deepEqual(sent('/api/settings/speed'), [{ seconds: 15, version: 1 }])

  p.advance(1000)
  phoneTap(p, f.key('open-theme'))
  p.advance(410)
  phoneTap(p, f.key('tv-theme:christmas'))
  await f.settle()
  assert.deepEqual(sent('/api/settings/theme'), [{ theme: 'christmas', version: 1 }])
  p.dialog.fire('cancel')

  p.advance(1000)
  phoneTap(p, f.key('open-pause'))
  p.advance(410)
  phoneTap(p, f.key('tv-pause:15'))
  await f.settle()
  assert.deepEqual(sent('/api/tv/pause'), [{ minutes: 15 }])
  p.dialog.fire('cancel')

  await goTo(p, '/')
  p.advance(1000)
  phoneTap(p, f.key('open-message'))
  p.advance(410)
  phoneTap(p, f.key('tv-expiry:7d'))
  assert.equal(f.key('tv-expiry:7d').getAttribute('aria-pressed'), 'true')
})

test('a phone’s keyboard moves the message sheet, before a tap and during one, and Post and Clear still count', async () => {
  let messageVersion = 1
  const f = homePage({ on: (address, data) => {
    if (address === '/api/settings/message') messageVersion = 2
    else if (address !== '/api/settings') return
    return { seconds: 8, secondsVersion: 1, theme: 'auto', themeVersion: 1, message: { text: data?.text ?? 'Hello', until: 4e12 }, messageVersion, published: true, serverTime: 0 }
  } })
  const { p } = f
  await f.start()
  const posts = path => p.calls.filter(call => call.path === path).length
  let keyboard = 0
  const open = async () => {
    f.key('open-message').fire('click')
    for (const key of ['tv-post', 'tv-clear']) f.key(key).getBoundingClientRect = () => ({ left: 0, top: 500 - keyboard, width: 300, height: 50 })
    await f.settle()
    p.advance(1000)
  }
  const tapWhileItMoves = control => {
    keyboard += 120 // It came up after the last look at the buttons.
    const at = { bubbles: true, isPrimary: true, pointerType: 'touch', clientX: 10, clientY: 10, target: control }
    control.fire('pointerdown', at)
    keyboard += 40
    p.advance(60)
    control.fire('pointerup', at)
    control.fire('click', { ...at, detail: 1 })
  }

  await open()
  const textarea = p.dialog.querySelector('textarea')
  textarea.value = 'Dinner at 6'
  textarea.fire('input')
  tapWhileItMoves(f.key('tv-post'))
  p.dialog.querySelector('form').fire('submit')
  assert.equal(posts('/api/settings/message'), 1)
  await f.settle()

  p.advance(1000)
  await open()
  tapWhileItMoves(f.key('tv-clear'))
  assert.equal(posts('/api/settings/message/clear'), 1)
})

test('Post and the apps wait a moment when their sheet comes up, and look it; what somebody chooses there starts no new wait', async () => {
  const f = homePage()
  const { p } = f
  const looksPale = watchLooks(p)
  await f.start()
  const posts = () => p.calls.filter(call => call.path === '/api/settings/message').length
  f.key('open-message').fire('click')
  const post = f.key('tv-post')
  const form = p.dialog.querySelector('form')
  const preview = p.dialog.querySelector('.tv-expiry-preview')
  post.getBoundingClientRect = () => ({ left: 0, top: preview.textContent.length > 20 ? 540 : 500, width: 300, height: 50 })
  await f.settle()
  assert.equal(looksPale(post), true)
  const textarea = p.dialog.querySelector('textarea')
  textarea.value = 'Dinner at 6'
  textarea.fire('input')
  p.advance(500)
  form.fire('submit')
  assert.equal(posts(), 0, 'it still waits')
  p.advance(130)
  const before = post.getBoundingClientRect().top
  f.key('tv-expiry:3d').fire('click') // Longer words above Post, so it moves.
  assert.notEqual(post.getBoundingClientRect().top, before)
  assert.equal(looksPale(post), false)
  form.fire('submit')
  assert.equal(posts(), 1)

  await f.settle()
  p.advance(1000)
  f.key('open-apps').fire('click')
  const app = f.key('tv-app:YouTube')
  assert.equal(looksPale(app), true)
  p.advance(300)
  app.fire('click')
  assert.equal(p.dialog.open, true)
  assert.equal(f.asked('/api/tv/open'), 0)
  p.advance(500)
  assert.equal(looksPale(app), false)
  app.fire('click')
  await f.settle()
  assert.equal(f.asked('/api/tv/open'), 1)
})

test('a button of the question about the TV looks as if it waits while it does', async () => {
  const f = homePage({ reading: readingOf('app', 'Netflix'), on(address) {
    if (address === '/api/tv/open') return { ticket: { id: 'a'.repeat(32), what: 'YouTube', question: true, on: 'app', app: 'Netflix', left: 15_000 } }
  } })
  const looksPale = watchLooks(f.p)
  await f.start()
  f.key('open-apps').fire('click')
  await f.tap(f.key('tv-app:YouTube'))
  const change = f.p.button('Switch', f.p.dialog)
  assert.equal(looksPale(change), true)
  f.p.advance(730)
  assert.equal(looksPale(change), false)
  await f.tap(f.p.button('Cancel', f.p.dialog))
  const power = f.key('tv-key:powerOff')
  assert.equal(looksPale(power), false, 'on the page nothing flickers')
  power.fire('click')
  await f.settle()
  assert.equal(f.asked('/api/tv/key'), 1, 'and it doesn’t wait: it stood there all along')
})

test('a saved message or speed closes its sheet and says so below; a failed one stays, with the words and the reason', async () => {
  for (const [name, save, said, value] of [['message', 'Post', 'Message is on the TV.', 'Dinner at 6'], ['speed', 'Save speed', 'Slideshow speed saved.', '30']]) {
    let answer
    const f = tvPage({}, { onPost: () => answer })
    const { dialog } = f.screen
    const field = () => dialog.querySelector(name === 'message' ? 'textarea' : 'input')
    const send = async () => {
      f.screen.advance(600)
      if (name === 'message') dialog.querySelector('form').fire('submit')
      else f.screen.button(save).fire('click')
      await setImmediate()
    }
    await setImmediate()
    await f.open(name)
    if (name === 'message') type(f, value)
    else {
      field().value = value
      field().fire('input')
    }

    answer = { status: 503, error: 'try-again' }
    await send()
    assert.equal(dialog.open, true, name)
    assert.equal(field().value, value)
    assert.match(dialog.textContent, /Something went wrong on Hafa TV\. Try again\./)
    assert.equal(toastWords(f.screen), '')

    answer = undefined
    await send()
    assert.equal(dialog.open, false, name)
    assert.equal(toastWords(f.screen), said)
    assert.equal(f.screen.document.activeElement.dataset.control, 'open-' + name)
  }
})

test('one tap on a speed or a theme saves it, and one on what’s set already only closes the sheet', async () => {
  for (const [name, other, same, path] of [['speed', '30s', '8s', '/api/settings/speed'], ['theme', 'None', 'By date', '/api/settings/theme']]) {
    const f = tvPage({ theme: 'auto', themeVersion: 1 }, { onPost(to, data) {
      if (to !== '/api/settings/theme') return undefined
      f.setState({ theme: data.theme, themeVersion: 2 })
      return f.getState()
    } })
    const choose = label => f.screen.dialog.querySelectorAll('button').find(item => item.textContent.startsWith(label)).fire('click')
    const saved = () => f.screen.calls.filter(call => call.path === path && call.data).length
    await setImmediate()
    await f.open(name)
    choose(same)
    await setImmediate()
    assert.deepEqual([f.screen.dialog.open, saved()], [false, 0], name)
    f.screen.advance(600)
    await f.open(name)
    choose(other)
    await setImmediate()
    assert.deepEqual([f.screen.dialog.open, saved()], [false, 1], name)
    assert.match(toastWords(f.screen), /saved\.$/)
  }
})

test('a message that is saved but not on the TV yet closes its sheet too, and says it’s on the TV only when it is', async () => {
  const f = tvPage({}, { onPost(path, data, state) {
    f.setState({ message: { text: data.text, until: state.serverTime + 3_600_000 }, messageVersion: 2, published: false })
    return f.getState()
  } })
  await setImmediate()
  await f.open('message')
  type(f, 'Dinner at 6')
  f.screen.dialog.querySelector('form').fire('submit')
  await setImmediate()
  assert.equal(f.screen.dialog.open, false)
  assert.equal(toastWords(f.screen), '')
  assert.equal(f.screen.strip.textContent, 'Saved, but not on the TV yet. Still trying.')
  f.setState({ published: true })
  f.screen.tick(1000)
  await setImmediate()
  assert.equal(toastWords(f.screen), 'Message is on the TV.')
  assert.equal(f.screen.strip.textContent, '')
})

test('a sheet with something new in it stays open when what was sent before is saved', async () => {
  const held = Promise.withResolvers()
  const f = tvPage({}, { onPost(path, data, state) {
    f.setState({ message: { text: data.text, until: state.serverTime + 3_600_000 }, messageVersion: 2 })
    return held.promise
  } })
  await setImmediate()
  await f.open('message')
  type(f, 'Dinner at 6')
  f.screen.dialog.querySelector('form').fire('submit')
  const textarea = type(f, 'Dinner at 7')
  held.resolve(f.getState())
  await setImmediate()
  assert.equal(f.screen.dialog.open, true)
  assert.equal(textarea.value, 'Dinner at 7')
  assert.match(f.screen.dialog.textContent, /Message is on the TV\./)
})

test('when a sheet closes by itself, a finger on its way doesn’t turn the TV off', async () => {
  const f = homePage({ on: (address, data) => address === '/api/settings/message'
    ? { seconds: 8, secondsVersion: 1, message: { text: data.text, until: 4e12 }, messageVersion: 2, published: true, serverTime: 0 } : undefined })
  await f.start()
  f.key('open-message').fire('click')
  f.p.advance(600)
  const textarea = f.p.dialog.querySelector('textarea')
  textarea.value = 'Dinner at 6'
  textarea.fire('input')
  f.p.dialog.querySelector('form').fire('submit')
  await f.settle()
  assert.equal(f.p.dialog.open, false)
  f.p.advance(300)
  f.key('tv-key:powerOff').fire('click')
  await f.settle()
  assert.equal(f.asked('/api/tv/key'), 0)
})

test('hiding is the slashed eye and showing again the open one, on TV and in Albums', async () => {
  const drawn = control => control.querySelector('path').getAttribute('d')
  const [slash, open] = ['hidden', 'eye'].map(name => pageFile('parts').match(new RegExp(' ' + name + ": '([^']+)'"))[1])
  const f = homePage()
  await f.start()
  assert.equal(drawn(f.key('live-hide')), slash)
  assert.match(pageFile('photo-icons'), /hide: ICONS\.hidden,.*\n\s*show: ICONS\.eye,/)
  assert.doesNotMatch(pageFile('albums'), /'restore', 'restore'|icon: 'restore'/)
  assert.ok(open !== slash)
})

test('behind the initial are People and Settings for whoever can manage, and Settings for whoever may change the look', async () => {
  for (const [role, wanted] of [[owner, ['/devices', '/settings']], [{ ...tablet, state: 'active', rights: ['tv'] }, ['/settings']], [{ ...tablet, state: 'active', rights: ['tv-remote', 'games'] }, []]]) {
    const f = homePage({ role })
    await f.start()
    await f.tap(f.key('this-phone'))
    const rows = f.p.dialog.querySelectorAll('.list-row').filter(row => /^(People and invites|Settings)$/.test(row.textContent))
    assert.equal(rows.length, wanted.length)
    if (!wanted.length) continue
    for (const [index, path] of wanted.entries()) {
      if (index) await f.tap(f.key('this-phone'))
      const row = f.p.dialog.querySelectorAll('.list-row').filter(item => /^(People and invites|Settings)$/.test(item.textContent))[index]
      await f.tap(row)
      assert.deepEqual([f.p.dialog.open, f.p.location.pathname], [false, path])
      await goTo(f.p, '/')
    }
  }
})

test('a quick choice in the settings of a game counts too', async () => {
  const f = await openGames({ env: phoneWide })
  await f.tap(f.get('games-settings'))
  f.screen.advance(200)
  f.inDialog('games-set:time:relaxed').fire('click')
  await f.screen.pass(0)
  assert.deepEqual(f.writes(), [['set', { game: 'match', key: 'time', value: 'relaxed' }]])
})

test('the words of the tabs keep room beside each other, however large the letters are', () => {
  const css = pageStyle('base')
  assert.match(css, /\.tab-links a \{[^}]*min-width: min-content;[^}]*font-size: var\(--body\)/, 'how it looks: text-size.test.mjs')
  assert.match(css, /\.tab-links \.count \{[^}]*left: min\(calc\(50% \+ 6px\), calc\(100% - 2\.4em\)\)/)
  assert.match(css, /@media \(min-width: 28em\) and \(max-width: 52\.49em\) and \(max-height: 28\.75em\)/, 'beside the icons only where that fits')
})

// --- When a photo is from ---

const KINDS_OF_DATES = [
  [{ taken: '2019-06-14T15:42', takenHow: 'camera' }, 'June 14, 2019, 3:42 PM'],
  [{ taken: '2019-06-14', takenHow: 'camera' }, 'June 14, 2019'],
  [{ taken: '2019-06', takenHow: 'saved' }, 'Around June 2019'],
  [{ taken: '2019-06-14', takenHow: 'person' }, 'June 14, 2019'],
  [{ taken: '2019-06', takenHow: 'person' }, 'June 2019'],
  [{ taken: '1994', takenHow: 'person' }, '1994']
]
const viewerWords = f => viewerOf(f.screen).textContent
const dateRow = (f, item) => f.key('menu-date:' + item.id)
const dateField = (f, tag, at = 0) => f.screen.dialog.querySelectorAll(tag)[at]
const typeDate = (f, tag, at, value) => {
  const input = dateField(f, tag, at)
  input.value = value
  input.fire('input')
}
const kindOf = f => f.screen.dialog.querySelectorAll('button').find(item => item.attributes.get('aria-pressed') === 'true')?.textContent
const saveDate = async f => { f.screen.dialog.querySelector('form').fire('submit'); await f.settle() }
async function openDateOf(f, item) {
  if (!viewerOf(f.screen)) openPhoto(f.screen, item)
  if (!f.screen.dialog.open) openMore(f.screen, item)
  await f.tap(dateRow(f, item))
}
const sentDates = f => f.changes().filter(call => call.path.endsWith('/taken')).map(call => call.data)

test('an open photo says when it’s from, as exactly as it’s known, and who added it only without a date', async () => {
  const f = photoTools([...KINDS_OF_DATES.map(([date], index) => ({ ...photo(index + 1), addedBy: 'Ana', ...date })), { ...photo(9), addedBy: 'Ana' }])
  await f.settle()
  const all = [...f.library.values()]
  for (const [index, [, text]] of KINDS_OF_DATES.entries()) {
    openPhoto(f.screen, all[index])
    assert.ok(viewerWords(f).includes(text), text + ' in ' + viewerWords(f))
    assert.doesNotMatch(viewerWords(f), /Added/)
    if (all[index].takenHow !== 'saved') assert.doesNotMatch(viewerWords(f), /Around/)
    openMore(f.screen, all[index])
    assert.equal(dateRow(f, all[index]).textContent, 'Date' + text)
    assert.match(f.screen.dialog.textContent, /Added by Ana on December \d+, 2026\./)
    f.screen.dialog.fire('cancel')
    closePhoto(f.screen)
  }
  openPhoto(f.screen, all.at(-1))
  assert.match(viewerWords(f), /Added by Ana on December 3, 2026/)
  openMore(f.screen, all.at(-1))
  assert.equal(dateRow(f, all.at(-1)).textContent, 'DateAdd')
})

test('somebody who only looks sees when a photo is from, and can’t change it', async () => {
  const f = photoTools([{ ...photo(1), taken: '1994', takenHow: 'person' }], { role: { ...tablet, state: 'active', rights: ['send'] } })
  await f.settle()
  const [a] = [...f.library.values()]
  openPhoto(f.screen, a)
  assert.match(viewerWords(f), /1994/)
  assert.equal(dateRow(f, a), undefined)
  if (f.key('photo-menu:' + a.id)) {
    openMore(f.screen, a)
    assert.equal(dateRow(f, a), undefined)
  }
})

test('a day, a month or a year is saved for a photo, and Undo has the server put back what was there', async () => {
  const f = photoTools([{ ...photo(1), taken: '2019-06-14T15:42', takenHow: 'camera' }])
  await f.settle()
  const [a] = [...f.library.values()]
  await openDateOf(f, a)
  assert.equal(kindOf(f), 'Day')
  assert.equal(dateField(f, 'input').type, 'date')
  assert.equal(dateField(f, 'input').value, '2019-06-14')
  assert.match(f.screen.dialog.textContent, /June 14, 2019, 3:42 PM.*From the camera\./)

  typeDate(f, 'input', 0, '2018-02-03')
  assert.match(f.screen.dialog.textContent, /It will say “February 3, 2018”\./)
  await saveDate(f)
  assert.deepEqual(sentDates(f), [{ version: 1, taken: '2018-02-03' }])
  assert.equal(f.screen.dialog.open, false)
  assert.equal(toastWords(f.screen), 'Date saved: February 3, 2018.')
  assert.match(viewerWords(f), /February 3, 2018/)
  await f.tap(f.screen.button('Undo'))
  assert.deepEqual(sentDates(f).at(-1), { version: 2, undo: true })
  assert.equal(toastWords(f.screen), 'Undone. It says June 14, 2019, 3:42 PM again.')
  assert.match(viewerWords(f), /June 14, 2019, 3:42 PM/)

  await openDateOf(f, a)
  await f.tap(f.ask('Month'))
  assert.equal(dateField(f, 'select').value, '06', 'the day already says which month')
  typeDate(f, 'select', 0, '08')
  await saveDate(f)
  assert.deepEqual(sentDates(f).at(-1), { version: 3, taken: '2019-08' })
  assert.match(viewerWords(f), /August 2019/)

  await openDateOf(f, a)
  assert.equal(kindOf(f), 'Month', 'it opens as exactly as it’s known')
  await f.tap(f.ask('Year'))
  typeDate(f, 'input', 1, '1994')
  await saveDate(f)
  assert.deepEqual(sentDates(f).at(-1), { version: 4, taken: '1994' })

  await openDateOf(f, a)
  assert.equal(kindOf(f), 'Year')
  await f.tap(f.ask('No date'))
  await saveDate(f)
  assert.deepEqual(sentDates(f).at(-1), { version: 5, taken: null })
  assert.equal(toastWords(f.screen), 'Date taken away.')
  assert.match(viewerWords(f), /Added on/)
  await f.tap(f.screen.button('Undo'))
  assert.match(viewerWords(f), /1994/)
})

test('a date to come, one before 1900 or half a date isn’t sent', async () => {
  const f = photoTools([photo(1)])
  await f.settle()
  const [a] = [...f.library.values()]
  await openDateOf(f, a)
  assert.match(f.screen.dialog.textContent, /No date yet/)
  assert.equal(f.screen.dialog.querySelectorAll('button').find(item => item.textContent.startsWith('No date')).hidden, true, 'there’s none to take away')
  const wrong = async text => {
    await saveDate(f)
    assert.ok(f.screen.dialog.textContent.includes(text), text + ' in ' + f.screen.dialog.textContent)
    assert.equal(f.screen.dialog.open, true)
  }
  await wrong('Choose the day.')
  typeDate(f, 'input', 0, '2999-01-01')
  await wrong('That’s still to come.')
  typeDate(f, 'input', 0, '1899-12-31')
  await wrong('Choose 1900 or later.')
  await f.tap(f.ask('Month'))
  typeDate(f, 'select', 0, '')
  typeDate(f, 'input', 1, '1994')
  await wrong('Choose the month.')
  await f.tap(f.ask('Year'))
  typeDate(f, 'input', 1, '94')
  await wrong('Type the year with four digits')
  assert.equal(f.screen.document.activeElement, dateField(f, 'input', 1))
  typeDate(f, 'input', 1, '2999')
  await wrong('That’s still to come.')
  assert.deepEqual(sentDates(f), [])
})

test('what was typed for a date waits until it’s saved, and Cancel lets it go', async () => {
  const f = photoTools([{ ...photo(1), taken: '1994', takenHow: 'person' }, photo(2)])
  await f.settle()
  const [a, b] = [...f.library.values()]
  await openDateOf(f, a)
  await f.tap(f.ask('Month'))
  typeDate(f, 'select', 0, '05')
  f.screen.dialog.fire('cancel') // Closed by a swipe or Escape.
  await openDateOf(f, a)
  assert.deepEqual([kindOf(f), dateField(f, 'select').value, dateField(f, 'input', 1).value], ['Month', '05', '1994'])
  await f.tap(f.ask('Cancel'))
  await openDateOf(f, a)
  assert.equal(kindOf(f), 'Year')
  typeDate(f, 'input', 1, '1995')
  await saveDate(f)
  await openDateOf(f, a)
  assert.equal(dateField(f, 'input', 1).value, '1995')
  f.screen.dialog.fire('cancel')
  closePhoto(f.screen)
  await openDateOf(f, b)
  assert.equal(dateField(f, 'input', 1).value, '', 'another photo starts empty')
})

test('saving the camera’s own day again changes nothing, so its time stays; a date that’s about right becomes sure', async () => {
  const f = photoTools([{ ...photo(1), taken: '2019-06-14T15:42', takenHow: 'camera' }, { ...photo(2), taken: '2019-06', takenHow: 'saved' }])
  await f.settle()
  const [a, b] = [...f.library.values()]
  await openDateOf(f, a)
  assert.doesNotMatch(f.screen.dialog.textContent, /It will say/)
  await saveDate(f)
  assert.equal(f.screen.dialog.open, false)
  assert.deepEqual(sentDates(f), [])
  closePhoto(f.screen)
  await openDateOf(f, b)
  assert.match(f.screen.dialog.textContent, /Around June 2019.*only about right/)
  await saveDate(f)
  assert.deepEqual(sentDates(f), [{ version: 1, taken: '2019-06' }])
  assert.doesNotMatch(viewerWords(f), /Around/)
})

test('a date somebody else gave meanwhile is shown in the sheet, and what was typed stays there', async () => {
  const f = photoTools([photo(1)])
  await f.settle()
  const [a] = [...f.library.values()]
  await openDateOf(f, a)
  typeDate(f, 'input', 0, '2018-02-03')
  Object.assign(a, { taken: '1994', takenHow: 'person', version: 2 })
  await saveDate(f)
  assert.equal(f.screen.dialog.open, true)
  assert.match(f.screen.dialog.textContent, /Someone else changed this photo just now\. It says 1994\. Tap Save again to use yours\./)
  assert.equal(dateField(f, 'input').value, '2018-02-03')
  assert.equal(a.taken, '1994', 'nothing is written over by itself')
  await saveDate(f)
  assert.deepEqual(sentDates(f).at(-1), { version: 2, taken: '2018-02-03' })
  assert.equal(a.taken, '2018-02-03')
  await f.tap(f.screen.button('Undo'))
  assert.equal(a.taken, '1994')
})

test('a photo that changed in another way meanwhile still gets its date', async () => {
  const f = photoTools([photo(1)])
  await f.settle()
  const [a] = [...f.library.values()]
  await openDateOf(f, a)
  typeDate(f, 'input', 0, '2018-02-03')
  a.version = 2 // Somebody turned it.
  await saveDate(f)
  assert.deepEqual(sentDates(f), [{ version: 1, taken: '2018-02-03' }, { version: 2, taken: '2018-02-03' }])
  assert.equal(f.screen.dialog.open, false)
  assert.equal(a.taken, '2018-02-03')
})

test('a photo somebody deleted meanwhile closes the date sheet and says so', async () => {
  const f = photoTools([photo(1)])
  await f.settle()
  const [a] = [...f.library.values()]
  await openDateOf(f, a)
  typeDate(f, 'input', 0, '2018-02-03')
  Object.assign(a, { state: 'deleted', was: 'shown', version: 2, daysLeft: 30 })
  await saveDate(f)
  assert.equal(f.screen.dialog.open, false)
  assert.match(toastWords(f.screen), /Someone deleted this photo/)
  assert.equal(sentDates(f).length, 1)
})

test('a date that couldn’t be sent stays in its sheet, and one whose answer got lost isn’t set twice', async () => {
  for (const [saved, fresh] of [[false, false], [true, false], [true, true]]) {
    const f = photoTools([photo(1)], { env: { repeats: true } })
    await f.settle()
    const [a] = [...f.library.values()]
    await openDateOf(f, a)
    typeDate(f, 'input', 0, '2018-02-03')
    if (saved) f.line.losesAnswers = true
    else for (let i = 0; i < 4; i++) f.answers.push(() => { throw new TypeError('offline') })
    f.line.losesLists = true
    await saveDate(f)
    assert.ok(f.ask('Saving…').disabled)
    await giveUp(f)
    assert.equal(f.screen.dialog.open, true)
    assert.match(f.screen.dialog.textContent, /Can’t reach Hafa TV.*may not have gone through/)
    assert.equal(dateField(f, 'input').value, '2018-02-03')
    assert.equal(a.version, saved ? 2 : 1)

    f.line.losesAnswers = false
    if (fresh) {
      f.line.losesLists = false
      await f.screen.pass(3000)
      await f.settle()
    }
    await saveDate(f)
    f.line.losesLists = false
    assert.equal(a.version, 2)
    assert.equal(f.screen.dialog.open, false)
    assert.equal(new Set(f.sentNumbers('/api/photos/' + a.id + '/taken')).size, fresh ? 2 : 1)
    assert.equal(toastWords(f.screen), 'Date saved: February 3, 2018.')
    await f.tap(f.screen.button('Undo'))
    assert.equal(a.taken, undefined)
  }
})

test('a day that was typed gives its month and year too, and a date is gone at once, also while the list can’t be read', async () => {
  const f = photoTools([photo(1), { ...photo(2), taken: '1994', takenHow: 'person' }])
  await f.settle()
  const [a, b] = [...f.library.values()]
  await openDateOf(f, a)
  typeDate(f, 'input', 0, '2018-02-03')
  await f.tap(f.ask('Month'))
  assert.deepEqual([dateField(f, 'select').value, dateField(f, 'input', 1).value], ['02', '2018'])
  await f.tap(f.ask('Cancel'))
  closePhoto(f.screen)

  await openDateOf(f, b)
  await f.tap(f.ask('No date'))
  f.line.losesLists = true
  await saveDate(f)
  assert.match(viewerWords(f), /Added on/)
  assert.doesNotMatch(viewerWords(f), /1994/)
})

test('Undo of a date leaves alone what somebody else gave after it', async () => {
  const f = photoTools([photo(1)])
  await f.settle()
  const [a] = [...f.library.values()]
  await openDateOf(f, a)
  typeDate(f, 'input', 0, '2018-02-03')
  await saveDate(f)
  Object.assign(a, { taken: '1994', takenHow: 'person', version: 3, before: null })
  await f.tap(f.screen.button('Undo'))
  assert.equal(a.taken, '1994')
  assert.match(toastWords(f.screen), /Someone else changed this photo just now, so its date stays as it is\./)
  assert.match(viewerWords(f), /1994/)
})

const datesSwitch = f => f.screen.buttonByKey('photo-dates')

test('Settings has a switch for the photo dates, right under how long each photo stays, only with the right to change the TV', async () => {
  const f = tvPage({ dates: true, datesVersion: 4 }, { path: '/settings' })
  await setImmediate()
  const control = datesSwitch(f)
  assert.equal(control.attributes.get('role'), 'switch')
  assert.equal(control.attributes.get('aria-checked'), 'true')
  assert.match(control.textContent, /^Photo dates/)
  const rows = control.parentElement.children
  assert.equal(rows[rows.indexOf(control) - 1].dataset.control, 'open-speed')
  control.fire('click')
  assert.equal(control.attributes.get('aria-checked'), 'true', 'it moves when it’s saved')
  assert.equal(control.attributes.get('aria-busy'), 'true')
  control.fire('click')
  await setImmediate()
  assert.deepEqual(f.screen.calls.filter(call => call.path === '/api/settings/dates').map(call => call.data), [{ dates: false, version: 4 }])
  assert.equal(control.attributes.get('aria-checked'), 'false')
  assert.equal(control.attributes.get('aria-busy'), 'false')

  for (const other of [tvPage({ dates: true, datesVersion: 4 }, { role: { ...tablet, state: 'active' }, path: '/settings' }), tvPage({}, { path: '/settings' })]) {
    await setImmediate()
    assert.ok(datesSwitch(other)?.hidden ?? true, 'without the right, or with an older Hafa TV')
  }
})

test('the switch for the photo dates shows what somebody else chose, and stays where it is when nothing was saved', async () => {
  let reply
  const f = tvPage({ dates: true, datesVersion: 4 }, { path: '/settings', onPost: path => path === '/api/settings/dates' ? reply() : undefined })
  await setImmediate()
  const tap = async () => { datesSwitch(f).fire('click'); await setImmediate(); await setImmediate() }
  const on = () => datesSwitch(f).attributes.get('aria-checked')
  reply = () => { throw new TypeError('offline') }
  await tap()
  assert.equal(on(), 'true')
  assert.match(toastWords(f.screen), /Can’t reach Hafa TV/)
  assert.equal(datesSwitch(f).attributes.get('aria-busy'), 'false')

  reply = () => ({ status: 409, error: 'settings-changed', current: { ...f.getState(), dates: true, datesVersion: 6 } })
  await tap()
  assert.equal(on(), 'true')
  assert.match(toastWords(f.screen), /Someone else just changed this/)

  reply = () => ({ status: 409, error: 'settings-changed', current: { ...f.getState(), dates: false, datesVersion: 7 } })
  f.screen.notice.replaceChildren()
  await tap()
  assert.equal(on(), 'false', 'somebody chose the same')
  assert.equal(toastWords(f.screen), '')
})

test('every date on the page is written as on the TV, in one place', () => {
  const files = readdirSync(new URL('./public/', import.meta.url)).filter(name => name.endsWith('.js') && name !== 'dates.js')
  for (const name of files) {
    assert.doesNotMatch(readFileSync(new URL('./public/' + name, import.meta.url), 'utf8'), /DateTimeFormat|toLocale(Date|Time)String/, name)
  }
  const words = runInNewContext(pageFile('dates') + '\n;({ fullDate, shortDate, guamTime, takenText, monthNames })', { Intl, Date })
  const at = Date.UTC(2026, 11, 24, 19, 32)
  assert.deepEqual([words.fullDate, words.shortDate, words.guamTime].map(format => format.format(at)), ['December 25, 2026', 'December 25', '5:32 AM'])
  assert.equal(words.monthNames[0] + words.monthNames[11], 'JanuaryDecember')
  assert.equal(words.takenText({}), '')
  for (const [date, text] of KINDS_OF_DATES) assert.equal(words.takenText(date), text)
})

test('an answer about the TV that was asked for before another screen’s doesn’t take that one’s place', async () => {
  const side = f => f.p.main.querySelectorAll('.tv-now-name')[0].textContent
  const netflix = { reading: readingOf('app', 'Netflix') }
  const off = { reading: readingOf('off'), keys: ['powerOn'], actions: [] }
  for (const [from, to, before, after, words] of [
    ['/', '/settings', netflix, off, 'The TV is off'], ['/settings', '/', off, netflix, 'Netflix']
  ]) {
    let hold = false
    const late = []
    const f = homePage({
      path: from, env: { laptop: true }, ...before,
      on: (address, _data, f, { inNow } = {}) => address === '/api/tv' && hold && !inNow
        ? new Promise(resolve => { const state = structuredClone(f.tv); late.push(() => resolve({ available: true, stateAge: 0, state })) }) : undefined
    })
    await f.start()
    hold = true
    await f.p.pass(3000)
    assert.ok(late.length, 'a look is on its way')
    hold = false
    Object.assign(f.tv, { live: false }, after)
    f.p.tab(to)
    await f.settle()
    assert.equal(side(f), words)
    for (const answer of late) answer()
    await f.settle()
    assert.equal(side(f), words, 'from ' + from + ' to ' + to)

    // What the first screen knew is old by now, so coming back to it says the newer thing until it has asked again.
    hold = true
    f.p.tab(from)
    await f.settle()
    assert.equal(side(f), words)
  }
})

test('a picture of the TV that doesn’t load offers nothing about that photo, and is tried again in a while', async () => {
  const f = homePage()
  await f.settle()
  const dead = () => f.key('live-hide').getAttribute('aria-disabled') === 'true'
  f.images()[0].fire('error')
  await f.settle()
  assert.equal(f.images().length, 0, 'not at once, over and over')
  await f.p.pass(2500)
  assert.equal(dead(), true, 'nobody can see which photo it is')
  assert.equal(f.p.main.querySelectorAll('.live-open')[0].hidden, true)
  assert.equal(f.images().length, 0)
  await f.p.pass(5000)
  assert.equal(f.images().length, 1)
  await f.loaded()
  assert.equal(dead(), false)
  assert.equal(f.p.main.querySelectorAll('.live-open')[0].href, '/photos#photo=' + photo(1).id)
})

test('TV says how the last thing went, whether that was a key or an app', async () => {
  const f = remotePage({
    answer: () => ({ key: 'mayHaveSent' }),
    tvState: { last: { id: 'f'.repeat(32), what: 'Netflix', outcome: 'unconfirmed', pauseEnded: false, age: 100 } }
  })
  const seen = () => [f.says()].filter(Boolean) // The same on the page and in the sheet with more buttons.
  await setImmediate()
  const app = seen()
  assert.match(app.join(), /not confirmed/)
  f.key('back').fire('click')
  await settle()
  assert.deepEqual(seen(), ["The TV didn't answer. Look at it before you press again."])
  await f.poll({ last: { ...f.getState().last, age: 2_700 } })
  assert.deepEqual(seen(), ["The TV didn't answer. Look at it before you press again."])
  await f.screen.pass(8000)
  assert.deepEqual(seen(), app, 'then the other one is back')

  f.key('back').fire('click')
  await setImmediate()
  f.screen.dialog.fire('cancel')
  f.screen.advance(600)
  f.screen.buttonByKey('tv-app:YouTube').fire('click')
  await setImmediate()
  assert.equal(seen().length, 1)
  assert.doesNotMatch(seen()[0], /press again|Netflix/, 'the app was tapped after the key')

  // The keys go with the right to the TV, and what they said goes too.
  const g = remotePage({
    answer: () => ({ key: 'mayHaveSent' }), role: { ...tablet, state: 'active', rights: ['tv'] },
    tvState: { last: { id: 'f'.repeat(32), what: 'Netflix', outcome: 'unconfirmed', pauseEnded: false, age: 100 } }
  })
  await setImmediate()
  g.key('back').fire('click')
  await setImmediate()
  g.screen.setAccess('member', 'tv-apps')
  await g.poll()
  await g.poll()
  assert.equal(g.key('back'), undefined)
  assert.match(tvSaid(g.screen), /not confirmed/)
})

test('when Hafa TV went back to an older version, TV offers to open the page anew', async () => {
  let old = true
  const f = homePage({ on: address => address === '/api/now' && old ? { status: 404, error: 'not-found' } : undefined })
  let opened = 0
  f.p.location.reload = () => opened++
  await f.settle()
  await f.p.pass(3000)
  assert.equal(f.title(), 'Can’t see the TV right now')
  assert.equal(f.line(), 'Hafa TV changed. Reload the page.')
  assert.equal(f.over(), 'Reload page')
  await f.tap(f.p.button('Reload page', f.p.main))
  assert.equal(opened, 1)
  old = false
  await f.p.pass(3000)
  assert.equal(f.over(), 'Hide this photo,Message')
  assert.equal(f.badge(), 'On the TV now')

  const g = homePage({ on: address => address === '/api/now' ? { status: 503, error: 'try-again' } : undefined })
  await g.settle()
  await g.p.pass(3000)
  assert.equal(g.line(), 'It shows here again by itself.')
  assert.equal(g.over(), 'Message')
})

test('the month has more room than the year, so September is there in full on a small phone', () => {
  assert.match(pageStyle('photos'), /\.photo-date-fields label:has\(select\) \{ flex: 3 1 9\.5rem; \}/)
})

test('a day with five or six digits in its year isn’t sent, and no odd draft keeps the date sheet from opening', async () => {
  const f = photoTools([photo(1)])
  await f.settle()
  const [a] = [...f.library.values()]
  await openDateOf(f, a)
  typeDate(f, 'input', 0, '20250-06-15') // A browser's own field takes that.
  assert.doesNotMatch(f.screen.dialog.textContent, /It will say/)
  await saveDate(f)
  assert.match(f.screen.dialog.textContent, /Type the year with four digits, such as 1994\./)
  assert.equal(f.screen.document.activeElement, dateField(f, 'input'))
  assert.deepEqual(sentDates(f), [])
  f.screen.dialog.fire('cancel')
  await openDateOf(f, a)
  assert.equal(f.screen.dialog.open, true)
  assert.equal(dateField(f, 'input').value, '', 'what can’t be a day is let go')
  typeDate(f, 'input', 0, '2018-02-03')
  await saveDate(f)
  assert.deepEqual(sentDates(f), [{ version: 1, taken: '2018-02-03' }])

  for (const [draft, kind, day, month, year] of [
    [{ kind: 'day', day: '20250-06-15', month: '06', year: '20250' }, 'Day', '', '06', ''],
    [{ kind: 'week', day: 7, month: '13', year: null }, 'Day', '', '', ''],
    [{ kind: 'month', day: '2019-02-30', month: '02', year: '19' }, 'Month', '', '02', '19'],
    ['1994', 'Day', '', '', ''], [null, 'Day', '', '', '']
  ]) {
    const g = photoTools([photo(1)])
    await g.settle()
    const [b] = [...g.library.values()]
    await openDateOf(g, b)
    typeDate(g, 'input', 0, '2018-02-03')
    g.screen.dialog.fire('cancel')
    const [key] = [...g.screen.storage].find(([, text]) => /2018-02-03/.test(text))
    g.screen.storage.set(key, JSON.stringify(draft))
    await openDateOf(g, b)
    assert.deepEqual([kindOf(g), dateField(g, 'input').value, dateField(g, 'select').value, dateField(g, 'input', 1).value], [kind, day, month, year], JSON.stringify(draft))
  }
})

test('a date from the server that the page can’t read says nothing, and breaks neither the photo nor its sheet', async () => {
  const odd = ['20250-06-15', '2019-06-14T15:42:10', '2019-13-40', '2019-1x', 'soon', 1994, {}, []]
  const f = photoTools(odd.map((taken, index) => ({ ...photo(index + 1), taken, takenHow: index % 2 ? 'saved' : 'camera' })))
  await f.settle()
  for (const item of f.library.values()) {
    const name = JSON.stringify(item.taken)
    openPhoto(f.screen, item)
    assert.match(viewerWords(f), /Added on December \d+, 2026/, name)
    assert.doesNotMatch(viewerWords(f), /Around|Invalid|undefined/, name)
    openMore(f.screen, item)
    assert.equal(dateRow(f, item).textContent, 'DateAdd', name)
    await openDateOf(f, item)
    assert.match(f.screen.dialog.textContent, /No date yet/, name)
    assert.deepEqual([kindOf(f), dateField(f, 'input').value], ['Day', ''], name)
    typeDate(f, 'input', 0, '2018-02-03')
    await saveDate(f)
    assert.equal(item.taken, '2018-02-03', name)
    closePhoto(f.screen)
  }
})

test('somebody else’s date is said, and the typed one kept, also when the sheet was closed while it saved', async () => {
  for (const [theirs, words] of [[{ taken: '1994', takenHow: 'person' }, 'It says 1994.'], [{ taken: undefined, takenHow: undefined }, 'It has no date.']]) {
    const f = photoTools([{ ...photo(1), taken: '2019-06', takenHow: 'person' }])
    await f.settle()
    const [a] = [...f.library.values()]
    await openDateOf(f, a)
    typeDate(f, 'select', 0, '08')
    const release = holdNext(f)
    await saveDate(f)
    await f.tap(f.ask('Close'))
    assert.equal(f.screen.dialog.open, false)
    Object.assign(a, theirs, { version: 2 })
    await release()
    assert.equal(toastWords(f.screen), 'Someone else changed this photo just now, so your date wasn’t saved. ' + words)
    await openDateOf(f, a)
    assert.deepEqual([kindOf(f), dateField(f, 'select').value], ['Month', '08'], 'what was typed is still there')
    assert.equal(sentDates(f).length, 1)
  }
})

test('while a date is being saved nothing in its sheet can be changed, and all of it can again when it wasn’t', async () => {
  const f = photoTools([{ ...photo(1), taken: '1994', takenHow: 'person' }])
  await f.settle()
  const [a] = [...f.library.values()]
  await openDateOf(f, a)
  typeDate(f, 'input', 1, '1995')
  const fields = () => ['input', 'select'].flatMap(tag => f.screen.dialog.querySelectorAll(tag))
    .concat(['Day', 'Month', 'Year', 'No date'].map(label => f.ask(label)))
  const release = holdNext(f)
  dateField(f, 'input', 1).focus()
  await saveDate(f) // With Enter.
  assert.equal(fields().length, 7)
  assert.ok(fields().every(({ disabled }) => disabled))
  f.screen.document.body.focus() // As some browsers do then.
  await release({ status: 503, error: 'try-again' })
  assert.equal(f.screen.dialog.open, true)
  assert.ok(fields().every(({ disabled }) => !disabled))
  assert.equal(dateField(f, 'input', 1).value, '1995')
  assert.equal(f.screen.document.activeElement, dateField(f, 'input', 1), 'and somebody goes on where they were')
})

test('a date that’s saved late never takes the place of what was said and can be undone since', async () => {
  const f = photoTools([photo(1), photo(2)])
  await f.settle()
  const [b, a] = [...f.library.values()] // As they lie in the library: a first.
  await openDateOf(f, a)
  typeDate(f, 'input', 0, '2018-02-03')
  const release = [holdNext(f), holdNext(f)]
  await saveDate(f)
  await f.tap(f.ask('Close'))
  assert.equal(f.key('change:' + a.id).attributes.get('aria-disabled'), 'true', 'its own buttons wait')
  await f.tap(f.key('viewer-after'))
  await f.tap(f.key('change:' + b.id))
  await release[0]()
  assert.equal(toastWords(f.screen), 'Date saved: February 3, 2018.')
  await release[1]()
  assert.equal(toastWords(f.screen), 'Photo hidden.')
  await f.settle()
  await f.tap(f.screen.button('Undo', f.screen.notice))
  assert.deepEqual([b.state, a.taken], ['shown', '2018-02-03'], 'its Undo is about the hiding')
})

test('Back, Forward or a link closes the sheet of the open photo with it, and the focus goes to that photo', async () => {
  const forward = async (f, hash) => {
    f.screen.history.pushState(null, '', '/photos' + hash)
    f.screen.event('hashchange', {})
    await f.settle()
  }
  const sheets = {
    More: async (f, a) => openMore(f.screen, a),
    Date: async (f, a) => { await openDateOf(f, a); typeDate(f, 'input', 0, '2018-02-03') },
    Album: async (f, a) => f.tap(f.key('album:' + a.id)),
    'a question': async (f, a) => { openMore(f.screen, a); await f.tap(f.key('menu-delete:' + a.id)) }
  }
  for (const [name, open] of Object.entries(sheets)) {
    const f = photoTools([photo(1), photo(2)])
    await f.settle()
    const [a, b] = [...f.library.values()]
    openPhoto(f.screen, a)
    await open(f, a)
    assert.equal(f.screen.dialog.open, true, name)
    f.screen.history.back()
    await f.settle()
    assert.deepEqual([f.screen.dialog.open, viewerOf(f.screen)], [false, undefined], name)
    assert.equal(f.screen.document.activeElement, f.key('open-photo:' + a.id), name)

    await forward(f, '#photo=' + a.id)
    assert.equal(f.screen.document.activeElement, viewerOf(f.screen), name + ', Forward')
    await open(f, a)
    if (name === 'Date') assert.equal(dateField(f, 'input').value, '2018-02-03', 'what was typed stays')
    await forward(f, '#photo=' + b.id)
    assert.equal(f.screen.dialog.open, false, name + ', another photo')
    assert.equal(f.screen.document.activeElement, viewerOf(f.screen))
    assert.equal(f.changes().length, 0)
  }
})

test('Forward to a photo closes what’s open over the library, and a photo that somebody deletes leaves its sheet to say so', async () => {
  const f = photoTools([photo(1)])
  await f.settle()
  const [a] = [...f.library.values()]
  openPhoto(f.screen, a)
  closePhoto(f.screen)
  await f.tap(f.key('photo-filter'))
  assert.equal(f.screen.dialog.open, true)
  f.screen.history.pushState(null, '', '/photos#photo=' + a.id)
  f.screen.event('hashchange', {})
  await f.settle()
  assert.equal(f.screen.dialog.open, false)
  assert.equal(f.screen.document.activeElement, viewerOf(f.screen))

  closePhoto(f.screen)
  await openDateOf(f, a)
  typeDate(f, 'input', 0, '2018-02-03')
  Object.assign(a, { state: 'deleted', was: 'shown', version: 2, daysLeft: 30 })
  await f.screen.pass(3100)
  await f.settle()
  assert.deepEqual([viewerOf(f.screen), f.screen.dialog.open], [undefined, true])
  await saveDate(f)
  assert.equal(f.screen.dialog.open, false)
  assert.match(toastWords(f.screen), /Someone deleted this photo/)
})

test('in an album the sheet of the open photo goes with it too, also when all albums come back', async () => {
  for (const [steps, name] of [[1, 'the album'], [2, 'all albums']]) {
    const f = showInAlbum()
    const { p } = f
    await settle()
    const album = p.location.pathname + p.location.hash
    p.history.replaceState(null, '', '/albums')
    p.event('hashchange', {})
    p.history.pushState(null, '', album)
    p.event('hashchange', {})
    await settle()
    await f.open()
    const { id } = f.photos[0]
    p.buttonByKey('photo-menu:' + id).fire('click')
    assert.equal(p.dialog.open, true)
    if (steps === 1) p.history.back()
    else {
      p.history.replaceState(null, '', '/albums') // Back over both, as with a long press on the browser's button.
      p.event('hashchange', {})
    }
    await settle()
    assert.deepEqual([p.dialog.open, viewerOf(p)], [false, undefined], name)
    if (steps === 1) assert.equal(p.document.activeElement, p.buttonByKey('open-photo:' + id))
  }
})

test('the switch for the photo dates waits for the settings without saying on or off, and a tap asks again when they didn’t come', async () => {
  const look = f => {
    const { attributes } = datesSwitch(f)
    return ['role', 'aria-checked', 'aria-disabled', 'aria-busy'].map(name => attributes.get(name) ?? null)
  }
  const place = f => datesSwitch(f).parentElement.children.map(row => row.dataset.control).join()
  const reads = f => f.screen.calls.filter(call => call.path === '/api/settings' && !call.data).length
  const tap = async f => { datesSwitch(f).fire('click'); for (let i = 0; i < 4; i++) await setImmediate() }
  const [waiting, failed] = [[null, null, 'true', 'true'], [null, null, null, 'false']]
  const f = tvPage({ dates: true, datesVersion: 4, theme: 'christmas', themeVersion: 1 }, { path: '/settings' })
  const gate = Promise.withResolvers()
  f.holdReads(gate.promise)
  await setImmediate()
  assert.deepEqual(look(f), waiting)
  const before = place(f)
  const asked = reads(f)
  await tap(f)
  assert.equal(reads(f), asked, 'it’s on its way already')
  gate.resolve()
  for (let i = 0; i < 4; i++) await setImmediate()
  assert.deepEqual(look(f), ['switch', 'true', null, 'false'])
  assert.equal(place(f), before)

  const g = tvPage({ dates: false, datesVersion: 4, theme: 'christmas', themeVersion: 1 }, { path: '/settings' })
  g.setGetError({ status: 503, error: 'try-again' })
  for (let i = 0; i < 4; i++) await setImmediate()
  assert.deepEqual(look(g), failed)
  assert.equal(place(g), before)
  assert.equal(toastWords(g.screen), '', 'nobody asked')
  await tap(g)
  assert.equal(toastWords(g.screen), 'Couldn’t load TV settings. Try again.')
  assert.deepEqual(look(g), failed)
  g.setGetError(null)
  const again = Promise.withResolvers()
  g.holdReads(again.promise)
  await tap(g)
  assert.deepEqual(look(g), waiting)
  again.resolve()
  for (let i = 0; i < 4; i++) await setImmediate()
  assert.deepEqual(look(g), ['switch', 'false', null, 'false'])
  assert.equal(g.screen.calls.filter(call => call.path === '/api/settings/dates').length, 0, 'the tap only asked')
  await tap(g)
  assert.deepEqual(look(g), ['switch', 'true', null, 'false'])
  assert.match(pageStyle('base'), /\.list-row:not\(\[role="switch"\]\) > \.switch \{ opacity: \.6; \}\n\.list-row:not\(\[role="switch"\]\) > \.switch::after \{ visibility: hidden; \}/)
})

test('the date in More wraps where the words are big, and nothing sticks out', () => {
  assert.match(pageStyle('photos'), /\.photo-menu-value \{[^}]*min-width: 0;[^}]*overflow-wrap: anywhere;/)
})

test('two photos go at a time, and one where Hafa TV takes only one from here', async () => {
  const f = framePage('/photos', { env: { twoAtOnce: true } })
  const { p } = f
  await settle()
  pickFiles(p, ['a', 'b', 'c', 'd'].map(name => synthFile(name + '.jpg')))
  await settle()
  assert.deepEqual(p.uploads.map(({ file }) => file.name), ['a.jpg', 'b.jpg'])
  p.uploads[1].respond(200, { photo: photo(12) })
  await settle()
  assert.deepEqual(p.uploads.map(({ file }) => file.name), ['a.jpg', 'b.jpg', 'c.jpg'], 'one that’s done makes room')
  p.uploads[2].respond(429, { error: 'uploads-busy' }) // As an older server says to the second one.
  await settle()
  assert.equal(p.uploads.length, 3, 'it waits for the first one')
  p.uploads[0].respond(200, { photo: photo(11) })
  await settle()
  assert.equal(p.uploads.length, 4)
  assert.equal(p.uploads[3].file.name, 'c.jpg')
  assert.equal(p.uploads[3].path, p.uploads[2].path, 'under the same number')
  p.uploads[3].respond(200, { photo: photo(13) })
  await settle()
  assert.equal(p.uploads.length, 5, 'one at a time from then on')
  p.uploads[4].respond(200, { photo: photo(14) })
  await settle()
  assert.equal(sendingStrip(p).textContent, 'All 4 photos are in')
})

test('with one of the two cut off, the other still arrives and the cut one goes again by itself', async () => {
  const f = framePage('/photos', { env: { twoAtOnce: true }, on: address => address.startsWith('/api/photos/receipt/') ? { received: false } : undefined })
  const { p } = f
  await settle()
  pickFiles(p, ['a', 'b', 'c'].map(name => synthFile(name + '.jpg')))
  await settle()
  p.uploads[0].fail()
  await settle()
  p.uploads[1].respond(200, { photo: photo(12) })
  await settle()
  assert.equal(p.uploads.length, 2)
  assert.equal(sendingStrip(p).textContent, 'Trying again soon · 1 of 3 are in')
  p.tick(3000)
  await settle()
  assert.deepEqual(p.uploads.slice(2).map(({ file }) => file.name), ['c.jpg'])
  p.uploads[2].respond(200, { photo: photo(13) })
  await settle()
  assert.equal(p.uploads[3].file.name, 'a.jpg')
  p.uploads[3].respond(200, { photo: photo(11) })
  await settle()
  assert.equal(sendingStrip(p).textContent, 'All 3 photos are in')
})

test('the screen stays on while photos go, and only then', async () => {
  const locks = []
  const navigator = { wakeLock: { async request(kind) {
    const lock = { kind, held: true, addEventListener(_name, callback) { this.gone = callback }, async release() { this.held = false; this.gone() } }
    locks.push(lock)
    return lock
  } } }
  const f = framePage('/photos', { env: { navigator } })
  const { p } = f
  await settle()
  assert.equal(locks.length, 0)
  pickFiles(p, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settle()
  assert.equal(locks.length, 1)
  p.uploads[0].respond(200, { photo: photo(11) })
  await settle()
  assert.equal(locks.length, 1, 'the same one for the next photo')
  assert.equal(locks[0].held, true)
  p.document.visibilityState = 'hidden'
  await locks[0].release() // The browser takes it back.
  p.event('visibilitychange')
  await settle()
  p.document.visibilityState = 'visible'
  p.event('visibilitychange')
  await settle()
  assert.equal(locks.length, 2, 'asked for again')
  p.uploads[1].respond(200, { photo: photo(12) })
  await settle()
  p.tick(1_000)
  await settle()
  assert.equal(locks[1].held, false)
})

test('after the phone was locked it goes on by itself, and says so for a moment', async () => {
  const f = framePage('/photos', { on: address => address.startsWith('/api/photos/receipt/') ? { received: false } : undefined })
  const { p } = f
  await settle()
  pickFiles(p, ['a', 'b', 'c'].map(name => synthFile(name + '.jpg')))
  await settle()
  p.document.visibilityState = 'hidden'
  p.event('visibilitychange')
  p.uploads[0].fail()
  await settle()
  assert.equal(p.uploads.length, 1, 'nothing goes in the dark after a cut')
  p.advance(600_000)
  p.document.visibilityState = 'visible'
  p.event('visibilitychange')
  await settle()
  assert.equal(p.uploads.length, 2)
  assert.equal(sendingStrip(p).textContent, 'Continuing · 0 of 3 are in')
  assert.match(sendingList(p).textContent, /Continuing where it stopped\. Keep Hafa TV open until they’re all in\./)
  p.advance(10_000)
  p.tick(10_000)
  assert.equal(sendingStrip(p).textContent, '0 of 3 are in')
  for (const index of [1, 2, 3]) {
    p.uploads[index].respond(200, { photo: photo(10 + index) })
    await settle()
  }
  assert.equal(sendingStrip(p).textContent, 'All 3 photos are in')
})

test('the page of photos opens by itself for more than one, never over something else, and closing it stops nothing', async () => {
  const f = framePage('/photos')
  const { p } = f
  const list = () => p.dialog.open && p.dialog.querySelector('.upload-results-panel')
  await settle()
  pickFiles(p, [synthFile('one.jpg')])
  await settle()
  assert.ok(!list(), 'one photo needs no page')
  p.uploads[0].respond(200, { photo: photo(11) })
  await settle()
  pickFiles(p, ['a', 'b', 'c'].map(name => synthFile(name + '.jpg')))
  await settle()
  assert.ok(list())
  assert.match(list().textContent, /^Adding 3 photos0 of 3 are inKeep Hafa TV open until they’re all in\./)
  assert.doesNotMatch(list().textContent, /\.jpg/, 'a phone’s names say nothing')
  p.dialog.fire('cancel')
  await settle()
  assert.ok(!list())
  p.uploads[1].respond(200, { photo: photo(12) })
  await settle()
  assert.equal(p.uploads.length, 3)
  assert.equal(sendingStrip(p).textContent, '1 of 3 are in')
  p.buttonByKey('photo-filter').fire('click')
  await settle()
  pickFiles(p, [synthFile('d.jpg')])
  await settle()
  assert.ok(p.dialog.open)
  assert.ok(!list(), 'the sheet that was open stays')
  assert.equal(sendingStrip(p).textContent, '1 of 4 are in')
})

test('it says how long it still takes once a few have gone', async () => {
  const f = framePage('/photos')
  const { p } = f
  await settle()
  pickFiles(p, Array.from({ length: 63 }, (_, index) => synthFile(index + '.jpg')))
  await settle()
  for (let index = 0; index < 3; index++) {
    assert.doesNotMatch(sendingList(p).textContent, / left\./)
    p.advance(4000)
    p.uploads[index].respond(200, { photo: photo(10 + index) })
    await settle()
  }
  assert.match(sendingList(p).textContent, /3 of 63 are inAbout 4 minutes left\./)
})

test('photos can be dropped on the page', async () => {
  const f = framePage('/photos')
  const { p } = f
  await settle()
  assert.equal(p.event('dragover', { dataTransfer: { types: ['text/plain'] } }), false, 'only files')
  assert.equal(p.event('dragover', { dataTransfer: { types: ['Files'] } }), true)
  assert.equal(p.event('drop', { dataTransfer: { types: ['Files'], files: [synthFile('a.jpg'), synthFile('b.jpg')] } }), true)
  await settle()
  assert.equal(sendingStrip(p).textContent, '0 of 2 are in')
})

test('photos that were deleted before say so, and one tap brings them back', async () => {
  const deleted = [{ ...photo(21, 'deleted'), added: 0, daysLeft: 20 }, { ...photo(22, 'deleted'), added: 0, daysLeft: 20 }]
  const f = photoTools([{ ...photo(1), added: 1 }, ...deleted.map(item => ({ ...item, was: 'shown' }))])
  const { screen: p } = f
  await settle()
  pickFiles(p, [synthFile('a.jpg'), synthFile('b.jpg'), synthFile('c.jpg')])
  await settle()
  for (const item of [photo(1), ...deleted]) {
    assert.equal(p.uploads.at(-1).headers['Hafa-Deleted'], 'ask')
    p.uploads.at(-1).respond(200, { photo: { id: item.id, state: item.state } })
    await settle()
  }
  assert.equal(sendingStrip(p).textContent, '1 of 3 are in · 2 deleted before')
  assert.equal(sendingStrip(p).dataset.tone, 'done')
  assert.match(sendingList(p).textContent, /2 photos were deleted before, so they aren’t on Hafa TV\./)
  assert.deepEqual(uploadRows(p).map(row => row.dataset.state), ['done', 'out', 'out'])
  p.button('Bring them back').fire('click')
  await settle()
  assert.deepEqual(deleted.map(({ id }) => f.library.get(id).state), ['shown', 'shown'])
  assert.equal(sendingStrip(p).textContent, 'All 3 photos are in')
})

test('one photo that was deleted before has the offer in the line at the bottom', async () => {
  const item = { ...photo(21, 'deleted'), added: 0, daysLeft: 20, was: 'shown' }
  const f = photoTools([{ ...photo(1), added: 1 }, item])
  const { screen: p } = f
  await settle()
  pickFiles(p, [synthFile('a.jpg')])
  await settle()
  p.uploads[0].respond(200, { photo: { id: item.id, state: 'deleted' } })
  await settle()
  assert.match(toastWords(p), /This photo was deleted before, so it isn’t on Hafa TV\./)
  assert.equal(sendingStrip(p).hidden, true)
  p.button('Bring it back').fire('click')
  await settle()
  assert.equal(f.library.get(item.id).state, 'shown')
})

test('what was added together: the newest photo’s sender, without long breaks, and not from the family’s own library', () => {
  const lastAdded = runInNewContext(pageFile('rights') + pageFile('dates') + 'const newestFirst = 0;' +
    pageFile('photos-page').replace(/export function photosScreen[\s\S]*/, '') + ';lastAdded', { Intl })
  const now = 1_800_000_000_000
  const minutes = 60_000
  const at = (ago, more) => ({ id: String(ago), added: now - ago * minutes, addedBy: 'Test tablet', ...more })
  const batch = (...photos) => {
    const found = lastAdded(photos, now)
    return found && [found.photos.map(({ id }) => id).join(' '), found.mine, found.by]
  }
  assert.equal(batch(), null)
  assert.deepEqual(batch(at(30), at(5), at(1, { mine: true, addedBy: 'Test owner' }), at(70)), ['1', true, 'Test owner'])
  assert.deepEqual(batch(at(30), at(5), at(8, { mine: true }), at(70)), ['5 30', false, 'Test tablet'])
  assert.deepEqual(batch(at(1, { fromLibrary: true }), at(5)), ['5', false, 'Test tablet'])
  assert.equal(batch(at(8 * 24 * 60)), null, 'a week later nobody looks for it here')
})

test('Just added is the first thing in the library, shows only those, and takes them all out again with Undo', async () => {
  const mine = index => ({ ...photo(index), added: Date.now() - index * 1000, mine: true, addedBy: 'Test owner' })
  const f = photoTools([mine(1), mine(2), mine(3), { ...photo(4), added: Date.now() - 86_400_000 * 3, addedBy: 'Test tablet' }])
  const { screen: p } = f
  await settle()
  const card = () => p.buttonByKey('just-added')
  assert.match(card().textContent, /^Just added(Today|Yesterday), 3 photos from you$/)
  card().fire('click')
  await settle()
  assert.equal(card().hidden, true)
  assert.match(photoCountText(p), /3 photos from you$/)
  p.button('Delete all').fire('click')
  await settle()
  const sure = p.dialog.open && p.dialog.querySelectorAll('button').find(item => /^Delete/.test(item.textContent))
  if (sure) sure.fire('click')
  await settle()
  assert.deepEqual([1, 2, 3, 4].map(index => f.library.get(photo(index).id).state), ['deleted', 'deleted', 'deleted', 'shown'])
  assert.equal(photoCountText(p), 'They’re in Recently deleted now.')
  p.button('Undo').fire('click')
  await settle()
  assert.deepEqual([1, 2, 3].map(index => f.library.get(photo(index).id).state), ['shown', 'shown', 'shown'])
  p.button('All photos').fire('click')
  await settle()
  assert.equal(card().hidden, false)
})

test('a photo that couldn’t be sent shows a small drawn copy, never the file itself, and that goes with the list', async () => {
  const made = []
  const gone = []
  let opens = true
  class FakeURL extends URL {
    static createObjectURL(blob) { made.push(blob); return 'blob:' + made.length }
    static revokeObjectURL(url) { gone.push(url) }
  }
  const env = {
    URL: FakeURL,
    IntersectionObserver: class {
      constructor(callback) { this.callback = callback }
      observe(target) { queueMicrotask(() => this.callback([{ target, isIntersecting: true }])) }
      unobserve() {}
    },
    createImageBitmap: async () => { if (!opens) throw Error('damaged'); return { width: 40, height: 30, close() {} } }
  }
  const { screen } = gallery([], { env })
  const create = screen.document.createElement
  screen.document.createElement = tag => Object.assign(create(tag), tag === 'canvas' && {
    getContext: () => ({ drawImage() {} }), toBlob(done, type) { done({ drawn: true, type }) }
  })
  await settled()
  const files = [synthFile('a.jpg'), synthFile('b.svg', 1000, 'image/svg+xml'), synthFile('c', 1000, ''), synthFile('d.html', 1000, 'text/html')]
  pickFiles(screen, files.map(file => ({ ...file, slice() {} })))
  await settled()
  for (let index = 0; index < 4; index++) {
    screen.uploads[index].respond(415, { error: 'unsupported-photo' })
    await settled()
  }
  const images = () => uploadRows(screen).map(row => row.querySelector('img')?.src)
  images()
  await settled()
  assert.deepEqual(images(), ['blob:1', undefined, undefined, undefined])
  assert.deepEqual(made, [{ drawn: true, type: 'image/jpeg' }])
  assert.equal(uploadRows(screen).every(row => row.querySelector('img') || row.querySelector('svg')), true, 'the others have the plain sign')

  screen.dialog.open = false
  screen.dialog.fire('close')
  assert.deepEqual(gone, ['blob:1'])
  assert.equal(screen.dialog.querySelectorAll('li').length, 0, 'a closed list keeps no lines')

  opens = false
  images()
  await settled()
  assert.deepEqual(images(), [undefined, undefined, undefined, undefined])
  assert.ok(uploadRows(screen)[0].querySelector('svg'))
})

test('a batch that is told to slow down waits as long as Hafa TV says, and the photo goes in after', async () => {
  const { screen } = gallery([])
  await settled()
  pickFiles(screen, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settled()
  screen.uploads[0].respond(429, { error: 'slow-down' }, { 'Retry-After': '37' })
  await settled()
  assert.equal(sendingStrip(screen).textContent, 'Waiting to send · 0 of 2 are in')
  screen.tick(2000)
  await settled()
  assert.equal(screen.uploads.length, 1)
  screen.tick(37_000)
  await settled()
  assert.equal(screen.uploads.length, 2)
  assert.equal(screen.uploads[1].path, screen.uploads[0].path)
  screen.uploads[1].respond(200, { photo: photo(1) })
  await settled()
  screen.uploads[2].respond(200, { photo: photo(2) })
  await settled()
  assert.equal(sendingStrip(screen).textContent, 'Both photos are in')
})

function albumBatch({ add, role = owner, receipt } = {}) {
  const album = { id: albumId(1), name: 'Lantern walk' }
  const parts = []
  const f = framePage('/photos', { role, on(address, data) {
    if (address.startsWith('/api/photos/receipt/') && receipt) return receipt(address.split('/').at(-1))
    if (address !== '/api/albums/' + album.id + '/photos') return
    const answer = add?.(data.add, parts)
    if (answer) return answer
    parts.push(data.add)
    return { albums: [], choice: { mode: 'all', version: 1 }, ignored: 0, changed: data.add }
  } })
  return { ...f, album, parts, async send(count) {
    await settle()
    f.p.world.addPhotos({ album })
    await settle()
    pickFiles(f.p, Array.from({ length: count }, (_, index) => synthFile(index + '.jpg')))
    await settle()
  }, async arrive(from, to) {
    for (let index = from; index < to; index++) {
      f.p.uploads[index].respond(200, { photo: photo(100 + index) })
      await settle()
    }
  } }
}

test('an album gets its photos in parts along the way, and a part that has to wait goes in after', async () => {
  let refusals = 1
  const f = albumBatch({ add: (_ids, parts) => parts.length === 1 && refusals-- > 0 ? { status: 429, error: 'slow-down', retryAfter: 20 } : null })
  await f.send(60)
  await f.arrive(0, 24)
  assert.deepEqual(f.parts.map(part => part.length), [])
  await f.arrive(24, 25)
  assert.deepEqual(f.parts.map(part => part.length), [25])
  await f.arrive(25, 50)
  assert.deepEqual(f.parts.map(part => part.length), [25])
  assert.equal(f.p.uploads.length, 50)
  f.p.tick(20_000)
  await settle()
  assert.deepEqual(f.parts.map(part => part.length), [25, 25])
  await f.arrive(50, 60)
  assert.deepEqual(f.parts.map(part => part.length), [25, 25, 10])
  assert.equal(new Set(f.parts.flat()).size, 60)
  assert.equal(sendingStrip(f.p).textContent, 'All 60 photos are in')
  assert.match(sendingList(f.p).textContent, /60 photos added to Lantern walk\./)
})

test('photos are only said to be in the album once they are, also when somebody may not change albums any more', async () => {
  const f = albumBatch({ add() { f.p.setAccess('member', 'uploads'); return { status: 403, error: 'access-denied', access: accessLine({ role: 'member', rights: ['uploads'] }) } } })
  await f.send(2)
  await f.arrive(0, 1)
  assert.doesNotMatch(sendingList(f.p).textContent, /Added to|added to/)
  await f.arrive(1, 2)
  assert.equal(sendingStrip(f.p).textContent, 'Both photos are in · 2 not in the album')
  assert.equal(sendingStrip(f.p).dataset.tone, 'problem')
  const text = sendingList(f.p).textContent
  assert.match(text, /Both photos are in\.2 photos aren’t in the album\. You can’t change albums any more\. Ask somebody who can to put them in\./)
  assert.doesNotMatch(text, /Added to|added to/)
})

test('a photo that was deleted before it got into the album isn’t said to be in it', async () => {
  const f = albumBatch({ add: () => ({ albums: [], choice: { mode: 'all', version: 1 }, ignored: 1, changed: [] }),
    receipt: () => ({ photo: { ...photo(100), state: 'deleted' } }) })
  await f.send(1)
  await f.arrive(0, 1)
  assert.doesNotMatch(toastWords(f.p), /added to/)
  assert.match(toastWords(f.p), /It has since been deleted\./)
})

const realFile = (name, text) => new File([text], name, { type: 'image/jpeg' })
async function sentBefore(files, arrived) {
  const storage = new Map()
  const received = new Map()
  const receipt = id => received.get(id) ?? { received: false }
  const before = gallery([], { storage, receipt })
  await settled()
  pickFiles(before.screen, files)
  await settled()
  for (let index = 0; index < arrived; index++) {
    received.set(before.screen.uploads[index].path.split('/').at(-1), { photo: photo(index + 1) })
    before.screen.uploads[index].respond(200, { photo: photo(index + 1) })
    await settled()
  }
  await until(() => JSON.parse(storage.get('hafa-control:photos:owner:uploads')).filter(row => row.mark).length >= arrived)
  const after = gallery(Array.from({ length: arrived }, (_, index) => photo(index + 1)), { storage, receipt })
  await settled()
  return { ...after, storage, received }
}

test('the same photos under other names after a reload leave no lines behind', async () => {
  const texts = ['aaaa', 'bbbbb', 'cccccc', 'ddddddd', 'eeeeeeee']
  const { screen } = await sentBefore(texts.map((text, index) => realFile('IMG_' + index + '.jpg', text)), 2)
  assert.equal(sendingStrip(screen).textContent, '2 of 5 are in · Choose them again')
  pickFiles(screen, texts.map((text, index) => realFile('image-' + index + 'x.jpg', text)))
  await until(() => screen.uploads.length)
  for (let index = 0; index < 3; index++) {
    screen.uploads[index].respond(200, { photo: photo(index + 11) })
    await settled()
  }
  assert.equal(screen.uploads.length, 3)
  assert.equal(sendingStrip(screen).textContent, 'All 5 photos are in')
})

test('another photo with the name of one that is in gets a line of its own', async () => {
  const { screen } = await sentBefore([realFile('image.jpg', 'aaaa'), realFile('other.jpg', 'bbbbb')], 1)
  assert.equal(sendingStrip(screen).textContent, '1 of 2 are in · Choose them again')
  pickFiles(screen, [realFile('image.jpg', 'a different one'), realFile('other.jpg', 'bbbbb')])
  await until(() => screen.uploads.length)
  assert.equal(sendingStrip(screen).textContent, '1 of 3 are in')
  screen.uploads[0].respond(200, { photo: photo(11) })
  await settled()
  screen.uploads[1].respond(200, { photo: photo(12) })
  await settled()
  assert.equal(sendingStrip(screen).textContent, 'All 3 photos are in')
})

test('a photo from before a reload that only Hafa TV can recognise is counted once', async () => {
  const { screen } = await sentBefore([realFile('a.jpg', 'aaaa'), realFile('b.jpg', 'bbbbb')], 1)
  pickFiles(screen, [realFile('x.jpg', 'made anew'), realFile('b.jpg', 'bbbbb')])
  await until(() => screen.uploads.length)
  screen.uploads[0].respond(200, { photo: photo(1) }) // The same picture.
  await settled()
  screen.uploads[1].respond(200, { photo: photo(12) })
  await settled()
  assert.equal(sendingStrip(screen).textContent, 'Both photos are in')
})

test('when nothing goes by itself any more it says so, with a way to try again', async () => {
  const { screen } = gallery([])
  await settled()
  pickFiles(screen, [synthFile('a.jpg'), synthFile('b.jpg'), synthFile('c.jpg')])
  await settled()
  for (let round = 0; round < 40; round++) {
    const open = screen.uploads.find(upload => !upload.done)
    if (!open) {
      const sent = screen.uploads.length
      await goOn(screen)
      await settled()
      if (screen.uploads.length === sent) break
      continue
    }
    open.done = true
    open.respond(503, { error: 'converter-unavailable' })
    await settled()
  }
  assert.equal(screen.uploads.length, 12)
  assert.equal(sendingStrip(screen).textContent, '0 of 3 are in · 3 couldn’t be sent')
  assert.doesNotMatch(sendingList(screen).textContent, /by itself/)
  screen.button('Try all again').fire('click')
  await settled()
  assert.equal(screen.uploads.length, 13)
})

// The locks of one browser, for several tabs.
function sharedLocks() {
  let holder = null
  return {
    async query() { return { held: holder ? [{ name: holder.name }] : [] } },
    request(name, { ifAvailable, steal }, callback) {
      const turn = { name }
      if (holder && ifAvailable) return Promise.resolve(callback(null))
      if (steal) holder?.lose(Object.assign(Error('stolen'), { name: 'AbortError' }))
      holder = turn
      const lost = new Promise((_resolve, reject) => { turn.lose = reject })
      const held = Promise.resolve(callback({ name })).finally(() => { if (holder === turn) holder = null })
      return Promise.race([held, lost])
    }
  }
}

test('the tab that sends keeps the list for later, also with an idle one open', async () => {
  const locks = sharedLocks()
  const storage = new Map()
  const tab = () => gallery([], { env: { navigator: { locks } }, storage: { // A tab's own things, and what all of them share.
    own: new Map(),
    side(key) { return key.startsWith('kept:') ? storage : this.own },
    get(key) { return this.side(key).get(key) }, set(key, value) { this.side(key).set(key, value) },
    has(key) { return this.side(key).has(key) }, delete(key) { this.side(key).delete(key) }, keys() { return this.own.keys() }
  } })
  const kept = () => JSON.parse(storage.get('kept:hafa-control:photos:owner:uploads') ?? '[]').length
  tab()
  await settled()
  const { screen } = tab()
  await settled()
  pickFiles(screen, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settled()
  assert.equal(kept(), 2)
  const third = tab().screen
  await settled()
  assert.equal(sendingStrip(third).hidden, true, 'nobody else takes it over meanwhile')
  pickFiles(third, [synthFile('c.jpg'), synthFile('d.jpg'), synthFile('e.jpg')])
  await settled()
  assert.equal(kept(), 3)
  screen.uploads[0].respond(200, { photo: photo(1) })
  await settled()
  assert.equal(kept(), 3, 'the one that sent before lets go')
})

test('after a reload nothing is said to be added before Hafa TV says so', async () => {
  const rows = ['a', 'b'].map((letter, index) => ({ id: letter.repeat(32), phase: 'received', size: 5, called: '1', mark: letter.repeat(32), receipt: { photo: { id: photo(index + 1).id, state: 'shown' } } }))
  const answers = Promise.withResolvers()
  const { screen } = gallery([], { storage: new Map([['hafa-control:photos:owner:uploads', JSON.stringify(rows)]]),
    receipt: id => answers.promise.then(() => id[0] === 'a' ? { photo: photo(1) } : { received: false }) })
  await settled()
  assert.equal(sendingStrip(screen).textContent, 'Checking what arrived…')
  assert.doesNotMatch(sendingList(screen).textContent, /Added|are in/)
  answers.resolve()
  await settled()
  assert.equal(sendingStrip(screen).textContent, '1 of 2 are in · Choose them again')
  assert.match(uploadRows(screen)[0].textContent, /Added/)
})

test('a photo whose answer got lost is known by what’s in it all the same', async () => {
  const received = new Map()
  const { screen } = gallery([], { receipt: id => received.get(id) ?? { received: false } })
  await settled()
  pickFiles(screen, [realFile('a.jpg', 'aaaa'), realFile('b.jpg', 'bbbbb')])
  await settled()
  received.set(screen.uploads[0].path.split('/').at(-1), { photo: photo(1) })
  screen.uploads[0].fail()
  await settled()
  screen.tick(3000)
  await settled()
  screen.uploads.at(-1).respond(200, { photo: photo(2) })
  await settled()
  screen.tick(3000)
  await settled()
  await until(() => JSON.parse(screen.storage.get('hafa-control:photos:owner:uploads')).every(row => row.mark))
  assert.equal(sendingStrip(screen).textContent, 'Both photos are in')
})

test('somebody who was removed while photos went sees the same as anywhere else', async () => {
  const f = framePage('/photos')
  await settle()
  pickFiles(f.p, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settle()
  f.gone = true
  const sessions = () => f.p.calls.filter(call => call.path === '/api/session').length
  const before = sessions()
  f.p.uploads[0].respond(403, { error: 'access-denied' })
  await settle()
  assert.ok(sessions() > before)
  assert.equal(f.p.uploads.length, 1)
  assert.equal(sendingStrip(f.p), undefined)
  assert.notEqual(f.heading(), 'Photos')
})

// What TV says, as the whole screen or on the left of another one: the words, or what's on its picture.
const besideWords = p => {
  const card = p.main.querySelectorAll('.tv-now')[0]
  assert.ok(card && !card.parentElement.hidden, 'TV is there to see')
  assert.equal(card.parentElement.classes.has('is-beside'), p.location.pathname !== '/')
  const [name, line, badge] = ['.tv-now-name', '.tv-now-line', '.live-badge'].map(what => card.querySelectorAll(what)[0])
  return name.textContent + line.textContent + (card.querySelectorAll('.live')[0].hidden ? '' : badge.textContent)
}

test('TV and the left side say the same about the TV, also right after opening, and never a green that isn’t known', async () => {
  const controls = 'The TV controls aren’t working right now. Photos and messages still work.'
  const cases = [
    [{ reading: readingOf('off'), keys: ['powerOn'], live: false }, 'The TV is off', ''],
    [{ reading: readingOf('app', 'Netflix'), live: false }, 'Netflix', ''],
    [{ reading: { on: 'unreachable', app: null, age: null }, live: false, keys: [] }, 'Can’t reach the TV', 'Check that the TV is plugged in. This page keeps trying.'],
    [null, 'Can’t see the TV right now', controls]
  ]
  for (const [state, title, line] of cases) {
    const on = (address, data, home) => {
      if (address !== '/api/tv') return
      return state ? { available: true, stateAge: 0, state: { ...home.tv, ...state } } : { available: false, state: null }
    }
    for (const path of ['/', '/settings', '/photos', '/devices']) {
      const f = homePage({ path, on, env: { laptop: true } }) // The photo page's own report is new.
      await f.settle()
      assert.equal(besideWords(f.p), title + line, path)
      if (path === '/') assert.deepEqual([f.title(), f.line(), f.badge()], [title, line, ''])
    }
  }
})

test('the left side hears within two seconds that the TV went off, on a screen that doesn’t ask about the TV itself', async () => {
  const f = homePage({ path: '/devices', env: { laptop: true } })
  await f.settle()
  assert.match(besideWords(f.p), /On the TV now/)
  f.tv = { ...f.tv, reading: readingOf('off'), live: false, keys: [] }
  await f.p.pass(2000)
  await f.settle()
  assert.match(besideWords(f.p), /The TV is off/)
})

test('a laptop asks for the picture no more often than it did, and far less away from home, and for the TV as often as TV does', async () => {
  for (const [place, most] of [['home', 11], ['away', 3]]) {
    for (const path of ['/photos', '/devices']) {
      const f = homePage({ path, role: { ...owner, place }, env: { laptop: true } })
      await f.settle()
      assert.match(besideWords(f.p), /On the TV now/)
      f.p.calls.length = 0
      await f.p.pass(20_000)
      assert.ok(f.asked('/api/tv') >= 8 && f.asked('/api/tv') <= 11, 'TV: ' + f.asked('/api/tv'))
      assert.ok(f.asked('/api/now') >= 1 && f.asked('/api/now') <= most, place + path + ' ' + f.asked('/api/now'))
      assert.match(besideWords(f.p), /On the TV now/, 'and it doesn’t come and go in between')
      f.tv = { ...f.tv, reading: readingOf('off'), live: false }
      await f.p.pass(20_000)
      const off = besideWords(f.p)
      assert.match(off, /The TV is off/)
      await f.p.pass(12_000)
      assert.equal(besideWords(f.p), off)
    }
  }
})

test('a fresh page on a laptop says nothing about the TV until it knows', async () => {
  for (const path of ['/', '/tv', '/photos', '/devices']) {
    let answer
    const held = new Promise(resolve => { answer = resolve })
    const f = homePage({ path, env: { laptop: true }, on: (address, _data, _f, { inNow } = {}) => address === '/api/tv' && !inNow && !answer.done ? held : undefined })
    f.tv = { ...f.tv, reading: readingOf('off'), live: false }
    const seen = new Set()
    for (let look = 0; look < 12; look++) {
      await setImmediate()
      seen.add(besideWords(f.p))
      if (look === 6) {
        answer.done = true
        answer({ available: true, stateAge: 0, state: structuredClone(f.tv) })
      }
    }
    await f.settle()
    seen.add(besideWords(f.p))
    assert.deepEqual([...seen].filter(text => text && !/^The TV is off/.test(text)), [], path)
    assert.match(besideWords(f.p), /The TV is off/, path)
  }
})

test('after a laptop slept, nothing is on now until the first answer', async () => {
  for (const path of ['/', '/photos', '/devices']) {
    let asleep = 0
    let held = null
    const f = homePage({ path, env: { laptop: true }, on: address => held && ['/api/now', '/api/tv'].includes(address) ? held : undefined })
    f.p.world.Date = class extends Date { static now() { return super.now() + asleep } }
    await f.start()
    await f.p.pass(2000)
    assert.match(besideWords(f.p), /On the TV now/)
    // The page's own clock stands still meanwhile, as on a Mac.
    asleep = 600_000
    held = new Promise(() => {})
    f.p.event('visibilitychange', {})
    assert.doesNotMatch(besideWords(f.p), /On the TV now/, path)
    if (path === '/') assert.equal(f.badge(), '')
    await f.p.pass(4000)
    assert.doesNotMatch(besideWords(f.p), /On the TV now/, path)
  }
})

test('back after no connection, TV says at once what’s known, not that nobody answers', async () => {
  for (const path of ['/settings', '/devices', '/photos']) {
    const navigator = { onLine: true }
    const f = homePage({ path, env: { navigator }, on: () => { if (!navigator.onLine) throw new TypeError('Failed to fetch') } })
    await f.start?.call(null).catch(() => {})
    await f.settle()
    navigator.onLine = false
    f.p.event('offline')
    await f.settle()
    navigator.onLine = true
    f.p.event('online')
    await f.p.pass(3000)
    f.p.tab('/')
    assert.doesNotMatch(f.p.main.textContent, /No connection/, path)
    await f.settle()
    assert.doesNotMatch(f.p.main.textContent, /No connection/, path)
  }
})

test('after a restart of Hafa TV the line about it goes with the next answer', async () => {
  let down = false
  const f = homePage({ on: address => { if (down && address === '/api/settings') throw new TypeError('Failed to fetch') } })
  await f.start()
  const strips = () => f.p.document.body.querySelectorAll('.strip').map(item => item.textContent).filter(Boolean)
  down = true
  for (let second = 0; second < 12 && !strips().length; second++) await f.p.pass(1000)
  const asked = f.asked('/api/settings')
  assert.ok(asked > 1)
  await f.p.pass(2100)
  assert.deepEqual(strips(), [], 'something else was answered since')
  assert.ok(f.asked('/api/settings') > asked, 'and it asks again soon')
  down = false
  await f.p.pass(1100)
  assert.deepEqual(strips(), [])
})

test('Photos and an album take the badge off the photo the moment the connection is gone', async () => {
  const beach = { id: 'a'.repeat(32), name: 'Beach' }
  for (const path of ['/photos', '/albums#album=' + beach.id]) {
    const navigator = { onLine: true }
    const f = framePage(path, {
      photos: [{ ...photo(1), onTV: true, albums: [beach.id], plays: true }, photo(2)], albums: [{ ...beach, onTv: false, version: 1, photos: 1 }],
      env: { navigator }, on: () => { if (!navigator.onLine) throw new TypeError('Failed to fetch') }
    })
    await settle()
    assert.match(f.p.main.textContent, /On the TV/, path)
    navigator.onLine = false
    f.p.event('offline')
    await setImmediate()
    assert.doesNotMatch(f.p.main.textContent, /On the TV/, path)
    navigator.onLine = true
    f.p.event('online')
    await f.p.pass(3000)
    assert.match(f.p.main.textContent, /On the TV/, path)
  }
})

test('over a sheet, what’s said is in one column, so nothing lies on top of something else', async () => {
  const navigator = { onLine: true }
  const f = homePage({ path: '/settings', env: { navigator, repeats: true }, on: () => { if (!navigator.onLine) throw new TypeError('Failed to fetch') } })
  await f.start()
  await f.tap(f.key('open-theme'))
  navigator.onLine = false
  f.p.dialog.querySelectorAll('button').find(item => item.dataset.control === 'tv-theme:none').fire('click')
  f.p.event('offline')
  await f.p.pass(700)
  await settle()
  const [column] = f.p.dialog.querySelectorAll('.sheet-says')
  assert.deepEqual(column.querySelectorAll('.strip').map(item => item.textContent).sort(), ['No connection. Check the Wi-Fi.', 'Trying again…'])
  assert.match(pageStyle('base'), /\.sheet-says \{[^}]*display: grid/)
  assert.match(pageStyle('base'), /\.sheet-says > [^{]*\{ position: static;/)
  // Out of the sheet the strip comes first again: the page gives the second line its place by that.
  f.p.tab('/photos')
  assert.equal(f.p.dialog.open, false)
  const lines = f.p.document.body.children.filter(item => /^strip/.test(item.className ?? '')).map(item => item.textContent)
  assert.deepEqual(lines, ['No connection. Check the Wi-Fi.', 'Trying again…'])
})

test('a tap right after going back to Games counts, and a button that has just come up there looks it', async () => {
  const f = await openGames()
  await f.screen.pass(1000)
  f.screen.tab('/photos')
  await settle()
  await f.screen.pass(3000)
  f.screen.tab('/games')
  await settle()
  f.screen.advance(50)
  const card = f.screen.main.querySelectorAll('button').find(item => /^games-choose:/.test(item.dataset.control ?? '') && item.getAttribute('aria-pressed') !== 'true')
  press(card)
  await settle()
  assert.equal(f.writes().length, 1)
})

test('Games: a game picked in a hurry counts before Play does, and Play never starts another one than was picked', async () => {
  const quick = async wait => {
    const f = await openGames() // The cards have just come up.
    f.screen.advance(wait)
    press(f.get('games-choose:draw'))
    await settle()
    return f
  }
  for (const wait of [260, 350, 590]) {
    const f = await quick(wait)
    assert.deepEqual([chosenCard(f), f.said()], [['draw'], ''], `${wait} ms`)
  }

  // Sooner than that it may be a finger that was on its way to something else. The page says so, and Play says what it plays.
  const f = await quick(200)
  await inRoom(f, 3)
  assert.deepEqual([chosenCard(f), f.said()], [['match'], 'Too quick. Tap Draw and Guess again.'])
  const started = () => f.games.room.status === 'playing'
  await f.tap(f.get('games-start'))
  assert.deepEqual([started(), f.said()], [false, 'Tap again to play Picture Match-Up.'])
  await f.tap(f.get('games-choose:draw'))
  await f.tap(f.get('games-start'))
  assert.deepEqual([started(), f.games.chosen], [true, 'draw'])
})

test('one button may count sooner than the others, and only its second tap waits', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()
  const guard = p.world.createButtonGuard({ main: p.main })
  const tapped = []
  let quick = true
  const make = (name, more) => {
    const control = p.document.createElement('button')
    p.main.append(control)
    return guard.register(control, { key: name, onActivate: () => tapped.push(name), ...more })
  }
  const [usual, sooner] = [make('usual'), make('sooner', { stillMs: () => quick ? 250 : 600 })]
  const both = () => { usual.fire('click'); sooner.fire('click') }
  p.advance(249)
  both()
  assert.deepEqual(tapped, [])
  p.advance(1)
  both()
  assert.deepEqual(tapped, ['sooner'])
  p.advance(100)
  sooner.fire('click')
  assert.deepEqual(tapped, ['sooner'], 'the second tap of a double tap')
  quick = false
  p.advance(300)
  sooner.fire('click')
  assert.deepEqual(tapped, ['sooner'], 'it does something else now, so it waits as long as the others')
  guard.stop()
})

test('a slow press counts: the button is drawn smaller under the finger, and that is no move', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()
  const guard = p.world.createButtonGuard({ main: p.main })
  let tapped = 0
  const control = p.document.createElement('button')
  let place = { left: 20, top: 400, width: 350, height: 56 }
  control.getBoundingClientRect = () => ({ ...place })
  p.main.append(control)
  guard.register(control, { key: 'wide', onActivate: () => { tapped += 1 } })
  const press = during => {
    guard.syncAll()
    p.advance(1000)
    p.document.body.fire('pointerdown', { target: { closest: () => control } })
    const before = place
    place = during(place)
    p.advance(700)
    control.fire('click')
    p.document.body.fire('pointerup', {})
    place = before
  }
  press(at => ({ left: at.left + 5.25, top: at.top + 0.84, width: at.width * 0.97, height: at.height * 0.97 }))
  assert.equal(tapped, 1)
  place = { left: 20, top: 100, width: 350, height: 200 }
  press(at => ({ left: at.left + 5.25, top: at.top + 3, width: at.width * 0.97, height: at.height * 0.97 }))
  assert.equal(tapped, 2, 'a high one too')
  press(at => ({ ...at, left: at.left + 50, width: at.width - 100 }))
  assert.equal(tapped, 2, 'one that gets much narrower around its middle has changed for another reason, so it waits')
  press(at => ({ ...at, top: at.top + 60 }))
  assert.equal(tapped, 2, 'one that really moved away still waits')
  guard.stop()
})

test('the app that’s on is marked, and one that left this TV keeps its place and says so', async () => {
  const f = homePage({ reading: readingOf('app', 'Netflix'), actions: ['return', 'YouTube', 'Netflix'], keys: ['powerOff', 'home', 'back', 'input'] })
  await f.start()
  await f.tap(f.key('open-apps'))
  assert.equal(f.key('tv-app:Netflix').textContent, 'NetflixOn now')
  assert.equal(f.key('tv-app:YouTube').textContent, 'YouTube')
  f.tv = { ...f.tv, actions: ['return', 'Netflix'] }
  await f.p.pass(2000)
  const gone = f.key('tv-app:YouTube')
  assert.equal(gone.textContent, 'YouTubeNot on this TV now')
  await f.tap(gone)
  assert.equal(f.asked('/api/tv/open'), 0)
  assert.match(pageStyle('base'), /\[aria-checked="mixed"\] > \.switch::after \{ visibility: visible;/, 'and a switch that’s partly on shows its knob')
})

test('a day whose photos all left the list has no heading, and its room stays until somebody comes back', async () => {
  const later = { ...photo(2), added: Date.UTC(2027, 1, 9) }
  const f = photoTools([photo(1), later])
  await f.settle()
  const lines = () => f.screen.main.querySelectorAll('.photo-group-line').map(line => /photo-group-gone/.test([line.className, ...line.classes].join(' ')))
  assert.deepEqual(lines(), [false, false])
  f.library.delete(later.id)
  await f.screen.pass(3000)
  await f.settle()
  assert.deepEqual(lines(), [true, false])
})

test('somebody who can’t control the TV hears from the server whether the photos are on', async () => {
  const member = { ...tablet, state: 'active', rights: ['uploads'] }
  for (const [showing, badge, title] of [
    [true, 'On the TV now', ''], [undefined, 'On the TV now', ''],
    [false, 'Seen a moment ago', ''], [null, '', 'Can’t see the TV right now']
  ]) {
    const f = homePage({ role: member, on: (address, data, home) => address === '/api/now' ? nowOnTv({ ...home.now, showing }) : undefined })
    await f.start()
    assert.deepEqual([f.title(), f.badge()], [title, badge], String(showing))
    assert.equal(f.asked('/api/tv'), 0)
  }
})

test('no connection is said at once on every screen, also over a sheet, and goes with the next answer', async () => {
  for (const path of ['/', '/tv', '/photos', '/devices']) {
    const navigator = { onLine: true }
    const f = homePage({ path, env: { navigator, laptop: true }, on: () => { if (!navigator.onLine) throw new TypeError('Failed to fetch') } })
    await f.start()
    const strips = () => f.p.document.body.querySelectorAll('.strip').map(item => item.textContent).filter(Boolean)
    assert.deepEqual(strips(), [])
    navigator.onLine = false
    f.p.event('offline')
    await f.settle()
    assert.deepEqual(strips(), ['No connection. Check the Wi-Fi.'], path)
    assert.doesNotMatch(besideWords(f.p), /On the TV now/, path)
    if (path === '/') {
      assert.equal(f.badge(), '')
      assert.equal(f.key('open-apps').getAttribute('aria-disabled'), 'true')
    }
    navigator.onLine = true
    f.p.event('online')
    await f.p.pass(3000)
    assert.deepEqual(strips(), [], path)
    assert.match(besideWords(f.p), /On the TV now/, path)
  }
})

test('Apps and TV off can’t be pressed while the TV is off, and Apps opens nothing', async () => {
  const f = homePage({ reading: readingOf('off'), keys: ['powerOn'] })
  await f.start()
  const apps = f.key('open-apps')
  assert.equal(apps.getAttribute('aria-disabled'), 'true')
  await f.tap(apps)
  assert.notEqual(f.p.dialog.open, true)
  assert.equal(f.key('tv-key:powerOff').getAttribute('aria-disabled'), 'true')
  f.tv = { ...f.tv, reading: readingOf('hafaTV'), live: true, keys: ['powerOff'] }
  await f.p.pass(3000)
  assert.notEqual(apps.getAttribute('aria-disabled'), 'true')
  assert.equal(f.key('tv-key:powerOff').getAttribute('aria-disabled'), null)
})

// The TV goes on to the next photo, and a tap on Hide comes too soon after that.
async function hideTooSoon(f) {
  f.now = { ...f.now, photos: [{ id: photo(2).id, version: 1, state: 'shown' }], age: 0 }
  await f.p.pass(2000)
  await f.loaded()
  f.p.advance(200)
  f.key('live-hide').fire('click')
  await f.settle()
}

test('Hide right after the TV went on to the next photo is about the one somebody saw, and asks', async () => {
  const f = homePage({ photos: [{ ...photo(1), state: 'shown' }] })
  await f.start()
  await hideTooSoon(f)
  assert.equal(f.p.dialog.open, true)
  assert.match(f.p.dialog.textContent, /This photo/)
  assert.deepEqual(f.p.dialog.querySelectorAll('.sheet-photo').map(image => image.src), ['/api/photos/' + photo(1).id + '/thumb'])
  assert.equal(f.p.calls.some(call => /hide/.test(call.path)), false)
})

test('a tap near the last one counts when the button stood there before, and one that doesn’t shows it', async () => {
  const flashed = []
  const make = (key, left) => ({
    dataset: { control: key }, textContent: key, getAttribute: () => null, animate() { flashed.push(key) },
    closest() { return this }, getBoundingClientRect: () => ({ left, top: 100, width: 40, height: 48 })
  })
  const [one, two] = [make('one', 80), make('two', 120)]
  const place = [one, two]
  const p = page('/devices', path => path === '/api/session' ? owner : overview())
  await setImmediate()
  p.document.elementFromPoint = x => x < 120 ? place[0] : place[1]
  function tap(control, x) {
    let stopped = false
    const stop = () => { stopped = true }
    p.event('click', { target: { closest: () => control }, clientX: x, clientY: 110, detail: 1, preventDefault: stop, stopImmediatePropagation: stop })
    return !stopped
  }
  assert.equal(tap(one, 110), true)
  p.advance(350)
  assert.equal(tap(two, 130), true, 'the button beside it, which was there all along')
  p.advance(1000)
  assert.equal(tap(one, 110), true)
  p.advance(200)
  assert.equal(tap(two, 130), false, 'a double tap that slipped')
  assert.deepEqual(flashed, ['two'])
  p.advance(1000)
  assert.equal(tap(one, 110), true)
  p.advance(350)
  assert.equal(tap(make('three', 120), 130), false, 'one that has just come up there')
  assert.deepEqual(flashed, ['two', 'three'])
})

test('See them and choosing a photo lead to the new ones, also with the oldest first', async () => {
  for (const role of [owner, { ...tablet, state: 'active', rights: ['uploads'] }]) {
    const old = Array.from({ length: 5 }, (_, index) => ({ ...photo(index + 1), added: Date.now() - (index + 10) * 86_400_000 }))
    const f = photoTools(old, { role })
    const { screen: p } = f
    p.storage.set('hafa-control:photos:' + role.id + ':order', 'oldest')
    const again = page('/photos', address => address === '/api/session' ? role : address === '/api/photos'
      ? { shown: [...f.library.values()].filter(item => item.state === 'shown').sort((a, b) => b.added - a.added), ...(role === owner && { hidden: [], waiting: [], skipped: [], albums: [], choice: { mode: 'all', version: 1 } }) }
      : { status: 503, error: 'try-again' }, p.storage)
    await settled()
    const first = () => again.main.querySelectorAll('img').filter(image => !image.parentElement.className?.includes('photo-latest')).map(image => image.src).find(src => src?.includes('/thumb'))
    assert.match(first(), new RegExp(photo(role === owner ? 5 : 1).id), 'the oldest first, for who may choose that')
    pickFiles(again, [synthFile('a.jpg'), synthFile('b.jpg')])
    await settled()
    assert.match(first(), new RegExp(photo(1).id), 'the newest are on top')
    for (const [index, item] of [photo(21), photo(22)].entries()) {
      f.library.set(item.id, { ...item, added: Date.now() + index, mine: true, addedBy: role.name })
      again.uploads[index].respond(200, role === owner ? { photo: item } : { message: 'Received. New photos go straight to Hafa TV.' })
      await settled()
    }
    f.library.set(photo(23).id, { ...photo(23), added: Date.now() + 5, addedBy: 'Somebody else' })
    sendingList(again)
    again.button('See them').fire('click')
    await settled()
    assert.match(photoCountText(again), /, 2 photos from you$/, 'theirs, not somebody else’s')
    assert.match(first(), new RegExp(photo(22).id))
  }
})

test('photos that are in but not in their album yet go in from the next tab, and the ones that can’t don’t come back for ever', async () => {
  const album = { id: albumId(1), name: 'Lantern walk' }
  const row = (letter, index) => ({ id: letter.repeat(32), phase: 'received', size: 5, called: '1', album: album.id, receipt: { photo: { id: photo(index).id, state: 'shown' } } })
  const kept = 'kept:hafa-control:photos:owner:uploads'
  for (const [answer, words] of [[null, null], [{ status: 404, error: 'not-found' }, /That album is no longer there/],
    [{ status: 403, error: 'access-denied', access: accessLine({ role: 'member', rights: ['uploads'] }) }, /You can’t change albums any more/]]) {
    const storage = new Map([[kept, JSON.stringify([row('a', 1), row('b', 2)])]])
    const added = []
    const open = () => framePage('/photos', { storage, on(address, data) {
      if (address.startsWith('/api/photos/receipt/')) return { photo: photo(address.includes('aaa') ? 1 : 2) }
      if (address !== '/api/albums/' + album.id + '/photos') return
      added.push(data.add)
      return answer ?? { albums: [], choice: { mode: 'all', version: 1 }, ignored: 0, changed: data.add }
    } })
    const { p } = open()
    await settle()
    await settle()
    assert.deepEqual(added, [[photo(1).id, photo(2).id]])
    assert.equal(sendingStrip(p).textContent, 'Both photos are in' + (answer?.status === 404 ? ' · That album is no longer there' : words ? ' · 2 not in the album' : ''))
    if (words) assert.match(sendingList(p).textContent, words)
    for (const key of [...storage.keys()]) if (!key.startsWith('kept:')) storage.delete(key)
    const next = open().p
    await settle()
    assert.equal(added.length, 1, 'only once')
    assert.equal(sendingStrip(next).hidden, true)
  }
})

test('See them is the main button also when a few couldn’t be sent, and those stay in the list', async () => {
  const f = photoTools([])
  const { screen: p } = f
  await settled()
  pickFiles(p, ['a', 'b', 'c'].map(name => synthFile(name + '.jpg')))
  await settled()
  const send = async (index, status, answer) => {
    p.uploads[index].respond(status, answer)
    await settled()
  }
  await send(0, 507, { error: 'photo-storage-full' })
  p.button('Try all again').fire('click')
  await settled()
  await send(1, 422, { error: 'damaged-photo' })
  await send(2, 422, { error: 'damaged-photo' })
  await send(3, 422, { error: 'damaged-photo' })
  sendingList(p)
  assert.equal(p.button('See them').hidden, true, 'none is there')
  p.button('Done').fire('click')

  pickFiles(p, ['d', 'e', 'f'].map(name => synthFile(name + '.jpg')))
  await settled()
  const item = { ...photo(1), added: Date.now(), mine: true, addedBy: 'Test owner' }
  f.library.set(item.id, item)
  await send(4, 200, { photo: item })
  await send(5, 422, { error: 'damaged-photo' })
  await send(6, 422, { error: 'damaged-photo' })
  const list = sendingList(p)
  const shown = list.querySelectorAll('button').filter(control => !control.hidden)
  assert.equal(shown[0].textContent, 'See it')
  assert.deepEqual(shown.filter(control => control.className?.includes('primary') || control.classes.has('primary')).map(control => control.textContent), ['See it'])
  shown[0].fire('click')
  await settled()
  assert.equal(p.dialog.open, false)
  assert.match(photoCountText(p), /, 1 photo from you$/)
  assert.equal(sendingStrip(p).textContent, '1 of 3 are in · 2 couldn’t be sent')
  assert.deepEqual(uploadRows(p).map(row => row.dataset.state), ['problem', 'problem', 'done'])
})

test('a refusal that a browser only sees as a cut connection is waited out too', async () => {
  const { screen } = gallery([])
  await settled()
  pickFiles(screen, [synthFile('a.jpg')])
  await settled()
  const refusedUntil = screen.now + 60_000
  let answered = 0
  for (let second = 0; second < 150; second++) {
    const upload = screen.uploads[answered]
    if (upload) {
      answered++
      if (screen.now < refusedUntil) upload.fail('error')
      else {
        upload.respond(200, { photo: photo(1) })
        await settled()
        assert.equal(toastWords(screen), 'Photo added.')
        return
      }
      await settled()
      assert.match(sendingStrip(screen).textContent, /^Trying again soon/)
    }
    await screen.pass(1_000)
    await settled()
  }
  assert.fail('it gave up')
})

test('a tab that lost its list to one that sends never deletes that one’s list', async () => {
  const locks = sharedLocks()
  const shared = new Map([['kept:hafa-control:photos:owner:uploads', JSON.stringify([
    { id: 'a'.repeat(32), phase: 'received', size: 5, called: '1', receipt: { photo: { id: photo(1).id, state: 'shown' } } },
    { id: 'b'.repeat(32), phase: 'queued', size: 6, called: '2' }
  ])]])
  const kept = () => JSON.parse(shared.get('kept:hafa-control:photos:owner:uploads') ?? '[]').length
  const tab = () => gallery([photo(1)], { env: { navigator: { locks } }, receipt: id => id[0] === 'a' ? { photo: photo(1) } : { received: false }, storage: {
    own: new Map(),
    side(key) { return key.startsWith('kept:') ? shared : this.own },
    get(key) { return this.side(key).get(key) }, set(key, value) { this.side(key).set(key, value) },
    has(key) { return this.side(key).has(key) }, delete(key) { this.side(key).delete(key) }, keys() { return this.own.keys() }
  } }).screen
  const old = tab() // Takes over what a closed tab left.
  await settled()
  assert.equal(sendingStrip(old).textContent, '1 of 2 are in · Choose them again')
  const sending = tab()
  await settled()
  pickFiles(sending, [synthFile('c.jpg'), synthFile('d.jpg'), synthFile('e.jpg')])
  await settled()
  assert.equal(kept(), 3)
  sendingList(old)
  old.button('Done').fire('click')
  await settled()
  assert.equal(kept(), 3)
})

test('when the album is deleted meanwhile no line claims to be in it, and another can be chosen', async () => {
  const f = albumBatch({ add: (_ids, parts) => parts.length ? { status: 404, error: 'not-found' } : null })
  await f.send(35)
  await f.arrive(0, 35)
  const text = sendingList(f.p).textContent
  assert.doesNotMatch(text, /Added to|added to|Try again/)
  assert.equal(uploadRows(f.p).filter(row => /Added\. That album is no longer there\./.test(row.textContent)).length, 35)
  assert.match(sendingStrip(f.p).textContent, /^All 35 photos are in · That album is no longer there$/)
  assert.equal(f.p.button('Add to album').hidden, false)
})

test('the words count what is in the album now, not what was deleted meanwhile', async () => {
  const gone = [photo(101).id, photo(103).id]
  const listed = []
  let late = false
  const album = { id: albumId(1), name: 'Lantern walk' }
  const f = framePage('/photos', { on(address, data) {
    if (address === '/api/photos') {
      return { shown: listed.filter(item => !late || !gone.includes(item.id)), hidden: [], waiting: [], skipped: [], deleted: late ? listed.filter(item => gone.includes(item.id)).map(item => ({ ...item, state: 'deleted' })) : [], albums: [], choice: { mode: 'all', version: 1 } }
    }
    // The second one was deleted before the album got it, and the fourth one after.
    if (address.startsWith('/api/photos/receipt/')) return { photo: { ...photo(101), state: 'deleted' } }
    if (address === '/api/albums/' + album.id + '/photos') return { albums: [], choice: { mode: 'all', version: 1 }, ignored: 1, changed: data.add.filter(id => id !== gone[0]) }
  } })
  const { p } = f
  await settle()
  p.world.addPhotos({ album })
  await settle()
  pickFiles(p, Array.from({ length: 5 }, (_, index) => synthFile(index + '.jpg')))
  await settle()
  for (let index = 0; index < 5; index++) {
    listed.push(photo(100 + index))
    if (index === 4) late = true
    p.uploads[index].respond(200, { photo: photo(100 + index) })
    await settle()
  }
  p.tick(3000)
  await settle()
  const text = sendingList(p).textContent
  assert.match(text, /3 photos added to Lantern walk\./)
  assert.match(text, /2 have since been deleted\./)
  const rows = uploadRows(p)
  for (const index of [1, 3]) {
    assert.match(rows[index].textContent, /This photo was added, then deleted\./)
    assert.doesNotMatch(rows[index].textContent, /album|Try again/)
    assert.notEqual(rows[index].dataset.state, 'done')
  }
})

test('after the last round on a dropped line it no longer says that it goes on by itself', async () => {
  const { screen } = gallery([])
  await settled()
  pickFiles(screen, [synthFile('a.jpg')])
  await settled()
  let answered = 0
  let last = 0
  for (let second = 0; second < 400; second++) {
    if (screen.uploads[answered]) {
      screen.uploads[answered++].fail('error')
      last = second
      await settled()
    }
    if (/couldn’t be sent$/.test(sendingStrip(screen).textContent)) {
      assert.equal(second, last, 'at once, and not a while later')
      assert.doesNotMatch(sendingList(screen).textContent, /by itself/)
      const sent = screen.uploads.length
      await screen.pass(120_000)
      assert.equal(screen.uploads.length, sent, 'nothing goes by itself after that')
      return
    }
    await screen.pass(1_000)
  }
  assert.fail('it never ended')
})

test('small pictures far off the screen are let go of, and made again when somebody comes back', async () => {
  const live = new Set()
  let made = 0
  let watcher
  const targets = []
  class FakeURL extends URL {
    static createObjectURL() { const url = 'blob:' + ++made; live.add(url); return url }
    static revokeObjectURL(url) { live.delete(url) }
  }
  const { screen } = gallery([], { env: {
    URL: FakeURL,
    IntersectionObserver: class {
      constructor(callback, { rootMargin } = {}) { if (rootMargin === '600px') watcher = callback }
      observe(target) { if (target.dataset.photo) targets.push(target) }
      unobserve() {}
    },
    createImageBitmap: async () => ({ width: 40, height: 30, close() {} })
  } })
  const create = screen.document.createElement
  screen.document.createElement = tag => Object.assign(create(tag), tag === 'canvas' && {
    getContext: () => ({ drawImage() {} }), toBlob(done) { done({}) }
  })
  await settled()
  pickFiles(screen, Array.from({ length: 200 }, (_, index) => synthFile(index + '.jpg')))
  await settled()
  sendingList(screen)
  assert.equal(targets.length, 200)
  const look = async (from, to, isIntersecting) => {
    watcher(targets.slice(from, to).map(target => ({ target, isIntersecting })))
    for (let turn = 0; turn < 20; turn++) await settled()
  }
  for (let from = 0; from < 200; from += 40) {
    if (from) await look(from - 40, from, false)
    await look(from, from + 40, true)
    assert.equal(live.size, 40)
  }
  assert.equal(targets[0].src, '')
  await look(0, 40, true)
  assert.match(targets[0].src, /^blob:/)
  assert.equal(live.size, 80)
})

test('after a reload the ones that were in the album already still say so, unless somebody took them out', async () => {
  const f = albumBatch()
  await f.send(30)
  await f.arrive(0, 26)
  assert.deepEqual(f.parts.map(part => part.length), [25])
  const key = [...f.p.storage.keys()].find(name => name.endsWith('uploads') && !name.startsWith('kept:'))
  const listed = Array.from({ length: 26 }, (_, index) => ({ ...photo(100 + index), albums: index === 3 ? [] : [f.album.id] }))
  const parts = []
  const { p } = framePage('/photos', { storage: new Map([[key, f.p.storage.get(key)]]), photos: listed, albums: [{ ...f.album, version: 1, photos: 24, onTv: false }], on(address, data) {
    if (address.startsWith('/api/photos/receipt/')) {
      const row = JSON.parse(f.p.storage.get(key)).find(({ id }) => address.endsWith(id))
      return row.receipt ?? { received: false }
    }
    if (address !== '/api/albums/' + f.album.id + '/photos') return
    parts.push(data.add)
    return { albums: [{ ...f.album, version: 2, photos: 25, onTv: false }], choice: { mode: 'all', version: 1 }, ignored: 0, changed: data.add }
  } })
  await settle()
  await settle()
  assert.deepEqual(parts, [[photo(125).id]], 'only the one that wasn’t in it yet')
  const rows = uploadRows(p).map(row => row.textContent)
  assert.equal(rows.filter(text => /Added to Lantern walk/.test(text)).length, 25)
  assert.doesNotMatch(rows[3], /Added to/)
})

const headButtons = p => sendingList(p).querySelectorAll('button').filter(control => !control.hidden && control.parentElement.className === 'actions').map(control => control.textContent)

test('what Hafa TV says about a photo that was sent counts until a list that was asked for after it', async () => {
  const lists = []
  let held = false
  const listed = (state, more = {}) => ({ shown: [], hidden: [], waiting: [], skipped: [], deleted: [], albums: [], choice: { mode: 'all', version: 1 }, ...(state && { [state]: [{ ...photo(1, state), daysLeft: 30 }] }), ...more })
  const { p } = framePage('/photos', { on(address) {
    if (address !== '/api/photos') return
    return held ? new Promise(resolve => lists.push(resolve)) : listed('shown')
  } })
  await settle()
  held = true
  p.tick(3000) // One is on its way, from before somebody deleted the photo.
  await settle()
  assert.equal(lists.length, 1)
  pickFiles(p, [synthFile('a.jpg')])
  await settle()
  p.uploads[0].respond(200, { photo: photo(1, 'deleted') })
  await settle()
  assert.match(toastWords(p), /This photo was deleted before, so it isn’t on Hafa TV\./)
  lists.shift()(listed('shown'))
  await settle()
  const words = () => uploadRows(p)[0].textContent
  assert.match(words(), /Deleted before/, 'that list was asked for before the answer')
  p.dialog.fire('cancel')
  p.tick(3000)
  await settle()
  lists.shift()(listed('shown')) // Somebody brought it back.
  await settle()
  assert.doesNotMatch(words(), /Deleted before/)
})

test('while a photo is going to be tried again the page says so, and neither See them nor Done drops it without a word', async () => {
  const f = photoTools([])
  const { screen: p } = f
  await settled()
  pickFiles(p, ['a', 'b', 'c'].map(name => synthFile(name + '.jpg')))
  await settled()
  const arrives = async (index, item) => {
    f.library.set(item.id, { ...item, albums: [], added: Date.now(), mine: true })
    p.uploads[index].respond(200, { photo: item })
    await settled()
  }
  await arrives(0, photo(1))
  p.uploads[1].respond(500, { error: 'server-error' })
  await settled()
  await arrives(2, photo(2))
  assert.equal(sendingStrip(p).textContent, 'Trying again soon · 2 of 3 are in')
  assert.match(sendingList(p).textContent, /1 photo isn’t in yet\. We’ll try again soon\./)
  p.button('Done').fire('click')
  await settled()
  assert.match(sendingList(p).textContent, /1 photo isn’t in yet\. If you stop now, it won’t be added\./)
  assert.deepEqual(headButtons(p), ['Keep trying', 'Stop'])
  p.button('Keep trying').fire('click')
  await settled()
  p.button('See them').fire('click')
  await settled()
  assert.equal(p.dialog.open, false)
  assert.equal(sendingStrip(p).hidden, false)
  await p.pass(3_000)
  await settled()
  assert.equal(p.uploads.length, 4, 'it went again by itself')
  await arrives(3, photo(3))
  assert.equal(sendingStrip(p).textContent, 'All 3 photos are in')
  sendingList(p)
  p.button('Done').fire('click')
  await settled()
  assert.equal(sendingStrip(p).hidden, true, 'nothing is left to ask about')
})

test('stopping while a photo is still to go drops it once somebody has said so', async () => {
  const { screen: p } = photoTools([])
  await settled()
  pickFiles(p, ['a', 'b'].map(name => synthFile(name + '.jpg')))
  await settled()
  p.uploads[0].respond(200, { photo: photo(1) })
  await settled()
  p.uploads[1].respond(503, { error: 'photos-unavailable' })
  await settled()
  sendingList(p)
  p.button('Done').fire('click')
  p.button('Stop').fire('click')
  await settled()
  assert.equal(sendingStrip(p).hidden, true)
  await p.pass(60_000)
  assert.equal(p.uploads.length, 2)
})

test('after a passing error a phone that was locked meanwhile tries that photo again when it’s back', async () => {
  const { screen: p } = gallery([])
  await settled()
  pickFiles(p, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settled()
  p.uploads[0].respond(200, { photo: photo(1) })
  await settled()
  p.uploads[1].respond(500, { error: 'server-error' })
  await settled()
  p.document.visibilityState = 'hidden'
  p.event('visibilitychange')
  await p.pass(60_000)
  assert.equal(p.uploads.length, 2)
  p.document.visibilityState = 'visible'
  p.event('visibilitychange')
  await settled()
  assert.equal(p.uploads.length, 3)
})

test('a photo that was deleted for good meanwhile can’t be brought back: it says so, and offers to send it again', async () => {
  const items = [21, 22].map(index => ({ ...photo(index, 'deleted'), added: 0, daysLeft: 20, was: 'shown' }))
  const f = photoTools([{ ...photo(1), added: 1 }, ...items])
  const { screen: p } = f
  await settle()
  // One photo has the offer in the line at the bottom.
  pickFiles(p, [synthFile('a.jpg')])
  await settle()
  p.uploads[0].respond(200, { photo: photo(21, 'deleted') })
  await settle()
  f.library.delete(photo(21).id)
  p.button('Bring it back').fire('click')
  await settle()
  assert.match(toastWords(p), /This photo was deleted for good\./)
  p.button('Send it again').fire('click')
  await settle()
  assert.equal(p.uploads.length, 2)
  assert.notEqual(p.uploads[1].path, p.uploads[0].path, 'as a new photo, or it would get the old answer')
  p.uploads[1].respond(200, { photo: photo(31) })
  await settle()
  assert.match(toastWords(p), /^Photo added\./)

  // Several have it on the page.
  pickFiles(p, [synthFile('b.jpg'), synthFile('c.jpg')])
  await settle()
  p.uploads[2].respond(200, { photo: photo(1) })
  await settle()
  p.uploads[3].respond(200, { photo: photo(22, 'deleted') })
  await settle()
  sendingList(p)
  f.library.delete(photo(22).id)
  p.button('Bring it back').fire('click')
  await settle()
  assert.match(sendingList(p).textContent, /1 photo was deleted for good\./)
  assert.doesNotMatch(sendingList(p).textContent, /deleted before/i)
  assert.ok(!headButtons(p).includes('Bring it back'))
  p.button('Send it again').fire('click')
  await settle()
  assert.equal(p.uploads.length, 5)
  f.library.set(photo(32).id, { ...photo(32), albums: [], added: 2 })
  p.uploads[4].respond(200, { photo: photo(32) })
  await settle()
  assert.equal(sendingStrip(p).textContent, 'Both photos are in')
})

test('View photo is as high as the picture, so Add to album under it can be tapped', () => {
  const rule = /\.upload-result \.upload-view \{([^}]*)\}/.exec(pageStyle('photos'))[1]
  assert.match(rule, /inset: 0 0 auto;/)
  assert.match(rule, /aspect-ratio: 1;/)
})

const fileEntry = file => ({ name: file.name, isDirectory: false, file: resolve => resolve(file) })
const folderEntry = (name, entries, fails) => ({ name, isDirectory: true, createReader() {
  const left = [...entries]
  return { readEntries: (resolve, reject) => fails ? reject(Error('NotReadableError')) : resolve(left.splice(0, 2)) }
} })
const dropOf = entries => ({ types: ['Files'], files: [], items: entries.map(entry => ({
  kind: 'file', webkitGetAsEntry: () => entry, getAsFile: () => entry.isDirectory ? synthFile(entry.name, 96, '') : synthFile(entry.name)
})) })

test('photos in a dropped folder go too, and one that can’t be opened stops none of the others', async () => {
  const { p } = framePage('/photos')
  await settle()
  const folder = folderEntry('Trip', [
    fileEntry(synthFile('10.jpg')), fileEntry(synthFile('2.HEIC', 1000, '')), fileEntry(synthFile('.DS_Store', 10, '')), fileEntry(synthFile('notes.txt', 10, 'text/plain')),
    folderEntry('More', [fileEntry(synthFile('3.jpg'))])
  ])
  p.event('drop', { dataTransfer: dropOf([fileEntry(synthFile('1.jpg')), folder, folderEntry('Locked', [], true)]) })
  for (let turn = 0; turn < 4; turn++) await settle()
  assert.equal(sendingStrip(p).textContent, '0 of 4 are in')
  assert.match(toastWords(p), /Couldn’t open one of the files or folders you dropped\. The photos in the others are being added\./)
  for (let index = 0; index < 4; index++) {
    p.uploads[index].respond(200, { photo: photo(40 + index) })
    await settle()
  }
  assert.deepEqual(p.uploads.map(({ file }) => file.name), ['1.jpg', '2.HEIC', '10.jpg', '3.jpg'])
})

test('a dropped folder without photos, and one from a browser that can’t open folders, are said and never sent', async () => {
  const { p } = framePage('/photos')
  await settle()
  p.event('drop', { dataTransfer: dropOf([folderEntry('Papers', [fileEntry(synthFile('notes.txt', 10, 'text/plain'))])]) })
  await settle()
  assert.match(toastWords(p), /There are no photos in what you dropped\./)
  const folder = { ...synthFile('Trip', 96, ''), slice: () => ({ arrayBuffer: () => Promise.reject(Error('NotReadableError')) }) }
  p.event('drop', { dataTransfer: { types: ['Files'], files: [folder] } })
  await settle()
  assert.match(toastWords(p), /Couldn’t open one of the files or folders you dropped\. Try “Add photos” instead\./)
  assert.equal(p.uploads.length, 0)
  assert.equal(sendingStrip(p).hidden, true)
})

test('photos dropped on any other screen are added too, and the ones that were there already are known', async () => {
  for (const path of ['/', '/settings', '/albums']) {
    const { p } = framePage(path)
    await settle()
    assert.equal(p.event('dragover', { dataTransfer: { types: ['Files'] } }), true, path)
    assert.equal(p.event('drop', { dataTransfer: { types: ['Files'], files: [synthFile('a.jpg')] } }), true, path)
    await settle()
    await settle()
    assert.equal(p.location.pathname, path)
    assert.equal(p.uploads.length, 1)
    p.uploads[0].respond(200, { photo: photo(1) })
    await settle()
    assert.match(toastWords(p), /This photo was already there\./)
  }
})

test('in Just added a deleted photo can’t be chosen, and with only those there is no Select', async () => {
  const mine = index => ({ ...photo(index), added: Date.now() - index * 1000, mine: true })
  const f = photoTools([mine(1), mine(2), mine(3)])
  const { screen: p } = f
  await settle()
  await f.tap(f.key('just-added'))
  Object.assign(f.library.get(photo(2).id), { state: 'deleted', was: 'shown', daysLeft: 30, version: 9 })
  p.tick(3000)
  await settle()
  await f.tap(f.key('select-photos'))
  assert.equal(f.key('pick:' + photo(2).id), undefined)
  await f.tap(f.key('select-all'))
  assert.equal(f.count(), '2 selected')
  assert.equal(f.key('select-all').textContent, 'Select none')
  await f.tap(f.key('select-cancel'))
  for (const index of [1, 3]) Object.assign(f.library.get(photo(index).id), { state: 'deleted', was: 'shown', daysLeft: 30, version: 9 })
  p.tick(3000)
  await settle()
  assert.equal(photoCountText(p), 'They’re in Recently deleted now.')
  assert.equal(f.key('select-photos').hidden, true)
})

test('Bring them back on another screen shows which ones couldn’t be', async () => {
  const items = [21, 22].map(index => ({ ...photo(index, 'deleted'), added: 0, daysLeft: 20, was: 'shown' }))
  const f = photoTools(items)
  const { screen: p } = f
  await settle()
  pickFiles(p, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settle()
  for (const [index, item] of items.entries()) {
    p.uploads[index].respond(200, { photo: { id: item.id, state: 'deleted' } })
    await settle()
  }
  p.dialog.fire('cancel')
  p.tab('/')
  await settle()
  f.answers.push(() => { f.library.delete(photo(22).id) }) // In the very last moment.
  sendingList(p)
  p.button('Bring them back').fire('click')
  await settle()
  await settle()
  assert.ok(p.dialog.open)
  assert.match(p.dialog.textContent, /Couldn’t bring back 1 photo/)
  assert.match(p.dialog.textContent, /Someone deleted it for good\./)
})

test('no space ends it for all, also when the other photo’s line was cut before or after', async () => {
  for (const fullFirst of [true, false]) {
    const { screen: p } = gallery([], { env: { twoAtOnce: true } })
    await settled()
    pickFiles(p, ['a', 'b', 'c', 'd'].map(name => synthFile(name + '.jpg')))
    await settled()
    assert.equal(p.uploads.length, 2)
    const full = async () => { p.uploads[0].respond(507, { error: 'photo-storage-full' }); await settled() }
    if (fullFirst) await full()
    p.uploads[1].fail('error')
    await settled()
    if (!fullFirst) await full()
    assert.doesNotMatch(sendingStrip(p).textContent, /Trying again soon/)
    assert.doesNotMatch(sendingList(p).textContent, /by itself|try again soon/)
    await p.pass(120_000)
    p.event('visibilitychange')
    await settled()
    assert.equal(p.uploads.length, 2, 'nothing goes by itself')
    sendingList(p)
    p.button('Try all again').fire('click')
    await settled()
    assert.equal(p.uploads.length, 4, 'until somebody says so')
  }
})

test('when Hafa TV keeps answering that it can’t say what arrived, that ends after a while and somebody hears what to do', async () => {
  let asked = 0
  let works = false
  const receipt = () => { asked++; return works ? { received: false } : { status: 500, error: 'server-error' } }
  const { screen: p } = gallery([], { receipt })
  await settled()
  pickFiles(p, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settled()
  p.uploads[0].respond(200, { photo: photo(1) })
  await settled()
  p.uploads[1].fail('error')
  await settled()
  assert.match(sendingStrip(p).textContent, /^Trying again soon/)
  for (let second = 0; second < 600; second++) { await p.pass(1_000); await settled() }
  const until = asked
  assert.ok(asked >= 4 && asked < 12, String(asked))
  assert.equal(sendingStrip(p).textContent, '1 of 2 are in · 1 couldn’t be sent')
  assert.doesNotMatch(sendingList(p).textContent, /by itself|again soon/)
  await p.pass(120_000)
  assert.equal(asked, until, 'nobody is asked any more')
  works = true
  p.button('Try again').fire('click')
  await settled()
  assert.equal(p.uploads.length, 3)
})

test('after a reload too, when Hafa TV can’t say what became of the photos, they can be chosen again', async () => {
  let asked = 0
  const rows = ['a', 'b', 'c'].map((letter, index) => ({ id: letter.repeat(32), phase: index ? 'received' : 'sending', size: 1000 + index, called: letter, mark: letter, ...(index && { receipt: { photo: { id: photo(index).id, state: 'shown' } } }) }))
  const { screen: p } = gallery([photo(1), photo(2)], { storage: new Map([['hafa-control:photos:owner:uploads', JSON.stringify(rows)]]),
    receipt: () => { asked++; return { status: 500, error: 'server-error' } } })
  await settled()
  assert.equal(sendingStrip(p).textContent, 'Checking what arrived…')
  for (let second = 0; second < 600; second++) { await p.pass(1_000); await settled() }
  const until = asked
  assert.match(sendingStrip(p).textContent, /Choose them again$/)
  assert.ok(headButtons(p).includes('Choose the photos again'))
  await p.pass(120_000)
  assert.equal(asked, until)
})

test('no space also ends it for a photo that waits for its turn', async () => {
  const { screen: p } = gallery([], { env: { twoAtOnce: true } })
  await settled()
  pickFiles(p, ['a', 'b', 'c', 'd'].map(name => synthFile(name + '.jpg')))
  await settled()
  p.uploads[1].respond(429, { error: 'slow-down' }, { 'Retry-After': '30' })
  await settled()
  p.uploads[0].respond(507, { error: 'photo-storage-full' })
  await settled()
  assert.match(sendingStrip(p).textContent, /^Stopped/, 'at once')
  await p.pass(60_000)
  await settled()
  assert.equal(p.uploads.length, 2)
})

test('Done with no space left counts every photo that isn’t in, and doesn’t say that anything is tried', async () => {
  const { screen: p } = gallery([], { env: { twoAtOnce: true } })
  await settled()
  pickFiles(p, ['a', 'b', 'c', 'd'].map(name => synthFile(name + '.jpg')))
  await settled()
  p.uploads[0].respond(507, { error: 'photo-storage-full' })
  p.uploads[1].respond(507, { error: 'photo-storage-full' })
  await settled()
  sendingList(p)
  p.button('Done').fire('click')
  await settled()
  assert.match(sendingList(p).textContent, /4 photos aren’t in\. If you’re done now, they won’t be added\./)
  assert.deepEqual(headButtons(p), ['Not yet', 'Leave them out'])
  p.button('Not yet').fire('click')
  await p.pass(60_000)
  assert.equal(p.uploads.length, 2)
  p.button('Done').fire('click')
  p.button('Leave them out').fire('click')
  await settled()
  assert.equal(sendingStrip(p).hidden, true)
})

test('the question after Done stays until it’s answered, and nothing is tried behind it', async () => {
  const { screen: p } = gallery([])
  await settled()
  pickFiles(p, ['a', 'b'].map(name => synthFile(name + '.jpg')))
  await settled()
  p.uploads[0].respond(200, { photo: photo(1) })
  await settled()
  p.uploads[1].respond(500, { error: 'server-error' })
  await settled()
  sendingList(p)
  p.button('Done').fire('click')
  await p.pass(60_000)
  await settled()
  assert.deepEqual(headButtons(p), ['Keep trying', 'Stop'])
  assert.equal(p.uploads.length, 2)
  p.dialog.fire('cancel') // Closing the page answers nothing, so it goes on.
  p.dialog.fire('close')
  await p.pass(3_000)
  await settled()
  assert.equal(p.uploads.length, 3)
})

test('one photo that was deleted before and that somebody else brings back is said to be back, whichever answer comes first', async () => {
  for (const listFirst of [false, true]) {
    const item = { ...photo(21, 'deleted'), added: 0, daysLeft: 20, was: 'shown' }
    const f = photoTools([{ ...photo(1), added: 1 }, item])
    const { screen: p } = f
    await settle()
    const back = async () => {
      Object.assign(f.library.get(item.id), { state: 'shown', version: 9 })
      await p.pass(3_000)
      await settle()
    }
    pickFiles(p, [synthFile('a.jpg')])
    await settle()
    if (listFirst) {
      await back()
      f.holdLists = []
    }
    p.uploads[0].respond(200, { photo: photo(21, 'deleted') })
    await settle()
    assert.match(toastWords(p), /was deleted before/)
    if (listFirst) {
      const held = f.holdLists.splice(0)
      f.holdLists = null
      for (const go of held) go()
      await settle()
    } else await back()
    assert.match(toastWords(p), /This photo was brought back\./)
    assert.doesNotMatch(toastWords(p), /Bring it back/)
  }
})

test('Bring it back right after somebody else did says that it’s back', async () => {
  const item = { ...photo(21, 'deleted'), added: 0, daysLeft: 20, was: 'hidden' }
  const f = photoTools([{ ...photo(1), added: 1 }, item])
  const { screen: p } = f
  await settle()
  pickFiles(p, [synthFile('a.jpg')])
  await settle()
  p.uploads[0].respond(200, { photo: photo(21, 'deleted') })
  await settle()
  Object.assign(f.library.get(item.id), { state: 'hidden', version: 9 })
  p.button('Bring it back').fire('click')
  await settle()
  assert.match(toastWords(p), /This photo was brought back\. It’s hidden from the TV\./)
})

test('one photo deleted for good in the very last moment can be sent again too', async () => {
  const item = { ...photo(21, 'deleted'), added: 0, daysLeft: 20, was: 'shown' }
  const f = photoTools([{ ...photo(1), added: 1 }, item])
  const { screen: p } = f
  await settle()
  pickFiles(p, [synthFile('a.jpg')])
  await settle()
  p.uploads[0].respond(200, { photo: photo(21, 'deleted') })
  await settle()
  f.answers.push(() => { f.library.delete(item.id) })
  p.button('Bring it back').fire('click')
  await settle()
  await settle()
  assert.match(toastWords(p), /This photo was deleted for good\./)
  p.button('Send it again').fire('click')
  await settle()
  assert.equal(p.uploads.length, 2)
})

test('a new photo that’s deleted for good before any list had it isn’t said to be in', async () => {
  const f = photoTools([])
  const { screen: p } = f
  await settle()
  pickFiles(p, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settle()
  for (const index of [0, 1]) {
    if (!index) f.library.set(photo(1).id, { ...photo(1), albums: [], added: 1 })
    p.uploads[index].respond(200, { photo: photo(index + 1) })
    await settle()
  }
  await p.pass(3_000)
  await settle()
  assert.equal(sendingStrip(p).textContent, '1 of 2 are in · 1 deleted since')
  assert.match(sendingList(p).textContent, /^1 of 2 are in\./)
  assert.match(sendingList(p).textContent, /1 has since been deleted\./)
  assert.deepEqual(uploadRows(p).map(row => row.dataset.state), ['done', 'out'])
})

test('See them and Add more keep a photo that was deleted before, with its offer', async () => {
  const f = photoTools([{ ...photo(21, 'deleted'), added: 0, daysLeft: 20, was: 'shown' }])
  const { screen: p } = f
  await settle()
  pickFiles(p, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settle()
  const arrives = async (index, item) => {
    if (item.state === 'shown') f.library.set(item.id, { ...item, albums: [], added: Date.now(), mine: true })
    p.uploads[index].respond(200, { photo: item })
    await settle()
  }
  await arrives(0, photo(1))
  await arrives(1, photo(21, 'deleted'))
  sendingList(p)
  p.button('See it').fire('click')
  await settle()
  assert.equal(sendingStrip(p).textContent, '1 of 2 are in · 1 deleted before')
  sendingList(p)
  p.button('Add more').fire('click')
  pickFiles(p, [synthFile('c.jpg')])
  await settle()
  await arrives(2, photo(2))
  assert.equal(sendingStrip(p).textContent, '2 of 3 are in · 1 deleted before')
  sendingList(p)
  p.button('Bring it back').fire('click')
  await settle()
  assert.equal(sendingStrip(p).textContent, 'All 3 photos are in')
})

test('Add to album takes every photo that was sent, also the last one that no list had yet', async () => {
  const album = { id: albumId(1), name: 'Lantern walk' }
  const arrived = []
  const lists = []
  let held = false
  const added = []
  const { p } = framePage('/tv', { on(address, data) {
    if (address === '/api/albums/' + album.id + '/photos') {
      added.push(...data.add)
      return { albums: [{ ...album, version: 1, photos: 2, onTv: false }], choice: { mode: 'all', version: 1 }, ignored: 0, changed: data.add }
    }
    if (address !== '/api/photos') return
    const answer = { shown: arrived.map(item => ({ ...item, albums: [] })), hidden: [], waiting: [], skipped: [], deleted: [], albums: [{ ...album, version: 1, photos: 0, onTv: false }], choice: { mode: 'all', version: 1 } }
    return held ? new Promise(resolve => lists.push(() => resolve(answer))) : answer
  } })
  await settle()
  p.event('drop', { dataTransfer: { types: ['Files'], files: [synthFile('a.jpg'), synthFile('b.jpg')] } })
  await settle()
  await settle()
  held = true
  for (const index of [0, 1]) {
    arrived.push(photo(index + 1))
    p.uploads[index].respond(200, { photo: photo(index + 1) }) // The list after the first one is still on its way.
    await settle()
  }
  held = false
  sendingList(p)
  p.button('Add to album').fire('click')
  await settle()
  for (const go of lists.splice(0)) go()
  await settle()
  await settle()
  p.dialog.querySelectorAll('button').find(item => item.textContent.startsWith('Lantern walk')).fire('click')
  await settle()
  await settle()
  assert.deepEqual(added.sort(), [photo(1).id, photo(2).id])
})

test('a photo that arrives while a list is on its way gets a list of its own right after, without anybody waiting', async () => {
  const f = photoTools([])
  const { screen: p } = f
  await settle()
  pickFiles(p, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settle()
  const asked = () => p.calls.filter(call => call.path === '/api/photos').length
  f.holdLists = []
  p.uploads[0].respond(200, { photo: photo(1) })
  await settle()
  p.uploads[1].respond(200, { photo: photo(2) })
  await settle()
  const before = asked()
  const go = f.holdLists.splice(0)
  f.holdLists = null
  for (const list of go) list()
  await settle()
  assert.equal(asked(), before + 1)
})

test('from a dropped folder nothing hidden is sent, and no drawing', async () => {
  const { p } = framePage('/photos')
  await settle()
  p.event('drop', { dataTransfer: dropOf([folderEntry('Trip', [
    fileEntry(synthFile('logo.svg', 10, 'image/svg+xml')), folderEntry('.thumbnails', [fileEntry(synthFile('small.jpg'))]), fileEntry(synthFile('1.jpg')), fileEntry(synthFile('2.jpg'))
  ])]) })
  for (let turn = 0; turn < 4; turn++) await settle()
  assert.equal(sendingStrip(p).textContent, '0 of 2 are in')
})

test('See them goes away when somebody else deletes all of them, and is there again once they’re back', async () => {
  const f = photoTools([])
  const { screen: p } = f
  await settle()
  pickFiles(p, [synthFile('a.jpg'), synthFile('b.jpg')])
  await settle()
  for (const index of [0, 1]) {
    f.library.set(photo(index + 1).id, { ...photo(index + 1), albums: [], added: Date.now(), mine: true })
    p.uploads[index].respond(200, { photo: photo(index + 1) })
    await settle()
  }
  sendingList(p)
  assert.ok(headButtons(p).includes('See them'))
  const now = async changes => {
    for (const [index, change] of changes.entries()) Object.assign(f.library.get(photo(index + 1).id), change)
    await p.pass(3_000)
    await settle()
  }
  await now([{ state: 'deleted', was: 'shown', daysLeft: 30, version: 8 }, { state: 'deleted', was: 'shown', daysLeft: 30, version: 8 }])
  assert.equal(sendingStrip(p).textContent, '0 of 2 are in · 2 deleted since')
  assert.deepEqual(headButtons(p).filter(words => words.startsWith('See')), [])
  await now([{ state: 'shown', version: 9 }])
  assert.deepEqual(headButtons(p).filter(words => words.startsWith('See')), ['See it'], 'one is back')
  await now([{}, { state: 'shown', version: 9 }])
  assert.deepEqual(headButtons(p).filter(words => words.startsWith('See')), ['See them'])
})

test('told to wait after there’s no space left, it says Stopped at once', async () => {
  const { screen: p } = gallery([], { env: { twoAtOnce: true } })
  await settled()
  pickFiles(p, ['a', 'b', 'c'].map(name => synthFile(name + '.jpg')))
  await settled()
  p.uploads[0].respond(507, { error: 'photo-storage-full' })
  await settled()
  p.uploads[1].respond(429, { error: 'slow-down' }, { 'Retry-After': '30' })
  await settled()
  assert.equal(sendingStrip(p).textContent, 'Stopped · 0 of 3 are in')
  sendingList(p)
  assert.ok(headButtons(p).includes('Try all again'), 'and somebody can go on')
  await p.pass(60_000)
  await settled()
  assert.equal(p.uploads.length, 2)
  p.button('Try all again').fire('click')
  await settled()
  assert.equal(p.uploads.length, 4)
})

test('Done doesn’t count a file that can never go in', async () => {
  const video = synthFile('clip.mov', 1000, 'video/quicktime')
  const { screen: p } = gallery([])
  await settled()
  pickFiles(p, [video, synthFile('a.jpg'), synthFile('b.jpg'), synthFile('c.jpg'), video, synthFile('huge.jpg', 41 * 1024 * 1024)])
  await settled()
  p.uploads[0].respond(422, { error: 'damaged-photo' })
  await settled()
  p.uploads[1].respond(507, { error: 'photo-storage-full' })
  await settled()
  sendingList(p)
  p.button('Done').fire('click')
  await settled()
  assert.match(sendingList(p).textContent, /2 photos aren’t in\. If you’re done now, they won’t be added\./, 'b and c, not the damaged one, the videos or the huge one')

  // With only such files left there's nothing to ask.
  const { screen: q } = gallery([])
  await settled()
  pickFiles(q, [synthFile('a.jpg'), video])
  await settled()
  q.uploads[0].respond(507, { error: 'photo-storage-full' })
  await settled()
  q.button('Try again', uploadRows(q)[0]).fire('click')
  await settled()
  q.uploads[1].respond(422, { error: 'damaged-photo' })
  await settled()
  sendingList(q)
  q.button('Done').fire('click')
  await settled()
  assert.equal(sendingStrip(q).hidden, true)
})

// --- A page from before an update ---

// The page in the browser is `page`, and the server has `serverPage` by now.
function agingPage({ storage, serverPage = 'one', ...options } = {}) {
  const env = { page: 'one', serverPage }
  const f = homePage({ ...options, env, storage })
  const reloads = []
  f.p.location.reload = () => reloads.push(f.p.now)
  return Object.assign(f, {
    env, reloads,
    offer: () => f.p.strip.querySelectorAll('button').find(item => item.textContent === 'Reload'),
    async comeBack() {
      f.p.document.visibilityState = 'hidden'
      f.p.event('visibilitychange')
      await f.p.pass(1000)
      f.p.document.visibilityState = 'visible'
      f.p.event('visibilitychange')
      await f.p.pass(500)
      await settle()
    }
  })
}

test('after an update a page loads itself again when somebody comes back to it, once, and says nothing before', async () => {
  const f = agingPage()
  await f.start()
  await f.p.pass(60_000)
  await f.comeBack()
  assert.deepEqual([f.reloads.length, f.p.strip.textContent], [0, ''], 'nothing changed')
  f.p.event('pointerdown', {})
  f.env.serverPage = 'two'
  await f.comeBack()
  assert.equal(f.reloads.length, 1)
  await f.p.pass(60_000)
  assert.equal(f.reloads.length, 1)
})

test('a page nobody touches loads itself again after a while, and one that is in use offers it in one line', async () => {
  const f = agingPage()
  await f.start()
  f.p.event('pointerdown', {})
  f.env.serverPage = 'two'
  await f.p.pass(10_000)
  assert.equal(f.reloads.length, 0)
  assert.equal(f.p.strip.textContent, 'Hafa TV was updated.Reload')
  f.p.event('pointerdown', {})
  await f.p.pass(15_000)
  assert.equal(f.reloads.length, 0)
  await f.p.pass(10_000)
  assert.equal(f.reloads.length, 1)
})

test('a page never goes round in circles: each version is loaded once by itself, and then only offered', async () => {
  const storage = new Map()
  const f = agingPage({ storage })
  await f.start()
  f.env.serverPage = 'two'
  await f.p.pass(30_000)
  assert.equal(f.reloads.length, 1)
  // The same old page again, whatever the reason.
  const g = agingPage({ storage: f.p.storage, serverPage: 'two' })
  await g.start()
  await g.p.pass(120_000)
  await g.comeBack()
  assert.equal(g.reloads.length, 0)
  await g.tap(g.offer())
  assert.equal(g.reloads.length, 1, 'whoever taps gets it')
  // Hafa TV went back to the version of this page.
  g.env.serverPage = 'one'
  await g.p.pass(5000)
  assert.equal(g.p.strip.textContent, '')
  // And without a place to keep that, it never does it by itself.
  const h = agingPage({ serverPage: 'two' })
  h.p.storage.set = () => { throw Error('no storage') }
  await h.start()
  await h.p.pass(60_000)
  assert.equal(h.reloads.length, 0)
  assert.ok(h.offer())
})

test('after Hafa TV went back to a version that says nothing about its page, the page loads itself again too', async () => {
  const f = agingPage({ serverPage: null })
  await f.start()
  await f.comeBack()
  assert.equal(f.reloads.length, 1)
})

test('nothing is lost by loading again: not a sheet, not an Undo, not a change on its way, not photos on theirs', async () => {
  const f = agingPage({ keys: allKeys })
  await f.start()
  await f.tap(f.key('this-phone') ?? f.p.nav.querySelectorAll('button')[0])
  assert.equal(f.p.dialog.open, true)
  f.env.serverPage = 'two'
  await f.p.pass(60_000)
  await f.comeBack()
  assert.equal(f.reloads.length, 0, 'a sheet is open')
  f.p.event('pointerdown', {})
  f.p.dialog.close()
  await f.p.pass(3000)
  // Hiding a photo, with its Undo.
  await f.tap(f.key('live-hide'))
  await f.p.pass(3000)
  await f.comeBack()
  assert.equal(f.reloads.length, 0, 'an Undo is there, and the change was just now')
  await f.p.pass(90_000)
  assert.equal(f.reloads.length, 1)

  const env = { page: 'one', serverPage: 'two' }
  const { screen } = gallery([], { env })
  let count = 0
  screen.location.reload = () => { count++ }
  await setImmediate()
  pickFiles(screen, [synthFile('a.jpg'), synthFile('b.jpg')])
  screen.dialog.close()
  await screen.pass(120_000)
  assert.equal(count, 0, 'photos are on their way')
  assert.ok(screen.uploads.length)
})

test('photos that were dropped are waited for from the first moment, also while their folder is still being read', async () => {
  const { screen } = gallery([], { env: { page: 'one', serverPage: 'two' } })
  let count = 0
  screen.location.reload = () => { count++ }
  await settle()
  const inside = Promise.withResolvers()
  let given = false
  const slowFolder = { name: 'Trip', isDirectory: true, createReader: () => ({
    readEntries: resolve => given ? resolve([]) : inside.promise.then(() => { given = true; resolve([fileEntry(synthFile('a.jpg'))]) })
  }) }
  screen.event('drop', { dataTransfer: dropOf([slowFolder]) })
  await screen.pass(120_000)
  assert.equal(count, 0, 'the folder is still being read')
  inside.resolve()
  for (let turn = 0; turn < 4; turn++) await settle()
  assert.deepEqual(screen.uploads.map(({ file }) => file.name), ['a.jpg'])
  await screen.pass(120_000)
  assert.equal(count, 0, 'and now it’s on its way')
})

test('a choice in To check whose answer got lost is not forgotten by loading again', async () => {
  const l1 = reviewItem(1)
  let lost = false
  const f = reviewHarness({ next: [l1, reviewItem(2)], env: { page: 'one', serverPage: 'two' }, onRequest(path, data) {
    if (data && path.startsWith('/api/review/')) lost = true
    if (lost && path.startsWith('/api/review')) return Promise.reject(new TypeError('cut'))
  } })
  let count = 0
  f.screen.location.reload = () => { count++ }
  await settled()
  await tapCheck(f, 'review-skip')
  assert.equal(lost, true)
  await f.screen.pass(20_000)
  await settled()
  assert.match(saidWords(f.screen), /may not have been saved\. Checking again/)
  f.screen.notice.fire('click') // Read, and put away.
  await f.screen.pass(120_000)
  await settled()
  assert.equal(count, 0)
})

test('an invite link that’s still open is kept, because only this page has it', async () => {
  const p = page('/devices', path => path === '/api/session' ? owner :
    path === '/api/invites' ? { ...invitation, secret } : path === '/api/now' ? {} : overview({ invites: [invitation] }), undefined, { page: 'one', serverPage: 'two' })
  let count = 0
  p.location.reload = () => { count++ }
  p.event('pointerdown', {})
  await setImmediate()
  inviteForm(p).fire('submit')
  await answered()
  assert.match(p.dialog.textContent, /The invite is ready|Invite for/)
  p.dialog.close()
  for (let turn = 0; turn < 12; turn++) {
    await p.pass(10_000)
    await answered()
  }
  assert.equal(count, 0)
  p.strip.querySelectorAll('button')[0].fire('click')
  assert.match(p.dialog.textContent, /The invite link you made can’t be shown again\./)
})

test('Reload says first what would be gone, and otherwise it’s one tap', async () => {
  const { screen } = gallery([], { env: { page: 'one', serverPage: 'two' } })
  let count = 0
  screen.location.reload = () => { count++ }
  await settle()
  pickFiles(screen, [synthFile('a.jpg'), synthFile('b.jpg')])
  screen.dialog.close()
  await screen.pass(10_000)
  const offer = () => screen.strip.querySelectorAll('button').find(item => item.textContent === 'Reload')
  offer().fire('click')
  assert.equal(count, 0)
  assert.match(screen.dialog.textContent, /Reload now\?Some photos aren’t in yet\. You’d have to choose them again\./)
  assert.equal(offer(), undefined, 'the line waits while a sheet lies over it')
  screen.button('Back', screen.dialog).fire('click')
  await settle()
  assert.equal(count, 0)
  offer().fire('click')
  screen.dialog.querySelectorAll('form')[0].fire('submit')
  await settle()
  assert.equal(count, 1)

  const f = agingPage({ serverPage: 'two' })
  f.p.storage.set = () => { throw Error('no storage') }
  await f.start()
  await f.p.pass(5000)
  await f.tap(f.offer())
  assert.deepEqual([f.reloads.length, Boolean(f.p.dialog.open)], [1, false])
})

test('a page from before this, or a server that doesn’t say, never offers anything', async () => {
  const f = homePage({ env: { serverPage: 'two' } })
  await f.start()
  await f.p.pass(60_000)
  assert.equal(f.p.strip.textContent, '')
})

// --- Look A: TV, Family and Can manage ---

const familyRole = { ...tablet, state: 'active', rights: familyRights }

test('Family sees what’s on, three doors and the volume, and nothing that’s for somebody who can manage', async () => {
  const f = homePage({ role: { ...familyRole, games: true }, keys: allKeys })
  await f.start()
  assert.deepEqual(f.doors(), ['Add photos', 'Play a game', 'Apps'])
  assert.equal(f.over(), 'Message')
  for (const name of ['powerOff', 'volumeUp', 'volumeDown', 'mute']) assert.ok(f.key('tv-key:' + name), name)
  assert.equal(f.key('live-hide'), undefined)
  assert.deepEqual(f.p.nav.querySelectorAll('a').map(link => link.href), ['/', '/photos', '/games'])
  await f.tap(f.key('this-phone'))
  assert.equal(f.p.dialog.querySelectorAll('a').some(link => ['/settings', '/devices'].includes(link.href)), false)

  const alone = homePage({ role: { ...familyRole, rights: [], games: true } })
  await alone.start()
  assert.deepEqual(alone.doors(), ['Add photos', 'Play a game'], 'without the TV’s right there’s no door that does nothing')
  assert.equal(alone.key('tv-key:volumeUp'), undefined)
})

test('somebody without the TV or games gets one line and one button, which gives both and nothing else', async () => {
  const usual = f => f.p.main.querySelector('.person-usual')
  for (const [rights, line, asked, after] of [
    [['tv-apps'], /They can’t change the volume, turn the TV off or start games yet\./, ['tv-remote', 'games'], ['games', 'tv-remote']],
    [['photos'], / or /, ['tv-remote', 'games'], ['photos', 'games', 'tv-remote']],
    [['tv'], /They can’t /, ['games'], ['tv', 'games']]
  ]) {
    const f = peoplePage({ people: [owner, { ...tablet, rights }], path: '/devices#device=tablet' })
    await answered()
    assert.equal(usual(f).hidden, false)
    assert.match(usual(f).textContent, line)
    f.p.advance(600)
    f.p.buttonByKey('person:usual').fire('click')
    await answered()
    assert.deepEqual(f.sent('/api/devices/right'), asked.map(right => ({ id: 'tablet', right, on: true })))
    assert.deepEqual(f.devices[1].rights, after)
    assert.equal(f.said(), 'Saved. Test tablet has the usual Family rights now.')
    assert.equal(usual(f).hidden, true)
  }
  const f = peoplePage({ people: [owner, { ...tablet, rights: familyRights }], path: '/devices#device=tablet' })
  await answered()
  assert.equal(usual(f).hidden, true)
})

test('a server from before Family refuses the new right, and the page says so and shows what is true', async () => {
  const f = peoplePage({
    people: [owner, { ...tablet, rights: ['tv-apps'] }], path: '/devices#device=tablet',
    onRequest: (path, data) => path === '/api/devices/right' && data.right === 'tv-remote' ? { status: 400, error: 'invalid-right' } : undefined
  })
  await answered()
  f.p.advance(600)
  f.p.buttonByKey('person:usual').fire('click')
  await answered()
  assert.doesNotMatch(f.said(), /^Saved/)
  assert.ok(f.said())
  assert.deepEqual(f.devices[1].rights, ['tv-apps'])
  assert.equal(f.p.main.querySelector('.person-usual').hidden, false)
  assert.equal(f.p.buttonByKey('person:usual').disabled, false, 'it can be tried again')
})

test('the row with the volume is one and the same on TV and under More buttons, and comes back', async () => {
  const f = homePage({ keys: allKeys })
  await f.start()
  const louder = f.key('tv-key:volumeUp')
  const isIn = (element, place) => { for (let el = element; el; el = el.parentElement) if (el === place) return true; return false }
  assert.ok(isIn(louder, f.p.main.querySelector('.tv-dock')))
  await f.tap(f.key('more-buttons'))
  assert.ok(isIn(louder, f.p.dialog.querySelector('.more-end')))
  await f.tap(louder)
  assert.equal(f.asked('/api/tv/key'), 1)
  await f.tap(f.p.button('Done', f.p.dialog))
  assert.equal(f.p.dialog.open, false)
  assert.ok(isIn(louder, f.p.main.querySelector('.tv-dock')))
})

test('no word on TV or in the tabs is kept small by the width of the phone', () => {
  for (const sheet of ['base', 'tv']) assert.doesNotMatch(pageStyle(sheet), /font-size: [^;]*vw/, sheet)
})

test('with letters so large that the volume would take a third of the phone, it scrolls with the page', async () => {
  for (const [height, row, flows] of [[844, 72, false], [844, 180, false], [844, 200, true], [568, 90, false], [568, 120, true]]) {
    const env = { viewport: { width: 390, height } }
    const f = homePage({ keys: allKeys, env })
    await f.start()
    f.p.nav.offsetHeight = 50
    f.p.main.querySelector('.tv-dock').querySelector('.tv-row').children[0].offsetHeight = row
    // Whatever is on, so that it never jumps.
    for (const reading of [readingOf('hafaTV'), readingOf('app', 'Netflix')]) {
      f.tv = { ...f.tv, reading, live: reading.on === 'hafaTV' }
      await f.p.pass(3000)
      assert.equal(f.p.main.querySelector('.tv-dock').classes.has('tv-dock-flows'), flows, height + ' ' + row + ' ' + reading.on)
    }
  }
})

test('Join on TV goes straight into the game that’s on, once, and back into the seat', async () => {
  const went = []
  const room = { id: 'r1', status: 'lobby', game: 'canoe', title: 'Canoe Race' }
  const answer = { passes: true, room, seat: null, configured: true, available: true, guestUrl: 'https://games.example.test:8756/' }
  let gate = Promise.withResolvers()
  const f = homePage({
    role: { ...familyRole, games: true }, reading: readingOf('game'), age: 60_000,
    on: path => path === '/api/games/room' ? { ...answer } : path === '/api/games/pass' ? gate.promise : undefined
  })
  f.p.location.assign = address => went.push(address)
  await f.start()
  assert.equal(f.title(), 'Games', 'people are still choosing')
  await f.tap(f.key('tv-join'))
  assert.equal(f.key('tv-join').textContent, 'Joining…')
  await f.tap(f.key('tv-join'))
  gate.resolve({ pass: 'y'.repeat(32) })
  await f.settle()
  assert.deepEqual(f.p.calls.filter(call => call.path === '/api/games/pass').map(call => call.data), [{ room: 'r1', guest: false }])
  assert.deepEqual(went, ['https://games.example.test:8756/#pass=' + 'y'.repeat(32)])

  // Back on this page while the game is on.
  await f.p.pass(13_000)
  Object.assign(answer, { seat: 'p1', room: { ...room, status: 'playing' } })
  await f.p.pass(5000)
  assert.deepEqual([f.title(), f.over()], ['Canoe Race', 'Back to the game,Back to photos'])

  // The games don't let anybody in: Play says why.
  gate = Promise.resolve({ status: 403, error: 'games-refused' })
  await f.tap(f.key('tv-join'))
  assert.equal(f.p.location.pathname, '/games')
  assert.equal(went.length, 1)
})

test('a message can be written while nobody can tell what’s on, but not while something else is', async () => {
  const f = homePage({ age: 180_000, on: address => address === '/api/tv' ? { available: false, state: null } : undefined })
  await f.settle()
  await f.p.pass(2000)
  assert.deepEqual([f.title(), f.over()], ['Can’t see the TV right now', 'Message'])
  const g = homePage({ reading: readingOf('app', 'Netflix'), age: 60_000 })
  await g.start()
  assert.equal(g.key('open-message'), undefined)
})

test('what was said last is what counts, also when the other thing only comes in later', async () => {
  const f = homePage({ keys: allKeys })
  await f.start()
  await f.tap(f.key('tv-key:powerOff'))
  assert.equal(f.said(), 'Turning the TV off…')
  // Somebody else's app from a minute ago, heard of only now.
  f.tv = { ...f.tv, last: { id: 'b'.repeat(32), what: 'Netflix', outcome: 'notConfirmed', age: 60_000 } }
  await f.p.pass(1500)
  assert.equal(f.said(), 'Turning the TV off…')
})

// --- Look A: Photos for the family ---

// What the server sends somebody who may look at the albums and not change them.
function lookAtAlbums({ rights = ['games', 'tv-remote'], hash = '', albums, ...extra } = {}) {
  const [beach, garden] = [albumId(1), albumId(2)]
  const f = showPage({
    role: { id: 'someone', name: 'Kiko', role: 'member', rights, state: 'active' }, path: '/albums' + hash,
    albums: albums ?? [{ id: beach, name: 'Beach days', photos: 2, onTv: false }, { id: garden, name: 'Garden', photos: 1, onTv: true }], choice: undefined,
    photos: [1, 2, 3].map(number => ({ ...photo(number), state: 'shown', albums: number === 3 ? [garden] : [beach] })), ...extra
  })
  return Object.assign(f, { beach, garden, keys: () => f.p.main.querySelectorAll('button').filter(item => !item.hidden && item.dataset.control).map(item => item.dataset.control) })
}

test('the family looks at albums: what’s in them and which one plays, and nothing there changes anything', async () => {
  const f = lookAtAlbums()
  await settle()
  const text = () => f.p.main.textContent
  assert.match(text(), /Beach days2 photos/)
  const covers = f.p.main.querySelectorAll('li')
  assert.deepEqual(covers.map(item => item.querySelectorAll('button').length), [1, 1], 'one thing to tap on each')
  assert.deepEqual(covers.map(item => !item.children[1].hidden), [false, true], 'Playing is on the one that plays')
  assert.equal(f.p.buttonByKey('open:' + f.garden).getAttribute('aria-label'), 'Open Garden, 1 photo, plays on the TV')
  const never = /album-(?:create|select|add|more|send)|tick:|play-everything/
  assert.doesNotMatch(f.keys().join(), never)

  f.p.buttonByKey('open:' + f.beach).fire('click')
  await settle()
  assert.equal(f.p.location.hash, '#album=' + f.beach)
  assert.deepEqual(f.keys().filter(key => key.startsWith('open-photo:')).length, 2)
  assert.doesNotMatch(f.keys().join(), never)
  f.p.buttonByKey('open-photo:' + f.photos[0].id).fire('click')
  await settle()
  assert.equal(viewerOf(f.p).querySelector('.viewer-actions').children.map(item => item.textContent).join(), 'Show on TV,Download')
  assert.ok(f.p.calls.every(({ data }) => data === undefined), 'nothing was changed')
})

test('sections of Photos: the family has Library and Albums, and whoever edits photos also To check', async () => {
  for (const [rights, expected] of [[['games', 'tv-remote'], ['Library', 'Albums']], [['photos'], ['Library', 'Albums', 'To check']]]) {
    const f = framePage('/photos', { role: { id: 'someone', name: 'Kiko', role: 'member', rights, state: 'active' } })
    await settle()
    const sections = f.p.main.querySelectorAll('nav').find(item => item.getAttribute('aria-label') === 'Photos')
    assert.ok(!sections.hidden)
    assert.deepEqual(sections.children.filter(item => !item.hidden).map(item => item.children[0].textContent), expected)
  }
})

test('an address for choosing photos opens the album for whoever only looks, and one that’s gone says so', async () => {
  const f = lookAtAlbums({ hash: '#album=' + albumId(1) + '&pick=1' })
  await settle()
  assert.equal(f.p.main.querySelectorAll('h1')[0].textContent, 'Beach days')
  assert.doesNotMatch(f.keys().join(), /pick:|selected:/)
  const gone = lookAtAlbums({ hash: '#album=' + albumId(9) })
  await settle()
  assert.equal(gone.p.location.hash, '')
  assert.match(gone.p.document.body.textContent, /That album is no longer there/)
  assert.equal(gone.p.main.querySelectorAll('h1')[0].textContent, 'Albums')
})

test('without albums it says who makes them, and with an older server that sends none it says that Library works', async () => {
  const none = lookAtAlbums({ albums: [] })
  await settle()
  assert.match(none.p.main.textContent, /No albums yetSomebody who can edit photos/)
  const older = framePage('/albums', { role: { id: 'someone', name: 'Kiko', role: 'member', rights: ['games', 'tv-remote'], state: 'active' }, on: address => address === '/api/photos' ? { shown: [photo(1)] } : undefined })
  await settle()
  assert.match(older.p.main.textContent, /Albums aren’t working right nowEvery photo is still in Library/)
  assert.equal(older.p.calls.filter(({ path }) => path === '/api/session').length, 1, 'it doesn’t ask who this is again and again')
})

test('a game that needs photos leads whoever edits photos to them, and tells anybody else who can, without choosing it', async () => {
  for (const [viewer, may] of [[{ role: 'member', rights: ['games', 'tv-remote'] }, false], [{ role: 'member', rights: ['photos', 'games'] }, true], [{ role: 'owner' }, true]]) {
    const f = await openGames(viewer)
    f.games.game('photo').missing = 'photos'
    f.games.game('charades').missing = 'words'
    await f.screen.pass(1_000)
    const card = f.get('games-choose:photo')
    assert.equal(card.getAttribute('aria-disabled'), null)
    assert.equal(card.getAttribute('aria-haspopup'), 'dialog')
    await f.tap(card)
    const said = f.screen.dialog.textContent
    assert.match(said, /needs photosThere aren’t enough photos chosen for the games yet/)
    assert.equal(/Somebody who can edit photos can choose some/.test(said), !may)
    assert.equal(Boolean(f.inDialog('games-choose-photos')), may)
    assert.deepEqual(f.writes(), [])
    if (!may) {
      f.screen.dialog.querySelectorAll('button')[0].fire('click')
      await settle()
      assert.equal(f.screen.dialog.open, false)
      await f.screen.pass(1_000)
      await f.tap(f.get('games-choose:charades'))
      assert.match(f.screen.dialog.textContent, /needs wordsIts words are missing on Hafa TV\. Choose another game/)
      continue
    }
    f.inDialog('games-choose-photos').fire('click')
    await settle()
    assert.equal(f.screen.dialog.open, false)
    assert.equal(f.screen.location.pathname, '/photos')
  }
})

test('coming to choose photos for the games says why it can’t be done, and never nothing', async () => {
  for (const [photos, expected] of [[[], /There are no photos yet\. Add some first/], [[photo(1)], /Photos for games aren’t working right now/]]) {
    const f = framePage('/photos#games', { photos })
    await settle()
    assert.match(f.p.document.body.textContent, expected)
    assert.equal(f.p.location.hash, '')
  }
})

test('Play is called Play, with the way to this phone, and says what a tap does before anything is on', async () => {
  for (const [env, words] of [[phoneWide, /Opens on the TV\. This phone is your controller\./], [{}, /Opens on the TV\. This device is your controller\./]]) {
    const f = await openGames({ env })
    assert.match(f.text(), words)
  }
  const f = await openGames()
  assert.equal(f.screen.main.querySelector('h1').textContent, 'Play')
  assert.ok(f.get('this-phone'))
  await inRoom(f, 1)
  assert.doesNotMatch(f.text(), /Opens on the TV\./)
})

// --- Look A: the laptop ---

const bigWindow = () => {
  const list = { matches: true, listeners: [], addEventListener(_type, run) { list.listeners.push(run) }, removeEventListener() {} }
  return { list, env: { matchMedia: query => query.includes('min-height') ? list : { matches: false, addEventListener() {}, removeEventListener() {} } } }
}
const leftOf = p => p.main.children.filter(item => item.classes.has('is-beside') && !item.hidden)

test('on a laptop TV stands on the left of every other screen, once, and is the whole screen under TV', async () => {
  const f = homePage({ path: '/photos', role: { ...owner, games: true }, env: { laptop: true } })
  await f.start()
  const { p } = f
  const [tv] = leftOf(p)
  assert.equal(tv.getAttribute('role'), 'complementary')
  assert.equal(p.document.title, 'Photos · Hafa TV', 'the title is the other screen’s')
  assert.ok(f.key('tv-key:volumeUp'), 'with the volume')
  for (const path of ['/games', '/devices', '/settings', '/albums', '/check']) {
    p.tab(path)
    await f.settle()
    assert.equal(leftOf(p)[0], tv, path)
    assert.equal(leftOf(p).length, 1)
  }
  p.tab('/')
  await f.settle()
  assert.equal(leftOf(p).length, 0)
  assert.equal(tv.hidden, false, 'the same one, as the whole screen')
  assert.equal(tv.getAttribute('role'), null)
  assert.equal(p.document.title, 'Living room TV · Hafa TV')
  p.tab('/photos')
  await f.settle()
  assert.equal(leftOf(p)[0], tv)
})

test('a phone has no TV on the left, and a window that gets narrow loses it', async () => {
  const phone = homePage({ path: '/photos' })
  await phone.start()
  assert.equal(leftOf(phone.p).length, 0)
  assert.equal(phone.asked('/api/tv'), 0)
  const { list, env } = bigWindow()
  const f = homePage({ path: '/photos', env })
  await f.start()
  assert.equal(leftOf(f.p).length, 1)
  list.matches = false
  for (const run of list.listeners) run()
  await f.settle()
  assert.equal(leftOf(f.p).length, 0)
  const asked = f.asked('/api/tv')
  await f.p.pass(10_000)
  assert.equal(f.asked('/api/tv'), asked, 'and it asks about the TV no more')
})

test('the question before switching the TV is asked on the left too, and the address stays the other screen’s', async () => {
  for (const answer of ['tv-confirm-cancel', 'tv-confirm-switch']) {
    const f = homePage({ path: '/photos', env: { laptop: true }, reading: readingOf('app', 'Netflix'), age: 60_000,
      on(address, data) {
        if (address === '/api/tv/return') return { ticket: { id: 'a'.repeat(32), what: 'return', question: true, on: 'app', app: 'Netflix', left: 15_000 } }
        if (address === '/api/tv/go') return { result: { id: data.ticket, what: 'return', outcome: 'working', pauseEnded: false, age: 0 } }
      } })
    await f.start()
    await f.p.pass(1000)
    await f.tap(f.key('tv-return'))
    assert.equal(f.p.dialog.open, true, 'somebody may be watching')
    assert.match(f.p.dialog.textContent, /Someone may be watching.*On now: Netflix/)
    assert.equal(f.asked('/api/tv/go'), 0)
    assert.equal(f.p.location.pathname + f.p.location.hash, '/photos')
    await f.tap(f.p.dialog.querySelectorAll('[data-control]').find(item => item.dataset.control === answer))
    assert.equal(f.p.dialog.open, false)
    assert.equal(f.asked('/api/tv/go'), answer.endsWith('switch') ? 1 : 0)
    assert.equal(f.p.location.pathname + f.p.location.hash, '/photos')
  }
})

test('what somebody may do with the TV follows on the left too', async () => {
  const f = homePage({ path: '/photos', env: { laptop: true }, role: { id: 'kiko', name: 'Kiko', role: 'member', rights: ['games', 'tv-remote'], state: 'active' } })
  await f.start()
  assert.ok(f.key('tv-key:volumeUp'))
  assert.equal(f.key('live-hide'), undefined, 'hiding is for whoever edits photos')
  f.p.setAccess('member', 'games')
  await f.p.pass(3100)
  await f.settle()
  assert.equal(f.p.main.querySelector('.tv-dock').hidden, true)
  assert.equal(f.key('open-message'), undefined)
})

// ---- Family off island

// Play (or another screen) in a house with it. `f.far` is the stand-in, `f.sheet(key)` a button in the sheet.
function farHouse({ role = 'owner', path = '/games', far = fakeFar(), env, ...options } = {}) {
  const f = { far, silent: false, refuse: null }
  const answer = (address, data) => f.answerWith(address, data)
  f.answerWith = (address, data) => {
    if (f.silent || (f.dropLink && address.endsWith('/link'))) throw new TypeError('no answer')
    if (f.refuse) return f.refuse
    if (f.wrong && address.endsWith('/link')) return { status: 503, error: 'wrong-messenger' }
    const { status, body } = farAnswer(f.far, address.slice('/api/games'.length), data)
    if (status !== 200) return { status, ...body }
    if (address !== '/api/games/far') return body
    const { phase, msLeft = null } = body
    return f.role() === 'owner' && phase !== 'off' ? body : { phase, msLeft }
  }
  let now = role
  f.role = () => now
  f.become = next => { now = next }
  const more = { far: answer, ...env }
  if (path === '/games') f.games = gamesPage({ role, env: more, ...options })
  else f.home = homePage({ role: { ...owner, role, ...(role === 'member' && { rights: ['games', 'tv-remote'] }), }, path, env: more, on: address => address === '/api/session'
    ? { id: 'x1', name: 'Test', role, rights: role === 'member' ? ['games', 'tv-remote'] : [], state: 'active', games: true } : undefined, ...options })
  Object.defineProperty(f, 'p', { get: () => f.games?.screen ?? f.home.p })
  // The clock on the wall goes on while the phone sleeps (`f.asleep`). The page's own stands still.
  f.asleep = 0
  const began = Date.now()
  f.clock = () => began + f.p.now + f.asleep
  f.p.world.Date = class extends Date {
    constructor(...given) { super(...(given.length ? given : [f.clock()])) }
    static now() { return f.clock() }
  }
  return Object.assign(f, {
    row: () => f.p.main.querySelectorAll('.games-far')[0],
    rowText: () => shown(f.row()).replace(/[\u2068\u2069]/g, '').trim(),
    sheet: key => inSheet(f.p, key),
    sheetText: () => f.p.dialog.open ? shown(f.p.dialog).replace(/[\u2068\u2069]/g, '') : '',
    asks: () => f.p.calls.filter(call => call.path === '/api/games/far').length,
    posts: () => f.p.calls.filter(call => call.path.startsWith('/api/games/far/')).map(({ path, data }) => [path.slice(15), data]),
    async tap(control, wait = 700) {
      assert.ok(control, 'nothing to tap')
      if (wait) await f.p.pass(wait)
      press(control)
      await settle()
    },
    async open() {
      await settle()
      await f.p.pass(100)
      await f.tap(f.p.buttonByKey('games-far') ?? f.p.buttonByKey('tv-knock'))
    }
  })
}
const playTab = f => f.p.nav.querySelectorAll('a').find(link => link.href === '/games')

test('off island: a house that isn’t set up for it shows nothing anywhere, and is hardly asked about it', async () => {
  for (const role of ['owner', 'member']) {
    const f = farHouse({ role, far: null })
    await settle()
    assert.equal(f.row().hidden, true)
    assert.doesNotMatch(f.games.text(), /island/)
    await f.p.pass(120_000)
    assert.equal(f.p.calls.filter(call => call.path === '/api/games/far').length, 1)
  }
})

test('off island: whoever can manage opens it, shares the link, answers a knock and closes it', async () => {
  const copied = []
  const f = farHouse({ far: fakeFar({ opensAtOnce: false }), env: { navigator: { clipboard: { writeText: async text => { copied.push(text) } } } } })
  await settle()
  assert.match(f.rowText(), /^Play with someone off island/)
  await f.open()
  assert.match(f.sheetText(), /You let each one in.*Show our names.*What you write and draw goes to your guests/)
  assert.equal(f.sheet('far-names').getAttribute('aria-checked'), 'false', 'only animals, unless somebody says so')
  await f.tap(f.sheet('far-names'))
  assert.equal(f.sheet('far-names').getAttribute('aria-checked'), 'true')
  assert.deepEqual(f.posts(), [], 'a choice for the evening, sent when it opens')
  await f.tap(f.sheet('far-open'))
  assert.deepEqual(f.posts(), [['open', { names: true }]])
  assert.equal(f.sheet('far-open').textContent, 'Opening…')
  assert.equal(f.sheet('far-open').getAttribute('aria-disabled'), 'true')

  f.far.opens()
  f.far.line(false)
  await f.p.pass(1100)
  assert.match(f.sheetText(), /Open until .*Getting the link…/)
  f.far.line(true)
  await f.p.pass(1100)
  assert.deepEqual(f.posts().at(-1), ['link', {}])
  await f.tap(f.sheet('far-copy'))
  assert.deepEqual(copied, [f.far.at.link])
  const code = f.p.dialog.querySelectorAll('.far-code')[0].children[0]
  assert.equal(code.getAttribute('aria-label'), 'QR code for the link')
  await f.p.pass(5_000)
  assert.equal(f.posts().filter(([command]) => command === 'link').length, 1, 'the link is asked for once')

  const id = f.far.knock({ name: 'Isa' })
  await f.p.pass(1100)
  assert.match(f.sheetText(), /Isa wants to play.*Says they’re in Seattle\. It’s .* there\./)
  assert.equal(playTab(f).getAttribute('aria-label'), 'Play, 1 wants to play')
  assert.equal(f.sheet('far-yes:' + id).getAttribute('aria-label').replace(/[\u2068\u2069]/g, ''), 'Let in Isa')
  await f.tap(f.sheet('far-yes:' + id))
  assert.deepEqual(f.posts().at(-1), ['let-in', { id }])
  assert.match(f.sheetText(), /Off island and in.*Isa.*Take out/)
  assert.equal(playTab(f).getAttribute('aria-label') ?? null, null)
  assert.match(f.rowText(), /^Off island: open until .*Isa is in\./)

  await f.tap(f.sheet('far-close'))
  assert.match(f.sheetText(), /Close it now\?.*Everybody off island is out at once\. Games at home go on\./)
  assert.equal(f.far.at.phase, 'open')
  await f.tap(f.sheet('far-ask-yes'))
  assert.equal(f.far.at.phase, 'closed')
  assert.match(f.rowText(), /^Play with someone off island/)
  assert.equal(f.sheet('far-names').getAttribute('aria-checked'), 'false', 'the next evening starts with animals again')
  assert.equal(shown(f.p.dialog.querySelectorAll('.far-link')[0]), '', 'and without the old link')
})

test('off island: the family sees until when it’s open, and nothing to press', async () => {
  const f = farHouse({ role: 'member' })
  await settle()
  assert.equal(f.row().hidden, true)
  f.far.opens()
  f.far.knock({ name: 'Isa' })
  await f.p.pass(5_100)
  assert.match(f.rowText(), /^Off island: open until \d+:\d\d [AP]M$/)
  assert.equal(f.row().querySelectorAll('button').length, 0)
  assert.doesNotMatch(f.games.text() + shown(f.p.nav), /Isa/)
  assert.deepEqual(f.posts(), [])
  f.far.close()
  await f.p.pass(5_100)
  assert.equal(f.row().hidden, true)
})

test('off island: every state says what to do next', async () => {
  const f = farHouse({ far: fakeFar({ opensAtOnce: false }) })
  await f.open()
  const says = async (change, wanted, never) => {
    change()
    await f.p.pass(5_100)
    assert.match(f.sheetText(), wanted)
    if (never) assert.doesNotMatch(f.sheetText(), never)
  }
  await says(() => f.far.ends('time'), /Closed after 3 hours\. Open it again if you like\..*Open for 3 hours/)
  await says(() => f.far.ends('problem'), /Something went wrong, so it closed\. Games at home go on\./)
  await says(() => f.far.ends('no-line'), /It isn’t open any more/)
  await says(() => { f.far.at.phase = 'opening' }, /This can take half a minute\..*Opening…/)
  await says(() => f.far.ends('no-line'), /It couldn’t open\. Try again in a minute\./)
  await says(() => { f.far.at.phase = 'waiting' }, /Opens when the game with family photos is over\..*Cancel/, /Open for 3 hours/)
  await says(() => f.far.opens(), /Open until .*Copy the link.*New link.*Close now/, /door is full/)
  await says(() => f.far.line(false, Date.now() - 20_000), /Can’t reach your guests just now\. It keeps trying\./, /Copy the link|camera/)
  await says(() => { f.far.line(true); for (let n = 0; n < 3; n++) f.far.knock() }, /The door is full\. Nobody else can knock until you answer, or make a new link\./)
  await says(() => f.far.ends('no-line'), /It closed by itself\. Open it again if you like\./, /wants to play/)
  await says(() => f.far.ends('owner'), /You let each one in/, /closed by itself/)
  f.far.open({ names: false })
  f.far.at.phase = 'waiting'
  await f.p.pass(5_100)
  await f.tap(f.sheet('far-cancel'))
  assert.equal(f.far.at.phase, 'closed')
})

test('off island: Take out and New link say what happens first, Not now doesn’t ask, and Back does nothing', async () => {
  const f = farHouse()
  f.far.opens()
  const id = f.far.knock({ name: 'Isa' })
  f.far.letIn(id)
  await f.open()
  const { link } = f.far.at
  await f.tap(f.sheet('far-out:' + id))
  assert.match(f.sheetText(), /Take out Isa\?.*whole evening.*link you shared stops working.*Everybody else who is in stays in/)
  await f.tap(f.sheet('far-ask-back'))
  assert.equal(f.far.at.guests.length, 1)
  assert.equal(f.p.document.activeElement, f.sheet('far-out:' + id))
  await f.tap(f.sheet('far-new-link'))
  assert.match(f.sheetText(), /Make a new link\?.*old link stops working.*whoever is at the door needs the new one.*Whoever is in stays in/)
  await f.tap(f.sheet('far-ask-yes'))
  assert.notEqual(f.far.at.link, link)
  assert.equal(f.posts().filter(([command]) => command === 'link').length, 2, 'the page has the new one')
  const next = f.far.knock({ name: 'Bea' })
  await f.p.pass(1100)
  await f.tap(f.sheet('far-no:' + next))
  assert.deepEqual(f.posts().at(-1), ['remove', { id: next }])
  // Whoever the question is about left by themselves.
  await f.tap(f.sheet('far-out:' + id))
  f.far.gone(id)
  await f.p.pass(1100)
  assert.doesNotMatch(f.sheetText(), /Take out/)
  assert.match(f.sheetText(), /Open until/)
})

test('off island: a knock that comes or goes under a finger lets nobody in', async () => {
  const f = farHouse()
  f.far.opens()
  await f.open()
  const first = f.far.knock({ name: 'Isa' })
  await f.p.pass(1000)
  const yes = f.sheet('far-yes:' + first)
  await f.tap(yes, 0)
  assert.equal(f.far.at.guests.length, 0, 'it has only just come up')
  await f.tap(yes)
  assert.equal(f.far.at.guests.length, 1)
  // And the tap that opens the sheet doesn't answer in it.
  const g = farHouse()
  g.far.opens()
  const id = g.far.knock()
  await g.open()
  await g.tap(g.sheet('far-yes:' + id), 0)
  assert.equal(g.far.at.guests.length, 0)
})

test('off island: somebody else who was quicker is no alarm, and a full house says what to do', async () => {
  const f = farHouse()
  f.far.opens()
  const id = f.far.knock({ name: 'Isa' })
  await f.open()
  await f.p.pass(700)
  f.far.letIn(id)
  await f.tap(f.sheet('far-yes:' + id), 0)
  assert.equal(f.sheet('far-yes:' + id), undefined)
  assert.equal(f.p.dialog.querySelectorAll('.inline-error').every(line => line.hidden), true)
  assert.equal(f.p.notice.textContent, '')
  for (let n = 0; n < 3; n++) f.far.letIn(f.far.knock())
  const more = f.far.knock()
  await f.p.pass(1100)
  await f.tap(f.sheet('far-yes:' + more))
  assert.match(f.sheetText(), /There’s no room for more guests\. Take somebody out first/)
  f.far.ends('owner')
  await f.tap(f.sheet('far-new-link'), 0)
  await f.tap(f.sheet('far-ask-yes'))
  assert.match(f.sheetText(), /Open for 3 hours/)
})

test('off island: without an answer nobody can be let in, and it comes back by itself', async () => {
  const f = farHouse()
  f.far.opens()
  const id = f.far.knock({ name: 'Isa' })
  await f.open()
  f.silent = true
  await f.p.pass(10_000)
  assert.match(f.sheetText(), /isn’t answering right now\. It keeps trying\./)
  assert.equal(f.sheet('far-yes:' + id), undefined)
  assert.equal(f.sheet('far-close').getAttribute('aria-disabled'), 'true')
  assert.equal(playTab(f).getAttribute('aria-label') ?? null, null)
  f.silent = false
  await f.p.pass(5_100)
  assert.match(f.sheetText(), /Isa wants to play/)
  f.refuse = { status: 503, error: 'games-unavailable' }
  await f.tap(f.sheet('far-yes:' + id))
  assert.match(f.sheetText(), /The games service isn’t answering\. Try again in a moment\./)
})

test('off island: a knock shows on TV too, and one tap there leads to the answer', async () => {
  const f = farHouse({ path: '/' })
  f.far.opens()
  f.far.knock({ name: 'Isa' })
  await settle()
  await f.p.pass(1100)
  const line = f.p.buttonByKey('tv-knock')
  assert.match(line.textContent.replace(/[\u2068\u2069]/g, ''), /Isa wants to play.*From off island/)
  await f.tap(line)
  assert.match(f.sheetText(), /Isa wants to play.*Not now.*Let in/)
  const family = farHouse({ path: '/', role: 'member' })
  family.far.opens()
  family.far.knock({ name: 'Isa' })
  await family.p.pass(6_000)
  assert.equal(family.p.buttonByKey('tv-knock'), undefined)
})

test('off island: on TV a tap that just failed is told first, and the knock after a few seconds', async () => {
  const id = 'f'.repeat(32)
  const unconfirmed = age => ({ id, what: 'YouTube', outcome: 'unconfirmed', pauseEnded: false, age })
  const house = (last = null) => {
    const f = farHouse({ path: '/', keys: ['volumeUp', 'volumeDown', 'mute', 'powerOff'], on(address, _data, home) {
      home.tv.last ??= last
      if (address === '/api/session') return { id: 'x1', name: 'Test', role: 'owner', rights: [], state: 'active', games: true }
      if (address === '/api/tv/key') return { status: 503, error: 'tv-unavailable' }
      if (address === '/api/tv/open') return { ticket: { id } }
      if (address !== '/api/tv/go') return
      home.tv.last = unconfirmed(0)
      return { result: unconfirmed(0) }
    } })
    f.far.opens()
    f.far.knock({ name: 'Isa' })
    f.says = () => f.home.said().replace(/[\u2068\u2069]/g, '')
    return f
  }
  for (const [key, words] of [['tv-key:volumeUp', /aren’t working right now/], ['tv-app:YouTube', /not confirmed/]]) { // The second is told for an hour.
    const f = house()
    await settle()
    await f.p.pass(1100)
    assert.equal(f.says(), 'Isa wants to play')
    if (key.startsWith('tv-app')) await f.tap(f.p.buttonByKey('open-apps'))
    await f.tap(f.p.buttonByKey(key) ?? f.sheet(key))
    assert.match(f.says(), words)
    await f.p.pass(6_000)
    assert.match(f.says(), words, 'time to read it')
    await f.p.pass(3_000)
    assert.equal(f.says(), 'Isa wants to play', key)
    await f.p.pass(5_000)
    assert.equal(f.says(), 'Isa wants to play', 'and it stays')
  }
  const other = house(unconfirmed(60_000)) // Somebody else's tap, a while ago.
  await settle()
  await other.p.pass(1100)
  assert.equal(other.says(), 'Isa wants to play')
})

test('off island: on TV a line that has just come, or taken another one’s place, takes no tap yet', async () => {
  const waiting = [{ id: 'w1', code: '123 456', name: 'Somebody', role: 'member', created: 0 }]
  let joins = waiting
  const f = farHouse({ path: '/', on(address) {
    if (address === '/api/session') return { id: 'x1', name: 'Test', role: 'owner', rights: [], state: 'active', games: true }
    if (address === '/api/devices') return overview({ waiting: joins })
  } })
  f.far.opens()
  await settle()
  await f.p.pass(2_000)
  const row = () => f.p.main.querySelector('.tv-quiet').querySelector('.list-row')
  assert.equal(row().href, '/devices')
  assert.equal(row().fire('click'), false, 'the way to People works')
  const id = f.far.knock({ name: 'Isa' })
  while (f.p.buttonByKey('tv-knock') === undefined) await f.p.pass(50)
  await f.tap(row(), 0)
  assert.ok(!f.p.dialog.open, 'the knock came up under the finger')
  await f.p.pass(700)
  // Another phone answers, so what was there before is back in its place.
  f.far.gone(id)
  while (f.p.buttonByKey('tv-knock')) await f.p.pass(50)
  assert.equal(row().href, '/devices')
  assert.equal(row().fire('click'), true, 'and so does the line after it')
  await f.p.pass(700)
  assert.equal(row().fire('click'), false)
  f.far.knock({ name: 'Bea' })
  await f.p.pass(3_000)
  await f.tap(row())
  assert.match(f.sheetText(), /Bea wants to play/)
})

test('off island: after sleep and without a connection nothing old is there until the first answer', async () => {
  for (const how of ['slept', 'slept past the end', 'offline']) {
    const navigator = { onLine: true }
    let held = null
    const f = farHouse({ far: fakeFar({ now: () => f.clock() }), env: { navigator } })
    const answer = f.answerWith
    f.answerWith = (...asked) => held ?? answer(...asked)
    f.far.opens()
    f.far.letIn(f.far.knock({ name: 'Bea' }))
    f.far.knock({ name: 'Isa' })
    await f.open()
    assert.match(f.sheetText(), /Open until .*Isa wants to play.*Copy the link/, how)
    held = new Promise(() => {})
    await f.p.pass(1_100) // One is on its way, and will never be answered.
    const before = f.asks()
    if (how === 'offline') {
      navigator.onLine = false
      f.p.event('offline')
    } else {
      f.asleep = how === 'slept' ? 60_000 : 4 * 3_600_000
      if (how !== 'slept') f.far.ends('time')
      f.p.event('visibilitychange')
    }
    await settle()
    const nothingOld = () => {
      assert.doesNotMatch(f.sheetText() + f.rowText(), /Open until|open until|Isa|Bea|Copy the link|Share the link|point a camera/, how)
      assert.equal(f.sheet('far-names').getAttribute('aria-disabled'), 'true', how)
      assert.equal(f.sheet('far-close').getAttribute('aria-disabled'), 'true', how)
    }
    nothingOld()
    assert.match(f.sheetText(), how === 'offline' ? /isn’t answering right now/ : /Checking if it’s still open…/)
    if (how !== 'offline') assert.equal(f.asks(), before + 1, 'it asks at once, also with an old question on its way')
    await f.tap(f.sheet('far-names'))
    assert.deepEqual(f.posts().filter(([command]) => command === 'names'), [], 'the switch does nothing meanwhile')
    await f.p.pass(3_000)
    nothingOld()
    held = null
    navigator.onLine = true
    f.p.event('online')
    await settle()
    await f.p.pass(1_100)
    if (how === 'slept past the end') assert.match(f.sheetText(), /Closed after 3 hours/)
    else assert.match(f.sheetText(), /Open until .*Isa wants to play.*Copy the link/, how)
  }
})

test('off island: a laptop that slept with the page open asks again by itself', async () => {
  const f = farHouse()
  f.far.opens()
  f.far.knock({ name: 'Isa' })
  await f.open()
  f.silent = true
  f.asleep = 600_000
  await f.p.pass(2_100)
  assert.doesNotMatch(f.sheetText(), /Open until|Isa|Copy the link/)
})

test('off island: the link is asked for once, without a word, and the next look asks again', async () => {
  const f = farHouse({ env: { repeats: true } })
  f.far.opens()
  f.dropLink = true
  await f.open()
  const tries = () => f.posts().filter(([command]) => command === 'link').length
  const [before, looks] = [tries(), f.asks()]
  assert.ok(before >= 1 && before <= 2)
  for (let n = 0; n < 5; n++) {
    await f.p.pass(100)
    assert.doesNotMatch(shown(f.p.document.body), /Trying again/)
  }
  assert.match(f.sheetText(), /Getting the link…/)
  assert.deepEqual([tries(), f.asks()], [before, looks], 'nothing is tried in between')
  f.dropLink = false
  await f.p.pass(1_100)
  assert.match(f.sheetText(), /Copy the link/)
  assert.equal(tries(), before + 1)
})

test('off island: when managing goes, the link, the code and the names go from the page, not only out of sight', async () => {
  const f = farHouse()
  f.far.opens()
  f.far.letIn(f.far.knock({ name: 'Bea' }))
  f.far.knock({ name: 'Isa' })
  await f.open()
  const field = f.p.dialog.querySelectorAll('input').find(item => item.value)
  assert.ok(field.value.includes('#') && f.p.dialog.querySelectorAll('svg').length)
  f.become('member')
  f.p.setAccess('member', 'games')
  await f.p.pass(1100)
  assert.equal(f.p.dialog.querySelectorAll('input').length, 0)
  assert.equal(f.p.dialog.querySelectorAll('.far-sheet').length, 0)
  assert.doesNotMatch(f.p.document.body.textContent, /Isa|Bea|play\.example/)
  // Managing again brings a new one.
  f.become('owner')
  f.p.setAccess('owner')
  await f.p.pass(6_000)
  await f.open()
  assert.match(f.sheetText(), /Isa wants to play.*Copy the link/)
})

test('off island: a link that leads elsewhere isn’t shown, and the page says so', async () => {
  const f = farHouse()
  f.far.opens()
  await f.open()
  assert.ok(f.sheet('far-copy'))
  f.wrong = true
  f.far.newLink()
  await f.p.pass(1100)
  assert.match(f.sheetText(), /doesn’t lead to your own messenger, so it isn’t shown.*settings on the Hafa TV computer/)
  assert.doesNotMatch(f.sheetText(), /Copy the link|point a camera/)
  f.wrong = false
  await f.p.pass(4_100)
  assert.match(f.sheetText(), /Copy the link/)
  assert.doesNotMatch(f.sheetText(), /own messenger/)
})

test('off island: whoever stops managing knows no names from that moment, and the sheet goes', async () => {
  const f = farHouse()
  f.far.opens()
  f.far.knock({ name: 'Isa' })
  await f.open()
  assert.match(f.sheetText(), /Isa/)
  f.become('member')
  f.p.setAccess('member', 'games')
  await f.p.pass(1100)
  assert.equal(f.p.dialog.open, false)
  assert.doesNotMatch(f.games.text(), /Isa/)
  assert.match(f.rowText(), /^Off island: open until/)
  assert.equal(f.row().querySelectorAll('button').length, 0)
})

test('off island: a guest’s name and place are plain words, whatever they are', async () => {
  const name = '<img src=x>', place = '</p><script>'
  const f = farHouse()
  f.far.opens()
  f.far.letIn(f.far.knock({ name, place }))
  f.far.knock({ name, place, zone: 'Not/AZone' })
  await f.open()
  const all = [...f.p.dialog.querySelectorAll('strong'), ...f.row().querySelectorAll('strong')].map(item => item.textContent.replace(/[\u2068\u2069]/g, ''))
  assert.ok(all.includes(name + ' wants to play') && all.includes(name))
  assert.ok(f.sheetText().includes(place))
  assert.equal([...f.p.dialog.querySelectorAll('img'), ...f.p.dialog.querySelectorAll('script'), ...f.row().querySelectorAll('img')].length, 0)
  assert.doesNotMatch(f.p.document.title, /img/)
})

test('off island: a hidden page asks nothing, and a closed evening is asked about slowly', async () => {
  const f = farHouse()
  await settle()
  const asked = () => f.p.calls.filter(call => call.path === '/api/games/far').length
  let before = asked()
  await f.p.pass(20_000)
  assert.ok(asked() - before <= 5)
  f.p.document.visibilityState = 'hidden'
  before = asked()
  await f.p.pass(60_000)
  assert.equal(asked(), before)
  f.p.document.visibilityState = 'visible'
  f.p.event('visibilitychange')
  await settle()
  assert.equal(asked(), before + 1)
})

test('Play says why a game has to wait while family off island is there', async () => {
  const f = farHouse()
  f.games.games.game('photo').missing = 'far'
  await settle()
  await f.p.pass(1100)
  assert.match(f.p.buttonByKey('games-choose:photo').textContent, /Not off island/)
  await f.tap(f.p.buttonByKey('games-choose:photo'))
  assert.match(f.sheetText(), /Photo Reveal can’t be played while it’s open to family off island.*Choose another game/)
})
