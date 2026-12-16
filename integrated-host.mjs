// Offline only. The Mac fixture supplies an immutable session generation, a
// synchronous validity snapshot and synthetic current-app readings. No launch
// transport exists. Only page can be passed to gridHandler. Pump operator.tick
// from the local simulator, and create a fresh host after Stop.
import { simulation } from './supervisor.mjs'
import { jellyfinSession } from './jellyfin-session.mjs'

export function integratedHost({ origin, store, mappings, mac, frontend, now }) {
  if (typeof frontend?.createFrontend !== 'function' ||
      typeof frontend.quickConnectEnabled !== 'function') throw Error('Explicit fixtures required')
  const jelly = jellyfinSession({ ...frontend, launcherOrigin: origin })
  const config = structuredClone(mappings)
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
      if ((!check.ok || !jelly.destination()) && config?.services && typeof config.services === 'object') {
        config.services.Jellyfin = { unavailable: 'Local Jellyfin check failed.' }
      }
      loading = simulation({ origin, store, mappings: config, observedFirmware: firmware, now })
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
    begin: () => valid() && sim ? sim.page.begin() : null,
    comparison: () => valid() && sim ? sim.page.comparison() : null,
    async submit(packet) {
      if (!sim || !valid()) return null
      const op = sim.operator
      // submit consumes signed authority and installs the pending attempt
      // synchronously before waiting for its journal write.
      const pending = sim.page.submit(packet)
      const choice = op.status().attempt
      const reply = await pending
      if (!valid()) return null
      if (reply?.state !== 'simulated') return reply
      if (choice?.kind !== 'tile' || choice.sent || op.status().attempt?.id !== choice.id) return null
      let baseline = null
      if (choice.target === 'Jellyfin') {
        if (!jelly.destination()) {
          await stop()
          return null
        }
      } else {
        try { baseline = await mac.current(choice.id) } catch {}
      }
      // The existing recovery owner rechecks ID, deadline, storage and page
      // loss, then advances the simulation without any real command.
      if (!valid() || !op.simulate(choice.id, baseline)) return null
      return reply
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
