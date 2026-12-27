import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { simulation } from './supervisor.mjs'
import { ORDER } from './destination.mjs'
import { gridHandler } from './proof.mjs'

const origin = 'https://trial.invalid:8754'
const firmware = 'test-fw'
const app = n => ({ namespace: 1, appId: 'fixture-' + n })
const native = n => ({ firmware, launch: app(n + 10), readback: [app(n)] })
const mappings = { firmware, runtime: [app(0)], services: Object.fromEntries(
  ORDER.map((name, i) => [name, i ? native(i) : { manual: true }])) }
const reading = n => JSON.stringify({ STATUS: { RESULT: 'SUCCESS' },
  ITEM: { VALUE: { APP_ID: app(n).appId, NAME_SPACE: 1 } } })

async function setup(observedFirmware = firmware, supervisedLaunch = false) {
  let clock = 0, record = null
  const store = { load: async () => record, save: async value => { record = value } }
  const restart = () => simulation({ origin, store, mappings, observedFirmware, now: () => clock, supervisedLaunch })
  return { ...await restart(), advance(ms) { clock += ms }, restart }
}

async function viewer({ page, operator }, action = 'start') {
  const start = await operator[action]()
  assert(start.ok)
  if (operator.status().launchPending) assert(operator.grantLaunch(start.attempt))
  const { id, tiles, challenge } = page.begin()
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const match = createHash('sha256').update(JSON.stringify([origin, id, pub])).digest('hex').slice(0, 12)
  let next = challenge
  function packet(name) {
    const data = Buffer.from(JSON.stringify([origin, id, next, name]))
    const sig = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })
    return [name, name === 'focus' ? pub : null, sig.toString('base64')]
  }
  const focus = await page.submit(packet('focus'))
  assert.equal(focus.state, 'comparing')
  next = focus.challenge
  assert.equal(page.comparison(), match)
  return { tiles, packet, id: start.attempt, approve: () => operator.match(start.attempt, match) }
}

test('nine signed selections across fresh sessions require separate destination evidence', async () => {
  const sim = await setup()
  const { operator: op, page } = sim
  assert.deepEqual(Object.keys(page).sort(), ['begin','comparison','live','submit'])
  for (const [i, name] of ORDER.entries()) {
    const v = await viewer(sim, i ? 'relaunch' : 'start')
    assert.deepEqual(v.tiles.map(t => t.name), ORDER)
    assert(v.tiles.every(t => t.enabled && Object.keys(t).sort().join() === 'enabled,name,reason'))
    assert.equal(await page.submit(v.packet(name)), null)
    assert(v.approve())
    const choice = v.packet(name)
    const accepted = page.submit(choice)
    assert.equal(await page.submit(choice), null)
    assert.equal((await accepted).state, 'simulated')
    const id = op.status().attempt.id
    assert.equal(op.status().attempt.sent, false)
    assert.equal((await op.relaunch()).ok, false)
    assert.equal(op.simulate(id, reading(0)).target, name)
    assert.equal(op.simulate(id, reading(0)), null)
    op.disconnect(v.id)
    assert.equal(op.readback(id, reading(0)), null)
    if (i) {
      assert.equal(op.confirmJellyfin(id), null)
      assert.equal(op.readback(id, reading(i)).outcome, 'verified')
    } else {
      assert.equal(op.readback(id, reading(2)), null)
      assert.equal(op.confirmJellyfin(id).outcome, 'verified')
    }
  }
  assert.equal(op.outcomes().filter(o => o.kind === 'tile' && o.outcome === 'verified').length, 9)
  await op.stop()
})

test('unavailable firmware cannot generate a choice, even with a valid signature', async () => {
  const sim = await setup('changed')
  const v = await viewer(sim)
  assert(v.tiles.every(t => !t.enabled))
  assert(v.approve())
  for (const name of [...ORDER, 'stop', 'forget', 'launcher']) {
    assert.equal(await sim.page.submit(v.packet(name)), null)
  }
  assert.equal((await sim.page.submit(v.packet('move'))).state, 'active')
  await sim.operator.stop()
})

test('expired comparison requires acknowledgment across restart and stale proofs never work', async () => {
  const sim = await setup()
  const v = await viewer(sim)
  sim.advance(10000)
  assert.equal(v.approve(), false)
  await sim.operator.flush()
  const next = await sim.restart()
  assert.equal((await next.operator.start()).reason, 'warning')
  assert(await next.operator.acknowledge(v.id))
  assert.equal(next.page.begin(), null)
  const fresh = await viewer(next)
  assert(fresh.approve())
  assert.equal(await next.page.submit(v.packet('Jellyfin')), null)
  sim.advance(9000)
  assert.equal(await next.page.submit(fresh.packet('Jellyfin')), null)
  assert.equal(next.operator.status().session, null)
})

