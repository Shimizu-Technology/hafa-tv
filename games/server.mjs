// Hafa TV game server entrypoint (part 1: party screen + HTTPS guest server).
//
// Reads configuration from environment variables, validates content, assets,
// host name (including QR 62-byte ceiling), network interface, and TLS
// material, binds the HTTPS guest server to the named interface's IPv4 address
// and the plain HTTP party screen to 127.0.0.1, and stops cleanly on SIGTERM/SIGINT.

import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  StartupError,
  authority,
  checkStartup,
  closeServer,
  localAddress,
  peerInSubnet,
  readTLS,
  validateTLS,
} from '../lan-tls.mjs'
import { loadContent } from './content.mjs'
import {
  GAME_SECURITY_HEADERS,
  createGuestServer,
  loadGuestAssets,
} from './http.mjs'
import {
  PARTY_BIND_HOST,
  PARTY_DEFAULT_PORT,
  PARTY_RESTART_DELAY_MS,
  assertLoopbackBind,
  createPartyServer,
  loadPartyAssets,
} from './party.mjs'
import { QR_MAX_HOST_LENGTH, encodeQR, roomLink } from './qr.mjs'
import { createRoom } from './room.mjs'
import { createRoomHub } from './stream.mjs'

export const GUEST_DEFAULT_PORT = 8756
const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_PUBLIC_DIR = join(MODULE_DIR, 'public')
export const DEFAULT_SCREEN_DIR = join(MODULE_DIR, 'screen')

export function cryptoRandom() {
  // 53 bits of uniform randomness in [0, 1) from node:crypto.
  const buf = randomBytes(7)
  const hi = buf.readUInt32BE(0) & 0x1fffff // 21 bits
  const lo = buf.readUInt32BE(3) >>> 0      // 32 bits
  return (hi * 4294967296 + lo) / 9007199254740992
}

export function makeGuestPeerGuard(initial) {
  return peer => peerInSubnet(initial.address, initial.netmask, peer) && peer !== initial.address
}

function parseNumericId(value, errorCode) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) throw new StartupError(errorCode)
    return value
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new StartupError(errorCode)
  }
  const num = Number(value)
  if (!Number.isSafeInteger(num) || num < 0) throw new StartupError(errorCode)
  return num
}

export function configFromEnv(env = process.env) {
  return {
    screen: env.HAFA_GAMES_SCREEN,
    name: env.HAFA_GAMES_NAME,
    interface: env.HAFA_GAMES_INTERFACE,
    tlsDirectory: env.HAFA_GAMES_TLS,
    tlsUid: env.HAFA_GAMES_TLS_UID,
    tlsGid: env.HAFA_GAMES_TLS_GID,
    guestPort: GUEST_DEFAULT_PORT,
    partyPort: PARTY_DEFAULT_PORT,
    partyHost: PARTY_BIND_HOST,
  }
}

