// Private child adapter for the Mac operator app. Simulation only: no TV transport or launch commands.
// The Mac owns stdin and stdout. Operator actions never arrive over HTTP.
import { photoSource } from './photos.mjs'
import { createServer } from 'node:https'
import { pathToFileURL } from 'node:url'
import { ORDER } from './destination.mjs'
import { gridHandler } from './proof.mjs'
import { rehearsal, settings, privateJournal } from './rehearsal.mjs'

export const LINE = 128
// The integrated trials own the injected launch and Jellyfin actions and states.
// The default rehearsal refuses those actions and never reports those states.
const ACTIONS = new Set(['start', 'relaunch', 'launchAccepted', 'launchNotSent', 'match', 'confirmJellyfin',
  'acknowledge', 'stop', 'stopBeforeLaunch'])
// matchSaved is Stage B only: the Match is durable but the page has not yet proved it saw active.
// nativePending, nativeVerified, nativeAlreadyOpen and nativeNotSent are opt-in supervised seven-favorites states.
const NATIVE_STATES = new Set(['nativePending', 'nativeVerified', 'nativeAlreadyOpen', 'nativeNotSent'])
const NATIVE_TILES = new Set(ORDER.slice(1))
const STATES = new Set(['idle', 'launchPending', 'waiting', 'comparing', 'matchSaved', 'active', 'selected',
  'confirmingJellyfin', 'confirmedJellyfin', ...NATIVE_STATES, 'warning', 'acknowledged', 'pageEnded', 'ended', 'failed'])
// Supervised warnings say whose TV they belong to: the selected one, another or unknown.
const SETS = new Set(['this', 'other', 'unknown'])
const quiet = () => {}

// Mac input: exactly {"action":..., "revision":n}. Anything else is malformed.
export function parse(text) {
  if (!/^[\x20-\x7e]+$/.test(text)) return null
  let value
  try { value = JSON.parse(text) } catch { return null }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join() !== 'action,revision' ||
      !ACTIONS.has(value.action) || !Number.isSafeInteger(value.revision) || value.revision < 0) return null
  return { action: value.action, revision: value.revision }
}

// Only the fixed vocabulary leaves this process. An unexpected snapshot ends the channel.
function wire(revision, snap) {
  const keys = Object.keys(snap).sort().join()
  if (!STATES.has(snap.state)) return null
  if (snap.state === 'comparing' ? keys !== 'comparison,state' || !/^[0-9a-f]{12}$/.test(snap.comparison) :
      snap.state === 'selected' ? keys !== 'state,tile' || !ORDER.includes(snap.tile) :
      NATIVE_STATES.has(snap.state) ? keys !== 'state,tile' || !NATIVE_TILES.has(snap.tile) :
      snap.state === 'warning' ? keys !== 'state' && (keys !== 'set,state' || !SETS.has(snap.set)) :
      keys !== 'state') return null
  return JSON.stringify({ revision, ...snap }) + '\n'
}