test('supervised Forget invalidates the pending result and keeps its warning', async () => {
  const sim = await setup(firmware, true)
  const { operator: op } = sim
  const v = await viewer(sim)
  assert.equal(op.status().launchPending, true)
  assert.equal(v.approve(), false)
  assert.equal(op.launchResult('unrelated-opening', true), false)
  await op.forget()
  assert.equal(op.launchResult(v.id, false), false)
  assert.equal(await sim.page.submit(v.packet('pulse')), null)

  const next = await sim.restart()
  assert.equal(next.operator.status().warning.reason, 'interrupted')
  assert.equal((await next.operator.start()).reason, 'warning')
  assert.equal(await next.operator.acknowledge(v.id), true)
  assert.equal(next.page.begin(), null)
  const fresh = await viewer(next)
  assert.equal(next.operator.launchResult(v.id, true), false)
  assert.equal(next.operator.launchResult(fresh.id, true), true)
  assert.equal(next.operator.launchResult(fresh.id, false), false)
  assert.equal(fresh.approve(), true)
  await next.operator.stop()
})

test('Stop preempts the durable write and Home before dispatch invalidates the choice', async () => {
  for (const action of ['stop','forget','disconnect']) {
    const sim = await setup()
    const v = await viewer(sim)
    assert(v.approve())
    const pending = sim.page.submit(v.packet('Netflix'))
    const id = sim.operator.status().attempt.id
    await sim.operator[action](v.id)
    assert.equal(await pending, null)
    assert.equal(sim.operator.simulate(id, reading(0)), null)
    assert.equal(sim.operator.status().warning, null)
  }
})

test('operator rehearsal handles three Home cycles, expiry and recovery without any transport', async () => {
  const { rehearsal } = await import('./rehearsal.mjs')
  let record, closed = false, clock = 0
  const messages = []
  const store = { load: async () => null, save: async v => { record = v }, close() { closed = true } }
  const trial = await rehearsal({ origin, store, now: () => clock, report: line => messages.push(line) })
  assert.equal(await trial.line('match'), false)
  for (const action of ['start', 'relaunch', 'relaunch']) {
    assert(await trial.line(action))
    const { id, challenge } = trial.page.begin()
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    function send(event, nonce) {
      const signature = sign('sha256', Buffer.from(JSON.stringify([origin,id,nonce,event])),
        { key: privateKey, dsaEncoding:'ieee-p1363' })
      return trial.page.submit([event, event === 'focus' ? pub : null, signature.toString('base64')])
    }
    const reply = await send('focus', challenge)
    assert(await trial.line('match'))
    assert.equal((await send('Jellyfin', reply.challenge)).state, 'simulated')
    assert.equal(trial.page.begin(), null)
    assert.equal(await trial.line('start'), false)
  }
  assert.equal(messages.filter(m => m.startsWith('Jellyfin selected')).length, 3)
  assert(await trial.line('relaunch'))
  clock = 10000
  trial.refresh()
  assert.equal(await trial.line('relaunch'), false)
  assert(await trial.line('acknowledge'))
  assert.equal(trial.page.begin(), null)
  await trial.close()
  assert.equal(record.unresolved, null)
  assert(closed)
})

test('the grid handler refuses operator actions even from the expected TV', async () => {
  const { gridHandler } = await import('./proof.mjs')
  const sim = await setup()
  const serve = gridHandler('trial.invalid:8754', '192.0.2.1', sim.page, () => {})
  for (const remoteAddress of ['192.0.2.1', '192.0.2.2', '127.0.0.1']) {
    for (const route of ['start','relaunch','stop','forget','match','confirm','acknowledge','pair']) {
      let status
      await serve({ method:'POST', url:'/' + route, socket:{ encrypted:true, remoteAddress },
        headers:{ host:'trial.invalid:8754', origin, 'content-type':'application/json' } },
      { setHeader(){}, writeHead(code){ status = code }, end(){} })
      assert.equal(status,404)
    }
  }
  assert.equal(sim.operator.status().host,'stopped')
})

test('live names only the current signed page, so Relaunch and Stop end photo access at once', async () => {
  const sim = await setup()
  assert.equal(sim.page.live(), null)
  const v = await viewer(sim)
  assert.equal(sim.page.live(), v.id)
  assert(v.approve())
  assert.equal(sim.page.live(), v.id)
  assert((await sim.operator.relaunch()).ok)
  assert.notEqual(sim.page.live(), v.id, 'Relaunch retires the old page')
  await sim.operator.stop()
  assert.equal(sim.page.live(), null, 'Stop ends every page')

  // A supervised launch has no live page until the Mac grants it, and none after Stop.
  const held = await setup(firmware, true)
  const w = await viewer(held)
  assert.equal(held.page.live(), w.id)
  await held.operator.stop()
  assert.equal(held.page.live(), null)
})

