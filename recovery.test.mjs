// Synthetic fixtures only. No sockets, TV, credentials or household values.
import test from 'node:test'
import assert from 'node:assert/strict'
import { recovery, LIMIT, IDLE, ABSOLUTE } from './recovery.mjs'

const TILES = {
  Jellyfin: { manual: true },
  YouTube: { readback: ['3:yt.synthetic'] },
  'Disney+': { disabled: 'Not verified on this TV.' },
  Netflix: { readback: ['3:nf.synthetic'] }
}
const OTHER = '1:other.synthetic'
const settle = () => new Promise(r => setImmediate(r))

// Durable only once a save resolves. hold() keeps saves pending; crash() keeps landed data only.
function memoryStore(initial = null) {
  let landed = initial
  let held = false
  let failures = 0
  const waiting = []
  return {
    get landed() { return landed },
    saves: 0,
    hold() { held = true },
    async release() { held = false; await settle(); while (waiting.length) waiting.shift()(); await settle() },
    failNext(n = 1) { failures = n },
    load: async () => landed && structuredClone(landed),
    save(value) {
      this.saves++
      const copy = structuredClone(value)
      if (failures) { failures--; return Promise.reject(new Error('synthetic disk failure')) }
      if (!held) { landed = copy; return Promise.resolve() }
      return new Promise(resolve => waiting.push(() => { landed = copy; resolve() }))
    }
  }
}

async function host(store = memoryStore()) {
  const clock = { t: 0 }
  let n = 0
  const m = recovery({ store, now: () => clock.t, tiles: TILES, newId: () => 'a' + (++n) })
  await m.load()
  const sent = []
  // The fake driver: sends only what dispatch returns, and checks durability at that instant.
  function send(id, reading) {
    const warned = m.status().warning
    const d = m.dispatch(id, reading)
    if (d) {
      assert.equal(warned, null)
      assert.deepEqual(store.landed.unresolved, { attempt: id, kind: m.status().attempt.kind, target: d.target, reason: 'pending' })
      sent.push(d)
    }
    return d
  }
  return { m, store, clock, sent, send, at(t) { clock.t = t } }
}

async function open(h) {
  const s = await h.m.start()
  assert.equal(s.ok, true)
  assert(h.send(s.attempt))
  assert.equal(h.m.ready(s.attempt).outcome, 'verified')
  return s.attempt
}

async function launch(h, session, tile = 'YouTube', reading = OTHER) {
  const c = await h.m.choose(session, tile)
  assert.equal(c.ok, true)
  assert(h.send(c.attempt, reading))
  return c.attempt
}

async function restart(store) {
  // Abrupt exit: in-memory state and unlanded writes vanish.
  return host(memoryStore(store.landed && structuredClone(store.landed)))
}

test('start records the attempt durably before dispatch and verifies readiness once', async () => {
  const h = await host()
  h.store.hold()
  const p = h.m.start()
  assert.deepEqual(await h.m.start(), { ok: false, reason: 'running' })
  assert.equal(h.m.dispatch('a1'), null)
  await h.store.release()
  const s = await p
  assert.equal(h.store.landed.unresolved.reason, 'pending')
  assert(h.send(s.attempt))
  assert.equal(h.send(s.attempt), null)
  h.at(LIMIT - 1)
  assert.equal(h.m.ready(s.attempt).outcome, 'verified')
  assert.equal(h.m.ready(s.attempt), null)
  await h.m.flush()
  assert.equal(h.store.landed.unresolved, null)
  assert.equal(h.m.status().session, 'a1')
  assert.deepEqual(await h.m.start(), { ok: false, reason: 'running' })
  assert.equal(h.m.outcomes().filter(o => o.outcome === 'verified').length, 1)
})

test('definite non-dispatch reports unavailable without a warning and allows Relaunch', async () => {
  const h = await host()
  const s = await h.m.start()
  assert(h.send(s.attempt))
  assert.deepEqual(h.m.notSent(s.attempt), { outcome: 'not-sent', detail: 'driver' })
  assert.equal(h.m.status().warning, null)
  const r = await h.m.relaunch()
  assert.equal(r.ok, true)
})

