// The browsers, their pages, and what each page writes down about itself. Playwright isn't part of this
// repo: it's looked for on this computer, and there's a clear message when it isn't there.

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PHOTO_ADDRESS } from '../photo-names.mjs'
import { frameLines } from './secrets.mjs'

const HOME_COPY = join(homedir(), '.cache/hafa-tv-try')
const HELP = `Playwright isn't on this computer. It stays outside the repo:

  npm install --prefix ~/.cache/hafa-tv-try playwright-core@1.64.1
  ~/.cache/hafa-tv-try/node_modules/.bin/playwright-core install chromium webkit

or point HAFA_PLAYWRIGHT at a folder that has playwright-core. The fast runs need no browser:
  node games/try/simulate.mjs <game>`

export class NoPlaywright extends Error {}

export function loadPlaywright() {
  const require = createRequire(import.meta.url)
  const places = [process.env.HAFA_PLAYWRIGHT, join(HOME_COPY, 'node_modules/playwright-core')].filter(Boolean)
  const place = places.find(existsSync)
  try { return require(place ?? 'playwright-core') } catch { throw new NoPlaywright(HELP) }
}

export async function openBrowser(name) {
  const engine = loadPlaywright()[name]
  if (!existsSync(engine.executablePath())) throw new NoPlaywright(`Playwright is here, but its ${name} isn't.\n\n${HELP}`)
  return engine.launch({
    headless: true,
    handleSIGINT: false, // play.mjs puts everything away itself.
    handleSIGTERM: false,
    handleSIGHUP: false,
    ...(name === 'chromium' ? { args: [...(process.env.HAFA_SOUND === 'on' ? [] : ['--mute-audio']), '--disable-gpu', '--disable-background-networking'] } : {}),
  })
}

// Runs in every page before its own code. It only watches, and can pretend the screen is locked.
function watchPage() {
  const log = window.__try = { events: [], taps: [], freezes: [], painted: [], drawn: [], locked: false, connection: null, live: { scene: null, frame: null } }
  const now = () => performance.timeOrigin + performance.now()

  for (const [key, value] of [['hidden', () => log.locked], ['visibilityState', () => (log.locked ? 'hidden' : 'visible')]]) {
    Object.defineProperty(document, key, { configurable: true, get: value })
  }
  log.lock = on => {
    log.locked = on
    document.dispatchEvent(new Event('visibilitychange'))
  }

  // What came in over the stream, and which stage (and step of a live round) it was about.
  const RealEventSource = window.EventSource
  let streams = 0
  window.EventSource = class extends RealEventSource {
    constructor(...args) {
      super(...args)
      const stream = ++streams
      for (const type of ['connection', 'state', 'frame', 'scene', 'replaced']) {
        super.addEventListener(type, event => {
          let data = null
          try { data = JSON.parse(event.data) } catch { /* only counted */ }
          if (this.readyState === 2) return
          if (type === 'connection') log.connection = event.data
          if (type === 'scene') log.live = { stage: data.r, step: data.t, scene: data.s, frame: data.f }
          if (type === 'frame') Object.assign(log.live, { step: data.t, frame: data.f })
          log.events.push({ at: now(), stream, type, stage: data?.stageNumber ?? data?.r ?? null, step: data?.t ?? null })
          if (log.events.length > 20_000) log.events.splice(0, 10_000)
        })
      }
    }
  }

  // The TV's own code hands every view it draws to its renderer's setView.
  let drawn = null
  let screens
  Object.defineProperty(window, 'HafaGameScreen', {
    configurable: true,
    get: () => screens,
    set(value) {
      screens = value
      const make = value.createScreenRenderer
      if (!make) return
      value.createScreenRenderer = (...args) => {
        const renderer = make(...args)
        const { setView } = renderer
        renderer.setView = view => {
          drawn = view?.stageNumber ?? drawn
          return setView(view)
        }
        return renderer
      }
    },
  })

  // And which step of a live round the game's own panel was told to draw.
  let live
  Object.defineProperty(window, 'HafaLive', {
    configurable: true,
    get: () => live,
    set(value) {
      live = value
      const make = value.createPlayer
      value.createPlayer = (...args) => {
        const player = make(...args)
        const from = new WeakMap() // a frame's numbers -> which one it was
        const known = take => data => {
          if (data && typeof data.f === 'object' && data.f) from.set(data.f, { stage: data.r, step: data.t })
          return take(data)
        }
        const { attach } = player
        return {
          ...player,
          scene: known(player.scene),
          frame: known(player.frame),
          attach: panel => attach(panel && {
            ...panel,
            scene: (...all) => panel.scene(...all),
            frame: panel.frame && ((...all) => panel.frame(...all)),
            draw(numbers, ...rest) {
              const one = from.get(numbers)
              const last = log.drawn.at(-1)
              if (one && (one.stage !== last?.stage || one.step !== last.step)) log.drawn.push({ at: now(), ...one })
              if (log.drawn.length > 20_000) log.drawn.splice(0, 10_000)
              return panel.draw(numbers, ...rest)
            },
          }),
        }
      }
    },
  })

  // From a finger to the first thing that changes. The timer bar always moves, so it doesn't count.
  let touchedAt = null
  addEventListener('pointerdown', () => { touchedAt = now() }, true)
  new MutationObserver(list => {
    if (touchedAt === null) return
    const real = list.some(({ target }) => !(target.nodeType === 1 ? target : target.parentElement)?.closest('.timer-track, .countdown-big'))
    if (!real) return
    log.taps.push(now() - touchedAt)
    touchedAt = null
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })

  let last = now()
  requestAnimationFrame(function step() {
    const at = now()
    if (at - last > 250 && !log.locked) log.freezes.push({ at: last, ms: Math.round(at - last) })
    last = at
    // Which stage was really on the TV, and since when.
    const stage = drawn
    if (stage !== null && stage !== log.painted.at(-1)?.stage) log.painted.push({ at, stage })
    requestAnimationFrame(step)
  })
}

