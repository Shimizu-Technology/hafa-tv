// Offline native and combined seven-favorites trial. The Mac fixture owns the
// verified selection, native mappings and transport. An explicit synthetic
// frontend fixture may opt into combined mode with Jellyfin handoff; there is
// no default frontend and no Node entry supplies native IDs. The signed Hafa TV app's
// Swift parent keeps them and sends readback IDs only.
import { currentKey } from './destination.mjs'
import { simulation } from './supervisor.mjs'
import { BINDING } from './recovery.mjs'
import { jellyfinSession } from './jellyfin-session.mjs'

export async function nativeTrial({
  origin,
  store,
  mac,
  now = () => performance.now(),
  frontend,
  supervisedLaunch = false, unattended = false,
  onOutcome = null,
  games = null
}) {
  if (typeof supervisedLaunch !== 'boolean') throw Error('Boolean supervisedLaunch required')
  if (onOutcome !== null && typeof onOutcome !== 'function') throw Error('Optional onOutcome callback required')
  if (games !== null && !unattended) throw Error('Games require unattended mode')
  let selection
  try { selection = mac?.snapshot() } catch {}
  const { generation, firmware, binding } = selection ?? {}
  if (!generation || !firmware || selection.authenticated !== true ||
      typeof binding !== 'string' || !BINDING.test(binding) || binding !== store?.binding ||
      selection.mappings?.firmware !== firmware || !selection.mappings.services ||
      typeof selection.mappings.services !== 'object' || typeof mac.current !== 'function' ||
      typeof mac.launch !== 'function' || typeof mac.stop !== 'function' ||
      typeof mac.forget !== 'function') throw Error('Verified native selection required')

  // Validate the exact copy passed to jellyfinSession so inherited methods
  // cannot disappear during spread and select the real network defaults.
  if (frontend !== undefined) frontend = { ...frontend, launcherOrigin: origin }
  if (frontend !== undefined &&
      (typeof frontend?.createFrontend !== 'function' ||
       typeof frontend.quickConnectEnabled !== 'function' || frontend.review?.signedOutCheck !== undefined)) {
    throw Error('Explicit synthetic frontend required')
  }

  const mappings = structuredClone(selection.mappings)
  // Never adopt a Jellyfin mapping from the native fixture. Only a checked,
  // ready local frontend enables manual Jellyfin confirmation.
  delete mappings.services.Jellyfin

  let jelly = null
  let fixedDestination = null

  if (frontend !== undefined) {
    jelly = jellyfinSession(frontend)
    const check = await jelly.start()
    if (!sameSelection()) {
      await Promise.allSettled([jelly.stop(), Promise.resolve().then(() => mac.stop())])
      throw Error('Verified native selection required')
    }
    fixedDestination = check.ok ? jelly.destination() : null
    if (fixedDestination) {
      mappings.services.Jellyfin = { manual: true }
    } else {
      const reason = typeof check.message === 'string' && check.message.length <= 120
        ? check.message : 'Local Jellyfin check failed.'
      mappings.services.Jellyfin = { unavailable: reason }
    }
  }

  const combined = Boolean(fixedDestination)
  const destination = () => combined && jelly.destination() === fixedDestination
    ? fixedDestination : null

  let op, page
  try {
    ({ operator: op, page } = await simulation({
      origin, store, now, mappings, observedFirmware: firmware, supervisedLaunch, unattended, games
    }))
  } catch (error) {
    await Promise.allSettled([jelly?.stop(), Promise.resolve().then(() => mac.stop())])
    throw error
  }

  let job, closing, forgetting
  // The last app chosen with the remote, so the next page can put the ring there. The page that chose it hears
  // nothing more, so this also says when it certainly didn't open, while that still matters.
  let chosen = null
  function last() {
    if (!unattended || !chosen) return null
    const outcome = op.outcomes().findLast(entry => entry.attempt === chosen.id)?.outcome
    const recent = now() - chosen.at < 120000
    return { last: { name: chosen.name, failed: outcome === 'not-sent' && recent } }
  }

  function retire() {
    const old = job
    job = null
    old?.controller.abort()
  }

  function stop() {
    if (!closing) {
      // Revoke authority now. A driver can lose authentication while still
      // closing its channel before it reports a definite refusal. Keep the
      // pending journal durable until that one grant drains, at most 1 s.
      const pending = job?.launch
      const flush = pending ? settleClosingGrant(job.id, pending) : op.stop()
      const tasks = [flush, Promise.resolve().then(() => mac.stop())]
      if (jelly) tasks.push(jelly.stop())
      closing = Promise.allSettled(tasks)
        .then(results => results.every(r => r.status === 'fulfilled' && r.value !== false) &&
          op.status().storage !== 'failed')
      retire()
    }
    return closing
  }

  async function settleClosingGrant(id, pending) {
    let timer
    const cutoff = new Promise(resolve => { timer = setTimeout(resolve, 1000) })
    try {
      if (await Promise.race([pending, cutoff]) === 'not-sent') op.cancelSimulation(id)
    } finally {
      clearTimeout(timer)
    }
    await op.stop()
  }

  function forget() {
    return forgetting ??= stop().then(async clean => {
      // Share one deletion while in flight. Cache a successful deletion
      // even if closing the host failed, but let the operator retry a failure.
      try {
        if (await mac.forget() === true) return clean
      } catch {}
      forgetting = null
      return false
    })
  }

  function sameSelection() {
    let s
    try { s = mac.snapshot() } catch {}
    return s?.authenticated === true && s.generation === generation &&
      s.binding === binding && s.firmware === firmware
  }

  function valid() {
    if (closing) return false
    if (sameSelection()) return true
    void stop()
    return false
  }

  function current(task) {
    if (!valid() || job !== task) return false
    if (op.status().attempt?.id === task.id) return true
    retire()
    return false
  }

  // The host tick drives read-only checks. Never overlap reads, repeat a
  // launch, or let a delayed response settle a different attempt.
  async function verify(task) {
    task.busy = true
    let result
    try { result = await mac.current(task.request) } catch {}
    if (!current(task)) return
    if (op.readback(task.id, result)) {
      retire()
      onOutcome?.()
      return
    }
    task.next = now() + 250
    task.busy = false
  }

  function tick() {
    if (!valid()) return
    op.tick()
    if (job && current(job) && !job.busy && now() >= job.next) void verify(job)
  }

  async function dispatch(task, grant, readAt) {
    if (unattended && readAt !== undefined) {
      const t = now()
      if (t < readAt || t - readAt >= 1000) {
        op.cancelSimulation(task.id)
        retire()
        onOutcome?.()
        valid()
        return
      }
    }
    // Pass only the journal's service name. The driver must check the same
    // selection and cancellation at send time and resolve its own mapping.
    // Install the drain handle before entering the driver, even if a
    // synchronous callback observes the selection loss.
    const launch = Promise.withResolvers()
    task.launch = launch.promise
    try { launch.resolve(await mac.launch(grant.target, task.request)) }
    catch { launch.resolve('uncertain') }
    const result = await task.launch
    task.launch = null
    // The refusal itself may have retired the Mac selection. Settle the
    // exact live grant before observing that transition and stopping.
    if (closing || job !== task) return
    if (result === 'not-sent') {
      op.cancelSimulation(task.id)
      retire()
      onOutcome?.()
      valid()
    } else if (current(task)) {
      // Even a successful command response is not proof of opening.
      await verify(task)
    }
  }

  async function submit(packet, signal, release) {
    if (!valid() || signal?.aborted) return null
    const source = op.status().session
    const pending = page.submit(packet, signal, release)
    let choice = op.status().attempt
    if (!source || choice?.kind !== 'tile') {
      if (!games) return pending
      // A choice that first took a game offer is made only once that game has not come.
      const reply = await pending
      choice = op.status().attempt
      if (reply?.state !== 'simulated' || choice?.kind !== 'tile') return reply
    }
    chosen = { id: choice.id, name: choice.target, at: now() }
    const disconnect = () => {
      op.disconnect(source)
      if (job?.id === choice.id && !op.status().attempt) retire()
    }
    signal?.addEventListener('abort', disconnect, { once: true })
    if (signal?.aborted) disconnect()
    try {
      const reply = await pending
      const live = op.status().attempt
      if (!valid() || reply?.state !== 'simulated' || !live || live.id !== choice.id || live.sent) return null
      if (choice.target === 'Jellyfin') {
        const target = destination()
        if (!target) {
          await stop()
          return null
        }
        if (signal?.aborted || typeof release !== 'function') {
          disconnect()
          return null
        }
        if (unattended) {
          // Under the daemon, Jellyfin takes a turn via the child's first current
          // reading and releases the handoff reply only within 3 s of asking and
          // 1 s of getting the reading.
          const controller = new AbortController()
          const request = Object.freeze({ generation, attempt: choice.id, signal: controller.signal })
          const task = job = { id: choice.id, controller, request, busy: true }
          const askedAt = now()
          let baseline
          try { baseline = await mac.current(request) } catch {}
          const gotAt = now()
          if (job === task) job = null
          const currentAttempt = op.status().attempt
          if (!valid() || !currentAttempt || currentAttempt.id !== choice.id || currentAttempt.sent) return null
          const latestTarget = destination()
          if (!latestTarget) {
            await stop()
            return null
          }
          const runtimeMatch = mappings.runtime.some(id => currentKey(baseline) === id.namespace + ':' + id.appId)
          const withinWindow = () => {
            const t = now()
            return t >= askedAt && t >= gotAt && t - askedAt < 3000 && t - gotAt < 1000
          }
          if (signal?.aborted || !runtimeMatch || !withinWindow()) {
            disconnect()
            return null
          }
          const sendHandoff = () => {
            const currentLive = op.status().attempt
            if (!valid() || signal?.aborted || destination() !== latestTarget ||
                !currentLive || currentLive.id !== choice.id || currentLive.sent || !withinWindow()) return null
            return op.simulate(choice.id, null)
          }
          if (!release({ state: 'jellyfinHandoff', destination: latestTarget }, sendHandoff)) disconnect()
          return null
        }
        // Supervised Mac app: Jellyfin never touches the native driver. Releasing the
        // signed handoff response is the possibly sent boundary.
        const sendHandoff = () => op.simulate(choice.id, null)
        if (!release({ state: 'jellyfinHandoff', destination: target }, sendHandoff)) disconnect()
        return null
      }
      // A combined host can lose its frontend during either wait. Revoke
      // unsent work only. A dispatched choice still needs its readback.
      if (!readyToOpen()) {
        await stop()
        return null
      }
      const controller = new AbortController()
      const request = Object.freeze({ generation, attempt: choice.id, signal: controller.signal })
      const task = job = { id: choice.id, controller, request, busy: true }
      let baseline
      try { baseline = await mac.current(request) } catch {}
      const gotAt = now()
      if (!current(task)) return null
      if (!readyToOpen()) {
        await stop()
        return null
      }
      // An old signed page must not switch away from another foreground app,
      // and an unattended app tile asks for its send within 1 s of its last reading.
      if (unattended && (
        !mappings.runtime.some(id => currentKey(baseline) === id.namespace + ':' + id.appId) ||
        now() < gotAt || now() - gotAt >= 1000
      )) {
        baseline = null
      }
      const grant = op.simulate(task.id, baseline)
      if (!grant) {
        const outcome = op.outcomes().at(-1)
        retire()
        if (outcome?.attempt !== task.id) return null
        return { state: outcome.outcome === 'already-open' ? 'alreadyOpen' : 'preDispatchFailed' }
      }
      void dispatch(task, grant, gotAt)
      return { state: 'nativeChoice' }
    } finally {
      signal?.removeEventListener('abort', disconnect)
    }
  }

  function readyToOpen() {
    return valid() && (!combined || Boolean(destination()))
  }

  async function open(action) {
    // A refused request must not join an existing shutdown. The caller
    // may still be delivering the pending driver's non-dispatch result.
    if (closing) return { ok: false }
    if (!readyToOpen()) {
      await stop()
      return { ok: false }
    }
    if (job) current(job)
    const result = await op[action]()
    if (!readyToOpen()) {
      await stop()
      return { ok: false }
    }
    return result
  }

  if (!readyToOpen()) {
    await stop()
    throw Error('Verified native selection required')
  }

  const operator = {
    start: () => open('start'), relaunch: () => open('relaunch'),
    match: (id, code) => valid() && op.match(id, code),
    confirmJellyfin: id => valid() && destination() ? op.confirmJellyfin(id) : null,
    acknowledge: async id => valid() && op.acknowledge(id),
    status: () => {
      const active = valid()
      const status = op.status()
      if (job && status.attempt?.id !== job.id) retire()
      const base = supervisedLaunch ? { active, ...status } : status
      return jelly ? { ...base, jellyfin: jelly.status() } : base
    },
    outcomes: op.outcomes, flush: op.flush, tick, stop, exit: stop,
    disconnect: id => { op.disconnect(id); tick() },
    forget
  }

  if (supervisedLaunch) {
    operator.grantLaunch = id => !!(readyToOpen() && op.grantLaunch(id))
    // Losing the pairing closes access immediately. The supervised child still
    // owns the journal until trial.close() and can settle an uninvoked grant.
    operator.cancelGrant = id => op.cancelGrant(id)
    operator.launchResult = (id, accepted) => !!(valid() && op.launchResult(id, accepted))
  }

  return Object.freeze({
    page: Object.freeze({
      live: () => valid() ? page.live() : null,
      begin() {
        if (!valid()) return null
        if (combined) {
          const jellyfinDestination = destination()
          if (!jellyfinDestination) return null
          const start = page.begin()
          return start ? { ...start, combinedTrial: true, jellyfinDestination, ...last() } : null
        }
        const start = page.begin()
        return start ? { ...start, nativeTrial: true } : null
      },
      comparison: () => valid() ? page.comparison() : null,
      submit
    }),
    operator: Object.freeze(operator)
  })
}