test('late readiness cannot pass, control the page or clear the warning', async () => {
  const h = await host()
  const s = await h.m.start()
  h.send(s.attempt)
  h.at(LIMIT)
  assert.equal(h.m.ready(s.attempt), null)
  assert.equal(h.m.notSent(s.attempt), null)
  const w = h.m.status().warning
  assert.deepEqual(w, { attempt: 'a1', kind: 'start', target: 'launcher', reason: 'deadline' })
  assert.equal(h.m.status().session, null)
  assert.equal((await h.m.choose('a1', 'YouTube')).reason, 'closed')
  assert.equal((await h.m.relaunch()).reason, 'warning')
  await h.m.stop()
  assert.equal((await h.m.start()).reason, 'warning')
  assert.equal(await h.m.acknowledge('a0'), false)
  assert.equal(await h.m.acknowledge('a1'), true)
  // Acknowledgment sends nothing, opens nothing and leaves the result unconfirmed.
  assert.equal(h.sent.length, 1)
  assert.equal(h.m.status().host, 'stopped')
  assert.deepEqual(h.m.outcomes().map(o => o.outcome), ['unconfirmed'])
  assert.equal(await h.m.acknowledge('a1'), false)
  await open(h)
  assert.equal(h.sent.length, 2)
})

test('a start whose record never lands in time is not sent and needs no acknowledgment', async () => {
  const h = await host()
  h.store.hold()
  const p = h.m.start()
  h.at(LIMIT)
  await h.store.release()
  assert.deepEqual(await p, { ok: false, reason: 'ended' })
  assert.equal(h.m.dispatch('a1'), null)
  assert.equal(h.m.status().warning, null)
  assert.equal(h.store.landed.unresolved, null)
})

test('Relaunch right after Home invalidates the old page before exit is detected', async () => {
  const h = await host()
  const old = await open(h)
  const r = h.m.relaunch()
  assert.equal((await h.m.choose(old, 'YouTube')).reason, 'closed')
  assert.equal((await h.m.relaunch()).reason, 'busy')
  const fresh = (await r).attempt
  h.send(fresh)
  h.m.ready(fresh)
  assert.equal((await h.m.choose(old, 'YouTube')).reason, 'closed')
  assert.equal(h.m.ready(old), null)
  await launch(h, fresh)
  assert.equal(h.sent.length, 3)
})

test('one command per session, without queuing a second choice', async () => {
  const h = await host()
  const s = await open(h)
  assert.equal((await h.m.choose(s, 'Disney+')).reason, 'unavailable')
  for (const bad of ['Hulu', '__proto__', 'constructor', { tile: 'YouTube' }, null]) {
    assert.equal((await h.m.choose(s, bad)).reason, 'invalid')
  }
  h.store.hold()
  const first = h.m.choose(s, 'Netflix')
  assert.equal((await h.m.choose(s, 'Netflix')).reason, 'closed')
  assert.equal((await h.m.choose(s, 'YouTube')).reason, 'closed')
  assert.equal((await h.m.relaunch()).reason, 'busy')
  await h.store.release()
  const a = (await first).attempt
  assert(h.send(a, OTHER))
  assert.equal(h.send(a, OTHER), null)
  assert.equal(h.m.observe(a, '3:nf.synthetic').outcome, 'verified')
  assert.equal(h.m.observe(a, '3:nf.synthetic'), null)
  assert.equal(h.sent.length, 2)
  assert.equal((await h.m.choose(s, 'YouTube')).reason, 'closed')
  assert.equal((await h.m.relaunch()).ok, true)
})

