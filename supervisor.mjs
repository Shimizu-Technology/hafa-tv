// Offline composition. No transport, TV credentials, URLs from the page or driver callbacks.
// A dispatch here only advances the journal. All observations come from the local simulator.
import { choiceTrial } from './choice.mjs'
import { favorites, recoveryTiles, currentKey, baselineKey } from './destination.mjs'
import { recovery } from './recovery.mjs'

export async function simulation({ origin, store, mappings, observedFirmware, now = () => performance.now(),
  supervisedLaunch = false, unattended = false, onSimulatedSelection = null }) {
  const registry = favorites(mappings, observedFirmware)
  const tiles = Object.freeze(registry.tiles.map(({ name, enabled, reason }) =>
    Object.freeze({ name, enabled, reason })))
  const enabled = tiles.filter(t => t.enabled).map(t => t.name)
  const state = recovery({ store, now, unattended, tiles: recoveryTiles(registry) })
  await state.load()
  let current = null
  let pendingLaunch = null

  function retire() {
    if (!current) return
    current.proof.stop()
    state.pageLost(current.id)
    current = null
  }

  function tick() {
    const status = state.status()
    if (pendingLaunch !== status.attempt?.id) pendingLaunch = null
    if (current && (!current.proof.live() ||
        (status.session !== current.id && status.attempt?.id !== current.id))) retire()
  }

  async function open(action) {
    tick()
    const pending = state[action]()
    // A successful Relaunch immediately consumes the prior page, even during storage I/O.
    tick()
    const result = await pending
    if (!result.ok) return result
    if (supervisedLaunch) pendingLaunch = result.attempt
    else if (!dispatchOpening(result.attempt)) return { ok: false, reason: 'ended' }
    return result
  }

  function dispatchOpening(id) {
    const proof = choiceTrial(origin, now, enabled, unattended)
    if (!state.dispatch(id)) return false
    current = { id, proof }
    return true
  }

  // Give the HTTP handler only this object. No operator command can come from a page.
  const page = Object.freeze({
    // The current page's attempt while its signed proof is live, else null.
    // A Relaunch, Stop or retirement changes or clears it.
    live() {
      tick()
      return current?.proof.live() ? current.id : null
    },
    begin() {
      tick()
      const start = current?.proof.begin()
      return start ? { ...start, tiles } : null
    },
    comparison() {
      tick()
      return current?.proof.comparison() ?? null
    },
    async submit(packet) {
      tick()
      const source = current
      const reply = source?.proof.submit(packet)
      if (!reply) return null
      const event = packet[0]
      if (event === 'move') state.input(source.id)
      if (reply.state !== 'simulated') return reply
      // Retire before yielding. Duplicate OK and stale pages can never enqueue another choice.
      current = null
      if (unattended && event === 'Vizio Home') {
        if (state.status().session !== source.id) return null
        state.pageLost(source.id)
        return { state: 'vizioHome' }
      }
      // The fixed rehearsal has no tile transport. Never journal a mock
      // choice as a possibly dispatched command, even across a crash.
      if (onSimulatedSelection) {
        if (state.status().session !== source.id) return null
        state.pageLost(source.id)
        onSimulatedSelection(event)
        return reply
      }
      const result = await state.choose(source.id, event)
      if (!result.ok || state.status().attempt?.id !== result.attempt) return null
      // A verified signature is not evidence of playback or of a native transition.
      return reply
    }
  })

  const operator = Object.freeze({
    start: () => open('start'),
    relaunch: () => open('relaunch'),
    grantLaunch(id) {
      return !!pendingLaunch && pendingLaunch === id && dispatchOpening(id)
    },
    cancelGrant: id => supervisedLaunch && state.cancelGrant(id),
    launchResult(id, accepted) {
      tick()
      if (!pendingLaunch || id !== pendingLaunch || !state.status().attempt?.sent || typeof accepted !== 'boolean') return false
      pendingLaunch = null
      if (accepted) return true
      const result = state.notSent(id)
      retire()
      return !!result
    },
    beginComparison(id) {
      tick()
      if (!current || current.id !== id || pendingLaunch || !current.proof.comparison()) return false
      return current.proof.beginComparison(state.beginComparison(id))
    },
    match(id, comparison) {
      tick()
      if (!current || current.id !== id || pendingLaunch === id || !current.proof.confirm(comparison)) return false
      if (state.ready(id)) return true
      retire()
      return false
    },
    // Local fixtures supply a fresh baseline, then independent readbacks.
    simulate(id, baseline) {
      tick()
      if (state.status().attempt?.kind !== 'tile') return null
      return state.dispatch(id, baselineKey(baseline))
    },
    cancelSimulation: id => state.notSent(id),
    readback: (id, reply) => state.observe(id, currentKey(reply)),
    confirmJellyfin: id => state.confirm(id),
    acknowledge: id => state.acknowledge(id),
    disconnect(id) {
      if (current?.id === id) retire()
      else state.pageLost(id)
    },
    stop() { retire(); return state.stop() },
    forget() { retire(); return state.forget() },
    status() {
      tick()
      const status = state.status()
      return pendingLaunch && status.attempt?.id === pendingLaunch ? { ...status, launchPending: true } : status
    },
    outcomes: state.outcomes,
    flush: state.flush,
    tick
  })
  return { page, operator }
}
