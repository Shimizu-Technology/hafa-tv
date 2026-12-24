// Seven-favorite host for the signed Mac operator. One private stdin/stdout pipe carries
// two framed channels (duplex-pipe.mjs): N for the native bridge to the Mac's paired
// Vizio driver and O for the operator vocabulary in operator.mjs. After a deliberate
// local Start or Relaunch the Mac opens the fixed HTTPS launcher. A signed Jellyfin choice
// hands the TV to the approved Jellyfin page, which only the operator can confirm on the
// Mac. A signed choice of one of the six other favorites asks the Mac to open that app by
// service name only. Launch identifiers, any fixed Vizio launch address and the pairing
// stay in the Mac. This child reads the current app only through the bridge and never
// accepts a destination from the page.
import { createServer } from 'node:https'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { createDuplexPipe } from './duplex-pipe.mjs'
import { bounded, jellyfinSettings } from './jellyfin-operator.mjs'
import { enabledFlag, publicVersion } from './jellyfin-session.mjs'
import { trial as staticFrontend } from './jellyfin.mjs'
import { supervisedJournal } from './journal.mjs'
import { createNativeBridge } from './native-bridge.mjs'
import { channel, trackConnections } from './operator.mjs'
import { photoSource, loadPhotos, loadIcons } from './photos.mjs'
import { gridHandler } from './proof.mjs'
import { supervisedFavoritesTrial } from './supervised-favorites.mjs'

const quiet = () => {}

function memoryJournal(binding) {
  let closed = false
  let record = null
  return {
    binding,
    get closed() { return closed },
    close() { closed = true },
    async load() {
      if (closed) throw Error('Journal unavailable')
      return record === null ? null : structuredClone(record)
    },
    async save(value) {
      if (closed) throw Error('Journal unavailable')
      record = structuredClone(value)
    }
  }
}

function parseId(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,9})$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id <= 0xffffffff ? id : null
}

// Resolves once an ended writer's readable side has emitted end, or after one second.
function drained(stream) {
  if (stream.readableEnded || stream.destroyed || !stream.writableEnded) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(resolve, 1000)
    stream.once('end', () => { clearTimeout(timer); resolve() })
  })
}

// Settings, review, bridge, version or preflight failed. No listener or journal is held. Only Stop remains.
const unavailable = clean => Object.freeze({
  snapshot: () => ({ state: 'failed' }),
  line: async () => false,
  tick() {},
  async close() { if (!clean) throw Error('Shutdown incomplete') }
})

// The full Stage B review is required. The signed-out compatibility check stays in the
// separate Jellyfin operator, because this host can open other apps.
export function favoritesSettings(env, validatedTLS) {
  const config = jellyfinSettings(env, validatedTLS)
  if (config.review.signedOutCheck !== undefined) throw Error()
  return config
}

