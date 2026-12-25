// Pure functions only: no sockets, TV driver, request bodies, URLs or storage.
// Every tile stays disabled until the operator supplies a mapping proven on this set and firmware.

// The row on the TV, left to right. Every other list has to match it: apps.test.mjs checks them.
export const ORDER = Object.freeze(['Jellyfin', 'YouTube', 'Disney+', 'Netflix', 'Hulu', 'Spotify', 'Peacock',
  'Paramount+', 'Starz'])
const HELP = 'Choose another app or press Home for Vizio Home.'

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const only = (v, keys) => plain(v) && Object.keys(v).every(k => keys.includes(k))
const id = v => typeof v === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(v)
const space = v => Number.isInteger(v) && v >= 0 && v <= 99
const app = v => only(v, ['appId', 'namespace']) && id(v.appId) && space(v.namespace)
const key = v => v.namespace + ':' + v.appId
const tile = (name, state, reason, extra = {}) =>
  Object.freeze({ name, state, enabled: state === 'ready' || state === 'manual', reason, ...extra })

// mappings: { firmware, runtime: [app], services: { [name]: native | {manual: true} | {unavailable: text} } }
// native: { firmware, launch: app, readback: [app, ...] }. Launch and readback identifiers are recorded separately.
export function favorites(mappings, observedFirmware) {
  const ok = only(mappings, ['firmware', 'runtime', 'services']) && id(mappings.firmware) &&
    Array.isArray(mappings.runtime) && mappings.runtime.length > 0 && mappings.runtime.length <= 4 && mappings.runtime.every(app) &&
    only(mappings.services, ORDER)
  const firmware = ok ? mappings.firmware : null
  const runtime = new Set(ok ? mappings.runtime.map(key) : [])
  const services = ok ? mappings.services : {}
  const draft = ORDER.map(name => {
    if (ok && observedFirmware !== firmware) {
      return tile(name, 'disabled', name + ' needs a current TV firmware check. ' + HELP)
    }
    const m = services[name]
    if (m === undefined) return tile(name, 'disabled', name + ' is not set up on this TV yet. ' + HELP)
    if (only(m, ['unavailable']) && typeof m.unavailable === 'string' && m.unavailable.length <= 120) {
      return tile(name, 'unavailable', name + ' is unavailable: ' + m.unavailable + ' ' + HELP)
    }
    // Jellyfin runs in the shared web runtime. Only the operator can confirm it, never an app identifier.
    if (name === 'Jellyfin') {
      return only(m, ['manual']) && m.manual === true
        ? tile(name, 'manual', 'Opening needs operator confirmation on the Mac.')
        : tile(name, 'disabled', 'Jellyfin mapping is invalid. ' + HELP)
    }
    if (!only(m, ['firmware', 'launch', 'readback']) || !app(m.launch) || !Array.isArray(m.readback) ||
        m.readback.length < 1 || m.readback.length > 4 || !m.readback.every(app)) {
      return tile(name, 'disabled', name + ' mapping is invalid. ' + HELP)
    }
    // Stale mappings still reserve their identifiers to prevent false credit.
    return { name, stale: m.firmware !== firmware, launch: Object.freeze({ ...m.launch }), readback: new Set(m.readback.map(key)) }
  })
  // A readback shared with the launcher runtime or another service cannot prove which app opened.
  const claims = new Map()
  for (const t of draft) {
    if (!t.readback) continue
    for (const k of new Set([...t.readback, key(t.launch)])) claims.set(k, (claims.get(k) || 0) + 1)
  }
  const tiles = draft.map(t => {
    if (!t.readback) return t
    if (t.stale) return tile(t.name, 'disabled', t.name + ' needs checking after a TV update. ' + HELP)
    const all = [...t.readback]
    if (runtime.has(key(t.launch)) || all.some(k => runtime.has(k) || claims.get(k) > 1) || claims.get(key(t.launch)) > 1) {
      return tile(t.name, 'ambiguous', t.name + ' cannot be confirmed on this TV. ' + HELP)
    }
    return tile(t.name, 'ready', 'Ready', { launch: t.launch, readback: Object.freeze(all) })
  })
  return Object.freeze({ firmware, runtime: Object.freeze([...runtime]), tiles: Object.freeze(tiles) })
}

const UNKNOWN = Object.freeze({ state: 'unknown' })
const NONE = Object.freeze({ state: 'none' })

// Reads Hafa Remote's Vizio current-app shape: {STATUS:{RESULT}, ITEM:{VALUE:{APP_ID, NAME_SPACE, MESSAGE}}}.
// A nonempty MESSAGE may carry media or casting state, so the reading is unknown and the message is dropped.
export function observe(text) {
  if (typeof text !== 'string' || text.length > 1048576) return UNKNOWN
  let body
  try { body = JSON.parse(text) } catch { return UNKNOWN }
  if (!plain(body) || !plain(body.STATUS) || typeof body.STATUS.RESULT !== 'string' ||
      body.STATUS.RESULT.toUpperCase() !== 'SUCCESS' || !plain(body.ITEM)) return UNKNOWN
  const v = body.ITEM.VALUE
  if (v === undefined || v === null || (plain(v) && Object.keys(v).length === 0)) return NONE
  if (!plain(v) || !id(v.APP_ID) || !space(v.NAME_SPACE) || !(v.MESSAGE == null || v.MESSAGE === '')) return UNKNOWN
  return Object.freeze({ state: 'app', appId: v.APP_ID, namespace: v.NAME_SPACE })
}

// Keep one owner for dispatch and verification. Empty or unknown readings cannot establish a baseline.
export function currentKey(reply) {
  const reading = observe(reply)
  return reading.state === 'app' ? key(reading) : null
}

// The Mac reports a recorded app's slot showing any other address as this one reserved app.
// Every such reading looks the same, so one can never be a baseline: a second, different
// mismatch would compare equal to it and be missed. It still counts as an intervening app.
export const OTHER_ADDRESS = Object.freeze({ appId: 'hafa-tv-other-address', namespace: 99 })

export function baselineKey(reply) {
  const k = currentKey(reply)
  return k === key(OTHER_ADDRESS) ? null : k
}

export function recoveryTiles(registry) {
  return Object.fromEntries(registry.tiles.map(t => [t.name, t.state === 'manual'
    ? { manual: true } : t.enabled ? { readback: t.readback } : { disabled: t.reason }]))
}
