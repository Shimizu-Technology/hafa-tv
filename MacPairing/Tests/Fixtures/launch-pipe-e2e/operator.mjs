// LaunchPipeEndToEndTests uses the production channel on stdin/stdout.
// The frontend and signed viewer are in-process fixtures.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { basename, isAbsolute } from 'node:path'
import { PassThrough } from 'node:stream'
import * as trials from '../../../../integrated-trial.mjs'
import { journal } from '../../../../journal.mjs'
import { channel } from '../../../../operator.mjs'

const { HOME, NAME } = process.env
const fixture = HOME && isAbsolute(HOME) &&
  /^hafatv-launch-pipe-(focused|home|lost|waiting|node-cutoff|stalled|pregrantfault|fault|pregrant|legacy)-[0-9a-f-]{36}$/i.exec(basename(HOME))
assert(fixture && NAME === 'launcher.example.test')
const mode = fixture[1]
const factory = mode === 'legacy' ? trials.integratedHandoffTrial : trials.supervisedHandoffTrial
assert.equal(typeof factory, 'function')
const origin = 'https://' + NAME + ':8754'
const firmware = 'synthetic-firmware'

const frontend = new EventEmitter()
frontend.listening = false
frontend.listen = (_port, _address, done) => { frontend.listening = true; done() }
frontend.close = done => { frontend.listening = false; done() }
frontend.closeAllConnections = () => {}

const cleanup = Promise.withResolvers()
const disk = journal(HOME)
let committed
const store = {
  load: () => disk.load(),
  close: () => disk.close(),
  get closed() { return disk.closed },
  async save(value) {
    if (['fault', 'pregrantfault'].includes(mode) && committed?.unresolved && !value.unresolved) throw Error('Synthetic clear failure')
    if (mode === 'stalled' && committed?.unresolved && !value.unresolved) await cleanup.promise
    if (mode === 'lost' && now === 9999 && !value.unresolved) now = 10001
    await disk.save(value)
    committed = structuredClone(value)
    // Expire only the first opening, once its reservation is on disk.
    if (['pregrant', 'stalled', 'pregrantfault'].includes(mode) && value.unresolved?.reason === 'pending' && now === 0) now = 10_000
  }
}

let now = 0
const trial = await factory({
  origin, store, now: () => now,
  mappings: { firmware, runtime: [{ namespace: 1, appId: 'synthetic-runtime' }],
    services: { Jellyfin: { manual: true } } },
  mac: {
    snapshot: () => ({ generation: 1, authenticated: true, firmware }),
    current: () => assert.fail('Unexpected native app readback'),
    stop: () => {},
    forget: () => assert.fail('Unexpected pairing operation')
  },
  frontend: {
    local: '192.0.2.10', tv: '192.0.2.20', jellyfin: '192.0.2.30',
    review: { operatorApproved: true, trustedLan: true, storageReviewed: true,
      provenanceVerified: true, licenseCompatible: true, browserCompatible: true, tvLayoutVerified: true,
      approvedVersion: 'synthetic', observedVersion: 'synthetic' },
    createFrontend: () => frontend,
    quickConnectEnabled: () => true
  }
})

async function focus() {
  if (page) assert.equal(await trial.page.submit(page.packet('pulse')), null)
  const offer = trial.page.begin()
  assert(offer)
  assert.notEqual(offer.id, page?.id)
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  let challenge = offer.challenge
  const packet = event => {
    const message = Buffer.from(JSON.stringify([origin, offer.id, challenge, event]))
    const sig = sign('sha256', message, { key: privateKey, dsaEncoding: 'ieee-p1363' })
    return [event, event === 'focus' ? pub : null, sig.toString('base64')]
  }
  const reply = await trial.page.submit(packet('focus'))
  assert.equal(reply?.state, 'comparing')
  challenge = reply.challenge
  page = { id: offer.id, packet }
}

let page, pendingRevision, closing = false
async function observe({ state, revision }) {
  if (closing) return
  if (state === 'launchPending' && revision !== pendingRevision) {
    pendingRevision = revision
    assert.equal(committed?.unresolved?.reason, 'pending')
    assert.equal(committed.unresolved.target, 'launcher')
    if (mode !== 'waiting') {
      if (mode === 'lost' && now === 0) now = 1001
      await focus()
      if (mode === 'lost' && now === 1001) now = 9999
      assert.deepEqual(trial.snapshot(), { state: 'launchPending' })
    }
  } else if (state === 'waiting' && (mode === 'waiting' || mode === 'legacy')) {
    await focus()
  } else if (state === 'active' && mode === 'home' && now === 0) {
    now = 9000
    session.tick()
  } else if (state === 'ended' || state === 'pageEnded') {
    assert.equal(committed?.unresolved, null)
    assert.equal(trial.page.begin(), null)
    if (page) assert.equal(await trial.page.submit(page.packet('pulse')), null)
  } else if (state === 'acknowledged' || state === 'warning') {
    assert.equal(trial.page.begin(), null)
    if (page) assert.equal(await trial.page.submit(page.packet('pulse')), null)
  }
}

if (mode === 'node-cutoff') {
  let bytes = ''
  // Advance exactly at the receipt of the stale result. The production channel
  // still performs framing, validation, revision checks and action dispatch.
  process.stdin.prependListener('data', chunk => {
    bytes += chunk.toString('latin1')
    const lines = bytes.split('\n')
    bytes = lines.pop()
    if (lines.some(line => JSON.parse(line).action === 'launchNotSent')) now = 10_000
  })
}

const output = new PassThrough()
let forward = Promise.resolve(), failed = false
output.on('data', chunk => {
  forward = forward.then(async () => {
    if (failed) return
    await observe(JSON.parse(chunk))
    process.stdout.write(chunk)
  }).catch(() => {
    failed = true
    process.stdout.write('fixture-failure\n')
    void session.stop()
  })
})
const session = channel({ trial, input: process.stdin, output, shutdown: () => { closing = true; cleanup.resolve() } })
session.done.then(async code => {
  await forward
  process.exitCode = failed ? 1 : code
})
setTimeout(session.stop, 30_000).unref()
