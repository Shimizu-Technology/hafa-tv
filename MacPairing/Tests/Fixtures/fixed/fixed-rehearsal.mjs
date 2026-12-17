// Exercise the packaged trial and private channel, substituting only the viewer and listener.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { basename, isAbsolute } from 'node:path'
import { PassThrough } from 'node:stream'
import { fixedRehearsal } from '../../../../fixed-rehearsal.mjs'
import { supervisedJournal } from '../../../../journal.mjs'
import { channel } from '../../../../operator.mjs'

const { HOME, TV, NAME, TV_BINDING } = process.env
assert(isAbsolute(HOME) && /^hafatv-fixed-rehearsal-[0-9a-f-]{36}$/i.test(basename(HOME)))
assert(TV === '192.0.2.21' && NAME === 'launcher.example.test')
// The opaque binding the signed parent derived for the verified TV.
assert(/^[0-9a-f]{64}$/.test(TV_BINDING))
const origin = 'https://' + NAME + ':8754'
const store = supervisedJournal(HOME, TV_BINDING)
const trial = await fixedRehearsal({ origin, store })
const output = new PassThrough()
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
let viewer
async function submit(event) {
  const data = Buffer.from(JSON.stringify([origin, viewer.id, viewer.challenge, event]))
  const signature = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })
  const key = event === 'focus' ? publicKey.export({ type: 'spki', format: 'der' }).toString('base64') : null
  return trial.page.submit([event, key, signature.toString('base64')])
}
let pending = Promise.resolve()
output.on('data', line => {
  pending = pending.then(async () => {
    const { state } = JSON.parse(line)
    if (state === 'waiting') {
      viewer = trial.page.begin()
      const focus = await submit('focus')
      assert.equal(focus.state, 'comparing')
      viewer.challenge = focus.challenge
    } else if (state === 'active') {
      assert.deepEqual(await submit('Jellyfin'), { state: 'simulated' })
      assert.equal(trial.page.begin(), null)
    }
    process.stdout.write(line)
  })
})
const session = channel({ trial, input: process.stdin, output, shutdown() {} })
setTimeout(session.stop, 30_000).unref()
process.exitCode = await session.done
await pending
assert(store.closed)
