import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { accessSync, readFileSync, realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isIPv4 } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { applySecurityHeaders, readJsonBody } from './http.mjs'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const JS = 'text/javascript; charset=utf-8'
export const STAGE_SIGNAL_BYTES = 24 * 1024
export const STAGE_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; media-src blob:; style-src 'self'; base-uri 'none'; frame-ancestors 'none'"
const TERMINAL = new Set(['ok', 'timeout', 'h264', 'bitrate', 'stage', 'no-picture'])
const HARDWARE = new Set(['yes', 'no', 'unknown'])
const METRICS = ['e2e', 'ack', 'gaps', 'arrival', 'kbps', 'encode', 'line', 'buffer', 'decode', 'frameDecode', 'read',
  'appendFrames10', 'decoderFrames10', 'head', 'jumpGap']
const PARTS = [
  { mode: 'mse', width: 1280, height: 720, rate: 6 },
  { mode: 'mse', width: 1920, height: 1080, rate: 8 },
  { mode: 'mse', width: 1920, height: 1080, rate: 12 },
  { mode: 'rtc', width: 960, height: 540, rate: 4 },
  { mode: 'rtc', width: 854, height: 480, rate: 3 },
]
const PROBE = [{ mode: 'mse', width: 1280, height: 720, rate: 6 }]
const PHASE_STATUS = new Set(['ok', 'timeout', 'h264', 'encoder', 'stage', 'no-picture', 'slow', 'stall', 'media'])

const own = file => readFileSync(new URL('./stage/' + file, import.meta.url))
export function loadStageAssets() {
  return {
    browser: new Map([
      ['wire.js', { type: JS, bytes: own('common.js') }],
      ['mp4.js', { type: JS, bytes: own('mp4.js') }],
      ['media.js', { type: JS, bytes: own('media.js') }],
      ['sender.js', { type: JS, bytes: own('sender.js') }],
    ]),
    receiver: new Map([
      ['/screen/stage-wire.js', { type: JS, bytes: own('common.js') }],
      ['/screen/stage-media.js', { type: JS, bytes: own('media.js') }],
      ['/screen/stage-receiver.js', { type: JS, bytes: own('receiver.js') }],
      ['/screen/stage-receiver.css', { type: 'text/css; charset=utf-8', bytes: own('receiver.css') }],
    ]),
  }
}

const uint = (n, max) => Number.isInteger(n) && n >= 0 && n <= max

const measurement = n => n === null || uint(n, 60000)
const shown = n => n ?? 'unknown'

export function stagePhase(row) {
  if (!row || !['pattern', 'lantern'].includes(row.scene) ||
      !PARTS.some(part => part.mode === row.mode && part.height === row.height && part.rate === row.rate) ||
      !PHASE_STATUS.has(row.status) || !HARDWARE.has(row.decoder) || !HARDWARE.has(row.encoder) ||
      ![0, 4].includes(row.stride) ||
      !['sent', 'shown', 'fps10', 'freezes', 'dropped', 'width', 'decodedHeight', 'minWidth', 'minHeight', 'reads', 'jumps']
        .every(key => uint(row[key], 16000)) ||
      !['startup', 'steady', 'worstAt', 'clockRtt', 'rateChanges', 'spsRewritten', 'reorder', 'dpb'].every(key => measurement(row[key])) ||
      !(row.seekLimit === null || (uint(row.seekLimit, 250) && row.seekLimit >= 80)) ||
      !METRICS.every(key => row[key] === null || (Array.isArray(row[key]) && row[key].length === 3 && row[key].every(n => uint(n, 60000))))) return null
  return `gamesStage:${row.scene}:${row.height}:${row.rate}:path=${row.mode}:status=${row.status}:stride=${row.stride}:sent=${row.sent}:shown=${row.shown}:fps10=${row.fps10}:` +
    `size=${row.width}x${row.decodedHeight}:minSize=${row.minWidth}x${row.minHeight}:freezes=${row.freezes}:dropped=${row.dropped}:reads=${row.reads}:` +
    `startup=${shown(row.startup)}:steady=${shown(row.steady)}:worstAt=${shown(row.worstAt)}:clockRtt=${shown(row.clockRtt)}:` +
    `jumps=${row.jumps}:seekLimit=${shown(row.seekLimit)}:rateChanges=${shown(row.rateChanges)}:encoder=${row.encoder}:decoder=${row.decoder}:` +
    `spsRewritten=${shown(row.spsRewritten)}:reorder=${shown(row.reorder)}:dpb=${shown(row.dpb)}:` +
    METRICS.map(key => `${key}=${row[key]?.join(',') ?? 'unknown'}`).join(':')
}

