// Stage B host for the signed Jellyfin operator. After a deliberate local Start
// or Relaunch the Mac opens the fixed HTTPS launcher. The viewer's signed
// Jellyfin choice hands the TV to the fixed, separately served Jellyfin Web
// page, which only the operator can confirm on the Mac. No other tile, TV
// transport, sign-in, proxy or caller-supplied destination exists. The Mac
// parent owns pairing, stdin and stdout with the same vocabulary as operator.mjs.
import { photoSource } from './photos.mjs'
import { createServer } from 'node:https'
import { isIPv4 } from 'node:net'
import { pathToFileURL } from 'node:url'
import { recoveryBinding, supervisedJournal } from './journal.mjs'
import { supervisedHandoffTrial } from './integrated-trial.mjs'
import { trial as staticFrontend } from './jellyfin.mjs'
import { enabledFlag, publicVersion } from './jellyfin-session.mjs'
import { LINE, channel, parse, trackConnections } from './operator.mjs'
import { gridHandler } from './proof.mjs'
import { settings } from './rehearsal.mjs'

const quiet = () => {}
export const APPROVED_VERSION = '10.11.6'
const REVIEW = ['operatorApproved', 'trustedLan', 'storageReviewed', 'provenanceVerified',
  'licenseCompatible', 'browserCompatible', 'tvLayoutVerified']
const context = ['launcherHost', 'frontendAddress', 'serverAddress']
const privateAddress = x => isIPv4(x) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x)

// The launcher and Jellyfin Web share the TV's fixed web runtime, namespace 4
// and app 17, as FixedLauncher sends it. No app identifier can tell them apart,
// so Jellyfin is a manual mapping confirmed only by the operator. The firmware
// label is not a TV reading and no native mapping depends on it. The trial
// marks the six other favorites unavailable.
const firmware = 'jellyfin-manual-web'
const mappings = { firmware, runtime: [{ namespace: 4, appId: '17' }], services: { Jellyfin: { manual: true } } }

// The signed parent verified the TV and its pairing before starting this
// child, and ends it on Stop, Forget, reselection or pairing loss. The child
// holds no pairing material, never reads the TV and can only stop.
const parent = Object.freeze({
  snapshot: () => ({ authenticated: true, generation: 1, firmware }),
  current() { throw Error('Jellyfin never reads a native app') },
  stop: () => true,
  forget: () => false
})

// Settings, review, version or preflight failed. No listener or journal is held. Only Stop remains.
const unavailable = clean => Object.freeze({
  snapshot: () => ({ state: 'failed' }),
  line: async () => false,
  tick() {},
  async close() { if (!clean) throw Error('Shutdown incomplete') }
})

// The operator's decision for this exact client, network and shared TV. Every
// live flag must be true. A separate opt-in permits only the signed-out check.
export function parseReview(text) {
  // The Swift parent accepts only plain keys. Reject escapes and duplicates
  // before JSON.parse can silently replace a negative decision with true.
  if (typeof text !== 'string' || text.length > 1024 || text.includes('\\') ||
      [...REVIEW, ...context, 'approvedVersion'].some(key => text.split('"' + key + '"').length !== 2)) return null
  let value
  try { value = JSON.parse(text) } catch { return null }
  const check = value?.signedOutCheck === true
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      text.split('"signedOutCheck"').length !== (check ? 2 : 1) ||
      Object.keys(value).length !== REVIEW.length + context.length + (check ? 2 : 1) ||
      !context.every(key => typeof value[key] === 'string' && value[key].length > 0) ||
      !REVIEW.every(key => value[key] === !(check && ['browserCompatible', 'tvLayoutVerified'].includes(key))) ||
      value.approvedVersion !== APPROVED_VERSION) return null
  return Object.freeze(value)
}

// The six inherited settings plus the private Jellyfin server, the review and
// the signed parent's opaque binding for the verified TV.
export function jellyfinSettings(env, validatedTLS) {
  const review = parseReview(env.JELLYFIN_REVIEW)
  const jellyfin = env.JELLYFIN
  if (!review || !privateAddress(jellyfin) || jellyfin === env.TV ||
      review.serverAddress !== jellyfin || review.launcherHost !== env.NAME ||
      review.frontendAddress !== env.LOCAL) throw Error()
  return { ...settings(env, validatedTLS), jellyfin, review, binding: recoveryBinding(env) }
}

// Resolves null on abort, at the limit, or if a fetcher ignores its signal.
export async function bounded(fetch, jellyfin, abort, limit) {
  const signal = AbortSignal.any([abort, AbortSignal.timeout(limit)])
  let cancel
  const cancelled = new Promise(resolve => { cancel = () => resolve(null) })
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (signal.aborted) return null
    return await Promise.race([cancelled, fetch({ jellyfin, signal })])
  } catch { return null } finally { signal.removeEventListener('abort', cancel) }
}