test('native fixtures: already current, unreadable, unchanged, changed and verified', async () => {
  const cases = [
    ['3:yt.synthetic', [], 'already-open'],
    ['', [], 'not-sent'],
    [OTHER, [OTHER, null, 7], 'unconfirmed'],
    [OTHER, ['2:third.synthetic'], 'unconfirmed'],
    [OTHER, [OTHER, '3:yt.synthetic'], 'verified']
  ]
  for (const [before, readings, outcome] of cases) {
    const h = await host()
    const s = await open(h)
    const c = await h.m.choose(s, 'YouTube')
    h.send(c.attempt, before)
    for (const r of readings) h.m.observe(c.attempt, r)
    h.at(LIMIT * 3)
    h.m.tick()
    const o = h.m.outcomes().at(-1)
    assert.equal(o.outcome, outcome, before + ' ' + readings)
    assert.equal(h.sent.length, ['already-open', 'not-sent'].includes(outcome) ? 1 : 2)
    assert.equal(h.m.status().warning !== null, outcome === 'unconfirmed')
    assert.equal(h.m.outcomes().filter(x => x.outcome === 'verified').length, outcome === 'verified' ? 2 : 1)
  }
})

test('another controller opening the target just before dispatch causes zero dispatches', async () => {
  const h = await host()
  const s = await open(h)
  const a = (await h.m.choose(s, 'YouTube')).attempt
  assert.equal(h.send(a, '3:yt.synthetic'), null)
  assert.equal(h.sent.length, 1)
  assert.equal(h.m.status().warning, null)
  assert.equal(h.m.observe('a2', OTHER), null)
  assert.equal(h.m.outcomes().at(-1).outcome, 'already-open')
})

test('Jellyfin needs timely operator confirmation of that exact attempt', async () => {
  const h = await host()
  const s = await open(h)
  const c = await h.m.choose(s, 'Jellyfin')
  assert.equal(h.m.confirm(c.attempt), null)
  h.at(1000)
  h.send(c.attempt)
  assert.equal(h.m.confirm('a1'), null)
  assert.equal(h.m.observe(c.attempt, OTHER), null)
  h.at(1000 + LIMIT - 1)
  assert.equal(h.m.confirm(c.attempt).outcome, 'verified')
  assert.equal(h.m.confirm(c.attempt), null)
  assert.equal(h.m.status().warning, null)

  const late = await host()
  const s2 = await open(late)
  const c2 = await late.m.choose(s2, 'Jellyfin')
  late.send(c2.attempt)
  late.at(LIMIT)
  assert.equal(late.m.confirm(c2.attempt), null)
  assert.equal(late.m.status().warning.reason, 'deadline')
  await late.m.acknowledge(c2.attempt)
  assert.equal(late.m.outcomes().at(-1).outcome, 'unconfirmed')
})

test('page loss after dispatch keeps read-only verification within the original deadline', async () => {
  for (const verified of [true, false]) {
    const h = await host()
    const s = await open(h)
    h.at(2000)
    const a = await launch(h, s)
    h.at(5000)
    h.m.pageLost(s)
    assert.equal((await h.m.choose(s, 'Netflix')).reason, 'closed')
    assert.equal(h.m.status().attempt.sent, true)
    if (verified) {
      h.at(2000 + LIMIT - 1)
      assert.equal(h.m.observe(a, '3:yt.synthetic').outcome, 'verified')
      assert.equal((await h.m.relaunch()).ok, true)
    } else {
      h.m.input(s)
      h.at(2000 + LIMIT)
      assert.equal(h.m.observe(a, '3:yt.synthetic'), null)
      assert.equal(h.m.status().warning.reason, 'deadline')
      assert.equal((await h.m.relaunch()).reason, 'warning')
    }
    assert.equal(h.sent.length, 2)
  }
})

test('page loss or expiry before dispatch sends nothing and leaves no warning', async () => {
  const h = await host()
  const s = await open(h)
  h.store.hold()
  const c = h.m.choose(s, 'YouTube')
  h.m.pageLost(s)
  await h.store.release()
  assert.equal((await c).reason, 'ended')
  assert.equal(h.m.dispatch('a2', OTHER), null)
  assert.equal(h.m.status().warning, null)
  assert.equal(h.store.landed.unresolved, null)

  const slow = await host()
  const s2 = await open(slow)
  const c2 = await slow.m.choose(s2, 'YouTube')
  slow.at(LIMIT)
  assert.equal(slow.send(c2.attempt, OTHER), null)
  assert.equal(slow.m.outcomes().at(-1).detail, 'deadline')
  assert.equal(slow.m.status().warning, null)
})

