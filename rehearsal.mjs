// Optional HTTPS simulator. Never discovers or sends commands to a television.
import { createServer } from 'node:https'
import { createInterface } from 'node:readline'
import { readFileSync, mkdirSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ORDER } from './destination.mjs'
import { gridHandler } from './proof.mjs'
import { journal } from './journal.mjs'
import { simulation } from './supervisor.mjs'

const firmware = 'simulation'
const fixture = i => ({ namespace: 1, appId: 'fixture-' + i })
const mappings = {
  firmware, runtime: [fixture(0)],
  services: Object.fromEntries(ORDER.map((name, index) => [name, index === 0 ?
    { manual: true } : { firmware, launch: fixture(index), readback: [fixture(index)] }]))
}
const baseline = JSON.stringify({ STATUS: { RESULT: 'SUCCESS' },
  ITEM: { VALUE: { APP_ID: fixture(0).appId, NAME_SPACE: 1 } } })

export async function rehearsal({ origin, store, now, report }) {
  const { operator, page: signed } = await simulation({ origin, store, now, mappings, observedFirmware: firmware })
  let pendingMatch, warning, closed = false

  function refresh() {
    if (closed) return
    const status = operator.status()
    if (status.warning && status.warning.attempt !== warning) {
      warning = status.warning.attempt
      report('Unconfirmed simulation. Check the screen, then type acknowledge. No automatic retry.')
    }
    if (!status.attempt) pendingMatch = null
  }

  const page = Object.freeze({
    begin: signed.begin,
    comparison: signed.comparison,
    async submit(packet) {
      const result = await signed.submit(packet)
      if (!result || closed) return null
      if (packet[0] === 'focus') {
        pendingMatch = { id: operator.status().attempt?.id, comparison: signed.comparison() }
      }
      if (result.state !== 'simulated') return result
      const attempt = operator.status().attempt
      if (attempt?.kind !== 'tile') return null
      const decision = operator.simulate(attempt.id, baseline)
      if (!decision) return null
      // No transport exists. Record non-dispatch, never a successful opening.
      operator.cancelSimulation(decision.attempt)
      report(decision.target + ' selected in simulation. Press Home before relaunch.')
      return result
    }
  })

  async function line(input) {
    if (closed) return false
    refresh()
    if (input === 'acknowledge' && warning) {
      if (!await operator.acknowledge(warning)) return false
      warning = null
      report('Acknowledged. Start or relaunch separately.')
      return true
    }
    if (input === 'match' && pendingMatch) {
      const approval = pendingMatch
      pendingMatch = null
      if (!operator.match(approval.id, approval.comparison)) return false
      report('Comparison accepted. Choose one tile.')
      return true
    }
    if (input !== 'start' && input !== 'relaunch') return false
    const result = await operator[input]()
    if (result.ok) report('Waiting for the new screen. Compare all three groups before typing match.')
    return result.ok
  }

  async function close() {
    closed = true
    pendingMatch = null
    await operator.stop()
    await operator.flush()
    store.close()
  }
  refresh()
  return { page, line, refresh, close }
}

async function main() {
  const { LOCAL, TV, NAME, CERT, KEY } = process.env
  if (!process.stdin.isTTY || !process.stdout.isTTY || LOCAL === TV ||
    ![LOCAL, TV].every(x => isIPv4(x) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x)) ||
    !/^[a-z][a-z0-9.-]+\.[a-z]+$/.test(NAME ?? '')) throw Error()
  const host = NAME + ':8754'
  const tls = { key: readFileSync(KEY), cert: readFileSync(CERT), minVersion: 'TLSv1.2' }
  const directory = join(homedir(), 'Library', 'Application Support', 'Hafa TV', 'Simulation')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const store = journal(directory)
  const trial = await rehearsal({ origin: 'https://' + host, store, report: console.log })
  const server = createServer(tls, gridHandler(host, TV, trial.page, console.log))
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  const timer = setInterval(trial.refresh, 200)
  let closing = false
  function stop() {
    if (closing) return
    closing = true
    clearInterval(timer)
    terminal.close()
    server.close()
    server.closeAllConnections()
    trial.close().catch(() => { process.exitCode = 1 })
  }
  terminal.on('line', input => {
    if (input === 'stop') return stop()
    trial.line(input).then(ok => { if (!ok && !closing) console.log('Refused. Check the session or type stop.') }, stop)
  })
  terminal.once('close', stop)
  terminal.once('SIGINT', stop)
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  server.once('error', () => { console.error('Simulation unavailable'); process.exitCode = 1; stop() })
  server.listen(8754, LOCAL, () => console.log('Simulation only. Type start before opening the screen. Type stop to exit.'))
  setTimeout(stop, 900000).unref()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Check simulation settings and journal ownership.'); process.exitCode = 1 })
}
