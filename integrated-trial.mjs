// Jellyfin-only trials for the Mac operator channel. The caller supplies
// the local session, static frontend and an exclusively owned journal.
// Only the dedicated Stage B entry uses the supervised handoff outside tests.
import { ORDER } from './destination.mjs'
import { integratedHost } from './integrated-host.mjs'
import { warningState } from './recovery.mjs'

// Keep the caller's firmware, runtime and Jellyfin mapping. Every native tile stays unavailable.
function jellyfinOnly(mappings) {
  const services = Object.fromEntries(ORDER.map(name => [name, { unavailable: 'This trial opens Jellyfin only.' }]))
  services.Jellyfin = mappings?.services?.Jellyfin
  return { firmware: mappings?.firmware, runtime: mappings?.runtime, services }
}

// Returns the channel's trial shape. Initial state is idle, warning (journal) or failed.
export function integratedTrial(options) {
  return createTrial(options)
}

// Explicit fixture-only opt-in to the signed in-browser navigation contract.
export function integratedHandoffTrial(options) {
  return createTrial(options, { jellyfinHandoff: true })
}

// The verified Mac session supplies the launcher result over the private channel.
// confirmActivation (Stage B only) holds a saved Match at matchSaved until the
// current page signs a pulse over the challenge it received with active.
export function supervisedHandoffTrial(options, { confirmActivation = false } = {}) {
  return createTrial(options, { jellyfinHandoff: true, supervisedLaunch: true, confirmActivation })
}