// Returns { done, stop }. done resolves to the exit code: 0 only when the operator channel,
// the native bridge, every listener and the journal closed cleanly. The Mac writes the
// native ready line first. Any operator input before the operator channel exists ends
// startup, and only a complete Stop line ends it cleanly.
export function favoritesOperator({ env, input, output, unattended = false,
  openJournal = binding => unattended ? memoryJournal(binding) : supervisedJournal(undefined, binding),
  fetchVersion = publicVersion, quickConnectEnabled = enabledFlag, createFrontend = staticFrontend,
  createLauncher = (tls, handler) => createServer(tls, handler), now, schedule, cancel, limit = 1600,
  handshakeTimeoutMs = 5000, readTLS }) {
  const startup = new AbortController()
  const hasProbeUrl = unattended && typeof env.PROBE_URL === 'string' && env.PROBE_URL.length > 0
  const duplex = createDuplexPipe({ input, output, allowProbeHandoff: hasProbeUrl })
  const rawOperatorIn = duplex.operator.input, operatorOut = duplex.operator.output
  let armProbeHandoff = null
  let operatorIn = rawOperatorIn
  if (hasProbeUrl) {
    operatorIn = new PassThrough()
    let probeBuf = Buffer.alloc(0)
    rawOperatorIn.on('data', chunk => {
      probeBuf = Buffer.concat([probeBuf, chunk])
      let nl
      while ((nl = probeBuf.indexOf(0x0a)) !== -1) {
        const line = probeBuf.subarray(0, nl).toString('latin1')
        probeBuf = probeBuf.subarray(nl + 1)
        if (line === '{"probe":"handoff"}') {
          armProbeHandoff?.()
        } else {
          operatorIn.write(line + '\n')
        }
      }
    })
    rawOperatorIn.once('end', () => {
      if (probeBuf.length > 0) operatorIn.write(probeBuf)
      operatorIn.end()
    })
    rawOperatorIn.once('error', err => operatorIn.destroy(err))
  }
  let session = null, bridge = null, bridgeFailed = false, code = 0, early = '', listenerFailed = false, quitting = false, finish
  const done = new Promise(resolve => { finish = resolve })

  function abort(value) {
    if (startup.signal.aborted) return
    code = value
    startup.abort()
  }
  const data = chunk => {
    early += chunk.toString('latin1')
    const end = early.indexOf('\n')
    if (end === -1 && early.length <= 128) return
    let stop = false
    try { stop = end !== -1 && JSON.parse(early.slice(0, end))?.action === 'stop' } catch {}
    abort(stop ? 0 : 1)
  }
  const ended = () => abort(0), broken = () => abort(1)
  operatorIn.on('data', data)
  operatorIn.once('end', ended)
  operatorIn.once('error', broken)
  duplex.done.then(result => { if (!result.clean) abort(1) })
  function detach() {
    operatorIn.off('data', data)
    operatorIn.off('end', ended)
    operatorIn.off('error', broken)
  }

  // Ends the bridge (which sends its stop) and then the shared pipe.
  async function release() {
    let clean = true
    if (bridge) {
      try { clean = await bridge.mac.stop() !== false } catch { clean = false }
      const result = await bridge.done
      clean = clean && result.clean && !result.violation
    }
    // Both writers have ended their channel. Let the multiplexer see each end before closing.
    await Promise.all([duplex.native.output, operatorOut].map(drained))
    await duplex.close()
    const pipe = await duplex.done
    return clean && pipe.clean
  }

  // Startup ended before the operator channel. Report the end and exit.
  function quit(clean = true) {
    if (session || quitting) return
    quitting = true
    detach()
    if (operatorOut.writable && !operatorOut.destroyed) {
      operatorOut.end(JSON.stringify({ revision: 1, state: 'ended' }) + '\n')
    }
    release().then(ok => finish(clean && ok && !bridgeFailed ? code : 1), () => finish(1))
  }

  function run(trial, shutdown = quiet) {
    operatorIn.pause()
    detach()
    if (early) operatorIn.unshift(Buffer.from(early, 'latin1'))
    session = channel({ trial, input: operatorIn, output: operatorOut, shutdown, schedule, cancel })
    operatorIn.resume()
    session.done.then(async result => {
      const clean = await release().catch(() => false)
      finish(result || listenerFailed || bridgeFailed || !clean ? 1 : 0)
    })
  }
  const failed = (clean = true) => startup.signal.aborted ? quit(clean) : run(unavailable(clean))
  const close = trial => trial.close().then(() => true, () => false)

  async function begin() {
    let config, renewal
    try {
      // Only the daemon ships the renewal module. The signed GUI still
      // gets its original fixed TLS settings and resource list.
      if (unattended) renewal = await import('./home-tls.mjs')
      config = favoritesSettings(env, unattended ? (readTLS ?? renewal.homeTLS)(env) : undefined)
    } catch { return failed() }
    const { local, tv, host, origin, tls, jellyfin, review, binding } = config

    // The Mac's ready line names the verified TV. It must be the same TV as the journal binding.
    try {
      bridge = await createNativeBridge({ input: duplex.native.input, output: duplex.native.output,
        expectedBinding: binding, now, handshakeTimeoutMs })
    } catch {
      // A missing or mismatched ready line is a protocol failure. The exit code says so.
      bridgeFailed = true
      return failed()
    }
    if (startup.signal.aborted) return quit()

    const observedVersion = await bounded(fetchVersion, jellyfin, startup.signal, limit)
    if (startup.signal.aborted) return quit()
    if (observedVersion !== review.approvedVersion) return failed()

    let store
    try { store = openJournal(binding) } catch { return failed() }
    if (store?.binding !== binding) {
      try { store?.close?.() } catch { return failed(false) }
      return failed()
    }
    let trial, server, shutdown, serve, photoOrder
    try {
      const frontend = options => {
        const server = createFrontend(options)
        if (unattended) server.on('request', (req, res) => {
          if (req.method === 'GET' && req.socket.remoteAddress === tv && req.url === '/web/index.html') {
            trial?.observeIndex(res)
          }
        })
        return server
      }
      trial = await supervisedFavoritesTrial({ origin, store, now, unattended, mac: bridge.mac, frontend: {
        local, tv, jellyfin, review: { ...review, observedVersion }, createFrontend: frontend,
        quickConnectEnabled: ({ jellyfin, signal }) =>
          bounded(quickConnectEnabled, jellyfin, AbortSignal.any([signal, startup.signal]), limit) } })
    } catch {
      try { if (!store.closed) store.close() } catch {}
      return failed(store.closed)
    }
    if (startup.signal.aborted || trial.snapshot().state === 'failed') return failed(await close(trial))

    try {
      const usePublished = unattended && typeof env.PUBLISHED_PHOTOS === 'string' && env.PUBLISHED_PHOTOS.length > 0
      const photos = usePublished ? undefined : photoSource(env.HOME, unattended ? () => loadPhotos(env.PHOTOS) : undefined)
      // Load published-set modules only in published mode so the supervised Mac app
      // bundle stays independent of them.
      let published, nowStatus
      if (usePublished) {
        const mod = await import('./published.mjs')
        // HOME is the service's private state directory. This child is replaced whenever the TV
        // connection drops, so the round has to outlive it.
        photoOrder = mod.createPhotoOrder({ dir: env.HOME })
        published = {
          ...mod.createPublishedReader({
            dir: env.PUBLISHED_PHOTOS,
            ownerUid: parseId(env.PUBLISHED_UID),
            groupGid: parseId(env.SHARED_GID)
          }),
          order: photoOrder
        }
        if (typeof env.STATUS_DIR === 'string' && env.STATUS_DIR.length > 0) {
          nowStatus = mod.createNowStatusWriter({
            dir: env.STATUS_DIR,
            ownerUid: process.geteuid?.(),
            groupGid: parseId(env.SHARED_GID)
          })
        }
      }
      const icons = new Map()
      if (unattended) loadIcons(env.ICONS).then(loaded => {
        for (const [name, data] of loaded) icons.set(name, data)
      }).catch(quiet)
      let probeUrl = null
      let probeHandoff = null
      if (hasProbeUrl) {
        let parsed
        try { parsed = new URL(env.PROBE_URL) } catch { return failed(await close(trial)) }
        const probePort = Number(parsed.port)
        const expectedHost = host.replace(/:8754$/, '')
        if (parsed.protocol !== 'https:' || parsed.hostname !== expectedHost || parsed.pathname !== '/' ||
            parsed.search || parsed.hash || !Number.isInteger(probePort) || probePort < 1024 ||
            probePort > 65535 || (probePort >= 8753 && probePort <= 8756)) {
          return failed(await close(trial))
        }
        probeUrl = parsed.href
        let armedUntil = 0
        const clockFn = now ?? (() => performance.now())
        armProbeHandoff = () => { armedUntil = clockFn() + 5000 }
        probeHandoff = {
          consume() {
            if (armedUntil <= 0) return false
            const ok = clockFn() < armedUntil
            armedUntil = 0
            return ok
          },
          onSent() {
            if (operatorOut.writable && !operatorOut.destroyed) {
              operatorOut.write(JSON.stringify({ notice: 'probeHandoffSent' }) + '\n')
            }
          }
        }
      }
      serve = gridHandler(host, tv, trial.page, quiet,
        { jellyfinLocal: local, combinedTrial: true, photos, published, nowStatus, icons, clock: now,
          probeUrl, probeHandoff })
      server = createLauncher(tls, unattended ? async (req, res) => {
        await serve(req, res)
        // Publish signed focus and activation without waiting for the
        // operator's 200 ms deadline timer. The journal still gates grants.
        if (req.method === 'POST' && req.url === '/event' && res.statusCode === 200) session?.tick()
      } : serve)
      const closeServer = trackConnections(server)
      const timer = unattended && setInterval(renewal.reloadTLS(server, env, tls, notice => {
        if (operatorOut.writable) operatorOut.write(JSON.stringify({ notice }) + '\n')
      }), 30000)
      shutdown = () => { clearInterval(timer); serve.close(); closeServer() }
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(8754, local, () => {
          server.off('error', reject)
          resolve()
        })
      })
    } catch {
      shutdown?.()
      serve?.close()
      return failed(await close(trial))
    }
    if (startup.signal.aborted) {
      shutdown()
      serve.close()
      return quit(await close(trial))
    }
    server.on('error', () => {
      listenerFailed = true
      session?.stop()
    })
    const supervised = Object.freeze({
      ...trial,
      tick() { trial.tick(); serve.sync() },
      close(options) {
        serve.close()
        // Save the photo round alongside, so it is on disk before this child reports its end.
        const saved = photoOrder?.flush()
        return trial.close(options).finally(() => saved)
      }
    })
    run(supervised, shutdown)
  }
  begin().catch(() => { if (!session) failed(false) })

  return Object.freeze({ done, stop: () => session ? session.stop() : abort(0) })
}

async function main() {
  // Pipes only. The signed Mac operator is the intended parent.
  if (process.stdin.isTTY || process.stdout.isTTY) throw Error()
  const operator = favoritesOperator({ env: process.env, unattended: process.env.HAFA_HOME === '1', input: process.stdin, output: process.stdout })
  process.once('SIGINT', operator.stop)
  process.once('SIGTERM', operator.stop)
  process.exitCode = await operator.done
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Favorites operator needs the signed Mac parent.'); process.exitCode = 1 })
}
