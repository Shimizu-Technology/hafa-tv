#!/usr/bin/env node
// How long from a thumb to the picture? Phones and the TV are pages in one headless Chrome on this computer, so
// they share one clock. It plays Dots, and it isn't part of the tests: the numbers depend on how busy the computer is.
//
//   node games/live/measure.mjs                  8 phones for a minute
//   node --expose-gc games/live/measure.mjs --phones 8 --minutes 10     and whether memory stays level
//   node games/live/measure.mjs --tv --phones 3  the real TV server and its signed page, over HTTPS
//
// Every phone's thumb moves 30 times a second through the browser's own touch input, and turns round about once a
// second. The clock starts when the phone's page gets the touch that turned, and stops when the TV has painted that
// player's dot at least 2 px back the other way, at the browser's next paint. The rest is not in it: a phone's glass,
// Wi-Fi, and the TV's own screen.

import { cpus, loadavg } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { startFixtureServer } from '../fixture-server.mjs'
import { SAMPLES_DIR } from '../modules.mjs'
import { openBrowser } from '../test-browser.mjs'
import { HOST, startTvServer } from './tv-server.mjs'

const option = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at < 0 ? fallback : Number(process.argv[at + 1])
}
const PHONES = option('phones', 8)
const MINUTES = option('minutes', 1)
const isTv = process.argv.includes('--tv')
const TURN_MS = 1_000

const cleanUp = []
const t = { after: run => cleanUp.push(run) }
const flags = [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--ignore-certificate-errors', '--enable-precise-memory-info']

const share = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]
function line(what, values) {
  const sorted = [...values].sort((a, b) => a - b)
  console.log(`${what}: half within ${share(sorted, 0.5).toFixed(0)} ms, 95% within ${share(sorted, 0.95).toFixed(0)} ms, the most ${sorted.at(-1).toFixed(0)} ms (${sorted.length})`)
}

// Dots draws every player's face on a circle of 20, in order, so that's where the picture says each one is.
const WATCH_TV = `(() => {
  const arc = CanvasRenderingContext2D.prototype.arc
  const drawImage = CanvasRenderingContext2D.prototype.drawImage
  const clock = () => performance.timeOrigin + performance.now()
  window.seen = []
  window.gaps = []
  let now = null
  let last = 0
  CanvasRenderingContext2D.prototype.drawImage = function (...more) {
    if (more.length === 3) {
      now = []
      const picture = now
      requestAnimationFrame(() => {
        const at = clock()
        if (last && at - last < 2000) gaps.push(at - last)
        last = at
        if (picture.length) seen.push([at, ...picture])
      })
    }
    return drawImage.apply(this, more)
  }
  CanvasRenderingContext2D.prototype.arc = function (x, y, size, ...more) {
    if (size === 20 && now) now.push(x)
    return arc.call(this, x, y, size, ...more)
  }
})()`

const WATCH_PHONE = `(() => {
  window.touches = []
  performance.setResourceTimingBufferSize(50000)
  document.addEventListener('pointermove', ev => {
    const side = ev.clientX > innerWidth / 2 ? 1 : -1
    if (touches.length === 0 || touches.at(-1)[1] !== side) touches.push([performance.timeOrigin + ev.timeStamp, side])
  }, true)
})()`

const onTheWay = (turns, heard) => turns.slice(1).flatMap(([at, side], i) => {
  const there = heard.find(([time, way]) => time > at && way === side)
  return there && there[0] < (turns[i + 2]?.[0] ?? 0) ? [there[0] - at] : []
})

function answers(turns, seen, who, heard, afterServer) {
  const found = []
  for (let i = 1; i < turns.length; i++) {
    const [at, side] = turns[i]
    const until = turns[i + 1]?.[0] ?? at
    let edge = null
    for (const picture of seen) {
      if (picture[0] <= at) { edge = picture[who + 1]; continue }
      if (picture[0] >= until || edge === null || edge === undefined) break
      const x = picture[who + 1]
      if (side * x < side * edge) edge = x // Still going the old way.
      else if (side * (x - edge) >= 2) {
        found.push(picture[0] - at)
        const arrived = heard.find(([time, way]) => time > at && time <= picture[0] && way === side)
        if (arrived) afterServer.push(picture[0] - arrived[0])
        break
      }
    }
  }
  return found
}

