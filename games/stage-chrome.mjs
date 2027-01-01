// The Chrome that draws for the TV, on this Mac: for the measuring stage (stage.mjs) and for a running game (show.mjs).

import { spawn } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

// Chrome's debugging pipe is inherited privately; no debugging port or stage URL in argv.
function browserPipe(child) {
  let id = 0
  let pending = new Map()
  let data = ''
  const stop = () => {
    for (const request of pending.values()) request.reject(new Error('chrome stopped'))
    pending = new Map()
  }
  child.once('exit', stop)
  child.once('error', stop)
  child.stdio[3].on('error', stop)
  child.stdio[4].on('error', stop)
  child.stdio[4].setEncoding('utf8')
  child.stdio[4].on('data', chunk => {
    data += chunk
    let boundary
    while ((boundary = data.indexOf('\0')) !== -1) {
      let message
      try { message = JSON.parse(data.slice(0, boundary)) } catch {
        child.kill('SIGKILL')
        stop()
        return
      }
      data = data.slice(boundary + 1)
      if (!message || typeof message !== 'object') continue
      const request = pending.get(message.id)
      if (!request) continue
      pending.delete(message.id)
      if (message.error) request.reject(new Error('chrome command'))
      else request.resolve(message.result)
    }
  })
  const send = (method, params, sessionId) => new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.stdio[3].destroyed) return reject(new Error('chrome stopped'))
    pending.set(++id, { resolve, reject })
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  })
  return {
    async videoEncode() {
      const info = await send('SystemInfo.getInfo')
      const status = info?.gpu?.featureStatus?.video_encode
      return status === 'enabled' ? 'accelerated' : status === 'disabled_software' || status === 'unavailable_software' ? 'software' : 'unknown'
    },
    async open(url) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true })
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
      await send('Page.navigate', { url }, sessionId)
      return sessionId
    },
    send,
    close: () => send('Browser.close').catch(() => {}),
  }
}

const PROFILE = 'hafa-stage-' // Then the process that made it, and something random.

// A server that was killed couldn't take its profiles with it. Its Chrome ends by itself when its pipe does. So at a start,
// whatever belongs to a process that's gone goes: gives how many that were.
export async function sweepStageProfiles(dir = tmpdir()) {
  let swept = 0
  for (const name of await readdir(dir).catch(() => [])) {
    const pid = Number(new RegExp(`^${PROFILE}([0-9]+)-`).exec(name)?.[1])
    if (!pid || pid === process.pid || isRunning(pid)) continue
    await rm(join(dir, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }).then(() => { swept++ }, () => {})
  }
  return swept
}
function isRunning(pid) {
  try { process.kill(pid, 0) } catch (error) { return error.code !== 'ESRCH' }
  return true
}

// Starts one with a profile of its own, which goes with it: { child, pipe, exited }, or null when nobody wants it any more.
// onGone: it ended, whoever ended it. onExit(pid): and its profile is gone too.
export async function launchStageChrome({
  chrome = CHROME, args = [], renders = true, isWanted = () => true,
  onProcess = () => {}, onGone = () => {}, onLeftover = () => {}, onExit = () => {},
}) {
  const profile = await mkdtemp(join(tmpdir(), `${PROFILE}${process.pid}-`))
  if (!isWanted()) {
    await rm(profile, { recursive: true, force: true })
    return null
  }
  const graphics = renders ? ['--enable-gpu', '--use-gl=angle', '--use-angle=metal'] : ['--disable-gpu']
  const child = spawn(chrome, ['--headless=new', ...(process.env.HAFA_SOUND === 'on' ? [] : ['--mute-audio']), ...graphics,
    '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--no-proxy-server',
    // A service account has no keychain: without this, Chrome waits for one and never opens the page.
    '--use-mock-keychain', '--disable-background-networking', '--disable-sync', '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-size=1280,720',
    `--user-data-dir=${profile}`, ...args, 'about:blank'], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  })
  const pipe = browserPipe(child)
  const exited = new Promise(resolve => child.once('close', async () => {
    onGone()
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }).catch(onLeftover)
    if (child.pid) onExit(child.pid)
    resolve()
  }))
  if (child.pid) onProcess(child.pid)
  return { child, pipe, exited }
}
