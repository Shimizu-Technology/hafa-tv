// The live path over real connections: what a phone may send, and a TV that signs but stops reading.

import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startFixtureServer } from '../fixture-server.mjs'
import { INPUT_PER_SEC_LIMIT } from '../http.mjs'
import { SAMPLES_DIR } from '../modules.mjs'
import { call, startTvServer, until } from './tv-server.mjs'

function readEvents(res, onEvent) {
  let text = ''
  res.setEncoding?.('utf8')
  res.on('data', chunk => {
    const parts = (text + chunk).split('\n\n')
    text = parts.pop()
    for (const part of parts) {
      const [, event, data] = part.match(/^event: (.*)\ndata: (.*)$/s)
      onEvent(event, JSON.parse(data))
    }
  })
  res.on('error', () => {})
}

// `send` is fetch-like: (path, { body, headers, method }) -> { status, headers, data } or a stream
async function openPhone(send, code, avatar) {
  const phone = { n: 0, view: null, connection: null }
  const post = async (path, body, headers) => {
    const reply = await send(path, { body, headers: { ...(phone.cookie ? { Cookie: phone.cookie } : {}), ...headers } })
    phone.cookie ??= String(reply.headers['set-cookie']).split(';')[0]
    return reply
  }
  await post('/api/session', {})
  assert.equal((await post('/api/join', { code, avatar })).status, 200)
  const stream = await send('/api/stream', { method: 'GET', headers: { Cookie: phone.cookie } })
  readEvents(stream, (event, data) => {
    if (event === 'connection') phone.connection = data.connection
    if (event === 'state') phone.view = data
  })
  await until(() => phone.view && phone.connection, 'the phone')
  const here = setInterval(() => void post('/api/here', { connection: phone.connection }).catch(() => {}), 2_000)
  return Object.assign(phone, {
    post,
    thumb: (more = {}) => post('/api/input', {
      connection: phone.connection, round: phone.view.stageNumber, n: ++phone.n, x: 100, y: 0, button: 0, ...more,
    }),
    command: more => post('/api/do', { connection: phone.connection, stage: phone.view.stageNumber, ...more }),
    stop() { clearInterval(here); stream.destroy() },
  })
}

const plainSend = origin => async (path, { method = 'POST', body, headers }) => {
  const res = await fetch(origin + path, {
    method, headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body),
  })
  if (/event-stream/.test(res.headers.get('content-type'))) {
    const { Readable } = await import('node:stream')
    return Readable.fromWeb(res.body)
  }
  return { status: res.status, headers: Object.fromEntries(res.headers), data: await res.json().catch(() => null) }
}

test('what a phone may send, and 100 thumbs a second from one phone leave the others alone', { timeout: 120_000 }, async t => {
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], restartDelayMs: null })
  const phones = []
  const stop = new AbortController()
  t.after(async () => {
    stop.abort()
    for (const phone of phones) phone.stop()
    await server.close()
  })
  void fetch(`${server.screenUrl}/stream`, { signal: stop.signal }).then(res => res.text()).catch(() => {})
  for (const avatar of server.content.avatars.slice(0, 2)) phones.push(await openPhone(plainSend(server.guestUrl), server.getCode(), avatar))
  const [loud, calm] = phones
  assert.equal((await loud.command({ type: 'start-game', game: 'dots' })).status, 200)
  await until(() => calm.view.panel?.step === 'play', 'the round')

  const refused = [
    [{ x: 101 }, 400], [{ x: 0.5 }, 400], [{ x: '1' }, 400], [{ x: null }, 400], [{ y: null }, 400], [{ button: -1 }, 400],
    [{ n: 0 }, 400], [{ n: 1e300 }, 400], [{ round: null }, 400], [{ connection: '' }, 400], [{ playerId: 'p2' }, 400],
    [{ connection: 'x'.repeat(700) }, 413], [{ connection: 'other' }, 409],
    [{ more: null }, 400], [{ more: [] }, 400], [{ more: Array(73).fill(0) }, 400], [{ more: Array(41).fill(0) }, 400], [{ more: [0.5] }, 400],
    [{ more: [-1001] }, 400], [{ more: [1001] }, 400], [{ more: ['1'] }, 400], [{ more: [[0]] }, 400],
  ]
  for (const [more, status] of refused) assert.equal((await calm.thumb(more)).status, status, JSON.stringify(more))
  assert.equal((await calm.thumb()).status, 200)
  assert.equal((await calm.thumb({ x: null, y: null, more: [7] })).status, 200)
  // The most there may be from a phone that isn't a camera, and the longest numbers: it still fits.
  assert.equal((await calm.thumb({ x: null, y: null, more: Array(40).fill(-1000) })).status, 200)
  assert.equal((await calm.post('/api/input', {}, { Origin: 'https://elsewhere.example' })).status, 403)

  await delay(1_000)
  const answers = []
  const flood = Promise.all(Array.from({ length: 160 }, async (_, i) => {
    await delay(i * 5)
    answers.push((await loud.thumb({ n: 1000 + i })).status)
  }))
  const calmAnswers = []
  for (let i = 0; i < 10; i++) {
    calmAnswers.push((await calm.thumb()).status)
    await delay(60)
  }
  await flood
  assert.deepEqual([...new Set(calmAnswers)], [200])
  assert.equal(answers.length, 160)
  assert.ok(answers.filter(status => status === 200).length <= INPUT_PER_SEC_LIMIT * 2)
  assert.ok(answers.includes(429))
  assert.equal((await loud.post('/api/do', { connection: loud.connection, type: 'set-name', name: 'Loud' })).status, 200) // Its taps have their own allowance.
})

