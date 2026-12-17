// Supervised fixed-page rehearsal for the signed Mac operator. Stage A only.
// After a deliberate local Start or Relaunch the Mac opens the fixed HTTPS
// launcher and reports the result over the private pipe. Every tile choice
// stays a simulation: no TV transport, navigation, Jellyfin frontend or handoff.
// The Mac owns stdin and stdout with the same vocabulary as operator.mjs.
import { createServer } from 'node:https'
import { mkdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ORDER } from './destination.mjs'
import { gridHandler } from './proof.mjs'
import { journal } from './journal.mjs'
import { channel, trackConnections } from './operator.mjs'
import { settings } from './rehearsal.mjs'
import { simulation } from './supervisor.mjs'

const quiet = () => {}
const firmware = 'supervised-rehearsal'
// Jellyfin is the only enabled choice and it is simulated. The six other
// favorites stay unavailable, so OK on them sends nothing.
const mappings = { firmware, runtime: [{ namespace: 1, appId: 'fixture-0' }],
  services: Object.fromEntries(ORDER.map(name => [name, name === 'Jellyfin' ? { manual: true } :
    { unavailable: 'This rehearsal simulates Jellyfin only.' }])) }

// Shares the channel contract of supervisedHandoffTrial without a Mac or
// frontend fixture. The Mac parent owns pairing and ends this process on loss.
export async function fixedRehearsal({ origin, store, now }) {
  let sim, selected = null
  try {
    sim = await simulation({
      origin, store, now, mappings, observedFirmware: firmware, supervisedLaunch: true,
      onSimulatedSelection: name => { selected = name }
    })
  } catch (error) {
    store.close()
    throw error
  }
  const { page: signed, operator } = sim
  let settling = null, broken = false, closed = false, closing, shown = null, granted = null
  // selected and outcome only describe the latest operator-visible result. Neither grants authority.
  let outcome = null

  // During Match the verifier has already switched to active. Keep heartbeats
  // going during the journal clear while blocking enrollment and choices.
  // gridHandler also passes a signal and a response release. This mode never
  // calls release, so no page can receive a navigation target.
  const page = Object.freeze({
    begin() {
      const start = closed || broken || settling ? null : signed.begin()
      return start && { ...start, separateMatch: true }
    },
    comparison: () => closed || broken ? null : signed.comparison(),
    async submit(packet) {
      if (closed || broken || (settling && packet?.[0] !== 'pulse')) return null
      const pendingMatch = settling?.state === 'comparing'
      const reply = await signed.submit(packet)
      if (closed || broken || !reply) return null
      return pendingMatch && reply.state === 'active' ? { ...reply, state: 'comparing' } : reply
    }
  })

  // Check the deadline at operator input. Publish success only after the
  // associated journal clear has finished, even if that takes longer.
  async function commit(previous) {
    settling = previous
    try {
      await operator.flush()
      if (closed) return false
      if (operator.status().storage !== 'ok') {
        broken = true
        await operator.stop()
        return false
      }
      return true
    } finally {
      settling = null
    }
  }

  // Preparing the first comparison for publication starts its one Match window.
  // No identifiers, addresses, deadlines or diagnostics go to the operator.
  function snapshot() {
    if (closed) return { state: 'ended' }
    if (broken) return { state: 'failed' }
    if (settling) return settling
    const status = operator.status()
    if (status.warning) return { state: 'warning' }
    if (status.storage === 'failed') return { state: 'failed' }
    const attempt = status.attempt
    if (attempt && attempt.kind !== 'tile') {
      if (status.launchPending) {
        shown = attempt.id
        return { state: 'launchPending' }
      }
      const comparison = page.comparison()
      if (!comparison) return { state: 'waiting' }
      if (!operator.beginComparison(attempt.id)) return { state: 'warning' }
      return { state: 'comparing', comparison }
    }
    if (status.session || attempt) return { state: 'active' }
    if (selected) return { state: 'selected', tile: selected }
    if (outcome) return { state: outcome }
    return { state: status.host === 'stopped' ? 'idle' : 'ended' }
  }

  async function line(input) {
    if (closed || broken || settling) return false
    const status = operator.status()
    const attempt = status.attempt
    if (input === 'acknowledge') {
      // Clears the warning only. Nothing is sent or started.
      if (!status.warning || !await operator.acknowledge(status.warning.attempt)) return false
      selected = null
      outcome = 'acknowledged'
      return true
    }
    if (status.warning || status.storage !== 'ok') return false
    if (status.launchPending) {
      if (attempt.id !== shown || (input !== 'launchAccepted' && input !== 'launchNotSent')) return false
      granted = null
      if (!operator.launchResult(attempt.id, input === 'launchAccepted')) return false
      if (input === 'launchAccepted') return true
      // The page is already retired. Keep Relaunch locked until the clear is durable.
      return commit({ state: 'launchPending' })
    }
    if (input === 'match') {
      const comparison = attempt && attempt.kind !== 'tile' ? page.comparison() : null
      if (!comparison || !operator.match(attempt.id, comparison)) return false
      return commit({ state: 'comparing', comparison })
    }
    if (input !== 'start' && input !== 'relaunch') return false
    const result = await operator[input]()
    if (closed) return false
    if (result.ok) {
      selected = null
      outcome = null
    }
    // A failed opening before dispatch consumes the old page. After the
    // cleanup write, a fresh local Relaunch may try again without a warning.
    else if (result.reason === 'storage' || result.reason === 'ended') {
      selected = null
      outcome = 'ended'
      await operator.flush()
      return false
    }
    return result.ok
  }

  // Stop flushes the journal, then releases it. A granted attempt without a
  // result keeps its warning for the next process.
  function close({ requireClear = false } = {}) {
    closed = true
    return closing ??= (async () => {
      let stopped = true
      try { await operator.stop() } catch { stopped = false }
      await operator.flush()
      // A cancelled grant can queue its correction behind an expiry write.
      // Check the final write after the last flush.
      const status = operator.status()
      store.close()
      if (!stopped || status.storage === 'failed' || (requireClear && status.warning)) {
        throw Error('Shutdown incomplete')
      }
    })()
  }

  function grantLaunch() {
    if (closed || broken || settling || !shown) return false
    if (!operator.status().launchPending || !operator.grantLaunch(shown)) return false
    granted = shown
    return true
  }

  return Object.freeze({
    page, snapshot, line, close,
    tick: () => { if (!closed) operator.tick() },
    // Recovery reserves synchronously before its first journal write.
    // A refused action never owns an unsent opening.
    reserving(action) {
      const attempt = operator.status().attempt
      return attempt?.kind === action && !attempt.sent
    },
    grantLaunch,
    cancelGrant: () => !closed && granted && operator.cancelGrant(granted),
    flushOpening: operator.flush
  })
}

// Every future real page launch uses this directory, separate from Simulation.
export function supervisedDirectory(home = userInfo().homedir) {
  return join(home, 'Library', 'Application Support', 'Hafa TV', 'Supervised')
}

export function supervisedJournal(home) {
  const directory = supervisedDirectory(home)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  return journal(directory)
}

async function main() {
  // Pipes only. The signed Mac operator is the intended parent.
  if (process.stdin.isTTY || process.stdout.isTTY) throw Error()
  const { local, tv, host, origin, tls } = settings(process.env)
  const store = supervisedJournal()
  const trial = await fixedRehearsal({ origin, store })
  // No jellyfinLocal option: the served page cannot navigate anywhere.
  // The handler's reports can include the comparison. Nothing from it reaches stdout or stderr.
  const server = createServer(tls, gridHandler(host, tv, trial.page, quiet))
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
  main().catch(() => { console.error('Check supervised rehearsal settings and journal ownership.'); process.exitCode = 1 })
}
