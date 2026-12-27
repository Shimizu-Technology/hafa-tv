import { parseKey } from './immich.mjs'
import { socketPath, startControl, StartupError } from './server.mjs'
import { adminCommand } from './socket.mjs'

async function readHiddenKey() {
  const maxBytes = 4096
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
    process.stderr.write('Immich API key: ')
    const wasRaw = process.stdin.isRaw
    process.stdin.setRawMode(true)
    process.stdin.resume()
    try {
      return await new Promise((resolve, reject) => {
        const chars = []
        const cleanup = () => {
          process.stdin.off('data', onData)
          process.stdin.off('end', onEnd)
          process.stdin.off('error', onError)
        }
        const finish = (error, value) => {
          cleanup()
          process.stderr.write('\n')
          if (error) reject(error)
          else resolve(value)
        }
        const onEnd = () => finish(null, chars.join(''))
        const onError = () => finish(new StartupError('invalid-immich-key'))
        const onData = chunk => {
          for (const ch of chunk.toString('utf8')) {
            if (ch === '\x03' || ch === '\x04') {
              finish(new StartupError('cancelled'))
              return
            }
            if (ch === '\r' || ch === '\n') {
              finish(null, chars.join(''))
              return
            }
            if (ch === '\x7f' || ch === '\x08') {
              chars.pop()
              continue
            }
            if (chars.length >= maxBytes) {
              finish(new StartupError('invalid-immich-key'))
              return
            }
            chars.push(ch)
          }
        }
        process.stdin.on('data', onData)
        process.stdin.once('end', onEnd)
        process.stdin.once('error', onError)
      })
    } finally {
      process.stdin.setRawMode(Boolean(wasRaw))
      process.stdin.pause()
    }
  }
  const chunks = []
  let total = 0
  for await (const chunk of process.stdin) {
    total += chunk.length
    if (total > maxBytes + 2) throw new StartupError('invalid-immich-key')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
}

// The ports that deploy/open-doors.pl opened: `home=3 tailscale=4 homePlain=5 tailscalePlain=6`, each the number of an open socket.
function openDoors(text = '') {
  return Object.fromEntries([...text.matchAll(/(?<![^ ])(home|tailscale|homePlain|tailscalePlain)=([3-9])(?![^ ])/g)]
    .map(([, door, fd]) => [door, { fd: Number(fd) }]))
}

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
      awayName: env.HAFA_CONTROL_AWAY_NAME,
      tailscaleAddress: env.HAFA_CONTROL_TAILSCALE_ADDRESS,
      doors: openDoors(env.HAFA_CONTROL_DOORS),
      port: Number(env.HAFA_CONTROL_PORT ?? 8755),
      interface: env.HAFA_CONTROL_INTERFACE,
      tlsDirectory: env.HAFA_CONTROL_TLS,
      tlsUid: Number(env.HAFA_CONTROL_TLS_UID),
      tlsGid: Number(env.HAFA_CONTROL_TLS_GID),
      publishedDir: env.HAFA_CONTROL_PUBLISHED,
      sharedGid: env.HAFA_CONTROL_SHARED_GID === undefined ? undefined : Number(env.HAFA_CONTROL_SHARED_GID),
      gamePhotosDir: env.HAFA_CONTROL_GAME_PHOTOS,
      gamePhotosGid: env.HAFA_CONTROL_GAME_PHOTOS_GID === undefined ? undefined : Number(env.HAFA_CONTROL_GAME_PHOTOS_GID),
      statusDir: env.HAFA_CONTROL_STATUS,
      statusUid: Number(env.HAFA_CONTROL_STATUS_UID),
      gamesHost: env.HAFA_CONTROL_GAMES,
      gamesMessenger: env.HAFA_CONTROL_MESSENGER,
      gamesDir: env.HAFA_CONTROL_GAMES_DIR,
      gamesUid: env.HAFA_CONTROL_GAMES_UID === undefined ? undefined : Number(env.HAFA_CONTROL_GAMES_UID),
      gamesGid: env.HAFA_CONTROL_GAMES_GID === undefined ? undefined : Number(env.HAFA_CONTROL_GAMES_GID),
      immichAddress: env.HAFA_CONTROL_IMMICH,
      immichFrom: env.HAFA_CONTROL_IMMICH_FROM,
      private: args[0] === '--private'
    }
    const control = await startControl(config, {
      report: event => console.error(event),
      onAddressChange: () => { process.exitCode = 1 }
    })
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void control.close())
    console.error('controlReady')
  } else if (command === 'immich-key' && (args.length === 0 || (args.length === 1 && args[0] === '--remove'))) {
    const path = socketPath(env.HAFA_CONTROL_STATE)
    let payload
    if (args[0] === '--remove') {
      payload = ['immich-key', 'remove']
    } else {
      const raw = await readHiddenKey()
      let key
      try { key = parseKey(raw) } catch {
        throw new StartupError('invalid-immich-key')
      }
      payload = ['immich-key', 'set', key]
    }
    const response = await adminCommand(path, payload)
    if (response.error) {
      console.error(response.error)
      process.exitCode = 1
    } else {
      process.stdout.write(JSON.stringify(response.data, null, 2) + '\n')
    }
  } else if (['first-owner', 'replace-owner', 'confirm', 'devices', 'import', 'immich-decided', 'photo-dates'].includes(command)) {
    const response = await adminCommand(socketPath(env.HAFA_CONTROL_STATE), [command, ...args])
    if (response.error) {
      console.error(response.error)
      process.exitCode = 1
    } else {
      process.stdout.write(JSON.stringify(response.data, null, 2) + '\n')
      if (command === 'import' && (response.data.shownBlocked || response.data.shown.failed.length)) process.exitCode = 1
    }
  } else {
    console.error('Usage: node control/cli.mjs serve [--private] | first-owner | replace-owner DEVICE | confirm CODE | devices | import --shown DIR --hidden DIR --expect-hidden LIST [--accept-missing-hidden LIST] | photo-dates FILE | immich-key [--remove] | immich-decided [--added LIST] [--skipped LIST]')
    process.exitCode = 1
  }
} catch (error) {
  console.error(error instanceof StartupError ? error.message : 'controlUnavailable')
  process.exitCode = 1
}
