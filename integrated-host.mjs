// Offline only. The Mac fixture supplies an immutable session generation, a
// synchronous validity snapshot and synthetic current-app readings. No launch
// transport exists. Only page can be passed to gridHandler. Pump operator.tick
// from the local simulator, and create a fresh host after Stop.
import { simulation } from './supervisor.mjs'
import { jellyfinSession } from './jellyfin-session.mjs'

export function integratedHost({ origin, store, mappings, mac, frontend, now },
  { jellyfinHandoff = false, supervisedLaunch = false } = {}) {
  if (typeof frontend?.createFrontend !== 'function' ||
      typeof frontend.quickConnectEnabled !== 'function') throw Error('Explicit fixtures required')
  const jelly = jellyfinSession({ ...frontend, launcherOrigin: origin })
  const config = structuredClone(mappings)
  let fixedDestination
  const destination = () => jelly.destination() === fixedDestination ? fixedDestination : null
  const refused = reason => ({ ok: false, reason })
  let loading, sim, generation, firmware, preparing = false, closing, forgetting, invalid = false
  const snapshot = () => {
    try { return mac.snapshot() } catch { return null }
  }
  const valid = () => {
    if (closing || invalid || !generation) return false
    const s = snapshot()
    if (s?.authenticated !== true || s.generation !== generation || s.firmware !== firmware) {
      invalid = true
      void stop()
      return false
    }
    return true
  }
  async function prepare() {
    if (closing || preparing || sim || invalid) return refused('unavailable')
    const s = snapshot()
    if (s?.authenticated !== true || !s.generation || !s.firmware) return refused('pairing')
    generation = s.generation
    firmware = s.firmware
    preparing = true
    try {
      const check = await jelly.start()
      if (!valid()) return refused('ended')
      fixedDestination = check.ok ? jelly.destination() : null
      if (!fixedDestination && config?.services && typeof config.services === 'object') {
        config.services.Jellyfin = { unavailable: 'Local Jellyfin check failed.' }
      }
      loading = simulation({ origin, store, mappings: config, observedFirmware: firmware, now, supervisedLaunch })
      const next = await loading
      if (!valid()) return refused('ended')
      sim = next
      return { ok: true, jellyfin: jelly.status() }
    } finally {
      preparing = false
      if (!sim) await stop()
    }
  }
  function stop() {
    if (closing) return closing
    const flush = sim?.operator.stop()
    closing = Promise.allSettled([flush, loading, jelly.stop(), Promise.resolve().then(() => mac.stop())])
      .then(results => results.every(r => r.status === 'fulfilled' && r.value !== false) &&
        sim?.operator.status().storage !== 'failed' ? { ok: true } : refused('shutdown'))
    return closing
  }
  function forget() {
    return forgetting ??= stop().then(async result => {
      try { if (await mac.forget() === true) return result } catch {}
      return refused('forget')
    })
  }

  const page = Object.freeze({
    begin() {
      if (!sim || !valid()) return null
      if (!jellyfinHandoff) return sim.page.begin()
      const jellyfinDestination = destination()
      if (!jellyfinDestination) return null
      const start = sim.page.begin()
      return start ? { ...start, jellyfinDestination } : null
    },
    comparison: () => valid() && sim ? sim.page.comparison() : null,
    async submit(packet, signal, release) {
      if (!sim || !valid() || (jellyfinHandoff && signal?.aborted)) return null
      const op = sim.operator
      const source = jellyfinHandoff ? op.status().session : null
      // Only an authenticated choice installs a pending attempt in this turn.
      // A rejected request or replay cannot cancel another page's authority.
      const pending = sim.page.submit(packet)
      const choice = op.status().attempt
      const handoff = source && choice?.kind === 'tile' && choice.target === 'Jellyfin'
      const disconnect = () => op.disconnect(source)
      if (handoff) signal?.addEventListener('abort', disconnect, { once: true })
      let reply
      try { reply = await pending }
      finally { if (handoff) signal?.removeEventListener('abort', disconnect) }
      if (!valid()) return null
      if (reply?.state !== 'simulated') return reply
      if (choice?.kind !== 'tile' || choice.sent || op.status().attempt?.id !== choice.id) return null
      let baseline = null
      let target = null
      if (choice.target === 'Jellyfin') {
        target = destination()
        if (!target) {
          await stop()
          return null
        }
      } else {
        try { baseline = await mac.current(choice.id) } catch {}
      }
      // Recovery rechecks the ID, deadline and durable journal state. In
      // handoff mode, releasing the response is the possibly sent boundary.
      if (!valid()) return null
      if (handoff && (signal?.aborted || typeof release !== 'function')) { disconnect(); return null }
      const dispatch = () => op.simulate(choice.id, baseline)
      if (!handoff) return dispatch() ? reply : null
      // The writer checks the socket, marks sent and writes in one turn.
      if (!release({ state: 'jellyfinHandoff', destination: target }, dispatch)) disconnect()
      return null
    }
  })

  async function open(action) {
    if (!valid() || !sim) return refused('inactive')
    const result = await sim.operator[action]()
    return valid() ? result : refused('ended')
  }
  const operator = Object.freeze({
    prepare, start: () => open('start'), relaunch: () => open('relaunch'),
    stop, exit: stop, forget,
    grantLaunch: id => !!(valid() && sim?.operator.grantLaunch(id)),
    // Losing the pairing closes access immediately. The private child still
    // owns the journal until trial.close() and can settle an uninvoked grant.
    cancelGrant: id => sim?.operator.cancelGrant(id),
    launchResult: (id, accepted) => !!(valid() && sim?.operator.launchResult(id, accepted)),
    match: (id, code) => !!(valid() && sim?.operator.match(id, code)),
    confirmJellyfin: id => valid() && sim && jelly.destination() ? sim.operator.confirmJellyfin(id) : null,
    readback: (id, reading) => valid() && sim ? sim.operator.readback(id, reading) : null,
    disconnect: id => sim?.operator.disconnect(id),
    tick: () => { if (valid()) sim?.operator.tick() },
    acknowledge: async id => valid() && sim ? sim.operator.acknowledge(id) : false,
    outcomes: () => sim?.operator.outcomes() ?? [],
    status: () => ({ active: valid() && !!sim, ...sim?.operator.status(), jellyfin: jelly.status() }),
    flush: () => sim?.operator.flush()
  })
  return Object.freeze({ page, operator })
}