test('session expires after five idle minutes or fifteen minutes in total', async () => {
  const h = await host()
  const s = await open(h)
  h.at(IDLE - 1)
  h.m.input('stale')
  h.m.input(s)
  h.at(2 * IDLE - 2)
  assert.equal(h.m.status().session, s)
  h.at(2 * IDLE - 1)
  assert.equal((await h.m.choose(s, 'YouTube')).reason, 'closed')

  const a = await host()
  const s2 = await open(a)
  for (let t = 60000; t < ABSOLUTE; t += 60000) { a.at(t); a.m.input(s2) }
  a.at(ABSOLUTE - 1)
  assert.equal(a.m.status().session, s2)
  a.at(ABSOLUTE)
  assert.equal((await a.m.choose(s2, 'YouTube')).reason, 'closed')
})

test('Stop and Forget preempt unsent work and warn only when a command may have left', async () => {
  for (const action of ['stop', 'forget']) {
    const h = await host()
    const s = await open(h)
    h.store.hold()
    const c = h.m.choose(s, 'YouTube')
    const done = h.m[action]()
    await h.store.release()
    await done
    assert.equal((await c).reason, 'ended')
    assert.equal(h.m.dispatch('a2', OTHER), null)
    assert.equal(h.m.status().warning, null)
    assert.equal(h.store.landed.unresolved, null)

    await open(h)
    const a = await launch(h, 'a3')
    await h.m[action]()
    assert.equal(h.store.landed.unresolved.reason, 'interrupted')
    assert.equal(h.m.observe(a, '3:yt.synthetic'), null)
    assert.equal(h.m.status().warning.attempt, a)
    await h.m[action]()
    assert.equal(h.m.status().warning.attempt, a)
    assert.equal((await h.m.start()).reason, 'warning')
    assert.equal(h.sent.length, 3)
  }
})

test('abrupt restart after possible dispatch requires acknowledgment and a fresh start', async () => {
  const h = await host()
  const s = await open(h)
  const a = await launch(h, s)
  const r = await restart(h.store)
  assert.deepEqual(r.m.status().warning, { attempt: a, kind: 'tile', target: 'YouTube', reason: 'interrupted' })
  assert.equal(r.store.landed.unresolved.reason, 'interrupted')
  assert.equal(r.m.status().host, 'stopped')
  assert.equal((await r.m.choose(s, 'YouTube')).reason, 'closed')
  assert.equal(r.m.observe(a, '3:yt.synthetic'), null)
  assert.equal(r.m.confirm(a), null)
  assert.equal(r.m.notSent(a), null)
  assert.equal((await r.m.start()).reason, 'warning')
  assert.equal(await r.m.acknowledge(a), true)
  assert.equal(r.sent.length, 0)
  assert.equal(r.m.status().host, 'stopped')
  await open(r)
  assert.equal(r.sent.length, 1)
})

test('restart after verified completion or a stopped unsent attempt shows no stale warning', async () => {
  const h = await host()
  const s = await open(h)
  const a = await launch(h, s)
  h.m.observe(a, '3:yt.synthetic')
  await h.m.flush()
  assert.equal((await restart(h.store)).m.status().warning, null)

  const p = await host()
  await p.m.start()
  await p.m.stop()
  assert.equal((await restart(p.store)).m.status().warning, null)
})

test('a crash while the clearing write is still in flight errs toward a warning', async () => {
  const h = await host()
  const s = await open(h)
  const a = await launch(h, s)
  h.store.hold()
  h.m.observe(a, '3:yt.synthetic')
  assert.equal(h.m.status().warning, null)
  const r = await restart(h.store)
  assert.equal(r.m.status().warning.attempt, a)
})

