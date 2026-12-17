import { get } from 'node:http'
import { isIPv4 } from 'node:net'
import { trial } from './jellyfin.mjs'

const port = 8753
const notice = 'Sign out in Jellyfin before shutdown. Stop, Forget or host exit may interrupt playback. They do not sign out, revoke access or stop the household server.'
const reasons = {
  trust: 'Jellyfin needs local approval of the client, network and shared TV storage.',
  config: 'Check the selected TV, private host and separate Jellyfin origin.',
  disabled: 'Quick Connect is disabled. No server settings were changed.',
  unavailable: 'Quick Connect availability could not be verified.',
  listener: 'The local Jellyfin page is unavailable. Check the host before restarting.',
  closed: 'The Jellyfin host has stopped.',
  duplicate: 'Use one Jellyfin session per host start.'
}
const blocked = reason => ({ ok: false, reason, message: reasons[reason] })

// These decisions belong to the local operator, never to the TV page.
// Supply a new review when the selected server, browser, network or client changes.
function approved(review) {
  return review && ['operatorApproved', 'trustedLan', 'storageReviewed', 'provenanceVerified',
    'licenseCompatible'].every(k => review[k] === true) &&
    (review.signedOutCheck === true
      ? review.browserCompatible === false && review.tvLayoutVerified === false
      : review.signedOutCheck === undefined && review.browserCompatible === true && review.tvLayoutVerified === true) &&
    typeof review.approvedVersion === 'string' && review.approvedVersion.trim().length > 0 &&
    review.approvedVersion === review.observedVersion
}

function separateOrigin(launcherOrigin, local) {
  try {
    const page = new URL(launcherOrigin)
    return page.origin === launcherOrigin && page.protocol === 'https:' &&
      page.port === '8754' && page.hostname !== local
  } catch { return false }
}

// Called only after the caller has validated the private server address.
// One public GET of at most limit bytes. No cookies, authentication, redirects,
// proxy or request body. Any failure, abort or non-200 status resolves null.
function publicText({ jellyfin, path, limit, signal, request = get }) {
  return new Promise(resolve => {
    let outgoing
    try {
      outgoing = request({ hostname: jellyfin, port: 8096, path,
        agent: false, signal, headers: { Accept: 'application/json' } }, response => {
        response.on('error', () => resolve(null))
        if (response.statusCode !== 200) {
          response.destroy()
          return resolve(null)
        }
        let data = ''
        response.setEncoding('latin1')
        response.on('data', chunk => {
          if (data.length + chunk.length > limit) {
            response.destroy()
            return resolve(null)
          }
          data += chunk
        })
        response.on('end', () => resolve(data))
        response.on('aborted', () => resolve(null))
        // A response closed before its end never counts.
        response.on('close', () => resolve(null))
      })
    } catch { return resolve(null) }
    outgoing.on('error', () => resolve(null))
  })
}

export function enabledFlag({ jellyfin, signal, request }) {
  return publicText({ jellyfin, path: '/QuickConnect/Enabled', limit: 32, signal, request })
    .then(text => text === null ? null : parseFlag(text))
}

// The server's own public report. It never proves the served client files.
export function publicVersion({ jellyfin, signal, request }) {
  return publicText({ jellyfin, path: '/System/Info/Public', limit: 4096, signal, request })
    .then(text => text === null ? null : parseVersion(text))
}

export function parseFlag(text) {
  try {
    const value = JSON.parse(text)
    return typeof value === 'boolean' ? value : null
  } catch { return null }
}

export function parseVersion(text) {
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) &&
      typeof value.Version === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value.Version) ? value.Version : null
  } catch { return null }
}

// One instance per supervised host. No page event, app handoff, timer for tile
// authority or page disconnect should ever stop this listener. The host must
// await stop on every shutdown path and own the launcher listener separately.
// quickConnectEnabled reads only the public enabled flag on the same server.
// It must honor signal, send no credentials and never initiate a sign-in.
export function jellyfinSession({ local, tv, jellyfin, launcherOrigin, review,
  quickConnectEnabled = enabledFlag, createFrontend = trial }) {
  let state = 'idle', failure, server, binding, closing
  const controller = new AbortController()
  const status = () => ({ state, notice, ...(failure ? blocked(failure) : {}) })
  const destination = () => state === 'ready' && server.listening
    ? 'http://' + local + ':' + port + '/web/index.html' : null

  function fail(reason) {
    if (controller.signal.aborted) return blocked('closed')
    state = 'blocked'
    failure = reason
    return blocked(reason)
  }

  function stop() {
    if (closing) return closing
    state = 'closed'
    controller.abort()
    // Closing before an asynchronous bind completes can leave a late listener.
    // Wait for the single bind result. A late success never exposes a destination.
    closing = (async () => {
      if (binding) await binding.catch(() => {})
      if (server?.listening) {
        await new Promise((resolve, reject) => {
          server.close(err => err ? reject(Error('Jellyfin shutdown failed')) : resolve())
          server.closeAllConnections()
        })
      }
    })()
    return closing
  }

  async function start() {
    if (state !== 'idle') return blocked('duplicate')
    state = 'checking'
    if (!approved(review)) return fail('trust')
    if (![local, tv, jellyfin].every(isIPv4) || tv === local || tv === jellyfin ||
        !separateOrigin(launcherOrigin, local)) return fail('config')
    // trial validates all three private addresses before returning an unbound
    // static-only listener. No URL, port or launch payload comes from the page.
    try {
      const options = { local, tv, jellyfin, port }
      if (review.signedOutCheck === true) options.signedOutCheck = true
      server = createFrontend(options)
    }
    catch { return fail('config') }

    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    let cancel
    const cancelled = new Promise(resolve => { cancel = () => resolve(null) })
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const enabled = await Promise.race([cancelled, quickConnectEnabled({ jellyfin, signal })])
      if (signal.aborted || enabled !== true) return fail(enabled === false ? 'disabled' : 'unavailable')
    } catch { return fail('unavailable') }
    finally { signal.removeEventListener('abort', cancel) }

    state = 'binding'
    binding = new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, local, resolve)
    })
    try { await binding } catch { return fail('listener') }
    if (controller.signal.aborted) return blocked('closed')
    server.on('error', () => {
      if (state !== 'ready') return
      failure = 'listener'
      stop().catch(() => { failure = 'listener' })
    })
    server.once('close', () => {
      if (state === 'ready') fail('listener')
    })
    if (!server.listening) return fail('listener')
    state = 'ready'
    return { ok: true, notice }
  }

  return Object.freeze({ start, destination, status, stop, forget: stop, exit: stop })
}
