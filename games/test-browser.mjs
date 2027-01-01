// A headless Chrome for page tests, driven over its debugging socket. No packages needed.
//
//   const browser = await openBrowser(t)              null when there's no Chrome: skip the test
//   const page = await browser.page({ width, height, url, mobile })   its own cookies, or with `beside: page` that page's
//   await page.run('document.title')                  the value of an expression
//   await page.until('condition', 'what for')         tries until it's true
//   await page.block(['*phone.js'])                   these addresses fail, until block([])
//   await page.key('Tab')                             a real press of Tab or Enter
//   await page.shot(path)                             a picture
//   await page.send('Input.dispatchTouchEvent', {})   anything else its debugging socket takes
// `openBrowser(t, { args })` starts Chrome with more flags.
// `browser.send(method, params, sessionId)` and `browser.on(listener)` are the debugging socket itself.

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

function findChrome(gpu) {
  // The installed browser can use Metal in headless mode on macOS.
  if (gpu && process.platform === 'darwin' && existsSync(MAC_CHROME)) return MAC_CHROME
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const shells = existsSync(cache)
    ? readdirSync(cache).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse()
      .map(name => join(cache, name, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'))
    : []
  return [...shells, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    MAC_CHROME].find(existsSync) ?? null
}

const START_MS = 60_000 // Only against hanging: a busy runner may need more than 15 s.
const STOPS = ['SIGTERM', 'SIGINT']
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function openBrowser(t, { args = [], gpu = false, chrome = findChrome(gpu) } = {}) {
  if (!chrome) return null
  const profile = mkdtempSync(join(tmpdir(), 'hafa-browser-'))
  const child = spawn(chrome, ['--headless=new', '--no-sandbox', ...(gpu ? [] : ['--disable-gpu']), ...(process.env.HAFA_SOUND === 'on' ? [] : ['--mute-audio']), '--no-first-run',
    '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, ...args, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'], detached: true }) // In a process group of its own.
  const gone = new Promise(resolve => child.once('exit', resolve))
  let quit = () => child.kill('SIGKILL')
  // A test file that is stopped doesn't get to its `after`, and Chrome would run on without it.
  // Its helpers go with it: any still alive would write the folder again.
  const stopped = () => {
    try { process.kill(-child.pid, 'SIGKILL') } catch {}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200) // Nothing else can wait in here.
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch {}
  }
  const stop = () => process.exit(1)
  process.once('exit', stopped)
  for (const signal of STOPS) process.once(signal, stop)
  // Killed, Chrome leaves helpers that go on writing in the profile for a moment. So it is asked to quit.
  // This must never throw: node skips every later `after` then, and a server left open keeps the test
  // file running for ever.
  t.after(async () => {
    quit()
    const late = setTimeout(() => child.kill('SIGKILL'), 5_000)
    await gone
    clearTimeout(late)
    child.stderr.destroy() // A helper of the installed Chrome may hold it for minutes, and the test file would wait for that.
    process.off('exit', stopped)
    for (const signal of STOPS) process.off(signal, stop)
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      .catch(error => t.diagnostic(`left behind: ${error.message}`))
  })
  const address = await new Promise((resolve, reject) => {
    let text = ''
    const timer = setTimeout(() => reject(new Error(`Chrome didn't start: ${text}`)), START_MS)
    child.stderr.on('data', chunk => {
      text += chunk
      const found = text.match(/ws:\/\/\S+/)
      if (found) { clearTimeout(timer); resolve(found[0]) }
    })
    gone.then(() => reject(new Error(`Chrome stopped: ${text}`)))
  })
  const socket = new WebSocket(address)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let last = 0
  const waiting = new Map()
  const listeners = []
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    const { id, result, error } = message
    const job = waiting.get(id)
    if (!job) return listeners.forEach(listen => listen(message))
    waiting.delete(id)
    if (error) job.reject(new Error(error.message))
    else job.resolve(result)
  }
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++last, { resolve, reject })
    socket.send(JSON.stringify({ id: last, method, params, sessionId }))
  })

  quit = () => {
    if (socket.readyState === WebSocket.OPEN) send('Browser.close').catch(() => {})
    else child.kill('SIGKILL')
  }

  async function page({ width, height, url, mobile = false, beside = null }) {
    const { browserContextId } = beside ?? await send('Target.createBrowserContext')
    // In a window of its own: Chrome hides a tab that's behind another, and the pages stop when they're hidden.
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId)
    await send('Page.enable', {}, sessionId)
    await send('Page.navigate', { url }, sessionId)
    async function run(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result.value
    }
    async function until(expression, label = expression, timeoutMs = 30_000) { // Only against hanging.
      for (const end = Date.now() + timeoutMs; Date.now() < end; await pause(40)) {
        if (await run(expression).catch(() => false)) return
      }
      throw new Error(`Waited for: ${label}. The page says: ${await run('document.body.innerText')}`)
    }
    async function shot(path) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId)
      writeFileSync(path, Buffer.from(data, 'base64'))
    }
    async function block(urls) {
      await send('Network.enable', {}, sessionId)
      await send('Network.setBlockedURLs', { urls }, sessionId)
    }
    async function key(name) {
      const about = { key: name, code: name, windowsVirtualKeyCode: { Tab: 9, Enter: 13 }[name] }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...about, ...(name === 'Enter' && { text: '\r' }) }, sessionId)
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...about }, sessionId)
    }
    return { browserContextId, run, until, block, shot, key, send: (method, params) => send(method, params, sessionId) }
  }
  return { page, send, on: listen => listeners.push(listen), pid: child.pid, profile }
}