test('eight phones can steer and hammer the button at 50 inputs a second each', async t => {
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], restartDelayMs: null, manualClock: true })
  const phones = []
  const stop = new AbortController()
  t.after(async () => {
    stop.abort()
    for (const phone of phones) phone.stop()
    await server.close()
  })
  const screen = await fetch(`${server.screenUrl}/stream`, { signal: stop.signal })
  void screen.text().catch(() => {})
  for (const avatar of server.content.avatars.slice(0, 8)) {
    phones.push(await openPhone(plainSend(server.guestUrl), server.getCode(), avatar))
  }
  assert.equal((await phones[0].command({ type: 'start-game', game: 'dots' })).status, 200)
  server.advanceTime(3_000)
  await until(() => phones.every(phone => phone.view.panel?.step === 'play'), 'the round on all eight phones')

  let button = 0
  for (let i = 0; i < 100; i++) {
    if (i % 5 === 0) button += 1 // First thumb down.
    if (i % 5 === 2) button += 2 // Second thumb on the same button.
    if (i % 5 === 4) button += 1 // Both up.
    server.advanceTime(20)
    const answers = await Promise.all(phones.map(phone => phone.thumb({ x: i - 50, y: 30, button })))
    assert.ok(answers.every(({ status }) => status === 200), JSON.stringify(answers.map(({ status }) => status)))
  }
})

// Dots in a folder of its own, always so crowded that the TV gets a scene of 30 KB. Small frames would all fit in
// the system's own buffers, and the server would never see that nobody reads.
function crowdedDots(t) {
  const top = mkdtempSync(join(tmpdir(), 'hafa-crowded-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  cpSync(join(SAMPLES_DIR, 'dots'), join(top, 'dots'), { recursive: true })
  const rules = JSON.stringify(new URL('../samples/dots/rules.mjs', import.meta.url).href)
  writeFileSync(join(top, 'dots', 'rules.mjs'), `export * from ${rules}
export const frame = () => Array(600).fill(10)
export const scene = () => ({ more: 'x'.repeat(30_000) })
`)
  return top
}

test('a TV that keeps signing but does not read for 10 s is cut off, is right again when it reads, and End game works', { timeout: 120_000 }, async t => {
  const reports = []
  const tv = await startTvServer({ moduleDirs: [crowdedDots(t)], report: code => reports.push(code) })
  const phones = []
  t.after(async () => {
    for (const phone of phones) phone.stop()
    await tv.close()
  })
  await tv.sign('focus')
  tv.matched()
  await until(() => tv.games.hub.getRoom(), 'the room')
  const { stream: key } = (await tv.sign('pulse')).data
  const seen = []
  let stream
  const watch = async () => {
    stream = await call(tv.games.screenOrigin, `/stream/${key}`, { method: 'GET' })
    readEvents(stream, (event, data) => seen.push({ event, data }))
    stream.once('close', () => seen.push({ event: 'closed' }))
  }
  await watch()
  const beat = setInterval(() => void tv.sign('pulse'), 2_000)
  t.after(() => clearInterval(beat))

  const send = (path, options) => call(tv.games.origin, path, options)
  phones.push(await openPhone(send, tv.games.hub.getRoom().getState().code, 'avatar-01'))
  const [phone] = phones
  assert.equal((await phone.command({ type: 'start-game', game: 'dots' })).status, 200)
  const live = () => seen.filter(({ event }) => event === 'frame' || event === 'scene')
  await until(() => live().length > 5, 'the round')
  const steer = setInterval(() => void phone.thumb().catch(() => {}), 150)
  t.after(() => clearInterval(steer))

  stream.pause()
  const before = seen.length
  await delay(10_000)
  assert.ok(seen.length - before <= 1, 'nothing was read')
  assert.ok(reports.includes('liveScreenBehind'), 'the server noticed')
  assert.equal(tv.games.screenController.getAttempt()?.matched, true, 'still signed in')
  stream.resume()
  await until(() => seen.at(-1).event === 'closed', 'the end of the old stream')
  await watch() // What the page does too.
  await until(() => ['scene', 'frame'].includes(seen.at(-1).event), 'the newest frame')

  // Steps only ever go up, also across the gap, and the last one is the present.
  const steps = live().map(({ data }) => data.t)
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i] >= steps[i - 1])
  const now = steps.at(-1)
  await delay(1_000)
  const later = live().at(-1).data.t
  assert.ok(later - now >= 15 && later - now <= 45, `${later - now} steps in a second`)

  clearInterval(beat)
  await delay(100)
  assert.equal((await tv.sign('End game')).status, 200)
  await until(() => tv.said.some(({ type }) => type === 'finish'), 'finish')
  assert.equal(tv.games.hub.getRoom(), null)
})
