// The TV and the living room, driven by GameJourneyTests over stdin and stdout: a headless Chrome is the
// TV's browser, and the real game server runs beside it. The TV reports the address its browser is really
// at. One JSON line per request, `{ id, op, ... }`, gets one line back, `{ id, value }` or `{ id, error }`.

import { execFileSync } from 'node:child_process'
import { chmodSync, chownSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { openBrowser } from '../../../../games/test-browser.mjs'
import { startGames } from '../../../../games/server.mjs'
import { freePorts, onLoopback } from './loopback.mjs'

const { FOLDER: home, SOCKET: socketPath, TV: tv, LAUNCHER: launcher, GAMES: gamesName } = process.env
const PHONE = '10.0.0.40', LOCAL = '10.0.0.10'
const group = Number(process.env.GROUP)
const VIZIO_HOME = { APP_ID: 'synthetic-home', NAME_SPACE: 4, MESSAGE: 'https://home.example.test/' }

function certificate(dir, name) {
  mkdirSync(dir, { mode: 0o750 })
  chmodSync(dir, 0o750)
  const config = join(dir, 'openssl.cnf'), cert = join(dir, 'cert.pem'), key = join(dir, 'key.pem')
  writeFileSync(config, '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n' +
    `[dn]\nCN=${name}\n[ext]\nsubjectAltName=DNS:${name}\n`)
  execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
    '-out', cert, '-keyout', key], { stdio: 'ignore' })
  chmodSync(cert, 0o600)
  chmodSync(key, 0o600)
  writeFileSync(join(dir, 'identity.pem'), Buffer.concat([readFileSync(cert), readFileSync(key)]))
  chmodSync(join(dir, 'identity.pem'), 0o640)
  // A folder in /private/tmp starts out in another group.
  for (const path of [dir, join(dir, 'identity.pem')]) chownSync(path, process.geteuid(), group)
}

const cleanup = []
const ports = await freePorts([8754, 8756, 8757])
onLoopback(ports, { 8756: PHONE, 8757: tv })
certificate(join(home, 'launcher'), launcher)
certificate(join(home, 'games'), gamesName)
const browser = await openBrowser({ after: fn => cleanup.push(fn), diagnostic: text => console.error(text) }, {
  args: ['--ignore-certificate-errors', '--host-resolver-rules=' + [
    `MAP ${launcher}:8754 127.0.0.1:${ports[8754]}`,
    `MAP ${gamesName}:8756 127.0.0.1:${ports[8756]}`,
    `MAP ${gamesName}:8757 127.0.0.1:${ports[8757]}`
  ].join(',')]
})
if (!browser) throw Error('There is no Chrome for the TV.')
const page = await browser.page({ width: 1920, height: 1080, url: 'about:blank' })
await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
let app = VIZIO_HOME
let games = null
const events = []

const KEYS = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Backspace: 8 }
const ops = {
  async app() {
    if (app !== null) return app
    return { APP_ID: '17', NAME_SPACE: 4, MESSAGE: await page.run('location.href') }
  },
  // What the TV is told to open: its own Home, or a page in its browser.
  async launch({ value }) {
    if (value.APP_ID !== '17') {
      app = value
      await page.send('Page.navigate', { url: 'about:blank' })
      return true
    }
    await page.send('Page.navigate', { url: value.MESSAGE })
    app = null
    return true
  },
  async startGames() {
    games = await startGames({
      screen: 'tv', name: gamesName, interface: 'lo0', tlsDirectory: join(home, 'games'),
      tlsUid: process.geteuid(), tlsGid: group, socketPath
    }, {
      address: () => ({ address: LOCAL, netmask: '255.255.255.0' }), report: event => events.push(event)
    })
    return true
  },
  async stopGames() {
    await games.close()
    games = null
    return true
  },
  async key({ key }) {
    const what = { key, code: key, windowsVirtualKeyCode: KEYS[key], nativeVirtualKeyCode: KEYS[key] }
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...what })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...what })
    return true
  },
  until: ({ expression, seconds }) => page.until(expression, expression, seconds * 1000).then(() => true),
  // A real phone page that joins the room on the TV and picks an animal.
  async joinPhone({ place }) {
    const code = games.hub.getRoom().getState().code
    const phone = await browser.page({ width: 390, height: 844, mobile: true, url: `${games.origin}/#${code}` })
    await phone.until(`document.querySelectorAll('.avatar-tile').length > ${place}`, 'the animals')
    await phone.run(`document.querySelectorAll('.avatar-tile')[${place}].click()`)
    for (let i = 0; i < 200 && games.hub.getRoom().getState().players.length <= place; i++) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    return games.hub.getRoom().getState().players.length
  },
  room: () => {
    const state = games?.hub.getRoom()?.getState()
    return state ? { status: state.status, stage: state.game?.stage ?? '', kind: state.game?.kind ?? '' } : null
  },
  events: () => events,
  shot: ({ path }) => page.shot(path).then(() => true)
}

writeFileSync(join(home, 'ports.json'), JSON.stringify(ports))
process.stdout.write(JSON.stringify({ id: 0, value: true }) + '\n')
const lines = createInterface({ input: process.stdin })
lines.on('line', async line => {
  const { id, op, ...rest } = JSON.parse(line)
  try {
    process.stdout.write(JSON.stringify({ id, value: await ops[op](rest) ?? null }) + '\n')
  } catch (error) {
    process.stdout.write(JSON.stringify({ id, error: String(error?.message ?? error) }) + '\n')
  }
})
lines.on('close', async () => {
  await games?.close()
  for (const stop of cleanup) await stop()
  process.exit(0)
})