test('A times out, Home and a refused B, then late A completion: no queue, credit or return', async () => {
  const h = await host()
  const s = await open(h)
  const a = await launch(h, s)
  h.at(LIMIT)
  h.m.tick()
  h.m.pageLost(s)
  assert.equal((await h.m.relaunch()).reason, 'warning')
  assert.equal((await h.m.choose(s, 'Netflix')).reason, 'closed')
  assert.equal(h.m.observe(a, '3:yt.synthetic'), null)
  assert.equal(h.m.notSent(a), null)
  assert.equal(await h.m.acknowledge(a), true)
  assert.equal(h.sent.length, 2)
  assert.deepEqual(h.m.outcomes().map(o => o.outcome), ['verified', 'unconfirmed'])
  const b = (await h.m.relaunch()).attempt
  assert.equal(h.m.observe(a, '3:yt.synthetic'), null)
  assert.equal(h.m.status().attempt.id, b)
})

test('storage failures block dispatch, and unreadable or missing loads block use', async () => {
  const h = await host()
  h.store.failNext()
  assert.deepEqual(await h.m.start(), { ok: false, reason: 'storage' })
  assert.equal(h.m.dispatch('a1'), null)
  await h.m.flush()
  assert.equal(h.m.status().storage, 'ok')

  const unloaded = recovery({ store: memoryStore(), now: () => 0, tiles: TILES })
  assert.equal((await unloaded.start()).reason, 'not-loaded')

  for (const bad of [{ v: 2 }, { v: 1 }, { v: 1, unresolved: { attempt: 'x', reason: 'pending' } }, 'junk']) {
    const r = await host(memoryStore(bad))
    assert.equal(r.m.status().warning.reason, 'unreadable')
    assert.equal((await r.m.start()).reason, 'warning')
    assert.equal(await r.m.acknowledge('unknown'), true)
    assert.equal((await r.m.start()).ok, true)
  }
})

test('the stored record holds only attempt, kind, target and reason', async () => {
  const h = await host()
  const s = await open(h)
  await launch(h, s, 'YouTube', '9:private-reading')
  await h.m.stop()
  const text = JSON.stringify(h.store.landed)
  assert.deepEqual(Object.keys(h.store.landed.unresolved).sort(), ['attempt', 'kind', 'reason', 'target'])
  assert.equal(text.includes('private-reading'), false)
  assert.equal(JSON.stringify(h.m.status()).includes('private-reading'), false)
})

