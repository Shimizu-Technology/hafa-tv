// The TV for tests, with the parts that decide which photo is in front: the real host (proof.mjs) writes the report as it
// sends the photos, and the real page (home.cjs) loads, shows and fades them. Only the browser under the page is made up,
// and its clock, which goes as fast as a test wants.
//
//   const tv = photoTv({ dir, statusDir, ownerUid, groupGid })
//   await tv.pass(20_000, second => …)   the time goes by, a second at a time
//   tv.front()    the id of the photo on the screen, or null. What anybody in front of the TV would say
//   tv.report()   what the TV says itself (status/now.json)
//   tv.breaks.add(id)   that photo gets to the page and can't be drawn
//   tv.hide(true) an app is over the page

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { NOW_FILENAME, parseNowStatus } from '../published-manifest.mjs'
import { createNowStatusWriter, createPhotoOrder, createPublishedReader } from '../published.mjs'
import { gridHandler } from '../proof.mjs'

const HOST = 'tv.example.test:8754'
const TV = '192.0.2.10'
const LEASE_MS = 8_000
const script = readFileSync(new URL('../home.cjs', import.meta.url), 'utf8')
const turns = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)) }

export function photoTv({ dir, statusDir, ownerUid = process.geteuid(), groupGid }, { start = Date.now(), random } = {}) {
  let time = 0
  let session = 'one'
  let key = null
  let hidden = false
  let nextBeat = 0
  const breaks = new Set()
  const names = new Map() // Address to photo.
  const status = createNowStatusWriter({ dir: statusDir, ownerUid, groupGid })
  let sending = null
  const reader = createPublishedReader({ dir, ownerUid, groupGid })
  const serve = gridHandler(HOST, TV, {
    live: () => session, begin: () => null, comparison: () => '', submit: async () => ({ state: 'active', challenge: 'next' })
  }, () => {}, {
    published: { ...reader, readPhoto: id => { sending = id; return reader.readPhoto(id) }, order: createPhotoOrder({ random }) },
    nowStatus: status, clock: () => time, wallClock: () => start + time
  })
  const socket = { encrypted: true, remoteAddress: TV, writable: true }

  async function ask(url, { method = 'GET', headers = {}, body } = {}) {
    const answer = { status: 200, headers: {}, body: null }
    await serve({
      url, method, socket, headers: { host: HOST, ...headers },
      async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body) }
    }, {
      writable: true, socket, setHeader(name, value) { answer.headers[name.toLowerCase()] = value },
      writeHead(code) { answer.status = code }, end(data) { answer.body = data }
    })
    return answer
  }

  // --- The browser ---

  const timers = new Map()
  let count = 0
  const layers = []
  const images = []
  const listeners = {}
  const backdrop = {
    appendChild(item) { item.parentNode = backdrop; layers.push(item) },
    removeChild(item) { layers.splice(layers.indexOf(item), 1); item.parentNode = null },
    replaceChild(item, old) { layers[layers.indexOf(old)] = item; item.parentNode = backdrop }
  }
  class Image {
    constructor() { Object.assign(this, { style: {}, className: '' }); images.push(this) }
    removeAttribute(name) { delete this[name] }
  }
  const document = {
    body: { className: '' }, get hidden() { return hidden },
    createElement: () => ({ children: [], style: {}, appendChild(child) { this.children.push(child); child.parentNode = this }, getContext: () => ({ drawImage() {} }) }),
    querySelectorAll: () => Array.from({ length: 7 }, () => ({ setAttribute() {}, focus() {}, offsetTop: 0 })),
    querySelector: () => ({ getAttribute: name => name === 'data-published-photos' ? 'true' : null }),
    getElementById: id => id === 'backdrop' ? backdrop : id === 'taken' ? null : { textContent: '' },
    addEventListener(name, listener) { listeners[name] = listener }
  }
  class PageDate extends Date { static now() { return start + time } }
  const window = { location: {}, isSecureContext: true, crypto: {}, matchMedia: () => ({ matches: false }), addEventListener() {} }
  runInNewContext(script, {
    window, document, Image, Date: PageDate, performance: { now: () => time },
    setTimeout(run, ms) { timers.set(++count, { run, at: time + ms }); return count },
    clearTimeout(id) { timers.delete(id) }, setInterval() {}
  })
  const page = window.hafaBackdrop

  async function load() {
    for (let image; (image = images.shift());) {
      if (!image.src) continue
      sending = null
      const { status: code } = await ask(image.src)
      if (code !== 200) image.onerror?.()
      else {
        names.set(image, sending)
        if (breaks.has(sending)) image.onerror?.()
        else image.onload?.()
      }
      await turns()
    }
  }

  // As grid.cjs does it with an answer.
  async function beat() {
    const reply = await ask('/event', {
      method: 'POST', body: JSON.stringify(['pulse', null, 'c2ln']),
      headers: { origin: 'https://' + HOST, 'content-type': 'application/json', ...(key && { 'x-hafa-photos': key }) }
    })
    key = reply.headers['x-hafa-photos'] ?? null
    if (!key) return page.clear()
    const { home } = JSON.parse(reply.body)
    page.speed(home.seconds)
    page.key(key, Number(reply.headers['x-hafa-photo-count']), { monoFrom: time, monoUntil: time + LEASE_MS, wallFrom: start + time, wallUntil: start + time + LEASE_MS })
    if (home.show) page.show(home.show.ticket, home.show.left)
    else page.show(null)
  }

  async function run(until) {
    for (;;) {
      const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0] ?? []
      if (!timer || timer.at > until) break
      timers.delete(id)
      time = Math.max(time, timer.at)
      timer.run()
      await turns()
      await load()
    }
    time = until
  }

  return {
    breaks,
    now: () => start + time,
    ran: () => time,
    front() {
      const up = layers.findLast(({ className }) => className.split(' ').includes('on'))
      return names.get(up) ?? names.get(up?.children?.find(child => names.has(child))) ?? null // An upright one has a frame.
    },
    async report() {
      await status.flush()
      const path = join(statusDir, NOW_FILENAME)
      return existsSync(path) ? parseNowStatus(readFileSync(path)) : null
    },
    async pass(ms, each = () => {}) {
      for (let left = ms; left > 0; left -= 1_000) {
        if (!hidden && time >= nextBeat) {
          nextBeat = time + 2_000
          await beat()
          await load()
        }
        await run(time + 1_000)
        await each()
      }
    },
    // The page goes away under an app, and the host hears that its session is over.
    hide(value) {
      hidden = value
      listeners.visibilitychange?.()
      session = value ? null : session + '+'
      key = null
      nextBeat = 0
      serve.sync()
    }
  }
}