export async function startGames(config, {
  now = () => performance.now(),
  random = cryptoRandom,
  address = localAddress,
  allowedPeer,
  report = () => {},
  onAddressChange = () => {},
  artDir,
  packsDir,
  publicDir = DEFAULT_PUBLIC_DIR,
  screenDir = DEFAULT_SCREEN_DIR,
  guestAssets,
  partyAssets,
  restartDelayMs = PARTY_RESTART_DELAY_MS,
  watchIntervalMs = 1_000,
  autoTimer = true,
  headerTimeout,
  bodyTimeout,
  socketIdle,
} = {}) {
  if (!config || typeof config !== 'object') {
    throw new StartupError('invalid-games-config')
  }
  if (config.screen !== 'party') {
    throw new StartupError('HAFA_GAMES_SCREEN must be "party" (part 1 supports party screen only)')
  }

  const guestPort = config.guestPort ?? GUEST_DEFAULT_PORT
  const partyPort = config.partyPort ?? PARTY_DEFAULT_PORT
  const partyHost = config.partyHost ?? PARTY_BIND_HOST
  assertLoopbackBind(partyHost)

  let origin = authority(config.name, guestPort, 'invalid-games-address')
  if (config.name.length > QR_MAX_HOST_LENGTH) {
    throw new StartupError('games-name-too-long')
  }
  if (guestPort > 0) {
    checkStartup('games-name-too-long', () => roomLink(config.name, guestPort, 'BCDF'))
  }

  const tlsUid = parseNumericId(config.tlsUid, 'invalid-tls-directory')
  const tlsGid = parseNumericId(config.tlsGid, 'invalid-tls-directory')
  const tlsConfig = { tlsDirectory: config.tlsDirectory, tlsUid, tlsGid }

  const initial = address(config.interface)
  let pem = readTLS(tlsConfig)
  const tls = validateTLS(pem, config.name)

  const content = checkStartup('invalid-games-content', () => loadContent({ artDir, packsDir }))
  if (content.rejectedPacks.length > 0) {
    report(`gamesRejectedPacks:${content.rejectedPacks.length}`)
  }

  const resolvedGuestAssets = guestAssets ?? checkStartup('missing-guest-assets', () =>
    loadGuestAssets({ publicDir, art: content.art }))
  const resolvedPartyAssets = partyAssets ?? checkStartup('missing-party-assets', () =>
    loadPartyAssets({ screenDir, art: content.art }))

  const guestSockets = new Set()
  const partySockets = new Set()
  let guestServer = null
  let partyServer = null
  let watchTimer = null
  let restartTimer = null
  let closing = null
  let closed = false

  let lastCode = null
  function makeNewRoom(currentOrigin) {
    let room
    for (let tries = 0; tries < 5; tries++) {
      room = createRoom({
        now: now(),
        random,
        packs: content.packs,
        avatars: content.avatars,
      })
      if (room.getState().code !== lastCode) break
    }
    const code = room.getState().code
    lastCode = code
    const port = Number(currentOrigin.port)
    const link = checkStartup('games-name-too-long', () => roomLink(currentOrigin.hostname, port, code))
    const meta = {
      address: `${currentOrigin.origin}/`,
      code,
      qr: encodeQR(link),
    }
    return { room, meta }
  }

  const hub = createRoomHub({
    room: null,
    roomMeta: null,
    now,
    random,
    report,
    autoTimer,
    sseHeaders: GAME_SECURITY_HEADERS,
    onRoomClosed: () => {
      report('gamesRoomClosed')
      if (closed || closing) return
      if (restartTimer !== null) clearTimeout(restartTimer)
      restartTimer = setTimeout(() => {
        restartTimer = null
        if (closed || closing) return
        const { room, meta } = makeNewRoom(origin)
        hub.setRoom(room, meta)
        report('gamesRoomOpened')
      }, restartDelayMs)
      restartTimer.unref?.()
    },
  })

  async function close() {
    if (closing) return closing
    closed = true
    closing = (async () => {
      if (watchTimer !== null) {
        clearInterval(watchTimer)
        watchTimer = null
      }
      if (restartTimer !== null) {
        clearTimeout(restartTimer)
        restartTimer = null
      }
      hub.destroy()
      await Promise.all([
        closeServer(guestServer, guestSockets),
        closeServer(partyServer, partySockets),
      ])
    })()
    return closing
  }

  try {
    const peerGuard = allowedPeer ?? makeGuestPeerGuard(initial)
    guestServer = createGuestServer({
      tls,
      hub,
      getOrigin: () => origin,
      allowedPeer: peerGuard,
      assets: resolvedGuestAssets,
      sockets: guestSockets,
      now,
      random,
      report,
      ...(headerTimeout !== undefined ? { headerTimeout } : {}),
      ...(bodyTimeout !== undefined ? { bodyTimeout } : {}),
      ...(socketIdle !== undefined ? { socketIdle } : {}),
    })

    partyServer = createPartyServer({
      hub,
      assets: resolvedPartyAssets,
      host: partyHost,
      sockets: partySockets,
      report,
      ...(headerTimeout !== undefined ? { headerTimeout } : {}),
      ...(bodyTimeout !== undefined ? { bodyTimeout } : {}),
      ...(socketIdle !== undefined ? { socketIdle } : {}),
    })

    guestServer.listen({ host: initial.address, port: guestPort })
    partyServer.listen({ host: partyHost, port: partyPort })
    await Promise.all([once(guestServer, 'listening'), once(partyServer, 'listening')])

    const boundGuestPort = guestServer.address().port
    const boundPartyPort = partyServer.address().port
    origin = authority(config.name, boundGuestPort, 'invalid-games-address')

    const initialRoom = makeNewRoom(origin)
    hub.setRoom(initialRoom.room, initialRoom.meta)
    report('gamesRoomOpened')

    if (watchIntervalMs > 0) {
      let warned = false
      let differentAddressCount = 0
      let lastDifferentKey = null
      watchTimer = setInterval(() => {
        let current
        try { current = address(config.interface) } catch { current = null }
        if (current && current.address && current.netmask) {
          if (current.address === initial.address && current.netmask === initial.netmask) {
            differentAddressCount = 0
            lastDifferentKey = null
          } else {
            const key = `${current.address}/${current.netmask}`
            if (key === lastDifferentKey) {
              differentAddressCount += 1
            } else {
              lastDifferentKey = key
              differentAddressCount = 1
            }
            if (differentAddressCount >= 2) {
              clearInterval(watchTimer)
              watchTimer = null
              report('gamesAddressChanged')
              void close().then(onAddressChange)
              return
            }
          }
        }
        try {
          const next = readTLS(tlsConfig)
          if (!next.equals(pem)) {
            guestServer.setSecureContext(validateTLS(next, config.name))
            pem = next
            report('gamesTLSReloaded')
          }
          warned = false
        } catch {
          if (!warned) report('gamesTLSRetained')
          warned = true
        }
      }, watchIntervalMs)
      watchTimer.unref?.()
    }

    return {
      close,
      hub,
      origin: origin.origin,
      guestPort: boundGuestPort,
      guestHost: initial.address,
      partyPort: boundPartyPort,
      partyOrigin: `http://${partyHost}:${boundPartyPort}`,
    }
  } catch (error) {
    await close()
    throw error
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  try {
    const games = await startGames(configFromEnv(process.env), {
      report: event => console.error(event),
      onAddressChange: () => { process.exitCode = 1 },
    })
    let stopping = false
    const stop = () => {
      if (stopping) return
      stopping = true
      void games.close()
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    process.on('SIGHUP', () => {})
    console.error('gamesReady')
  } catch (error) {
    console.error(error instanceof StartupError ? error.message : 'gamesUnavailable')
    process.exitCode = 1
  }
}
