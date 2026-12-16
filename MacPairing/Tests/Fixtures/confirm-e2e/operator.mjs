// Private-pipe fixture for ConfirmEndToEndTests. The viewer and frontend stay in process.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { basename, isAbsolute } from 'node:path'
import { PassThrough } from 'node:stream'
import { integratedTrial } from '../../../../integrated-trial.mjs'
import { journal } from '../../../../journal.mjs'
import { channel } from '../../../../operator.mjs'

const { HOME, NAME } = process.env
if (!HOME || !isAbsolute(HOME) || !basename(HOME).startsWith('hafatv-confirm-e2e-') ||
    NAME !== 'launcher.example.test') process.exit(1)

const origin = 'https://' + NAME + ':8754'
const firmware = 'synthetic-firmware'
const server = new EventEmitter()
server.listening = false
server.listen = (_port, _address, done) => { server.listening = true; done() }
server.close = done => { server.listening = false; done() }
server.closeAllConnections = () => {}

let now = 0
const trial = await integratedTrial({
  origin,
  store: journal(HOME),
  mappings: { firmware, runtime: [{ namespace: 1, appId: 'synthetic-runtime' }],
    services: { Jellyfin: { manual: true } } },
  mac: {
    snapshot: () => ({ generation: 1, authenticated: true, firmware }),
    current: () => assert.fail('Jellyfin needs no native readback'),
    stop: () => {},
    forget: () => assert.fail('This fixture uses Stop')
  },
  frontend: {
    local: '192.0.2.10', tv: '192.0.2.20', jellyfin: '192.0.2.30',
    review: { operatorApproved: true, trustedLan: true, storageReviewed: true,
      provenanceVerified: true, licenseCompatible: true, browserCompatible: true, tvLayoutVerified: true,
      approvedVersion: 'synthetic', observedVersion: 'synthetic' },
    createFrontend: () => server,
    quickConnectEnabled: () => !basename(HOME).startsWith('hafatv-confirm-e2e-blocked-')
  },
  now: () => now
})

function viewer() {
  const start = trial.page.begin()
  assert(start)
  assert.deepEqual(start.tiles.filter(tile => tile.enabled).map(tile => tile.name), ['Jellyfin'])
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  let challenge = start.challenge

  function packet(event) {
    const message = Buffer.from(JSON.stringify([origin, start.id, challenge, event]))
    const signature = sign('sha256', message, { key: privateKey, dsaEncoding: 'ieee-p1363' })
    return [event, event === 'focus' ? pub : null, signature.toString('base64')]
  }

  return {
    async focus() {
      const reply = await trial.page.submit(packet('focus'))
      assert.equal(reply?.state, 'comparing')
      challenge = reply.challenge
    },
    choose: () => packet('Jellyfin')
  }
}

let page, lastChoice
async function react(state) {
  if (state === 'waiting') {
    if (lastChoice) assert.equal(await trial.page.submit(lastChoice), null)
    page = viewer()
    await page.focus()
  } else if (state === 'active' && page) {
    assert(server.listening)
    lastChoice = page.choose()
    page = null
    assert.equal((await trial.page.submit(lastChoice))?.state, 'simulated')
    // The injected clock stayed fixed through dispatch. Leave it one millisecond before expiry.
    now += 9_999
    trial.tick()
    assert.equal(await trial.page.submit(lastChoice), null)
    assert.equal(trial.page.begin(), null)
  } else if (state === 'acknowledged') {
    assert.equal(trial.page.begin(), null)
  }
}

// Forward the real channel's records unchanged. Fixture failures become a fixed protocol error.
const output = new PassThrough()
const fail = () => process.stdout.write('fixture-failure\n')
output.on('data', chunk => {
  process.stdout.write(chunk)
  for (const line of chunk.toString('latin1').split('\n').filter(Boolean)) {
    react(JSON.parse(line).state).catch(fail)
  }
})
// Move the synthetic clock exactly to the cutoff when the Mac sends its next command.
// Let the real channel parse and handle every byte, including split input.
if (basename(HOME).startsWith('hafatv-confirm-e2e-cutoff-')) {
  process.stdin.prependListener('data', () => {
    if (now === 9_999) now = 10_000
  })
}
const session = channel({ trial, input: process.stdin, output })
session.done.then(code => { process.exitCode = code })
setTimeout(session.stop, 60_000).unref()