async function createTrial(options, mode) {
  const { store } = options
  let host
  try {
    host = integratedHost({ ...options, mappings: jellyfinOnly(options.mappings) }, mode)
  } catch (error) {
    store.close()
    throw error
  }
  const { page: signed, operator } = host
  // The channel checks revision and snapshot equality. Also require the exact attempt in that snapshot.
  let settling = null
  // Stage B: a durable Match whose page has not yet answered an active reply.
  let saved = null
  let broken = false, closed = false, closing, shown = null, confirmed = false, outcome = null
  try {
    const ready = await operator.prepare()
    // A Jellyfin-only trial has nothing to open without a ready local frontend.
    broken = !ready.ok || ready.jellyfin?.state !== 'ready'
  } catch { broken = true }
  if (broken) await operator.stop()

  // During Match the verifier has already switched to active. Keep heartbeats
  // going during the journal clear while blocking enrollment and choices.
  const page = Object.freeze({
    live: () => closed || broken ? null : signed.live(),
    begin() {
      const start = closed || broken || settling ? null : signed.begin()
      return start && mode?.confirmActivation ? { ...start, activationPulse: true } : start
    },
    comparison: () => closed || broken ? null : signed.comparison(),
    async submit(packet, signal, release) {
      // Until the page proves it saw active, only its heartbeat counts. OK cannot race activation.
      if (closed || broken || ((settling || saved) && packet?.[0] !== 'pulse')) return null
      const pendingMatch = settling?.state === 'comparing'
      // The proof rotates its challenge synchronously on entry. Bind the evidence there too.
      const evidence = saved
      const reply = await signed.submit(packet, signal, release)
      if (closed || broken) return null
      if (pendingMatch && reply?.state === 'active') return { ...reply, state: 'comparing' }
      // The first pulse after the save receives active and a fresh challenge.
      // Only a pulse signed over that challenge proves this page left its opening deadline.
      if (evidence && evidence === saved && reply?.state === 'active') {
        if (evidence.delivered) saved = null
        else evidence.delivered = true
      }
      return reply
    }
  })

  // Check the deadline at operator input. Publish success only after the
  // associated journal clear has finished, even if that takes longer.
  // A saved Match installs its evidence requirement before any page request can see the clear.
  async function commit(previous, evidence = null) {
    settling = previous
    try {
      await operator.flush()
      if (closed) return false
      const status = operator.status()
      if (!status.active || status.storage !== 'ok' || status.jellyfin.state !== 'ready') {
        broken = true
        await operator.stop()
        return false
      }
      saved = evidence
      return true
    } finally {
      settling = null
    }
  }

  // Operator-facing state only. No identifiers, addresses, deadlines or diagnostics.
  function snapshot() {
    if (closed) return { state: 'ended' }
    if (broken) return { state: 'failed' }
    if (settling) return settling
    const status = operator.status()
    // A changed Mac session or firmware ended the host. Only Stop remains.
    if (!status.active) return { state: 'failed' }
    if (status.warning) return warningState(status.warning)
    if (status.storage === 'failed' || status.jellyfin.state !== 'ready') {
      return { state: 'failed' }
    }
    const attempt = status.attempt
    if (saved) {
      if (!attempt && status.session === saved.id) return { state: 'matchSaved' }
      saved = null
      // The timely Match stays verified. Losing the page needs only a deliberate Relaunch.
      if (!attempt && !status.session) {
        outcome = 'pageEnded'
        return { state: 'pageEnded' }
      }
    }
    if (attempt && attempt.kind !== 'tile') {
      if (status.launchPending) {
        shown = attempt.id
        return { state: 'launchPending' }
      }
      const comparison = page.comparison()
      return comparison ? { state: 'comparing', comparison } : { state: 'waiting' }
    }
    // Recovery owns the ten seconds from dispatch. Expiry becomes a warning.
    if (attempt?.target === 'Jellyfin' && attempt.sent) {
      shown = attempt.id
      return { state: 'confirmingJellyfin' }
    }
    if (status.session || attempt) return { state: 'active' }
    if (confirmed) return { state: 'confirmedJellyfin' }
    if (outcome) return { state: outcome }
    return { state: status.host === 'stopped' ? 'idle' : 'ended' }
  }

  async function line(input) {
    if (closed || broken || settling || saved) return false
    const status = operator.status()
    if (!status.active) return false
    const attempt = status.attempt
    if (input === 'acknowledge') {
      // Clears the warning only. The recorded outcome stays unconfirmed and nothing starts.
      if (!status.warning || !await operator.acknowledge(status.warning.attempt)) return false
      confirmed = false
      outcome = 'acknowledged'
      return true
    }
    if (status.warning || status.storage !== 'ok' || status.jellyfin.state !== 'ready') return false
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
      return commit({ state: 'comparing', comparison },
        mode?.confirmActivation ? { id: attempt.id, delivered: false } : null)
    }
    if (input === 'confirmJellyfin') {
      if (attempt?.target !== 'Jellyfin' || !attempt.sent || attempt.id !== shown) return false
      if (operator.confirmJellyfin(attempt.id)?.outcome !== 'verified') return false
      if (!await commit({ state: 'confirmingJellyfin' })) return false
      confirmed = true
      outcome = null
      return true
    }
    if (input !== 'start' && input !== 'relaunch') return false
    const result = await operator[input]()
    if (closed) return false
    if (result.ok) {
      confirmed = false
      outcome = null
    }
    // A failed opening before dispatch consumes the old page. After the
    // cleanup write, a fresh local Relaunch may try again without a warning.
    else if (result.reason === 'storage' || result.reason === 'ended') {
      confirmed = false
      outcome = 'ended'
      await operator.flush()
      return false
    }
    return result.ok
  }

  // Stop closes the frontend and Mac session, flushes the journal, then releases it.
  // A pending attempt keeps its warning for the next process.
  function close({ requireClear = false } = {}) {
    closed = true
    return closing ??= (async () => {
      const result = await operator.stop().catch(() => null)
      await operator.flush()
      // Pairing invalidation can finish stop() before the cancellation
      // arrives. Check the final write after the last flush in either order.
      const status = operator.status()
      store.close()
      if (!result?.ok || status.storage === 'failed' || (requireClear && status.warning)) {
        throw Error('Shutdown incomplete')
      }
    })()
  }

  let granted = null
  function grantLaunch() {
    if (closed || broken || settling || saved || !shown) return false
    const status = operator.status()
    if (!status.launchPending || status.jellyfin.state !== 'ready' || !operator.grantLaunch(shown)) return false
    granted = shown
    return true
  }

  const trial = { page, snapshot, line, tick: () => { if (!closed) operator.tick() }, close }
  if (mode?.supervisedLaunch) {
    // Recovery reserves synchronously before its first journal write.
    // A refused action never owns an unsent opening.
    trial.reserving = action => {
      const attempt = operator.status().attempt
      return attempt?.kind === action && !attempt.sent
    }
    trial.grantLaunch = grantLaunch
    trial.cancelGrant = () => !closed && granted && operator.cancelGrant(granted)
    trial.flushOpening = operator.flush
  }
  return Object.freeze(trial)
}