// What went wrong in a page, and in which line of which file.
export function whatAndWhere(error) {
  const [, file, line] = /\/([^/\s?]+\.m?js)[^:\s]*:(\d+)/.exec(error?.stack ?? '') ?? []
  return `${String(error?.message ?? error).split('\n')[0]}${file ? ` (${file}:${line})` : ''}`
}

// An answer no page of ours should ever get. A 409 is part of playing: too late, already done, another tab. So is
// a picture that's not there: the round went on while the TV asked. party.mjs looks whether it stays away.
export function isBadAnswer(method, status, url) {
  if (status >= 500) return true
  if (method === 'POST') return status === 400 || status === 404
  const { pathname } = new URL(url)
  if (status === 404 && pathname === '/camera') return false // A phone asks whether there is one. It takes the model of a body.
  return status >= 400 && pathname !== '/favicon.ico' && !(status === 404 && (PHOTO_ADDRESS.test(pathname) || pathname.startsWith('/mirror/')))
}

// One screen: its own cookies, its own relay, its own size. A guest from far away comes over no relay, from a zone of their
// own, and what their page really gets over its line is kept here instead.
export async function openScreen(browser, { name, relay, url, width, height, phone = true, webkit = false, theme = 'dark', zone }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    isMobile: phone,
    colorScheme: theme,
    ignoreHTTPSErrors: true,
    ...(relay && { proxy: { server: relay.url } }),
    timezoneId: zone,
  })
  context.setDefaultTimeout(20_000)
  await context.addInitScript(watchPage)
  const screen = {
    name, relay: relay ?? { chunks: [], drops: 0, set() {} }, context, width, height, phone, webkit, theme, page: null, errors: [], answers: {}, bad: [], steeredAt: 0,
    async open(address = url) {
      const page = await context.newPage()
      if (!relay) page.on('websocket', line => line.on('framereceived', ({ payload }) => screen.relay.chunks.push({ at: Date.now(), path: '/line', request: line, bytes: Buffer.from(frameLines(String(payload))) })))
      page.on('pageerror', error => screen.errors.push(whatAndWhere(error)))
      page.on('console', message => {
        // Failed requests are counted by their answers below. A cut line isn't the page's fault, and
        // Playwright adds a style of its own to take a picture in WebKit.
        if (webkit && message.text().startsWith('Refused to apply a stylesheet')) return
        if (message.type() === 'error' && !/^(Failed to load resource|WebSocket)|^[^\n]*net::ERR/.test(message.text())) screen.errors.push(message.text())
      })
      page.on('response', response => {
        const method = response.request().method()
        if (isBadAnswer(method, response.status(), response.url())) screen.bad.push(`${method} ${new URL(response.url()).pathname}: ${response.status()}`)
        if (method !== 'POST') return
        if (response.url().endsWith('/api/input') && response.ok()) screen.steeredAt = Date.now() // A thumb that counted.
        if (!response.url().endsWith('/api/do')) return
        const answer = String(response.status())
        screen.answers[answer] = (screen.answers[answer] ?? 0) + 1
      })
      await page.goto(address, { waitUntil: 'load' })
      return page
    },
    log: () => screen.page.evaluate(() => {
      const { events, taps, freezes, painted, drawn } = window.__try
      return { events, taps, freezes, painted, drawn, memory: performance.memory?.usedJSHeapSize ?? null }
    }).catch(() => null),
    showing: () => screen.page.evaluate(() => (document.querySelector('[data-screen]')?.getAttribute('data-screen') ?? '')).catch(() => ''),
    text: () => screen.page.evaluate(() => document.body.innerText).catch(() => ''),
  }
  screen.page = await screen.open()
  return screen
}

