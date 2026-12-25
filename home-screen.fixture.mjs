// The TV's photo screen as the service serves it, in a real browser, driven by keys. The answers of the TV
// service are made up here and follow `tv`, so every state of the screen can be reached. No TV, no signatures.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { ORDER } from './destination.mjs'
import { gridHandler } from './proof.mjs'

const NAME = 'launcher.example.test:8754', TV = '10.0.0.20', KEY = 'a'.repeat(32)
const JELLYFIN = 'http://10.0.0.10:8753/web/index.html', GAMES = 'games.example.test'
export const MUSIC = {
  Spotify: { title: 'Music plays from your phone', steps: ['Open Spotify on your phone', 'Tap the speaker sign', 'Choose this TV'] }
}
// A drawn landscape, light or dark.
const scene = dark => {
  const [top, bottom, far, near] = dark ? ['#0a1322', '#26344d', '#141d2c', '#070b12'] : ['#cfe6f5', '#fdf6e3', '#dfe7d2', '#f3ead2']
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><defs><linearGradient id="a" x2="0" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs><path fill="url(#a)" d="M0 0h1920v1080H0z"/><circle cx="1350" cy="330" r="110" fill="${dark ? '#e6e2cf' : '#ffffff'}"/><path fill="${far}" d="M0 720Q480 480 960 700T1920 620V1080H0z"/><path fill="${near}" d="M0 860Q620 720 1160 880T1920 820V1080H0z"/></svg>`
}

export async function homeScreen({ cards = MUSIC } = {}) {
  const tv = { enabled: name => name !== 'Spotify', dark: true, theme: 'none', message: null, taken: '2019-06-14', games: 'ready',
    last: null, choice: { state: 'nativeChoice' }, down: false, events: [] }
  const page = { begin: () => null, submit: () => null }
  const serve = gridHandler(NAME, TV, page, () => {}, {
    jellyfinLocal: '10.0.0.10', combinedTrial: true, comesBack: true, published: {}, gamesHost: GAMES
  })
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/photos/')) {
      res.setHeader('Content-Type', 'image/svg+xml')
      return res.end(scene(tv.dark))
    }
    if (req.method === 'GET') {
      const headers = {}
      let code = 200
      await serve({ method: 'GET', url: req.url, headers: { host: NAME }, socket: { encrypted: true, remoteAddress: TV } }, {
        setHeader(name, value) { headers[name] = value }, writeHead(value) { code = value },
        end(body = '') { res.writeHead(code, headers); res.end(body) }
      })
      return
    }
    let body = ''
    for await (const chunk of req) body += chunk
    const reply = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)) }
    if (tv.down) return res.destroy()
    if (req.url === '/begin') {
      return reply({ id: 'x', challenge: 'c', combinedTrial: true, unattended: true, activationPulse: true, jellyfinDestination: JELLYFIN,
        gamesDestination: `https://${GAMES}:8757/`, tiles: ORDER.map(name => ({ name, enabled: tv.enabled(name), reason: '' })),
        ...(cards && { cards }), ...(tv.last && { last: tv.last }) })
    }
    const [event] = JSON.parse(body)
    tv.events.push(event)
    if (ORDER.includes(event)) return tv.choice ? reply(tv.choice) : res.destroy()
    if (event === 'focus') return reply({ state: 'comparing', challenge: 'c' })
    if (event === 'Games') tv.games = 'opening'
    res.setHeader('X-Hafa-Photos', KEY)
    res.setHeader('X-Hafa-Photo-Count', '3')
    reply({ state: 'active', challenge: 'c', games: tv.games, home: { seconds: 60, theme: tv.theme,
      message: tv.message && { text: tv.message, left: 60000 }, taken: { 0: tv.taken, 1: tv.taken, 2: tv.taken } } })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { tv, url: `http://127.0.0.1:${server.address().port}/`, close() { server.closeAllConnections(); server.close() } }
}

function findBrowser() {
  const found = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path))
  if (found) return found
  for (const cache of [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
    for (const dir of existsSync(cache) ? readdirSync(cache).sort().reverse() : []) {
      for (const path of ['chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux/chrome']) {
        if (existsSync(join(cache, dir, path))) return join(cache, dir, path)
      }
    }
  }
  return existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : null
}

const KEYS = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13, Back: 461 }

// One browser at 1920x1080 with nothing but keys, or null where there is none.
export async function remote() {
  const path = findBrowser()
  if (!path) return null
  const profile = mkdtempSync(join(tmpdir(), 'hafa-home-screen-'))
  const child = spawn(path, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'] })
  const closed = new Promise(resolve => child.once('exit', resolve))
  const address = await new Promise((resolve, reject) => {
    let text = ''
    child.stderr.on('data', chunk => {
      text += chunk
      const found = /ws:\/\/([^/\s]+)\//.exec(text)
      if (found) resolve(found[1])
    })
    child.once('exit', () => reject(Error('The browser ended')))
  })
  const target = (await (await fetch(`http://${address}/json/list`)).json()).find(one => one.type === 'page')
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise(resolve => { socket.onopen = resolve })
  let id = 0
  const waiting = new Map()
  socket.onmessage = event => {
    const message = JSON.parse(event.data), done = waiting.get(message.id)
    waiting.delete(message.id)
    done?.(message)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, message => message.error ? reject(Error(message.error.message)) : resolve(message.result))
    socket.send(JSON.stringify({ id, method, params }))
  })
  await send('Page.enable')
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
  const run = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  const until = async (expression, ms = 60000) => {
    for (const end = Date.now() + ms; !await run(expression);) {
      if (Date.now() > end) throw Error('Waited in vain for ' + expression + '\n' + await run('document.body.innerText'))
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  return {
    run, until,
    size: (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }),
    async open(url) {
      await send('Page.navigate', { url: 'about:blank' })
      await send('Page.navigate', { url })
      await until("!!document.querySelector('nav button[data-unavailable=false]') && !!document.querySelector('#backdrop > .on')")
    },
    async press(...keys) {
      for (const key of keys) {
        const params = { key, code: key, windowsVirtualKeyCode: KEYS[key] }
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...params })
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params })
      }
    },
    async picture() { return Buffer.from((await send('Page.captureScreenshot', { format: 'jpeg', quality: 82 })).data, 'base64') },
    async close() {
      socket.close()
      child.kill('SIGKILL')
      await closed
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}