export function stageResult(packet) {
  if (!packet || !TERMINAL.has(packet.error) ||
      !HARDWARE.has(packet.encoder) || !HARDWARE.has(packet.decoder) ||
      !['metal', 'other', 'unknown'].includes(packet.graphics) || !['h264', 'unknown'].includes(packet.codec) ||
      !['presented', 'sampled'].includes(packet.clock) || !['accelerated', 'software', 'unknown'].includes(packet.videoEncode) ||
      !['startup', 'clockRtt', 'worstGap', 'worstAt'].every(key => measurement(packet[key])) ||
      typeof packet.lantern !== 'boolean' || !uint(packet.flashes, 20) || !uint(packet.clicks, 20) ||
      !uint(packet.stageCores, 4096) || !uint(packet.tvCores, 4096)) return null
  return `gamesStage:end:${packet.error}:graphics=${packet.graphics}:codec=${packet.codec}:videoEncode=${packet.videoEncode}:startup=${shown(packet.startup)}:flashes=${packet.flashes}:clicks=${packet.clicks}:encoder=${packet.encoder}:decoder=${packet.decoder}:stageCores=${packet.stageCores}:tvCores=${packet.tvCores}:clock=${packet.clock}:clockRtt=${shown(packet.clockRtt)}:lantern=${Number(packet.lantern)}:worstGap=${shown(packet.worstGap)}:worstAt=${shown(packet.worstAt)}`
}

// Host-only ICE. The caller supplies the already known address of each peer.
// No SDP, TURN, relay, mDNS lookup or TCP candidate supplies a new destination.
export function stageSdp(body, tv, mode = 'rtc') {
  const sdp = body?.sdp
  if (typeof sdp !== 'string' || sdp.length > STAGE_SIGNAL_BYTES || /[^\x20-\x7e\r\n]/.test(sdp) ||
      !sdp.startsWith('v=0\r\n') || (tv !== undefined && !isIPv4(tv))) return null
  let candidates = 0
  const lines = sdp.trimEnd().split(/\r\n/)
  if (lines.some(line => /[\r\n]/.test(line))) return null
  const media = lines.filter(line => line.startsWith('m='))
  if (mode === 'mse') {
    if (media.length !== 1 || !media[0].startsWith('m=application ')) return null
  } else if (media.length !== 2 || !media[0].startsWith('m=video ') || !media[1].startsWith('m=application ')) return null
  const safe = []
  for (const line of lines) {
    if (line.startsWith('a=candidate:')) {
      if (!tv || candidates >= 8) continue
      const found = /^a=candidate:([A-Za-z0-9+/]+) 1 udp (\d{1,10}) (\S+) (\d{1,5}) typ host(?: |$)/i.exec(line)
      const port = found && Number(found[4])
      if (!found || (found[3] !== tv && !/^[a-z0-9-]+\.local$/i.test(found[3])) || port < 1024 || port > 65535 || !uint(Number(found[2]), 4294967295)) continue
      safe.push(`a=candidate:${found[1]} 1 udp ${found[2]} ${tv} ${port} typ host`)
      candidates++
    } else if (line.startsWith('c=')) {
      safe.push('c=IN IP4 0.0.0.0')
    } else if (!line.startsWith('a=remote-candidates:') && !line.startsWith('a=rtcp:')) {
      safe.push(line)
    }
  }
  return tv && candidates === 0 ? null : safe.join('\r\n') + '\r\n'
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(data))
}