// What a person does with a phone. Every touch waits as long as that person takes to reach the button.
export function makeHand(screen, person, pause) {
  const place = where => (typeof where === 'string' ? screen.page.locator(where).first() : where)
  const reach = async where => {
    const target = place(where)
    await target.waitFor({ state: 'visible', timeout: 3_000 })
    await pause(person.reactMs())
    return target
  }
  async function press(where, ms, path = []) {
    const target = await reach(where)
    await target.scrollIntoViewIfNeeded({ timeout: 2_000 })
    const box = await target.boundingBox()
    const { mouse } = screen.page
    const at = ([x, y]) => [box.x + x * box.width, box.y + y * box.height]
    const points = path.length > 0 ? path : [[0.5, 0.5]]
    await mouse.move(...at(points[0]))
    await mouse.down()
    try {
      for (const point of points) {
        await mouse.move(...at(point))
        await pause(ms / points.length)
      }
    } finally {
      await mouse.up()
    }
  }
  return {
    get page() { return screen.page }, // Another one after a second tab.
    async tap(where) { await (await reach(where)).tap({ timeout: 3_000 }) },
    async write(where, text) {
      const target = await reach(where)
      await target.tap({ timeout: 3_000 })
      await target.pressSequentially(text, { delay: 40 })
    },
    // Press and keep a finger there: `path` moves it, in parts of the thing's width and height.
    hold: (where, ms = 800) => press(where, ms),
    drag: (where, path, ms = 800) => press(where, ms, path),
  }
}

// Nobody wrote a bot for this game: fill in what's empty, or tap anything that can be tapped.
export async function pressAnything(hand, person) {
  const field = hand.page.locator('.game-panel input:visible:enabled').first()
  if (await field.count() > 0 && await field.inputValue() === '') await hand.write(field, `word ${person.pick(99)}`)
  const buttons = hand.page.locator('.game-panel button:visible:enabled')
  const count = await buttons.count()
  if (count === 0) return false
  await hand.tap(buttons.nth(person.pick(count)))
  return true
}
