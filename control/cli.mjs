import { socketPath, startControl, StartupError } from './server.mjs'
import { adminCommand } from './socket.mjs'

const [command, ...args] = process.argv.slice(2)
const env = process.env
try {
  if (command === 'serve' && (args.length === 0 || (args.length === 1 && args[0] === '--private'))) {
    // The daemon owns its state files for its entire lifetime.
    process.umask(0o077)
    const config = {
      state: env.HAFA_CONTROL_STATE,
      name: env.HAFA_CONTROL_NAME,
      port: Number(env.HAFA_CONTROL_PORT ?? 8755),
      interface: env.HAFA_CONTROL_INTERFACE,
      tlsDirectory: env.HAFA_CONTROL_TLS,
      tlsUid: Number(env.HAFA_CONTROL_TLS_UID),
      tlsGid: Number(env.HAFA_CONTROL_TLS_GID),
      private: args[0] === '--private'
    }
    const control = await startControl(config, {
      report: event => console.error(event),
      onAddressChange: () => { process.exitCode = 1 }
    })
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void control.close())
    console.error('controlReady')
  } else if (['first-owner', 'replace-owner', 'confirm', 'devices'].includes(command)) {
    const response = await adminCommand(socketPath(env.HAFA_CONTROL_STATE), [command, ...args])
    if (response.error) {
      console.error(response.error)
      process.exitCode = 1
    } else {
      process.stdout.write(JSON.stringify(response.data, null, 2) + '\n')
    }
  } else {
    console.error('Usage: node control/cli.mjs serve [--private] | first-owner | replace-owner DEVICE | confirm CODE | devices')
    process.exitCode = 1
  }
} catch (error) {
  console.error(error instanceof StartupError ? error.message : 'controlUnavailable')
  process.exitCode = 1
}
