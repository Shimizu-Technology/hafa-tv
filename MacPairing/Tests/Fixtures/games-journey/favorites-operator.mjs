// The page process the TV service starts, with its real pipes, bridge, supervisor and HTTPS server.
// Only the addresses are changed (see loopback.mjs), and there is no Jellyfin server behind it.

import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { favoritesOperator } from '../../../../favorites-operator.mjs'
import { APPROVED_VERSION } from '../../../../jellyfin-operator.mjs'
import { onLoopback } from './loopback.mjs'

onLoopback(JSON.parse(readFileSync(join(process.env.HOME, 'ports.json'), 'utf8')), { 8754: process.env.TV })

function noFrontend() {
  const server = new EventEmitter()
  server.listening = false
  server.listen = (_port, _address, done) => { server.listening = true; done() }
  server.close = done => { server.listening = false; done?.() }
  server.closeAllConnections = () => {}
  return server
}

const operator = favoritesOperator({
  env: process.env, input: process.stdin, output: process.stdout, unattended: process.env.HAFA_HOME === '1',
  fetchVersion: () => APPROVED_VERSION, quickConnectEnabled: () => true, createFrontend: noFrontend
})
process.once('SIGTERM', operator.stop)
process.exitCode = await operator.done
