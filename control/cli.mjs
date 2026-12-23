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
      converterPath: env.HAFA_CONTROL_CONVERTER,
      name: env.HAFA_CONTROL_NAME,
      port: Number(env.HAFA_CONTROL_PORT ?? 8755),
      interface: env.HAFA_CONTROL_INTERFACE,
      tlsDirectory: env.HAFA_CONTROL_TLS,
      tlsUid: Number(env.HAFA_CONTROL_TLS_UID),
      tlsGid: Number(env.HAFA_CONTROL_TLS_GID),
      publishedDir: env.HAFA_CONTROL_PUBLISHED,
      sharedGid: env.HAFA_CONTROL_SHARED_GID === undefined ? undefined : Number(env.HAFA_CONTROL_SHARED_GID),
      statusDir: env.HAFA_CONTROL_STATUS,
      statusUid: Number(env.HAFA_CONTROL_STATUS_UID),
      private: args[0] === '--private'
    }
    const control = await startControl(config, {
      report: event => console.error(event),
      onAddressChange: () => { process.exitCode = 1 }
    })
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void control.close())
    console.error('controlReady')
  } else if (['first-owner', 'replace-owner', 'confirm', 'devices', 'import'].includes(command)) {
    const response = await adminCommand(socketPath(env.HAFA_CONTROL_STATE), [command, ...args])
    if (response.error) {
      console.error(response.error)
      process.exitCode = 1
    } else {
      process.stdout.write(JSON.stringify(response.data, null, 2) + '\n')
      if (command === 'import' && (response.data.shownBlocked || response.data.shown.failed.length)) process.exitCode = 1
    }
  } else {
    console.error('Usage: node control/cli.mjs serve [--private] | first-owner | replace-owner DEVICE | confirm CODE | devices | import --shown DIR --hidden DIR --expect-hidden LIST [--accept-missing-hidden LIST]')
    process.exitCode = 1
  }
} catch (error) {
  console.error(error instanceof StartupError ? error.message : 'controlUnavailable')
  process.exitCode = 1
}