export function channel({ trial, input, output, schedule = setInterval, cancel = clearInterval, shutdown = quiet, onControlLine = null }) {
  let revision = 0, last = null, busy = false, closing = null, buffer = Buffer.alloc(0)
  let grant = null, requireClear = false
  let homeRevision = null, lastLine = null
  let finish
  const done = new Promise(resolve => { finish = resolve })

  function write(line) {
    if (output.writable && !output.destroyed) output.write(line)
  }

  // A transition gets the next revision. A refused action repeats the current line unchanged.
  function publish(repeat = false, { relaunch = false, matched = false } = {}) {
    // Start and Relaunch install a pending attempt before its journal write.
    // The page cannot enroll until the action has actually returned.
    if (closing || busy) return
    const snap = trial.snapshot()
    const key = JSON.stringify(snap)
    // A failed Relaunch can end on the same screen. Consume its revision
    // so an earlier input cannot silently start another round.
    if (key !== last || (relaunch && snap.state === 'ended')) {
      // Passive page loss may cross a Relaunch already travelling up the pipe.
      // Distinguish it from the terminal result of a new opening.
      homeRevision = trial.grantLaunch && !relaunch && last === '{"state":"active"}' &&
        key === '{"state":"ended"}' ? revision : null
      // Match committed while the page expired. Report both facts without
      // accepting a Relaunch at the old comparison revision.
      const lostAfterMatch = trial.grantLaunch && matched && key === '{"state":"ended"}'
      const line = wire(revision + 1, homeRevision !== null || lostAfterMatch ? { state: 'pageEnded' } : snap)
      if (!line) return close(1)
      // Only act() can grant a launch, never a timer or refusal echo.
      if (snap.state === 'launchPending') return close(1)
      if (snap.state === 'ended' || snap.state === 'acknowledged') {
        grant = null
        requireClear = false
      }
      revision++
      last = key
      lastLine = line
      return write(line)
    }
    if (repeat) write(lastLine)
  }

  async function act(action, request) {
    busy = true
    // Bind the request before trial.line begins its asynchronous reservation.
    // A stale cancellation must not close a newer opening, even before grant.
    const opening = trial.grantLaunch && (action === 'start' || action === 'relaunch')
    if (opening && !grant) grant = { request, action, revision: null }
    let matched = false
    try {
      const accepted = await trial.line(action)
      matched = action === 'match' && accepted
      if (closing) return
      if (accepted && opening) {
        const snap = trial.snapshot()
        if (snap.state === 'launchPending') {
          const line = wire(revision + 1, snap)
          if (!line || !output.writable || output.destroyed || output.writableEnded) return close(1)
          // Final expiry check, dispatch and publication share one synchronous turn.
          if (trial.grantLaunch()) {
            grant = { request, revision: revision + 1 }
            homeRevision = null
            revision++
            last = JSON.stringify(snap)
            lastLine = line
            output.write(line)
            return
          }
        }
        // Expiry can win before the snapshot or during the grant itself.
        // Keep input and timer publication locked until the journal settles.
        await trial.flushOpening()
      }
    } catch { return close(1) } finally {
      // A refused action must never leave a cancellable reservation behind.
      if (grant?.revision === null) grant = null
      busy = false
    }
    publish(true, { relaunch: action === 'relaunch', matched })
  }

  function receive(text) {
    if (closing) return
    if (onControlLine && onControlLine(text)) return
    const message = parse(text)
    if (!message) return close(1)
    // The Mac may stop before reading the grant. Bind its terminal proof to
    // the initiating press, including a Relaunch that crossed Home in flight.
    if (message.action === 'stopBeforeLaunch') {
      if (!trial.cancelGrant) return close(1)
      if (!grant || grant.request !== message.revision) return
      // A refusal and its cancellation may share one input chunk. The
      // provisional revision alone cannot prove the trial reserved anything.
      if (grant.revision === null) {
        if (!trial.reserving(grant.action)) return
      } else if (!trial.cancelGrant()) return close(1)
      requireClear = true
      return close(0)
    }
    if (message.action === 'stop') return close(0)
    // Even if expiry already won, the Mac may have written this result and
    // stopped before reading our warning. Never signal a clean clear then.
    if (message.revision === grant?.revision &&
        (message.action === 'launchAccepted' || message.action === 'launchNotSent')) {
      requireClear = message.action === 'launchNotSent'
      grant = null
      // The matching driver's non-dispatch proof can cross a frontend
      // failure update. Only this grant may clear the unsent opening.
      if (!busy && requireClear && trial.cancelOnFrontendLoss?.()) return publish(true)
    }
    // One action at a time and only for the state the Mac last saw. Nothing is queued.
    // Focus and expiry can arrive between timer ticks. Publish the change
    // instead of applying the previous screen's action to an unseen state.
    if (busy) return
    const crossingHome = message.action === 'relaunch' && message.revision === homeRevision
    if (message.revision !== revision && !crossingHome) return publish(true)
    const current = trial.snapshot()
    // Relaunch is valid on either side of Home detection. Only the current
    // active revision can cross this unpublished transition. The trial still
    // checks the session, warning, storage and in-flight attempt synchronously.
    const home = trial.grantLaunch && message.action === 'relaunch' &&
      last === '{"state":"active"}' && current.state === 'ended'
    if (!home && JSON.stringify(current) !== last) return publish(true)
    act(message.action, message.revision)
  }

  function data(chunk) {
    if (closing) return
    buffer = Buffer.concat([buffer, chunk])
    let end
    while (!closing && (end = buffer.indexOf(0x0a)) !== -1) {
      if (end > LINE) return close(1)
      const text = buffer.subarray(0, end).toString('latin1')
      buffer = buffer.subarray(end + 1)
      receive(text)
    }
    if (!closing && buffer.length > LINE) close(1)
  }

  // Stop, EOF and errors all end the session, close listeners and release the journal.
  function close(code) {
    if (closing) return closing
    closing = (async () => {
      cancel(timer)
      input.off('data', data)
      buffer = Buffer.alloc(0)
      try { shutdown() } catch { code = 1 }
      try { await trial.close(requireClear ? { requireClear } : undefined) } catch { code = 1 }
      write(JSON.stringify({ revision: revision + 1, state: 'ended' }) + '\n')
      revision++
      if (!output.destroyed) output.end()
      input.destroy()
      finish(code)
      return code
    })()
    return closing
  }

  const fail = () => close(1)
  input.on('data', data)
  input.once('end', () => close(0))
  input.once('error', fail)
  output.once('error', fail)
  // Node independently enforces its attempt deadlines.
  const timer = schedule(() => publish(), 200)
  publish()
  return { done, stop: () => close(0), tick: () => publish() }
}

// HTTP tracking begins after TLS. Own the raw sockets from acceptance so even
// an unfinished handshake is torn down before the child reports shutdown.
export function trackConnections(server) {
  const sockets = new Set()
  let stopped = false
  server.on('connection', socket => {
    if (stopped) return socket.destroy()
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return () => {
    if (stopped) return
    stopped = true
    server.close()
    for (const socket of sockets) socket.destroy()
    sockets.clear()
  }
}

async function main() {
  const { local, tv, host, origin, tls } = settings(process.env)
  const store = privateJournal()
  const trial = await rehearsal({ origin, store, report: quiet })
  // The handler's reports can include the comparison. Nothing from it reaches stdout or stderr.
  const server = createServer(tls, gridHandler(host, tv, trial.page, quiet, { photos: photoSource(process.env.HOME) }))
  const shutdown = trackConnections(server)
  let session
  const unavailable = () => {
    process.exitCode = 1
    if (session) return session.stop()
    shutdown()
    trial.close().catch(quiet)
  }
  server.once('error', unavailable)
  server.listen(8754, local, () => {
    session = channel({ trial, input: process.stdin, output: process.stdout, shutdown })
    session.done.then(code => { if (code) process.exitCode = 1 })
    process.once('SIGINT', session.stop)
    process.once('SIGTERM', session.stop)
    setTimeout(session.stop, 900000).unref()
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Check simulation settings and journal ownership.'); process.exitCode = 1 })
}
