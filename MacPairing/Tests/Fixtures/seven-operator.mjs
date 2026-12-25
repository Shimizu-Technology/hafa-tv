// Synthetic Mac driver and in-memory TV. Only the operator pipe is real.
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { channel } from '../../../operator.mjs'
import { supervisedFavoritesTrial } from '../../../supervised-favorites.mjs'
import { combinedFixture, navigateTo, reading, destination } from '../../../combined-grid.fixture.mjs'
import { vmGrid } from '../../../served-grid.fixture.mjs'
import { ORDER } from '../../../destination.mjs'

const timeout = setTimeout(() => process.exit(1), 15000)
let trial, screen, index = 0, released = false
const f = await combinedFixture({
  result() {
    f.mac.next = reading(index)
    return 'accepted'
  },
  async createTrial(options) {
    options.store.close = () => { released = true }
    trial = await supervisedFavoritesTrial(options)
    return trial
  }
})
const output = new PassThrough()
output.pipe(process.stdout)
createInterface({ input: output }).on('line', line => {
  const message = JSON.parse(line)
  switch (message.state) {
    case 'waiting':
      vmGrid(f).then(view => { screen = view }).catch(() => process.exit(1))
      break
    case 'comparing':
      assert.equal(screen.status.replaceAll(' ', ''), 'MatchonMac:' + message.comparison)
      break
    case 'matchSaved':
      screen.advance(500)
      break
    case 'active':
      navigateTo(screen, index)
      screen.press()
      screen.press()
      break
    case 'confirmingJellyfin':
      assert.deepEqual(screen.navigation, [destination])
      assert.equal(f.reads.length, 0)
      break
    case 'confirmedJellyfin':
    case 'nativeVerified':
      if (index) {
        assert.equal(message.tile, ORDER[index])
        assert.deepEqual(screen.navigation, [])
      }
      index++
      break
  }
})
const session = channel({ trial, input: process.stdin, output,
  schedule: fn => setInterval(fn, 25) })
assert.equal(await session.done, 0)
assert.equal(index, ORDER.length)
assert.deepEqual(f.launches.map(item => item.name), ORDER.slice(1))
assert.equal(f.reads.length, (ORDER.length - 1) * 2) // Two readings for each app.
assert(released && !f.server.listening)
clearTimeout(timeout)
