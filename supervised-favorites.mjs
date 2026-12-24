// Offline supervised seven-favorites trial for the Mac operator channel.
// Opt-in only: composes nativeTrial({ supervisedLaunch: true }) with the
// Stage B launchPending/matchSaved/activationPulse/grant-cancellation patterns
// from integrated-trial.mjs. No live defaults, transport duplication, or
// production entry point.
import { ORDER } from './destination.mjs'
import { nativeTrial } from './native-trial.mjs'
import { warningState } from './recovery.mjs'

const NATIVE_TILES = new Set(ORDER.slice(1))
const NATIVE_OUTCOME_STATE = Object.freeze({
  verified: 'nativeVerified',
  'already-open': 'nativeAlreadyOpen',
  'not-sent': 'nativeNotSent'
})

// Returns the operator.mjs channel trial shape. Initial state is idle,
// warning (from journal) or failed (e.g. blocked synthetic frontend).
export async function supervisedFavoritesTrial(options) {
  if (!options || typeof options !== 'object') throw Error('Trial options required')
  const { origin, store, mac, frontend, unattended = false, now = () => performance.now(), games = null } = options
  if (games !== null && !unattended) {
    try { store?.close?.() } catch {}
    throw Error('Games require unattended mode')
  }
  if (frontend === undefined) {
    try { store?.close?.() } catch {}
    throw Error('Explicit synthetic frontend required')
  }

  let native
  let syncNativeOutcome = () => {}
  try {
    native = await nativeTrial({
      origin,
      store,
      mac,
      frontend,
      now,
      supervisedLaunch: true, unattended,
      onOutcome: () => syncNativeOutcome(),
      games
    })
  } catch (error) {
    try { store?.close?.() } catch {}
    throw error
  }

  const { page: signed, operator } = native
  // Hold the previous pending state until the journal clear is durable.
  let settling = null
  // Stage B activation evidence: hold matchSaved until the page signs a pulse
  // over the challenge it received with active.
  let saved = null
  // Hold nativePending for a completed native outcome until its journal clear
  // write is durable so terminal states never outrun disk or race Relaunch.
  let fetched = null
  let pendingNative = null
  let processedOutcomes = operator.outcomes().length
  let broken = operator.status().jellyfin?.state !== 'ready'
  let closed = false, closing = null, shown = null, confirmed = false, outcome = null

  if (broken) await operator.stop()

  syncNativeOutcome = function syncNativeOutcome() {
    if (closed || broken || pendingNative) return
    const outcomes = operator.outcomes()
    if (outcomes.length <= processedOutcomes) return
    const fresh = outcomes.slice(processedOutcomes)
    processedOutcomes = outcomes.length
    const tile = fresh.findLast(entry => entry.kind === 'tile' && NATIVE_TILES.has(entry.target))
    if (!tile || tile.outcome === 'unconfirmed') return
    const state = NATIVE_OUTCOME_STATE[tile.outcome]
    if (!state) return
    const pending = { id: tile.attempt, tile: tile.target, state }
    pendingNative = pending
    operator.flush().then(async () => {
      if (closed || pendingNative !== pending) return
      const status = operator.status()
      if (!status.active || status.storage !== 'ok' || status.jellyfin?.state !== 'ready') {
        pendingNative = null
        broken = true
        await operator.stop()
        return
      }
      pendingNative = null
      confirmed = false
      outcome = { state: pending.state, tile: pending.tile }
    }, async () => {
      if (closed || pendingNative !== pending) return
      pendingNative = null
      broken = true
      await operator.stop()
    })
  }

  // During Match the verifier has already switched to active. Keep heartbeats
  // going during the journal clear while blocking enrollment and choices.
  const page = Object.freeze({
    live: () => closed || broken ? null : signed.live(),
    begin() {
      if (closed || broken || settling || pendingNative) return null
      const start = signed.begin()
      return start ? { ...start, activationPulse: true, ...(unattended && { unattended: true }) } : start
    },
    comparison: () => closed || broken ? null : signed.comparison(),
    async submit(packet, signal, release) {
      // Until the page proves it saw active, only its heartbeat counts. OK cannot race activation.
      if (closed || broken || pendingNative || operator.status().jellyfin?.state !== 'ready' ||
          ((settling || saved) && packet?.[0] !== 'pulse')) return null
      const pendingMatch = settling?.state === 'comparing'
      // The proof rotates its challenge synchronously on entry. Bind the evidence there too.
      const evidence = saved
      const passRelease = (settling || saved) ? undefined : release
      const reply = await signed.submit(packet, signal, passRelease)
      if (closed || broken) return null
      syncNativeOutcome()
      if (pendingMatch && reply?.state === 'active') {
        return { state: 'comparing', challenge: reply.challenge }
      }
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
      if (!status.active || status.storage !== 'ok' || status.jellyfin?.state !== 'ready') {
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
    operator.tick()
    syncNativeOutcome()
    const status = operator.status()
    // A changed Mac session or firmware ended the host. Only Stop remains.
    if (!status.active) return { state: 'failed' }
    if (status.warning) {
      pendingNative = null
      return warningState(status.warning)
    }
    if (status.jellyfin?.state !== 'ready') return { state: 'failed' }
    if (pendingNative) return { state: 'nativePending', tile: pendingNative.tile }
    if (status.storage === 'failed') return { state: 'failed' }
    const attempt = status.attempt
    if (saved) {
      if (!attempt && status.session === saved.id) return { state: 'matchSaved' }
      saved = null
      // The timely Match stays verified. Losing the page needs only a deliberate Relaunch.
      if (!attempt && !status.session) {
        outcome = { state: 'pageEnded' }
        return outcome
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
      // Only a completed request for this handoff can ask the daemon for
      // current-app evidence. A runtime ID by itself cannot identify a page.
      if (unattended && fetched !== attempt.id) return { state: 'waiting' }
      shown = attempt.id
      return { state: 'confirmingJellyfin' }
    }
    if (attempt?.kind === 'tile' && NATIVE_TILES.has(attempt.target)) {
      return { state: 'nativePending', tile: attempt.target }
    }
    if (status.session) return { state: 'active' }
    if (attempt) return { state: unattended ? 'waiting' : 'active' }
    if (confirmed) return { state: 'confirmedJellyfin' }
    if (outcome) return outcome
    return { state: status.host === 'stopped' ? 'idle' : 'ended' }
  }

  async function line(input) {
    if (closed || broken || settling || saved || pendingNative) return false
    operator.tick()
    syncNativeOutcome()
    if (pendingNative) return false
    const status = operator.status()
    if (!status.active) return false
    const attempt = status.attempt
    if (input === 'acknowledge') {
      // Clears the warning only. The recorded outcome stays unconfirmed and nothing starts.
      if (!status.warning || !await operator.acknowledge(status.warning.attempt)) return false
      confirmed = false
      outcome = { state: 'acknowledged' }
      return true
    }
    if (status.warning || status.storage !== 'ok' || status.jellyfin?.state !== 'ready') return false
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
        { id: attempt.id, delivered: false })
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
    if (attempt) return false
    const result = await operator[input]()
    if (closed) return false
    if (result.ok) {
      confirmed = false
      outcome = null
    } else if (result.reason === 'storage' || result.reason === 'ended') {
      confirmed = false
      outcome = { state: 'ended' }
      await operator.flush()
      return false
    }
    return result.ok
  }

  // Stop closes the frontend and Mac session, drains an in-flight native grant
  // (up to 1 s), flushes the journal, then releases it.
  function close({ requireClear = false } = {}) {
    closed = true
    pendingNative = null
    return closing ??= (async () => {
      const clean = await operator.stop().catch(() => false)
      await operator.flush()
      // Pairing invalidation can finish stop() before the cancellation
      // arrives. Check the final write after the last flush in either order.
      const status = operator.status()
      store.close()
      if (clean !== true || status.storage === 'failed' || (requireClear && status.warning)) {
        throw Error('Shutdown incomplete')
      }
    })()
  }

  let granted = null
  function grantLaunch() {
    if (closed || broken || settling || saved || pendingNative || !shown) return false
    const status = operator.status()
    if (!status.launchPending || status.jellyfin?.state !== 'ready' || !operator.grantLaunch(shown)) return false
    granted = shown
    return true
  }

  return Object.freeze({
    page,
    // Capture the attempt at request start, never at response completion.
    observeIndex(response) {
      if (!unattended || closed || broken) return
      const attempt = operator.status().attempt
      if (attempt?.target !== 'Jellyfin' || !attempt.sent) return
      response.once('finish', () => {
        if (!closed && !broken && response.statusCode === 200 &&
            operator.status().attempt?.id === attempt.id) fetched = attempt.id
      })
    },
    snapshot,
    line,
    tick: () => { if (!closed && !broken) { operator.tick(); syncNativeOutcome() } },
    close,
    // Recovery reserves synchronously before its first journal write.
    // A refused action never owns an unsent opening.
    reserving: action => {
      const attempt = operator.status().attempt
      return attempt?.kind === action && !attempt.sent
    },
    grantLaunch,
    cancelOnFrontendLoss() {
      if (closed || broken || !granted) return false
      const status = operator.status()
      if (!status.active || status.storage !== 'ok' || status.warning ||
          status.jellyfin?.state === 'ready' || !status.launchPending ||
          status.attempt?.id !== granted) return false
      // A driver refusal is valid only for a live grant. Only stopBeforeLaunch
      // proves the callback never ran and can correct a finalized warning.
      if (!operator.launchResult(granted, false)) return false
      granted = null
      return true
    },
    cancelGrant: () => !closed && !!granted && !!operator.cancelGrant(granted),
    flushOpening: operator.flush
  })
}