// Seeded adversarial schedule: random operations, clock jumps near deadlines, held writes and crashes.
test('seeded interleavings keep the dispatch invariants', async () => {
  let seed = 0x5eed
  const rand = n => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) % n
  }
  const pick = list => list[rand(list.length)]
  let total = 0
  for (let run = 0; run < 120; run++) {
    let h = await host()
    const ids = new Set()
    for (let step = 0; step < 80; step++) {
      const st = h.m.status()
      const id = pick([...ids, st.session, st.attempt?.id, st.warning?.attempt, 'forged'].filter(Boolean))
      const reading = pick([OTHER, '3:yt.synthetic', '3:nf.synthetic', '2:third.synthetic', '', null])
      const before = h.sent.length
      switch (rand(16)) {
        case 0: h.m.start().then(r => r.ok && ids.add(r.attempt)); break
        case 1: h.m.relaunch().then(r => r.ok && ids.add(r.attempt)); break
        case 2: h.m.choose(id, pick(Object.keys(TILES))).then(r => r.ok && ids.add(r.attempt)); break
        case 3: case 4: h.send(id, reading); break
        case 5: h.m.ready(id); break
        case 6: h.m.observe(id, reading); break
        case 7: h.m.confirm(id); break
        case 8: h.m.notSent(id); break
        case 9: h.m.pageLost(id); break
        case 10: h.m.input(id); break
        case 11: h.m[pick(['stop', 'forget'])](); break
        case 12: {
          // Acknowledgment waits for its write, so release held storage first.
          const ack = h.m.acknowledge(id)
          await h.store.release()
          await ack
          assert.equal(h.sent.length, before)
          break
        }
        case 13: h.at(h.clock.t + pick([1, LIMIT - 1, LIMIT, IDLE, 50])); break
        case 14: if (rand(2)) h.store.hold(); else await h.store.release(); break
        case 15: if (rand(4) === 0) {
          total += h.sent.length
          const landed = h.store.landed?.unresolved
          h = await restart(h.store)
          if (landed) assert.notEqual(h.m.status().warning, null)
          ids.clear()
        }
      }
      await settle()
      const now = h.m.status()
      assert(!(now.warning && (now.attempt || now.session)))
      assert(!(now.session && now.attempt))
      const out = h.m.outcomes()
      assert.equal(new Set(out.map(o => o.attempt)).size, out.length)
      for (const o of out) {
        const wasSent = h.sent.some(d => d.attempt === o.attempt)
        if (o.outcome === 'verified' || o.outcome === 'unconfirmed') assert(wasSent, JSON.stringify(o))
        if (o.outcome === 'already-open' || (o.outcome === 'not-sent' && o.detail !== 'driver')) assert(!wasSent)
      }
      if (out.at(-1)?.outcome === 'unconfirmed' && h.sent.length === before) {
        // The newest unresolved attempt stays gated until its own acknowledgment.
        assert(now.warning === null || now.warning.reason !== 'pending')
      }
    }
    await h.store.release()
    total += h.sent.length
  }
  assert(total > 50, 'schedule exercised dispatch ' + total)
})

test('pending and failed acknowledgment both keep the warning in force', async () => {
  const h = await host()
  const id = (await h.m.start()).attempt
  h.send(id)
  await h.m.stop()
  h.store.failNext()
  assert.equal(await h.m.acknowledge(id), false)
  assert.equal((await h.m.start()).reason, 'warning')
  h.store.hold()
  const ack = h.m.acknowledge(id)
  assert.equal(await h.m.acknowledge(id), false)
  assert.equal((await h.m.start()).reason, 'warning')
  await h.store.release()
  assert.equal(await ack, true)
  assert.equal(h.store.landed.unresolved, null)
  assert.equal(h.m.status().host, 'stopped')
})

test('a pending choice cannot outlive the original launcher deadline', async () => {
  const h = await host()
  const id = await open(h)
  for (const t of [250000, 500000, 750000]) { h.at(t); h.m.input(id) }
  h.at(899999)
  h.store.hold()
  const pending = h.m.choose(id, 'Jellyfin')
  h.at(900000)
  await h.store.release()
  assert.equal((await pending).ok, false)
  assert.equal(h.m.status().attempt, null)
  assert.equal(h.m.status().warning, null)
  assert.equal(h.sent.length, 1)
})

// Synthetic opaque bindings. The signed parent derives real ones from a verified stable identity.
const TV_A = 'a'.repeat(64), TV_B = 'b'.repeat(64)

async function boundHost(binding, store = memoryStore()) {
  store.binding = binding
  const clock = { t: 0 }
  let n = 0
  const m = recovery({ store, now: () => clock.t, tiles: TILES, newId: () => binding[0] + (++n) })
  await m.load()
  return { m, store, clock }
}