function html(res, base, files) {
  const probe = files.includes('probe.js')
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': STAGE_CSP })
  res.end('<!doctype html><meta charset="utf-8"><title>Games stage</title><canvas></canvas><div id="lantern"></div>' +
    (probe ? `<link rel="stylesheet" href="${base}/receiver.css">` : '') +
    files.map(file => `<script src="${base}/${file}" defer></script>`).join(''))
}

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
    },
    close: () => send('Browser.close').catch(() => {}),
  }
}

export function startTvStage({
  tv, local, assets, tvAssets = new Map(), windowMs, remaining, report, chrome = CHROME, args = [], probe = false,
  onProcess = () => {}, onExit = () => {},
}) {
  const key = '/' + randomBytes(24).toString('hex')
  const browserAssets = new Map(assets.browser)
  const lantern = ['mesh.js', 'audio.js', 'world.js', 'scene.js']
  if (lantern.every(file => tvAssets.has('/games/lantern/' + file))) {
    for (const file of lantern) browserAssets.set(file, tvAssets.get('/games/lantern/' + file))
  } else lantern.length = 0
  if (probe) {
    browserAssets.set('receiver.js', assets.receiver.get('/screen/stage-receiver.js'))
    browserAssets.set('receiver.css', assets.receiver.get('/screen/stage-receiver.css'))
    browserAssets.set('probe.js', { type: JS, bytes: Buffer.from("HafaTvStage.start('', 19000, function () {}, location.pathname.replace(/\\/probe$/, ''))") })
  }
  let closed = false, offer = null, answer = null, result = null, error = null
  let stopping
  const parts = probe ? PROBE : PARTS
  const phaseRows = []
  const browsers = []
  let origin
  let videoEncode = 'unknown'
  let done
  const completed = new Promise(resolve => { done = resolve })
  const current = () => parts[phaseRows.length]
  const tvOffer = () => ({
    sdp: offer, phase: phaseRows.length, mode: current()?.mode, done: Boolean(result), error,
  })
  function acceptAnswer(body) {
    if (closed || !offer || answer || body?.phase !== phaseRows.length) return false
    answer = stageSdp(body, tv, current()?.mode)
    if (answer) report('gamesStage:answer-ready')
    return Boolean(answer)
  }
  const server = createServer(async (req, res) => {
    applySecurityHeaders(res)
    const route = req.url?.startsWith(key + '/') ? req.url.slice(key.length + 1) : null
    if (closed || !origin || req.headers.host !== origin.host ||
        req.socket.remoteAddress !== '127.0.0.1' || (req.url !== key && route === null)) return json(res, {}, 404)
    if (req.method === 'GET') {
      if (req.url === key) return html(res, key, ['wire.js', 'mp4.js', 'media.js', ...lantern, 'sender.js'])
      if (route === 'probe' && probe) return html(res, key, ['wire.js', 'media.js', 'receiver.js', 'probe.js'])
      if (route === 'config') return json(res, { ms: remaining(), windowMs, probe, videoEncode, parts })
      if (route === 'answer') return json(res, { sdp: answer, phase: phaseRows.length })
      if (route === 'offer' && probe) return json(res, tvOffer())
      const asset = browserAssets.get(route)
      if (!asset) return json(res, {}, 404)
      res.writeHead(200, { 'Content-Type': asset.type })
      return res.end(asset.bytes)
    }
    if (req.method !== 'POST' || req.headers.origin !== origin.origin) return json(res, {}, 404)
    const body = await readJsonBody(req, { maxBytes: STAGE_SIGNAL_BYTES, timeoutMs: 1500 }).catch(() => null)
    if (closed) return json(res, {}, 404)
    if (route === 'offer' && current() && !offer && body?.phase === phaseRows.length) {
      offer = stageSdp(body, local, current().mode)
      if (offer) report('gamesStage:offer-ready')
      return json(res, {}, offer ? 200 : 400)
    } else if (route === 'answer' && probe) {
      return json(res, {}, acceptAnswer(body) ? 200 : 400)
    } else if (route === 'phase' && !result && current() && body?.phase === phaseRows.length) {
      const line = stagePhase(body)
      const part = current()
      if (!line || body.mode !== part.mode || body.height !== part.height || body.rate !== part.rate) return json(res, {}, 400)
      phaseRows.push(body)
      offer = answer = null
      report(line)
      return json(res, {})
    } else if (route === 'result' && !result) {
      result = stageResult(body)
      if (result) {
        report(result)
        if (body.error !== 'ok') error = body.error
        done({ ...body, rows: phaseRows })
        return json(res, {})
      }
      return json(res, {}, 400)
    } else return json(res, {}, 404)
  })
  server.requestTimeout = 4000

  async function launch(url, renders) {
    const profile = await mkdtemp(join(tmpdir(), 'hafa-stage-'))
    if (closed) return rm(profile, { recursive: true, force: true })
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
      if (!closed && !error) {
        error = 'chrome'
        report('gamesStage:chrome-error')
        done(null)
      }
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
        .catch(() => report('gamesStage:profile-cleanup'))
      if (child.pid) onExit(child.pid)
      resolve()
    }))
    browsers.push({ child, pipe, exited })
    if (child.pid) onProcess(child.pid)
    if (renders) videoEncode = await pipe.videoEncode().catch(() => 'unknown')
    await pipe.open(url)
  }

  async function start() {
    accessSync(chrome)
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    if (closed) { server.close(); return }
    origin = new URL(`http://127.0.0.1:${server.address().port}`)
    await launch(origin.origin + key, true)
    // The probe uses two independent browser processes, like the actual stage and TV.
    if (probe && !closed) await launch(origin.origin + key + '/probe', false)
  }
  const started = start().catch(() => {
    if (!closed && !error) {
      error = 'chrome'
      report('gamesStage:chrome-unavailable')
      done(null)
    }
  })

  return {
    offer: tvOffer,
    answer: acceptAnswer,
    completed,
    stop() {
      if (stopping) return stopping
      closed = true
      done(null)
      if (!result && !error) report('gamesStage:end:stopped')
      server.close()
      server.closeAllConnections()
      for (const { pipe } of browsers) void pipe.close()
      const late = setTimeout(() => { for (const { child } of browsers) child.kill('SIGKILL') }, 1500)
      late.unref()
      stopping = (async () => {
        await started
        await Promise.all(browsers.map(({ exited }) => exited))
        clearTimeout(late)
      })()
      return stopping
    },
  }
}