try {
  let server
  let tvServer = null
  if (isTv) {
    tvServer = await startTvServer()
    t.after(() => tvServer.close())
    server = { hub: tvServer.games.hub, guest: tvServer.games.origin, tv: tvServer.games.screenOrigin, code: () => tvServer.games.hub.getRoom()?.getState().code }
  } else {
    const fixture = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], restartDelayMs: null })
    t.after(() => fixture.close())
    server = { hub: fixture.hub, guest: fixture.guestUrl, tv: fixture.screenUrl, code: () => fixture.getCode() }
  }
  const tvBrowser = await openBrowser(t, { args: flags })
  if (!tvBrowser) throw new Error('no Chrome here')

  const tv = await tvBrowser.page({ width: 1280, height: 720, url: `${server.tv}/` })
  if (isTv) {
    for (const end = Date.now() + 30_000; !tvServer.games.hub.getRoom() && Date.now() < end; await delay(500)) {
      if (tvServer.said.length > 1) tvServer.matched()
    }
  }
  await tv.until(`document.body.innerText.includes('${server.code()}')`, 'the room code', 30_000)
  const phones = []
  for (let i = 0; i < PHONES; i++) {
    const phone = await tvBrowser.page({ width: 390, height: 844, mobile: true, url: `${server.guest}/#${server.code()}` })
    await phone.until(`document.querySelector('.avatar-tile:not([disabled])')`, 'a face to choose', 30_000)
    await phone.run(`document.querySelectorAll('.avatar-tile')[${i}].click()`)
    await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
    await phone.until(`!document.getElementById('more-btn').hidden`, 'the lobby', 30_000)
    phones.push(phone)
    if (isTv) await delay(6_000) // All from one address: the last page's spare connections have to close first.
  }
  await tv.run(WATCH_TV)
  // When each thumb's turn got to the server: [time, side] for each phone.
  const heard = phones.map(() => [])
  const { hub } = server
  const { input } = hub
  const seats = hub.getRoom().getState().players.map(player => player.tokenHash)
  let taken = 0
  hub.input = (token, connection, thumb) => {
    const mine = heard[seats.indexOf(token)]
    const at = performance.timeOrigin + performance.now()
    const reply = input(token, connection, thumb)
    if (reply.ok) {
      taken += 1
      if (thumb.x && mine.at(-1)?.[1] !== Math.sign(thumb.x)) mine.push([at, Math.sign(thumb.x)])
    }
    return reply
  }
  for (const phone of phones) await phone.run(WATCH_PHONE)

  const press = words => phones[0].run(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('${words}'))?.click()`)
  const sees = words => phones[0].run(`document.body.innerText.includes('${words}')`)
  const pads = () => phones[0].run(`Boolean(document.querySelector('.dots-pad'))`)

  let over = false
  // A thumb that never rests, as a child's doesn't: it wobbles all the time and turns round now and then.
  async function steer(phone, i) {
    let side = 1
    let turnAt = Date.now() + TURN_MS * (i / PHONES)
    let held = false
    for (let k = 0; !over; k++) {
      const started = Date.now()
      if (!(await phone.run(`Boolean(document.querySelector('.dots-pad'))`))) {
        if (held) await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        held = false
      } else {
        if (started >= turnAt) {
          side = -side
          turnAt = started + TURN_MS * (0.75 + Math.random() / 2)
        }
        const touchPoints = [{ x: held ? 195 + side * 80 : 195, y: 520 + (k % 5) * 6 }]
        await phone.send('Input.dispatchTouchEvent', { type: held ? 'touchMove' : 'touchStart', touchPoints })
        held = true
      }
      await delay(Math.max(1, 33 - (Date.now() - started)))
    }
  }

  // Every half minute: work out what was recorded and throw the records away, so they aren't counted as memory.
  const all = []
  const half = []
  const afterServer = []
  const answered = []
  const gaps = []
  const memory = []
  async function look() {
    const seen = await tv.run('seen.splice(0)')
    gaps.push(...await tv.run('gaps.splice(0)'))
    for (let i = 0; i < phones.length; i++) {
      const turns = await phones[i].run('touches.splice(0)')
      all.push(...answers(turns, seen, i, heard[i], afterServer))
      half.push(...onTheWay(turns, heard[i].splice(0)))
      answered.push(...await phones[i].run(`(() => {
        const took = performance.getEntriesByType('resource').filter(e => e.name.endsWith('/api/input')).map(e => e.duration)
        performance.clearResourceTimings()
        return took
      })()`))
    }
    if (!globalThis.gc) return
    await tv.send('HeapProfiler.collectGarbage')
    globalThis.gc()
    const { heapUsed, rss } = process.memoryUsage()
    memory.push([(Date.now() - began) / 60_000, heapUsed / 2 ** 20, rss / 2 ** 20, await tv.run('performance.memory.usedJSHeapSize') / 2 ** 20])
  }

  const rounds = new Set()
  let nextLook = 30_000
  const began = Date.now()
  const loads = [loadavg()[0]]
  await press('More games')
  await phones[0].until(`[...document.querySelectorAll('button')].some(b => b.innerText.includes('Dots'))`)
  await press('Dots')
  // A tap on a game only chooses it. Then comes Play, and OK on the how-to.
  await phones[0].until(`[...document.querySelectorAll('button')].some(b => b.innerText.includes('Play Dots') && !b.disabled)`, 'the Play button')
  await press('Play Dots')
  await phones[0].until(`document.querySelector('.howto-ok-btn')?.click() || document.querySelector('.dots-pad')`, 'the pad')
  const thumbs = phones.map(steer)
  while (Date.now() - began < MINUTES * 60_000) {
    if (!(await pads()) && await sees('Play again')) await press('Play again')
    const state = hub.getRoom().getState()
    if (state.status === 'playing' && state.game.state.step === 'play') rounds.add(state.stageNumber)
    if (Date.now() - began >= nextLook) {
      nextLook += 30_000
      loads.push(loadavg()[0])
      await look()
    }
    await delay(500)
  }
  over = true
  await Promise.all(thumbs)

  await look()

  console.log(`${PHONES} phones and ${isTv ? 'the signed TV page' : 'the party TV page'}, ${MINUTES} min, ${rounds.size} rounds, ${taken} inputs taken. Load average ${Math.min(...loads).toFixed(0)} to ${Math.max(...loads).toFixed(0)}, ${cpus().length} cores`)
  line('Thumb to picture', all)
  line('  thumb to server', half)
  if (afterServer.length) line('  server to picture', afterServer)
  line('An input and its answer', answered)
  line('From one TV picture to the next', gaps)
  for (const [minute, heap, whole, page] of memory) {
    console.log(`  minute ${minute.toFixed(1)}: server heap ${heap.toFixed(1)} MB, server process ${whole.toFixed(0)} MB, TV page heap ${page.toFixed(2)} MB`)
  }
} finally {
  for (const run of cleanUp.reverse()) await run()
}
