// Offline browser shared by the handoff tests and the supervised Swift journey.
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { ORDER } from './destination.mjs'

export async function vmGrid(f, transform = (_, reply) => reply, cancellation = AbortController) {
  const page = await f.http('/', { method: 'GET' })
  assert.equal(page.code, 200)
  // Match the fixed home.html template. Only the layout and event APIs are simulated.
  const html = page.data.replace(/<!--[\s\S]*?-->/g, '')
  const main = html.match(/<main id="proof-trial"([^>]*)>([\s\S]*?)<\/main>/)
  assert(main, 'served grid needs the proof root')
  assert.doesNotMatch(html, /id="jellyfin-trial"/)
  const [, attributes, content] = main
  // This VM cannot render hidden or inert subtrees or model disabled fieldsets.
  // Reject those templates before any script can report focus. ARIA state
  // alone does not prevent keyboard focus on an unavailable favorite.
  assert.doesNotMatch(html, /<[a-z][^>]*\s(?:disabled|hidden|inert)(?=[\s=/>])/i,
    'served grid requires visible, focusable controls')
  const nav = content.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)
  assert(nav, 'served grid needs navigation')
  const labels = [...nav[1].matchAll(/<button\b[^>]*>([^<]*)<span class="art"[^>]*>.*?<\/span><\/button>/g)].map(match => match[1])
  assert.deepEqual(labels, ORDER, 'served grid must contain the ordered favorites')
  assert.equal((content.match(/<button\b/g) ?? []).length, labels.length, 'served grid has unexpected buttons')
  const elements = { 'proof-trial': { getAttribute: name =>
    attributes.match(new RegExp('(?:^|\\s)' + name + '="([^"]*)"'))?.[1] ?? null } }
  for (const [tag, id] of [['p', 'status'], ['span', 'check'], ['time', 'clock'], ['strong', 'focused']]) {
    const matches = [...content.matchAll(new RegExp(`<${tag} id="${id}"[^>]*>([^<]*)</${tag}>`, 'g'))]
    assert.equal(matches.length, 1, 'served grid needs one ' + id)
    elements[id] = { textContent: matches[0][1] }
  }
  const csp = page.headers['content-security-policy']
  assert.match(csp, /default-src 'none'; connect-src 'self'; script-src 'self'/)
  assert.doesNotMatch(csp, /navigate-to|upgrade-insecure-requests/)
  assert.equal(page.headers['referrer-policy'], 'no-referrer')

  const events = new EventEmitter()
  const handlers = {}, timers = new Map(), navigation = [], packets = [], replies = []
  let nextTimer = 0
  function listen(name, fn, capture) {
    const list = handlers[name] ??= []
    capture ? list.unshift(fn) : list.push(fn)
  }
  const document = { hidden: false, addEventListener: listen, getElementById: name => elements[name],
    querySelectorAll: selector => selector === 'nav button' ? buttons : [] }
  const images = []
  const buttons = labels.map(textContent => ({ textContent,
    querySelector(selector) {
      assert.equal(selector, '.art')
      return { appendChild: image => { this.icon = image } }
    },
    setAttribute(name) {
      assert(!['disabled', 'hidden', 'inert'].includes(name.toLowerCase()), 'served grid lost a focusable button')
    },
    addEventListener(name, fn) { this[name + 'Listener'] = fn },
    focus() {
      if (this.disabled || this.hidden || this.inert) return
      document.activeElement = this
      this.onfocus()
      this.focusListener?.()
    } }))
  function emit(name, data = {}) {
    let stopped = false
    const event = { ...data, defaultPrevented: false, preventDefault() { this.defaultPrevented = true },
      stopImmediatePropagation() { stopped = true } }
    for (const fn of handlers[name] ?? []) {
      fn(event)
      if (stopped) break
    }
    return event.defaultPrevented
  }
  const context = {
    Image: class {
      constructor() { images.push(this) }
      removeAttribute(name) { delete this[name] }
    },
    document, window: { isSecureContext: true, crypto: webcrypto, addEventListener: listen },
    location: { origin: f.origin, replace: url => navigation.push(url) },
    AbortController: cancellation, URL, btoa, TextEncoder, performance: { now: f.now },
    setTimeout(fn, ms) { timers.set(++nextTimer, { fn, at: f.now() + ms }); return nextTimer },
    clearTimeout(id) { timers.delete(id) }, setInterval() {},
    async fetch(path, options) {
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'error')
      assert.equal(options.cache, 'no-store')
      assert(['/begin', '/event'].includes(path))
      const body = JSON.parse(options.body)
      if (body) packets.push(body)
      const reply = await f.http(path, { method: options.method, body, signal: options.signal, photoKey: options.headers['X-Hafa-Photos'] })
      replies.push(reply)
      const kind = body?.[0] ?? 'begin'
      events.emit('received', kind)
      if (options.signal?.aborted) throw Error('Synthetic page close')
      return { ok: reply.code === 200, headers: { get: name => reply.headers[name.toLowerCase()] },
        json: () => transform(kind, JSON.parse(reply.data)) }
    }
  }
  const scripts = [...html.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(m => m[1])
  assert.deepEqual(scripts, ['home.cjs', 'proof.cjs'])
  // Load the real assets as served. The proof URL must resolve to grid.cjs.
  for (const script of scripts) {
    const asset = await f.http('/' + script, { method: 'GET' })
    assert.equal(asset.code, 200)
    runInNewContext(asset.data, context)
  }
  return {
    navigation, packets, replies, images,
    icon: i => buttons[i].icon,
    get focused() { return document.activeElement?.textContent },
    choices: () => packets.filter(packet => packet[0] === 'Jellyfin'),
    get footer() { return elements.check.textContent },
    get label() { return elements.focused.textContent },
    get status() { return elements.status.textContent },
    get comparing() { return [...timers.values()].some(timer => timer.at === f.now() + (f.unattended ? 100 : 500)) },
    press(key = 'Enter') {
      const data = typeof key === 'number' ? { keyCode: key } : { key }
      const prevented = emit('keydown', data)
      emit('keyup', data)
      return prevented
    },
    hide() { emit('pagehide') },
    advance(ms) {
      f.elapse(ms)
      for (const [id, timer] of [...timers]) {
        if (timer.at <= f.now() && timers.delete(id)) timer.fn()
      }
    },
    async choiceReply() {
      for (;;) {
        const [kind] = await once(events, 'received')
        if (kind === 'Jellyfin') return replies.at(-1)
      }
    }
  }
}