if (process.argv[2] === '--probe' && process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const assets = loadStageAssets()
  let version
  try {
    const { execFileSync } = await import('node:child_process')
    version = execFileSync(CHROME, ['--version'], { encoding: 'utf8' }).trim()
    console.log(CHROME + ": " + version)
    console.log('RAM bytes: ' + execFileSync('/usr/sbin/sysctl', ['-n', 'hw.memsize'], { encoding: 'utf8' }).trim())
    console.log('CPU: ' + execFileSync('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim())
  } catch {
    console.error('Could not inspect the installed Chrome or this Mac.')
    process.exitCode = 1
  }
  if (version) {
    const at = performance.now()
    const interfaces = networkInterfaces()
    const addresses = process.argv[3] ? interfaces[process.argv[3]] ?? [] : Object.values(interfaces).flat()
    const local = addresses.find(entry => entry?.family === 'IPv4' && !entry.internal)
    if (!local) {
      console.error('The selected interface has no local IPv4 address.')
      process.exit(1)
    }
    const windowMs = 18000
    const probe = startTvStage({
      tv: local.address, local: local.address, assets, windowMs,
      remaining: () => windowMs - (performance.now() - at), report: line => console.log(line),
      probe: true,
    })
    const timer = setTimeout(() => { void probe.stop() }, windowMs + 500)
    const result = await probe.completed
    clearTimeout(timer)
    await probe.stop()
    if (!result || result.error !== 'ok' || !result.rows.some(row => row.shown)) process.exitCode = 1
  }
}