test('a bound record names its TV and only a host for that TV can acknowledge it', async () => {
  const a = await boundHost(TV_A)
  assert.equal((await a.m.start()).ok, true)
  assert.equal(a.store.landed.unresolved.tv, TV_A)
  assert(a.m.dispatch('a1'))
  a.clock.t = LIMIT
  const status = a.m.status()
  assert.deepEqual(status.warning, { attempt: 'a1', kind: 'start', target: 'launcher', reason: 'deadline', set: 'this' })
  // The digest never leaves recovery.
  assert(!JSON.stringify(status).includes(TV_A))
  await a.m.flush()
  const landed = structuredClone(a.store.landed)
  assert.deepEqual(landed, { v: 1, unresolved: { attempt: 'a1', kind: 'start', target: 'launcher', reason: 'deadline', tv: TV_A } })

  // TV B: blocked, cannot acknowledge, and Stop, Forget and restart write nothing.
  for (let restart = 0; restart < 2; restart++) {
    const b = await boundHost(TV_B, memoryStore(structuredClone(landed)))
    assert.equal(b.m.status().warning.set, 'other')
    assert.deepEqual(await b.m.start(), { ok: false, reason: 'warning' })
    assert.equal(await b.m.acknowledge('a1'), false)
    await b.m.stop()
    await b.m.forget()
    assert.equal(b.store.saves, 0)
    assert.deepEqual(b.store.landed, landed)
  }

  // TV A again, at any address: its own record, cleared only by acknowledgment, which sends nothing.
  const back = await boundHost(TV_A, memoryStore(structuredClone(landed)))
  assert.equal(back.m.status().warning.set, 'this')
  assert.deepEqual(await back.m.start(), { ok: false, reason: 'warning' })
  assert.equal(await back.m.acknowledge('a1'), true)
  assert.deepEqual(back.store.landed, { v: 1, unresolved: null })
  assert.equal(back.m.status().attempt, null)
  assert.equal((await back.m.start()).ok, true)
})

test('a pending opening from TV A stays bound to A when TV B restarts first', async () => {
  const store = memoryStore({ v: 1, unresolved: { attempt: 'a1', kind: 'relaunch', target: 'launcher', reason: 'pending', tv: TV_A } })
  const b = await boundHost(TV_B, store)
  assert.deepEqual(store.landed.unresolved, { attempt: 'a1', kind: 'relaunch', target: 'launcher', reason: 'interrupted', tv: TV_A })
  assert.equal(b.m.status().warning.set, 'other')
  assert.equal(await b.m.acknowledge('a1'), false)
  const a = await boundHost(TV_A, memoryStore(structuredClone(store.landed)))
  assert.equal(a.m.status().warning.set, 'this')
  assert.equal(a.store.saves, 0)
})

test('legacy, corrupt and malformed records are an unknown TV and never adopt the selected one', async () => {
  const legacy = { attempt: 'old', kind: 'tile', target: 'Jellyfin', reason: 'deadline' }
  for (const initial of [{ v: 1, unresolved: legacy }, { v: 1, unresolved: { ...legacy, reason: 'pending' } },
    { v: 1, unresolved: { ...legacy, tv: TV_A.toUpperCase() } }, { v: 1, unresolved: { ...legacy, tv: 'synthetic-identity' } },
    { v: 1, unresolved: { ...legacy, tv: 7 } }, { v: 1, unresolved: 'garbage' }, { v: 2, unresolved: null }, {}]) {
    const h = await boundHost(TV_A, memoryStore(structuredClone(initial)))
    const w = h.m.status().warning
    assert.equal(w.set, 'unknown', JSON.stringify(initial))
    assert.equal(h.store.landed.unresolved.tv, null)
    assert.deepEqual(await h.m.start(), { ok: false, reason: 'warning' })
    // A restart, even on the same TV, still cannot tell whose it was.
    const again = await boundHost(TV_A, memoryStore(structuredClone(h.store.landed)))
    assert.equal(again.m.status().warning.set, 'unknown')
    assert.equal(again.store.saves, 0)
    // The Mac asks the operator to confirm checking the original TV. Acknowledging sends nothing.
    assert.equal(await again.m.acknowledge(w.attempt), true)
    assert.deepEqual(again.store.landed, { v: 1, unresolved: null })
    assert.equal(again.m.status().attempt, null)
  }
})

test('an invalid binding refuses to build recovery', () => {
  for (const binding of ['', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'synthetic-identity', null, 7]) {
    const store = memoryStore()
    store.binding = binding
    assert.throws(() => recovery({ store, now: () => 0, tiles: TILES }), /Invalid TV binding/)
  }
})
