// Optional HTTPS simulator. Never discovers or sends commands to a television.
import { photoSource } from './photos.mjs'
import { createServer } from 'node:https'
import { createInterface } from 'node:readline'
import { readFileSync, mkdirSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ORDER } from './destination.mjs'
import { gridHandler, launcherName } from './proof.mjs'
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
  // selected and outcome only describe the latest operator-visible result. Neither grants authority.
  let pendingMatch, warning, selected, outcome, closed = false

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
    live: () => closed ? null : signed.live(),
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
      selected = decision.target
      report(decision.target + ' selected in simulation. Press Home before relaunch.')
      return result
    }
  })

  async function line(input) {
    if (closed || outcome === 'failed') return false
    refresh()
    if (input === 'acknowledge' && warning) {
      if (!await operator.acknowledge(warning)) return false
      warning = null
      outcome = 'acknowledged'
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
    if (closed) return false
    if (result.ok) selected = outcome = null
    // Storage loss or an attempt ended mid-write never left the host. Refusals keep the prior result.
    else if (result.reason === 'storage' || result.reason === 'ended') outcome = 'failed'
    if (result.ok) report('Waiting for the new screen. Compare all three groups before typing match.')
    return result.ok
  }

  // Operator-facing state only. No identifiers, addresses, deadlines or diagnostics.
  function snapshot() {
    if (closed) return { state: 'ended' }
    refresh()
    const status = operator.status()
    if (status.warning) return { state: 'warning' }
    if (outcome === 'failed' || status.storage === 'failed') return { state: 'failed' }
    const attempt = status.attempt
    if (attempt && attempt.kind !== 'tile') {
      const comparison = signed.comparison()
      return comparison ? { state: 'comparing', comparison } : { state: 'waiting' }
    }
    if (status.session || attempt) return { state: 'active' }
    if (selected) return { state: 'selected', tile: selected }
    if (outcome) return { state: outcome }
    return { state: status.host === 'stopped' ? 'idle' : 'ended' }
  }

  async function close() {
    closed = true
    pendingMatch = null
    await operator.stop()
    await operator.flush()
    store.close()
  }
  refresh()
  return { page, line, refresh, snapshot, close }
}

// Shared by the terminal and Mac operator hosts. Household values arrive only at runtime.
export function settings({ LOCAL, TV, NAME, CERT, KEY }, validatedTLS) {
  if (LOCAL === TV ||
    ![LOCAL, TV].every(x => isIPv4(x) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x)) ||
    !launcherName(NAME)) throw Error()
  const host = NAME + ':8754'
  return { local: LOCAL, tv: TV, host, origin: 'https://' + host,
    tls: validatedTLS ?? { key: readFileSync(KEY), cert: readFileSync(CERT), minVersion: 'TLSv1.2' } }
}

export function privateJournal() {
  const directory = join(homedir(), 'Library', 'Application Support', 'Hafa TV', 'Simulation')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  return journal(directory)
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error()
  const { local, tv, host, origin, tls } = settings(process.env)
  const store = privateJournal()
  const trial = await rehearsal({ origin, store, report: console.log })
  const server = createServer(tls, gridHandler(host, tv, trial.page, console.log, { photos: photoSource(process.env.HOME) }))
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
  server.listen(8754, local, () => console.log('Simulation only. Type start before opening the screen. Type stop to exit.'))
  setTimeout(stop, 900000).unref()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Check simulation settings and journal ownership.'); process.exitCode = 1 })
}
