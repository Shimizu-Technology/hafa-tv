// Offline browser shared by the handoff tests and the supervised Swift journey.
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { ORDER } from './destination.mjs'

export async function vmGrid(f, transform = (_, reply) => reply, cancellation = AbortController) {
  const page = await f.http('/', { method: 'GET' })
  assert.equal(page.code, 200)
  assert.match(page.data, /id="proof-trial"/)
  assert.doesNotMatch(page.data, /id="jellyfin-trial"/)
  const csp = page.headers['content-security-policy']
  assert.match(csp, /default-src 'none'; connect-src 'self'; script-src 'self'/)
  assert.doesNotMatch(csp, /navigate-to|upgrade-insecure-requests/)
  assert.equal(page.headers['referrer-policy'], 'no-referrer')

  const elements = { 'proof-trial': { getAttribute: name =>
    name === 'data-jellyfin-local' ? page.data.match(/data-jellyfin-local="([^"]+)"/)?.[1] : null }, status: {}, check: {}, clock: {} }
  const events = new EventEmitter()
  const handlers = {}, timers = new Map(), navigation = [], packets = [], replies = []
  let nextTimer = 0
  function listen(name, fn, capture) {
    const list = handlers[name] ??= []
    capture ? list.unshift(fn) : list.push(fn)
  }
  const document = { hidden: false, addEventListener: listen, getElementById: name => elements[name],
    querySelectorAll: () => buttons }
  const buttons = ORDER.map((textContent, i) => ({ textContent, offsetTop: i < 4 ? 0 : 1,
    setAttribute() {}, addEventListener(name, fn) { this[name + 'Listener'] = fn },
    focus() { document.activeElement = this; this.onfocus(); this.focusListener?.() } }))
  function emit(name, data = {}) {
    let stopped = false
    const event = { ...data, preventDefault() {}, stopImmediatePropagation() { stopped = true } }
    for (const fn of handlers[name] ?? []) {
      fn(event)
      if (stopped) break
    }
  }
  const context = {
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
      const reply = await f.http(path, { method: options.method, body, signal: options.signal })
      replies.push(reply)
      const kind = body?.[0] ?? 'begin'
      events.emit('received', kind)
      if (options.signal?.aborted) throw Error('Synthetic page close')
      return { ok: reply.code === 200, json: () => transform(kind, JSON.parse(reply.data)) }
    }
  }
  const scripts = [...page.data.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1])
  assert.deepEqual(scripts, ['home.cjs', 'proof.cjs'])
  // Load the real assets as served. The proof URL must resolve to grid.cjs.
  for (const script of scripts) {
    const asset = await f.http('/' + script, { method: 'GET' })
    assert.equal(asset.code, 200)
    runInNewContext(asset.data, context)
  }
  return {
    navigation, packets, replies,
    get focused() { return document.activeElement?.textContent },
    choices: () => packets.filter(packet => packet[0] === 'Jellyfin'),
    get status() { return elements.status.textContent },
    get comparing() { return [...timers.values()].some(timer => timer.at === f.now() + 500) },
    press(key = 'Enter') { emit('keydown', { key }); emit('keyup', { key }) },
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
