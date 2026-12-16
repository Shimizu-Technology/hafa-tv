// CombinedJourneyTests drives this child through the production channel on stdin/stdout.
// The frontend, Mac session and signed viewer are in-process synthetic fixtures.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { supervisedHandoffTrial } from '../../../../integrated-trial.mjs'
import { journal } from '../../../../journal.mjs'
import { channel } from '../../../../operator.mjs'

const { HOME, NAME, TV } = process.env
assert(HOME && isAbsolute(HOME) && /^hafatv-combined-journey-[0-9a-f-]{36}$/i.test(basename(HOME)))
assert(NAME === 'launcher.example.test' && TV === '192.0.2.20')
const origin = 'https://' + NAME + ':8754'
const firmware = 'synthetic-firmware'

const frontend = new EventEmitter()
frontend.listening = false
frontend.listen = (_port, _address, done) => { frontend.listening = true; done() }
frontend.close = done => { frontend.listening = false; done() }
frontend.closeAllConnections = () => {}

const store = journal(HOME)
const replayFile = join(HOME, 'synthetic-choice.json')
const priorChild = existsSync(replayFile) ? JSON.parse(readFileSync(replayFile, 'utf8')) : null
let sameChildReplays = 0, restartReplays = 0
let now = 0
const trial = await supervisedHandoffTrial({
  origin, store, now: () => now,
  mappings: { firmware, runtime: [{ namespace: 1, appId: 'synthetic-runtime' }],
    services: { Jellyfin: { manual: true } } },
  mac: {
    snapshot: () => ({ generation: 1, authenticated: true, firmware }),
    current: () => assert.fail('Jellyfin needs no native readback'),
    stop: () => {},
    forget: () => assert.fail('The Mac owns Forget. The child only stops.')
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

// One fixed destination for every page of this child.
const fixed = 'http://192.0.2.10:8753/web/index.html'
let page = null, previous = null, pendingRevision = null, closing = false

async function stale(old) {
  if (!old) return
  assert.equal(await trial.page.submit(old.packet('pulse')), null)
  if (old.choice) assert.equal(await trial.page.submit(old.choice), null)
}

async function focus() {
  await stale(previous)
  await stale(page)
  const offer = trial.page.begin()
  assert(offer)
  assert.deepEqual(offer.tiles.filter(tile => tile.enabled).map(tile => tile.name), ['Jellyfin'])
  assert.equal(offer.jellyfinDestination, fixed)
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
  previous = page
  page = { id: offer.id, packet, choice: null }
}

// The viewer presses OK on Jellyfin once, then again. Only the first releases the fixed handoff.
async function choose() {
  // Exercise old signed choices while a fresh page can actually dispatch.
  // Only the synthetic packet survives restart. Never persist a signing key.
  assert(frontend.listening)
  async function replay(packet) {
    assert.deepEqual(trial.snapshot(), { state: 'active' })
    let releases = 0
    const reply = await trial.page.submit(packet, new AbortController().signal, () => {
      releases++
      return false
    })
    assert.equal(reply, null)
    assert.equal(releases, 0)
    assert.deepEqual(trial.snapshot(), { state: 'active' })
  }
  if (previous?.choice) {
    await replay(previous.choice)
    sameChildReplays++
  }
  if (priorChild) {
    await replay(priorChild)
    restartReplays++
  }
  const choice = page.packet('Jellyfin')
  page.choice = choice
  let released = null
  await trial.page.submit(choice, new AbortController().signal, (payload, dispatch) => {
    assert.equal(released, null)
    assert(dispatch())
    released = payload
    return true
  })
  assert.deepEqual(released, { state: 'jellyfinHandoff', destination: fixed })
  writeFileSync(replayFile, JSON.stringify(choice), { mode: 0o600 })
  let duplicate = false
  assert.equal(await trial.page.submit(choice, new AbortController().signal, () => { duplicate = true; return false }), null)
  assert.equal(duplicate, false)
  assert.equal(trial.page.begin(), null)
}

async function observe({ state, revision }) {
  if (closing) return
  if (state === 'launchPending' && revision !== pendingRevision) {
    pendingRevision = revision
    now += 500
    await focus()
    assert.deepEqual(trial.snapshot(), { state: 'launchPending' })
  } else if (state === 'active' && page && !page.choice) {
    now += 500
    await choose()
  } else if (['confirmedJellyfin', 'warning', 'acknowledged', 'ended', 'pageEnded'].includes(state)) {
    assert.equal(trial.page.begin(), null)
    await stale(page)
  }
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
const session = channel({ trial, input: process.stdin, output, shutdown: () => { closing = true } })
session.done.then(async code => {
  await forward
  assert.equal(frontend.listening, false)
  assert(store.closed)
  process.exitCode = failed ? 1 : code
  // Swift consumes this receipt after each child. EOF alone also occurs on failure.
  process.once('exit', status => {
    if (status === 0 && !failed && code === 0) {
      writeFileSync(join(HOME, 'clean-exit'), JSON.stringify({ sameChildReplays, restartReplays }), { flag: 'wx' })
    }
  })
})
setTimeout(session.stop, 60_000).unref()
