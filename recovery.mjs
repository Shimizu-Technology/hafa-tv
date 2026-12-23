// Launch recovery for one Hafa TV host.
// Pure state machine: no sockets, TV driver, credentials, timers or file access.
// The host injects storage ({load, save}) and a clock (now() in ms). Only the attempt record is stored.
import { randomUUID } from 'node:crypto'

export const LIMIT = 10000
export const IDLE = 300000
export const ABSOLUTE = 900000
const WARNINGS = new Set(['deadline', 'changed', 'interrupted', 'unreadable'])
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 128
// An opaque digest of the verified TV's stable identity, from the signed Mac parent.
export const BINDING = /^[0-9a-f]{64}$/

// The operator-facing warning. A bound host adds whose TV it belongs to, never the digest.
export const warningState = w => w.set ? { state: 'warning', set: w.set } : { state: 'warning' }

// tiles: { [name]: {manual: true} | {readback: [key, ...]} | {disabled: reason} }
// manual: Jellyfin, confirmed only by the operator. readback: native app keys proven on this set.
// A supervised journal names the selected TV's binding. Its records then carry
// that digest, and only a host bound to the same TV can clear one. A record for
// another TV, or one whose TV is unknown, keeps blocking every opening here.
export function recovery({ store, now, tiles, newId = randomUUID, unattended = false }) {
  const binding = store.binding
  if (binding !== undefined && !BINDING.test(binding)) throw new Error('Invalid TV binding')
  const config = new Map()
  for (const [name, t] of Object.entries(tiles)) {
    if (name === 'Jellyfin' && t.manual === true && !t.disabled) config.set(name, { manual: true })
    else if (typeof t.disabled === 'string' && t.disabled) config.set(name, { disabled: t.disabled })
    else if (name !== 'Jellyfin' && Array.isArray(t.readback) && t.readback.length && t.readback.every(text)) {
      config.set(name, { readback: new Set(t.readback) })
    } else config.set(name, { disabled: 'Not set up on this TV.' })
  }

  let loaded = false, loading = false, acknowledging = false
  let host = 'stopped'
  let session = null
  let attempt = null
  // The only durable fact: an attempt that may have reached the TV and is not settled.
  // reason 'pending' is written before dispatch. Any other reason is an open warning.
  let record = null
  let storage = 'ok'
  let chain = Promise.resolve()
  const outcomes = []

  function write(value = record) {
    const done = chain.then(() => store.save({ v: 1, unresolved: value && { ...value } }))
    chain = done.then(() => { storage = 'ok' }, () => { storage = 'failed' })
    return done
  }

  const warning = () => record && record.reason !== 'pending' ? record : null
  // Simulation journals stay unbound and keep their original record shape.
  const bound = fields => binding === undefined ? fields : { ...fields, tv: binding }
  // this: recorded for the selected TV. other: a different TV. unknown: legacy or unreadable.
  const set = w => w.tv === binding ? 'this' : w.tv === null ? 'unknown' : 'other'
  const refuse = reason => ({ ok: false, reason })

  function finish(outcome, detail = null) {
    const a = attempt
    attempt = null
    outcomes.push({ attempt: a.id, kind: a.kind, target: a.target, outcome, detail })
    record = outcome === 'unconfirmed' ? bound({ attempt: a.id, kind: a.kind, target: a.target, reason: detail }) : null
    write().catch(() => {})
    return { outcome, detail }
  }

  // Deadlines are checked lazily on every call. The host also calls tick() from its own timer.
  function tick() {
    const t = now()
    if (!unattended && session && (t >= session.absolute || t - session.input >= IDLE)) session = null
    if (attempt && t >= attempt.deadline) {
      if (attempt.sent) finish('unconfirmed', 'deadline')
      else finish('not-sent', 'deadline')
    }
  }

  async function begin(fields) {
    const a = attempt = { id: newId(), sent: false, durable: false, ...fields }
    record = bound({ attempt: a.id, kind: a.kind, target: a.target, reason: 'pending' })
    try {
      await write()
    } catch {
      if (attempt === a) finish('not-sent', 'storage')
      return refuse('storage')
    }
    tick()
    // Stop, Forget, page loss or the deadline may have ended this attempt during the write.
    if (attempt !== a) return refuse('ended')
    a.durable = true
    return { ok: true, attempt: a.id }
  }

  function stop() {
    tick()
    host = 'stopped'
    session = null
    if (attempt?.sent) finish('unconfirmed', 'interrupted')
    else if (attempt) finish('not-sent', 'stopped')
    return chain
  }

  function current(id, kind) {
    tick()
    const a = attempt
    return a && a.id === id && a.sent && (kind === 'tile') === (a.kind === 'tile') ? a : null
  }

  return {
    async load() {
      if (loaded) return
      if (loading) throw new Error('Recovery already loading')
      loading = true
      let saved
      try { saved = await store.load() } finally { loading = false }
      const u = saved?.unresolved
      // Never adopt the current TV for a record that does not name one.
      const tv = typeof u?.tv === 'string' && BINDING.test(u.tv) ? u.tv : null
      const owner = fields => binding === undefined ? fields : { ...fields, tv }
      if (saved == null || (saved.v === 1 && u === null)) record = null
      else if (saved.v === 1 && u && text(u.attempt) && text(u.kind) && text(u.target) &&
          (u.reason === 'pending' || WARNINGS.has(u.reason))) {
        // A pending attempt from an earlier process may have been sent. Nobody verified it.
        record = owner({ attempt: u.attempt, kind: u.kind, target: u.target,
          reason: u.reason === 'pending' ? 'interrupted' : u.reason })
      } else {
        record = { attempt: 'unknown', kind: 'unknown', target: 'unknown', reason: 'unreadable' }
        if (binding !== undefined) record.tv = null
      }
      loaded = true
      if (record?.reason !== u?.reason || (record && binding !== undefined && record.tv !== u?.tv)) await write()
    },

    // Operator actions. Callers must route these from local Mac input only, never HTTP.
    async start() {
      tick()
      if (!loaded) return refuse('not-loaded')
      if (host !== 'stopped') return refuse('running')
      if (warning()) return refuse('warning')
      host = 'running'
      const t = now()
      return begin({ kind: 'start', target: 'launcher', opened: t, deadline: t + LIMIT })
    },

    async relaunch() {
      tick()
      if (host !== 'running') return refuse('stopped')
      if (attempt) return refuse('busy')
      if (warning()) return refuse('warning')
      session = null
      const t = now()
      return begin({ kind: 'relaunch', target: 'launcher', opened: t, deadline: t + LIMIT })
    },

    // Stop and Forget preempt everything and keep any warning. The host removes Forget's credential
    // and reports a failed deletion. Both resolve once the resulting record write has settled.
    stop,
    forget: stop,

    // Clears the warning only. Sends nothing, starts nothing and never changes the recorded outcome.
    // A bound host never clears another TV's record. The operator must select that TV.
    async acknowledge(id) {
      const w = warning()
      if (!w || w.attempt !== id || acknowledging || (binding !== undefined && set(w) === 'other')) return false
      acknowledging = true
      try {
        await write(null)
        record = null
      } catch {
        return false
      } finally {
        acknowledging = false
      }
      return true
    },

    confirm(id) {
      const a = current(id, 'tile')
      return a && config.get(a.target).manual ? finish('verified') : null
    },

    // Page events, after the issue 3 layer has authenticated them for this session id.
    // Only the fixed rehearsal invokes this after both signed focus and
    // acceptance. The original dispatch deadline still gates this transition.
    beginComparison(id) {
      const a = current(id, 'launcher')
      if (!a) return null
      if (!a.comparing) {
        a.comparing = true
        a.deadline = now() + 30000
      }
      return a.deadline
    },

    ready(id) {
      const a = current(id, 'launcher')
      if (!a) return null
      const result = finish('verified')
      session = { id: a.id, absolute: unattended ? Infinity : a.opened + ABSOLUTE, input: now() }
      return result
    },

    input(id) {
      tick()
      if (session && session.id === id) session.input = now()
    },

    // A lost comparison cannot be matched. A dispatched tile can still be verified.
    pageLost(id) {
      tick()
      if (session && session.id === id) session = null
      if (attempt?.comparing && attempt.id === id) finish('unconfirmed', 'interrupted')
      if (attempt && attempt.session === id && !attempt.sent) finish('not-sent', 'page-lost')
    },

    async choose(id, name) {
      tick()
      if (!session || session.id !== id) return refuse('closed')
      if (typeof name !== 'string' || !config.has(name)) return refuse('invalid')
      const t = config.get(name)
      if (t.disabled) {
        session.input = now()
        return { ok: false, reason: 'unavailable', message: t.disabled }
      }
      if (attempt || warning()) return refuse('busy')
      const deadline = Math.min(session.absolute, now() + LIMIT)
      session = null
      return begin({ kind: 'tile', target: name, session: id, deadline })
    },

    // The host calls this immediately before sending, with a fresh reading for native apps,
    // and sends in the same synchronous turn only if it returns a target.
    dispatch(id, reading) {
      tick()
      const a = attempt
      if (store.closed || !a || a.id !== id || !a.durable || a.sent) return null
      if (a.kind === 'tile') {
        const t = config.get(a.target)
        if (!t.manual) {
          if (!text(reading)) { finish('not-sent', 'unreadable'); return null }
          if (t.readback.has(reading)) { finish('already-open'); return null }
          a.from = reading
        }
        a.deadline = now() + LIMIT
      }
      a.sent = true
      return { attempt: a.id, target: a.target }
    },

    // Terminal proof from the Mac that this process's grant never ran.
    // Expiry or pairing loss can queue a warning first. Order its correction
    // behind that write. A warning loaded from disk has no matching outcome.
    cancelGrant(id) {
      if (attempt?.id === id && attempt.sent && attempt.target === 'launcher') {
        return finish('not-sent', 'stopped')
      }
      const last = outcomes.at(-1)
      if (record?.attempt !== id || record.target !== 'launcher' || !['deadline', 'interrupted'].includes(record.reason) ||
          last?.attempt !== id || last.outcome !== 'unconfirmed') return false
      last.outcome = 'not-sent'
      last.detail = 'stopped'
      record = null
      write().catch(() => {})
      return true
    },

    // The driver proved the command never left the host.
    notSent(id) {
      tick()
      const a = attempt
      return a && a.id === id && a.sent ? finish('not-sent', 'driver') : null
    },

    observe(id, reading) {
      const a = current(id, 'tile')
      if (!a || !a.from || !text(reading) || reading === a.from) return null
      return config.get(a.target).readback.has(reading) ? finish('verified') : finish('unconfirmed', 'changed')
    },

    tick,
    flush: () => chain,
    status() {
      tick()
      const w = warning()
      // The digest itself never leaves recovery.
      const shown = w && { attempt: w.attempt, kind: w.kind, target: w.target, reason: w.reason }
      if (shown && binding !== undefined) shown.set = set(w)
      return {
        loaded, host, storage,
        session: session ? session.id : null,
        attempt: attempt && { id: attempt.id, kind: attempt.kind, target: attempt.target, sent: attempt.sent },
        warning: shown
      }
    },
    outcomes: () => outcomes.map(o => ({ ...o }))
  }
}
