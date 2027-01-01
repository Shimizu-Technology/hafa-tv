// The sound on the real TV page, from the real server, under the page's strict policy. The browser is muted, and its audio never starts.
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import test from 'node:test'
import { startFixtureServer } from '../../../fixture-server.mjs'
import { MODULES_DIR } from '../../../modules.mjs'
import { openBrowser } from '../../../test-browser.mjs'
import { pieceOf } from './piece.mjs'

const FILES = ['effects', ...pieceOf().files]
const TILE = "document.querySelector('.avatar-tile:not([disabled])')?.click(); document.querySelector('.btn-who, .player-bar, .play-shell')", WHO = "document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell')"

test('the TV gets every file of the sound, and opens it', { timeout: 60_000 }, async t => {
  const browser = await openBrowser(t, { gpu: process.platform === 'darwin', args: ['--mute-audio', '--enable-unsafe-swiftshader'] }) // The installed Chrome has AAC.
  if (!browser) return t.skip('no headless Chrome')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], manualClock: true, restartDelayMs: null })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: server.screenUrl }), phone = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until(TILE); await phone.until(WHO)
  await tv.until("document.body.innerText.includes('Lion')")
  const state = server.getRoom().getState()
  assert.equal(server.hub.dispatch({ type: 'start-game', game: 'lantern', tokenHash: state.players[0].tokenHash, stage: state.stageNumber }).ok, true)
  await tv.until('window.HafaLanternAudio', 'the game')
  const [open, got, hasAac] = await tv.run(`HafaLanternAudio.load().then(bank => [Object.keys(bank),
    performance.getEntriesByType('resource').filter(one => one.name.includes('/sound/')).map(one => [one.name.split('/').pop(), one.responseStatus, one.decodedBodySize]),
    document.createElement('audio').canPlayType('audio/mp4; codecs="mp4a.40.2"') !== ''])`)
  assert.deepEqual(got.sort(), FILES.map(name => [`${name}.m4a`, 200, statSync(new URL(`${name}.m4a`, import.meta.url)).size]).sort(), 'each one asked for once, and all of it came')
  if (!hasAac) return t.skip('this Chrome has no AAC')
  assert.deepEqual(open.sort(), [...FILES].sort())
})