// Returns { done, stop }. done resolves to the exit code: 0 only when every
// listener and the journal closed. Before the channel exists, any input, EOF
// or pipe error ends startup and closes whatever has opened so far.
export function jellyfinOperator({ env, input, output, openJournal = binding => supervisedJournal(undefined, binding),
  fetchVersion = publicVersion, quickConnectEnabled = enabledFlag, createFrontend = staticFrontend,
  createLauncher = (tls, handler) => createServer(tls, handler), now, schedule, cancel, limit = 1600 }) {
  const startup = new AbortController()
  let session = null, code = 0, early = '', listenerFailed = false, quitting = false, finish
  const done = new Promise(resolve => { finish = resolve })

  function abort(value) {
    if (startup.signal.aborted) return
    code = value
    startup.abort()
  }
  // The Mac sends nothing before it has seen a revision, except possibly Stop.
  const data = chunk => {
    early += chunk.toString('latin1')
    const end = early.indexOf('\n')
    if (end === -1 && early.length <= LINE) return
    abort(end !== -1 && end <= LINE && parse(early.slice(0, end))?.action === 'stop' ? 0 : 1)
  }
  const ended = () => abort(0), broken = () => abort(1)
  input.on('data', data)
  input.once('end', ended)
  input.once('error', broken)
  output.once('error', broken)
  function detach() {
    input.off('data', data)
    input.off('end', ended)
    input.off('error', broken)
    output.off('error', broken)
  }

  // Startup ended before the channel. Report the end and exit.
  function quit(clean = true) {
    if (session || quitting) return
    quitting = true
    detach()
    output.on('error', quiet)
    if (output.writable && !output.destroyed) output.end(JSON.stringify({ revision: 1, state: 'ended' }) + '\n')
    input.destroy()
    finish(clean ? code : 1)
  }

  // The listener swap is synchronous, so no input is lost or seen twice.
  function run(trial, shutdown = quiet) {
    // A split Stop may straddle the listener swap. Keep its prefix so
    // the channel can validate the entire line before acting on it.
    input.pause()
    detach()
    if (early) input.unshift(Buffer.from(early, 'latin1'))
    session = channel({ trial, input, output, shutdown, schedule, cancel })
    input.resume()
    session.done.then(result => finish(result || listenerFailed ? 1 : 0))
  }
  const failed = (clean = true) => startup.signal.aborted ? quit(clean) : run(unavailable(clean))
  const close = trial => trial.close().then(() => true, () => false)

  async function begin() {
    let config, trial, server, shutdown
    try { config = jellyfinSettings(env) } catch { return failed() }
    const { local, tv, host, origin, tls, jellyfin, review, binding } = config
    // The server's report, read independently of the operator's review.
    const observedVersion = await bounded(fetchVersion, jellyfin, startup.signal, limit)
    if (startup.signal.aborted) return quit()
    if (observedVersion !== review.approvedVersion) return failed()

    let store
    try { store = openJournal(binding) } catch { return failed() }
    // Every record must name this TV. An unbound or differently bound journal never opens a host.
    if (store?.binding !== binding) {
      try { store?.close?.() } catch { return failed(false) }
      return failed()
    }
    try {
      // The trial closes the store itself if the host cannot be built.
      // A saved Match reports ready only after the current page answers its active reply.
      trial = await supervisedHandoffTrial({ origin, store, now, mappings, mac: parent, frontend: {
        local, tv, jellyfin, review: { ...review, observedVersion }, createFrontend,
        quickConnectEnabled: ({ jellyfin, signal }) =>
          bounded(quickConnectEnabled, jellyfin, AbortSignal.any([signal, startup.signal]), limit) } },
      { confirmActivation: true })
    } catch {
      try { if (!store.closed) store.close() } catch {}
      return failed(store.closed)
    }
    // A failed preflight never binds the launcher.
    if (startup.signal.aborted || trial.snapshot().state === 'failed') return failed(await close(trial))

    try {
      // The page learns only the fixed local destination. Its reports can
      // include the comparison. Nothing from it reaches stdout or stderr.
      server = createLauncher(tls, gridHandler(host, tv, trial.page, quiet, { jellyfinLocal: local, photos: photoSource(env.HOME) }))
      shutdown = trackConnections(server)
      // Await the single bind result even after abort. Closing first could leave a late listener.
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(8754, local, () => {
          server.off('error', reject)
          resolve()
        })
      })
    } catch {
      shutdown?.()
      return failed(await close(trial))
    }
    if (startup.signal.aborted) {
      shutdown()
      return quit(await close(trial))
    }
    server.on('error', () => {
      listenerFailed = true
      session?.stop()
    })
    run(trial, shutdown)
  }
  // Unexpected errors only. Never open a second channel.
  begin().catch(() => { if (!session) failed(false) })

  return Object.freeze({ done, stop: () => session ? session.stop() : abort(0) })
}

async function main() {
  // Pipes only. The signed Mac operator is the intended parent.
  if (process.stdin.isTTY || process.stdout.isTTY) throw Error()
  const operator = jellyfinOperator({ env: process.env, input: process.stdin, output: process.stdout })
  // No host lifetime limit: playback must outlive the launcher's five- and
  // fifteen-minute authority. The parent ends this process on Stop, Forget or Quit.
  process.once('SIGINT', operator.stop)
  process.once('SIGTERM', operator.stop)
  process.exitCode = await operator.done
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Jellyfin operator needs the signed Mac parent.'); process.exitCode = 1 })
}
