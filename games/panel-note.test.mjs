// A live round's note on the phone's side: the panel host by itself, and Dots on a real phone page.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from './fixture-server.mjs'
import { SAMPLES_DIR } from './modules.mjs'
import panels from './panel-host.js'
import { openBrowser } from './test-browser.mjs'

const element = () => ({ children: [], className: '', parentNode: null, get firstChild() { return this.children[0] },
  appendChild(child) { this.children.push(child); child.parentNode = this }, removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null } })

// The host with a panel that writes down what it's told.
async function open(t, note) {
  const before = globalThis.document
  globalThis.document = { createElement: element }
  t.after(() => { globalThis.document = before })
  const heard = []
  let loaded
  const panel = { mount: () => heard.push('mount'), update: ({ stageNumber }) => heard.push(`update ${stageNumber}`), unmount: () => heard.push('unmount'), note }
  if (note === undefined) panel.note = numbers => heard.push(numbers)
  if (note === null) delete panel.note
  const host = panels.HafaPanels.createPanelHost({ load: () => new Promise(done => { loaded = () => done(panel) }), makeCtx: () => ({}), problem: element })
  const slot = element()
  return { host, heard, show: stageNumber => host.show(slot, 'dots', { stageNumber }), load: async () => { loaded(); await new Promise(done => setImmediate(done)) } }
}

test('a note comes after its view, the newest only while the panel loads, and a new stage takes it back first', async t => {
  const { host, heard, show, load } = await open(t)
  host.note(1, [9]) // No panel at all.
  show(1)
  host.note(1, [1])
  host.note(1, [2])
  await load()
  assert.deepEqual(heard, ['mount', 'update 1', [2]])
  show(1)
  host.note(0, [3])
  host.note(2, [3])
  assert.deepEqual(heard.splice(0), ['mount', 'update 1', [2], 'update 1'], 'not for another stage')
  show(2)
  show(3)
  host.note(3, [4])
  host.note(3, null)
  host.hide()
  host.note(3, [5])
  assert.deepEqual(heard, [null, 'update 2', 'update 3', [4], null, 'unmount'])
})

test('a panel without note() goes on, and one whose note() throws does too', async t => {
  const problems = []
  t.mock.method(console, 'error', (...all) => problems.push(all[0]))
  for (const note of [null, () => { throw new Error('oops') }]) {
    const { host, heard, show, load } = await open(t, note)
    show(1)
    await load()
    host.note(1, [1])
    show(1)
    assert.deepEqual(heard, ['mount', 'update 1', 'update 1'])
  }
  assert.deepEqual(problems, ['Panel dots, a note'])
})

test('Dots on a real phone: its own share of the floor, again after a reload, and gone when the round is over', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await phone.until(`!document.getElementById('more-btn').hidden`)
  const room = () => server.getRoom().getState()
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  go({ type: 'start-game', tokenHash: room().players[0].tokenHash, game: 'dots', stage: room().stageNumber })
  if (room().game.stage === 'how-to') go({ type: 'operator-skip', stage: room().stageNumber })
  const share = `document.querySelector('.dots-share')?.textContent`
  await phone.until(`/^\\d+% is yours$/.test(${share})`)
  await phone.send('Page.reload')
  await phone.until(`/^\\d+% is yours$/.test(${share})`)
  go({ type: 'operator-skip', stage: room().stageNumber })
  await phone.until(`document.body.innerText.includes('Results') || document.body.innerText.includes('won')`)
  assert.equal(await phone.run(share), undefined)
})