test('through the real handler, only a matched page gets a photo key, and Relaunch and Stop revoke it', async () => {
  const sim = await setup()
  const host = 'trial.invalid:8754', tv = '192.0.2.10'
  const picture = Buffer.from('synthetic photo bytes')
  const serve = gridHandler(host, tv, sim.page, () => {}, { photos: { assets: new Map([['/photos/0', ['image/jpeg', picture]]]) } })
  const socket = { encrypted: true, remoteAddress: tv }
  async function get(url) {
    let status = 200, body
    await serve({ url, method: 'GET', headers: { host }, socket },
      { setHeader() {}, writeHead(code) { status = code }, end(data) { body = data } })
    return { status, body }
  }
  async function post(url, value) {
    let status = 200, body
    const headers = {}
    await serve({ url, method: 'POST', socket, headers: { host, origin: 'https://' + host, 'content-type': 'application/json' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(value)) } },
    { setHeader(k, v) { headers[k.toLowerCase()] = v }, writeHead(code) { status = code }, end(data) { body = data },
      writable: true, socket: { writable: true } })
    return { status, body: body && JSON.parse(body), key: headers['x-hafa-photos'] }
  }
  // Enrolls over HTTP and returns a signer that follows the page's challenges.
  async function enroll() {
    const begun = await post('/begin', null)
    assert.equal(begun.status, 200)
    assert.equal(begun.key, undefined, 'enrollment alone grants no photos')
    const { id } = begun.body
    let challenge = begun.body.challenge
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    async function send(name) {
      const data = Buffer.from(JSON.stringify([origin, id, challenge, name]))
      const sig = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')
      const reply = await post('/event', [name, name === 'focus' ? pub : null, sig])
      if (reply.body?.challenge) challenge = reply.body.challenge
      return reply
    }
    const focus = await send('focus')
    assert.equal(focus.body.state, 'comparing')
    assert.equal(focus.key, undefined)
    return send
  }
  const first = (await sim.operator.start()).attempt
  const send = await enroll()
  const early = await send('pulse')
  assert.equal(early.key, undefined, 'no photos before the Mac Match')
  assert(sim.operator.match(first, sim.page.comparison()))
  const granted = await send('pulse')
  assert.equal(granted.body.state, 'active')
  assert.match(granted.key, /^[0-9a-f]{32}$/)
  const photo = await get('/photos/' + granted.key + '/0')
  assert.equal(photo.status, 200)
  assert.ok(photo.body.equals(picture))
  assert.equal((await get('/photos/0')).status, 404)
  assert((await sim.operator.relaunch()).ok)
  assert.equal((await get('/photos/' + granted.key + '/0')).status, 404, 'Relaunch revokes photos with no page request')
  // The relaunched page earns its own key after its own Match, and Stop then revokes it.
  const next = await enroll()
  assert(sim.operator.match(sim.operator.status().attempt.id, sim.page.comparison()))
  const regranted = await next('pulse')
  assert.match(regranted.key, /^[0-9a-f]{32}$/)
  assert.notEqual(regranted.key, granted.key)
  assert.equal((await get('/photos/' + regranted.key + '/0')).status, 200)
  await sim.operator.stop()
  assert.equal((await get('/photos/' + regranted.key + '/0')).status, 404, 'Stop revokes photos')
})

test('back and forward are signed words of the unattended page only, and choose nothing', async () => {
  for (const unattended of [true, false]) {
    let record = null
    const sim = await simulation({ origin, store: { load: async () => record, save: async value => { record = value } },
      mappings, observedFirmware: firmware, now: () => 0, unattended })
    const start = await sim.operator.start()
    const { id, challenge } = sim.page.begin()
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    let next = challenge
    const send = async (name, signed = name) => {
      const sig = sign('sha256', Buffer.from(JSON.stringify([origin, id, next, signed])), { key: privateKey, dsaEncoding: 'ieee-p1363' })
      const pub = name === 'focus' ? publicKey.export({ type: 'spki', format: 'der' }).toString('base64') : null
      const reply = await sim.page.submit([name, pub, sig.toString('base64')])
      if (reply) next = reply.challenge
      return reply?.state ?? null
    }
    await send('focus')
    assert.equal(await send('back'), null, 'not before the page is matched')
    sim.operator.match(start.attempt, sim.page.comparison())
    assert.equal(await send('pulse'), 'active')
    for (const name of ['back', 'forward']) assert.equal(await send(name), unattended ? 'active' : null)
    assert.equal(await send('back', 'forward'), null, 'signed for another word')
    assert.equal(await send('back 5'), null)
    assert.equal(await send('pulse'), 'active')
    assert.notEqual(sim.operator.status().session, null)
  }
})
