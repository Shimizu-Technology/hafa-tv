// Hafa TV game server entrypoint (party screen or signed TV screen + HTTPS guest server).
//
// Reads configuration from environment variables, validates content, assets,
// host name (including QR 62-byte ceiling), network interface, and TLS
// material, binds the HTTPS guest server to the named interface's IPv4 address
// and either the plain HTTP party screen (127.0.0.1:8757) or the signed HTTPS
// TV screen (LAN:8757 + private daemon socket), and stops cleanly on SIGTERM/SIGINT.

import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { dirname, isAbsolute, join } from 'node:path'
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
import { MODULES_DIR, SAMPLES_DIR, loadModules, onShelf } from './modules.mjs'
import { QR_MAX_HOST_LENGTH, encodeQR, roomLink } from './qr.mjs'
import { createGames } from './registry.mjs'
import { NOBODY_MS, createRoom } from './room.mjs'
import { HOW_TO_MS } from './how-to.mjs'
import { changeSettings, defaultSettings } from './settings.mjs'
import { cameraQr, createCameraFile, createHouseCamera } from './house-camera.mjs'
import { SHOW_HEIGHTS, createShow } from './show.mjs'
import { createPeople, createPeopleFile } from './people.mjs'
import { createRoomHub } from './stream.mjs'
import { takeTvCheck } from './tv-check.mjs'
import { takeStagePlan } from './stage-plan.mjs'
import { RECONNECT_MS, createTvLink } from './tv-link.mjs'
import { startTvOpen } from './tv-open.mjs'

export const GUEST_DEFAULT_PORT = 8756
export const TV_SCREEN_DEFAULT_PORT = 8757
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

// Players are on the home Wi-Fi, or come over Tailscale. Tailscale hands those on, so they arrive with this computer's own
// address. So does every program here, which has to know the room's code like anybody else. The one that talks to the
// outside, the relay, is kept from every port here by deploy/far-wall.rules.
export function makeGuestPeerGuard(initial) {
  return peer => peerInSubnet(initial.address, initial.netmask, peer)
}

// The TV is never this computer.
export function makeScreenPeerGuard(initial) {
  return peer => peer !== initial.address && peerInSubnet(initial.address, initial.netmask, peer)
}

// Only the place: the message may hold something a guest typed.
export function whereItBroke(error) {
  const frame = String(error?.stack).split('\n').find(line => /^ {4}at .*\.mjs:\d+/.test(line))
  return frame ? frame.match(/([\w.-]+\.mjs:\d+)/)[1] : 'unknown'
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

// Family photos for the games: the folder the control server writes them to, its account and the folder's group.
// All three, or none and there are no family photos. What's wrong with the folder itself never keeps the server
// from starting: then there are no photos either.
function readPhotosConfig({ photosDir, photosUid, photosGid, screen }) {
  const given = [photosDir, photosUid, photosGid].filter(value => value !== undefined && value !== null)
  if (given.length === 0) return null
  if (screen !== 'tv') throw new StartupError('family-photos-in-party-mode')
  if (typeof photosDir !== 'string' || !isAbsolute(photosDir)) throw new StartupError('invalid-game-photos')
  const [ownerUid, groupGid] = [photosUid, photosGid].map(value => parseNumericId(value, 'invalid-game-photos'))
  return { dir: photosDir, ownerUid, groupGid }
}

export function configFromEnv(env = process.env) {
  return {
    screen: env.HAFA_GAMES_SCREEN,
    name: env.HAFA_GAMES_NAME,
    interface: env.HAFA_GAMES_INTERFACE,
    tlsDirectory: env.HAFA_GAMES_TLS,
    tlsUid: env.HAFA_GAMES_TLS_UID,
    tlsGid: env.HAFA_GAMES_TLS_GID,
    socketPath: env.HAFA_GAMES_SOCKET,
    controlDir: env.HAFA_GAMES_CONTROL,
    farDir: env.HAFA_GAMES_FAR,
    photosDir: env.HAFA_GAMES_PHOTOS,
    photosUid: env.HAFA_GAMES_PHOTOS_UID,
    photosGid: env.HAFA_GAMES_PHOTOS_GID,
    cameraDir: env.HAFA_GAMES_CAMERA,
    stateDir: env.HAFA_GAMES_STATE,
    stage: env.HAFA_GAMES_STAGE, // How high a game with a painter is drawn for the TV's video, 1080 or 720. Without it, none is.
    samples: env.HAFA_GAMES_SAMPLES === '1',
    guestPort: GUEST_DEFAULT_PORT,
    partyPort: PARTY_DEFAULT_PORT,
    partyHost: PARTY_BIND_HOST,
    screenPort: TV_SCREEN_DEFAULT_PORT,
  }
}

export async function startGames(config, {
  now = () => performance.now(),
  calendar = Date.now, // How long ago somebody was in goes on over a restart.
  random = cryptoRandom,
  address = localAddress,
  allowedPeer,
  sharedPeer, // Only for tests, where every phone is on this computer.
  report = () => {},
  onAddressChange = () => {},
  artDir,
  packsDir,
  // The sample games are only for trying out a TV, with HAFA_GAMES_SAMPLES=1.
  moduleDirs = config?.samples ? [MODULES_DIR, SAMPLES_DIR] : [MODULES_DIR],
  showsHidden = false, // For tests and trying out: also the games with `"shelf": false`.
  publicDir = DEFAULT_PUBLIC_DIR,
  screenDir = DEFAULT_SCREEN_DIR,
  guestAssets,
  partyAssets,
  tvAssets,
  stageOptions,
  showOptions,
  restartDelayMs = PARTY_RESTART_DELAY_MS,
  socketReconnectMs = RECONNECT_MS,
  watchIntervalMs = 1_000,
  autoTimer = true,
  howToMs = HOW_TO_MS,
  nobodyMs = NOBODY_MS,
  headerTimeout,
  peerLimit,
  bodyTimeout,
  socketIdle,
  controlOptions,
  farOptions,
  photoOptions,
} = {}) {
  if (!config || typeof config !== 'object') {
    throw new StartupError('invalid-games-config')
  }
  if (config.screen !== 'party' && config.screen !== 'tv') {
    throw new StartupError('HAFA_GAMES_SCREEN must be "party" or "tv"')
  }
  const isTv = config.screen === 'tv'
  const hasControlDir = config.controlDir !== undefined && config.controlDir !== null
  const hasFarDir = config.farDir !== undefined && config.farDir !== null

  const guestPort = config.guestPort ?? GUEST_DEFAULT_PORT
  const partyPort = config.partyPort ?? PARTY_DEFAULT_PORT
  const partyHost = config.partyHost ?? PARTY_BIND_HOST
  const screenPort = config.screenPort ?? TV_SCREEN_DEFAULT_PORT

  if (!isTv) {
    if (hasControlDir) {
      throw new StartupError('control-socket-in-party-mode')
    }
    if (hasFarDir) throw new StartupError('far-socket-in-party-mode')
    assertLoopbackBind(partyHost)
  } else {
    if (typeof config.socketPath !== 'string' || !isAbsolute(config.socketPath)) {
      throw new StartupError('invalid-games-socket')
    }
    if (hasControlDir && (typeof config.controlDir !== 'string' || !isAbsolute(config.controlDir))) {
      throw new StartupError('invalid-control-directory')
    }
    if (hasFarDir && (typeof config.farDir !== 'string' || !isAbsolute(config.farDir))) {
      throw new StartupError('invalid-far-directory')
    }
  }

  const stageHeight = config.stage === undefined ? null : Number(config.stage)
  if (stageHeight !== null && !SHOW_HEIGHTS.includes(stageHeight)) throw new StartupError('HAFA_GAMES_STAGE must be 1080 or 720')
  const photosConfig = readPhotosConfig(config)

  let origin = authority(config.name, guestPort, 'invalid-games-address')
  let screenOrigin = isTv ? authority(config.name, screenPort, 'invalid-games-address') : null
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

  const { modules: allModules, rejected: rejectedModules } = await loadModules(moduleDirs)
  const modules = showsHidden ? allModules : onShelf(allModules) // Nothing below knows of the others, so there's no door to them.
  for (const { id, code, reason } of rejectedModules) report(`gamesRejectedModule:${id}:${code}:${JSON.stringify(reason)}`)

  const tvScreenModule = isTv ? await import('./screen.mjs') : null
  const demoModule = isTv ? await import('./demo.mjs') : null
  const forDemo = id => allModules.find(({ manifest, rules, files }) => manifest.id === id && files.stage && rules.demo)
  const photosModule = photosConfig ? await import('../games-photos.mjs') : null
  const photoReader = photosModule?.createGamePhotosReader({ ...photosConfig, ...photoOptions }) ?? null
  const controlLinkModule = isTv && hasControlDir ? await import('./control-link.mjs') : null
  const farLinkModule = hasFarDir ? await import('./far/link.mjs') : null
  const resolvedGuestAssets = guestAssets ?? checkStartup('missing-guest-assets', () =>
    loadGuestAssets({ publicDir, art: content.art, modules }))
  // Pier Run and the camera test share these files. Without a good model the rest of the games still start.
  let hasCamera = resolvedGuestAssets.has('/camera')
  let cameraVersion = ''
  if (config.cameraDir) {
    try {
      const { PAGE_VERSION, loadCameraAssets } = await import('./camera/assets.mjs')
      if (!isAbsolute(config.cameraDir)) throw new Error('not an absolute path')
      for (const [route, asset] of loadCameraAssets(config.cameraDir)) resolvedGuestAssets.set(route, asset)
      hasCamera = true
      cameraVersion = PAGE_VERSION
      report('gamesCameraOn')
    } catch {
      report('gamesCameraFilesWrong')
    }
  }
  const anyCode = isTv && hasCamera ? await import('../control/public/qr.js') : null
  const resolvedPartyAssets = !isTv
    ? (partyAssets ?? checkStartup('missing-party-assets', () => loadPartyAssets({ screenDir, art: content.art, modules })))
    : null
  const resolvedTvAssets = isTv
    ? (tvAssets ?? checkStartup('missing-tv-assets', () => tvScreenModule.loadTvScreenAssets({ screenDir, art: content.art, modules, show: stageHeight !== null })))
    : null

  const guestSockets = new Set()
  const partySockets = new Set()
  const screenSockets = new Set()
  let guestServer = null
  let partyServer = null
  let screenServer = null
  let tvLink = null
  let controlLink = null
  let farLink = null
  let tvOpen = null
  let watchTimer = null
  let restartTimer = null
  let stopWatchingPhotos = null
  let photos = []
  let closing = null
  let closed = false

  const games = createGames({ modules, packs: content.packsById })
  const people = createPeople({ file: createPeopleFile(config.stateDir, report), now: calendar })
  let settings = defaultSettings(games, { hasCamera, played: isTv ? people.played() : null })
  let lastCode = null
  let lastRoom = null // What its games have used goes on into the next room, in party mode too.
  function makeNewRoom(currentOrigin) {
    let room
    for (let tries = 0; tries < 5; tries++) {
      room = createRoom({
        id: randomBytes(8).toString('hex'),
        now: now(),
        random,
        packs: content.packs,
        avatars: content.avatars,
        settings,
        modules,
        used: lastRoom?.getState().used,
        photos,
        people: people.list(),
        tonight: people.tonight(),
        lastPlayed: people.last(),
        medals: people.medals(),
        progress: people.progress(),
        played: people.played(),
        howToMs,
        nobodyMs,
        onProblem: (id, error) => report(`gamesModuleProblem:${id}:${whereItBroke(error)}`),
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
    lastRoom = room
    return { room, meta }
  }

  const show = isTv && stageHeight !== null ? createShow({ modules, height: stageHeight, local: initial.address, report, ...showOptions }) : null
  const hub = createRoomHub({
    room: null,
    roomMeta: null,
    now,
    random,
    report,
    autoTimer,
    keepsMirror: isTv,
    houseCamera: anyCode ? createHouseCamera({ now, file: createCameraFile(config.stateDir, report) }) : null,
    cameraQr: code => cameraQr(anyCode.encodeQR, origin.origin, code),
    cameraVersion,
    show,
    people,
    sseHeaders: GAME_SECURITY_HEADERS,
    onSettingsChanged: next => {
      if (isTv) settings = next // Party mode always starts at the defaults.
    },
    onRoomClosed: reason => {
      report('gamesRoomClosed')
      if (closed || closing) return
      if (isTv) {
        screenServer?.controller.handleRoomClosed(reason)
        return
      }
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
      stopWatchingPhotos?.()
      tvOpen?.close()
      tvLink?.close()
      const stageClosed = screenServer?.controller.destroy()
      farLink?.evening.close()
      hub.destroy()
      await Promise.all([
        closeServer(guestServer, guestSockets),
        closeServer(partyServer, partySockets),
        closeServer(screenServer, screenSockets),
        stageClosed,
        show?.close(),
        controlLink?.close(),
        farLink?.close(),
      ])
    })()
    return closing
  }

  try {
    guestServer = createGuestServer({
      tls,
      hub,
      getOrigin: () => origin,
      allowedPeer: allowedPeer ?? makeGuestPeerGuard(initial),
      sharedPeer: sharedPeer ?? initial.address,
      assets: resolvedGuestAssets,
      sockets: guestSockets,
      now,
      random,
      report,
      ...(headerTimeout !== undefined ? { headerTimeout } : {}),
      ...(peerLimit !== undefined ? { peerLimit } : {}),
      ...(bodyTimeout !== undefined ? { bodyTimeout } : {}),
      ...(socketIdle !== undefined ? { socketIdle } : {}),
    })

    if (!isTv) {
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
    } else {
      tvLink = createTvLink({
        socketPath: config.socketPath,
        expectedUid: tlsUid,
        expectedGid: tlsGid,
        reconnectMs: socketReconnectMs,
        onMessage: msg => screenServer?.controller.handleDaemonMessage(msg),
        onDisconnect: () => screenServer?.controller.handleDaemonDisconnect(),
        report,
      })

      screenServer = tvScreenModule.createScreenServer({
        tls,
        hub,
        getOrigin: () => screenOrigin,
        allowedPeer: allowedPeer ?? makeScreenPeerGuard(initial),
        assets: resolvedTvAssets,
        games,
        sockets: screenSockets,
        createRoomForAttempt: () => makeNewRoom(origin),
        takeCheck: () => takeTvCheck(config.stateDir),
        takeStage: () => takeStagePlan(config.stateDir, report),
        stageOptions: { ...stageOptions, local: initial.address },
        ...(show && { show }),
        demos: {
          disarm: () => Boolean(takeStagePlan(config.stateDir, report, plan => plan?.demo)),
          signals: tvScreenModule.buildScreenSignals(createGames({ modules: allModules, packs: content.packsById })).signals,
          assets({ show: id }) {
            const module = forDemo(id)
            return module ? tvScreenModule.loadTvScreenAssets({ screenDir, art: content.art, modules: [...modules.filter(one => one !== module), module], show: true }) : null
          },
          create: (plan, over) => demoModule.createDemo({ plan, module: forDemo(plan.show), content, now, random, report, over, sseHeaders: GAME_SECURITY_HEADERS, local: initial.address, showOptions }),
        },
        ...(photoReader ? { readPhoto: photoReader.photo } : {}),
        sendDaemon: (type, attemptId) => tvLink.send(type, attemptId),
        now,
        autoTimer,
        report,
        ...(headerTimeout !== undefined ? { headerTimeout } : {}),
        ...(bodyTimeout !== undefined ? { bodyTimeout } : {}),
        ...(socketIdle !== undefined ? { socketIdle } : {}),
      })

      guestServer.listen({ host: initial.address, port: guestPort })
      screenServer.listen({ host: initial.address, port: screenPort })
      await Promise.all([once(guestServer, 'listening'), once(screenServer, 'listening')])

      // After the ports: only one server can hold them, so two can't both clear away an old socket.
      if (hasControlDir) {
        controlLink = await controlLinkModule.startControlLink({
          controlDir: config.controlDir,
          hub,
          games,
          packs: content.packsById,
          getSettings: () => settings,
          getPhotos: () => photos,
          pictures: new Map(modules.map(({ manifest: { id, icon }, files }) => [id, files.phone.get(`/games/${id}/${icon}`).bytes])),
          familyActs: () => screenServer.controller.familyActs(),
          changeSetting: change => {
            if (hub.getRoom()) {
              // On the family's page a game may be chosen before the people for it are in.
              const result = hub.dispatch(change.key === undefined ? { type: 'choose', ...change, ahead: true } : { type: 'set-up', ...change })
              if (result.ok || result.code !== 'room-closed') return result
            }
            const next = changeSettings(games, settings, change)
            if (!next) return { ok: false, code: 'unknown-setting' }
            settings = next
            return { ok: true }
          },
          getFar: () => farLink?.owner ?? null,
          report,
          ...(controlOptions ?? {}),
        })
        tvOpen = startTvOpen({ dir: config.controlDir, isOpen: () => screenServer.controller.isOpen(), report })
      }
      if (hasFarDir) {
        farLink = await farLinkModule.startFarLink({
          dir: config.farDir,
          hub,
          now,
          random,
          autoTimer,
          report,
          onProblem: error => report(`gamesFarProblem:${whereItBroke(error)}`),
          ...(farOptions ?? {}),
        })
      }
    }

    const boundGuestPort = guestServer.address().port
    origin = authority(config.name, boundGuestPort, 'invalid-games-address')

    if (!isTv) {
      const boundPartyPort = partyServer.address().port
      const initialRoom = makeNewRoom(origin)
      hub.setRoom(initialRoom.room, initialRoom.meta)
      report('gamesRoomOpened')
      startWatcher()
      return {
        close,
        hub,
        origin: origin.origin,
        guestPort: boundGuestPort,
        guestHost: initial.address,
        partyPort: boundPartyPort,
        partyOrigin: `http://${partyHost}:${boundPartyPort}`,
      }
    }

    const boundScreenPort = screenServer.address().port
    screenOrigin = authority(config.name, boundScreenPort, 'invalid-games-address')
    tvLink.start()
    startWatcher()
    stopWatchingPhotos = photoReader?.watch(({ photos: list }) => {
      photos = Object.freeze(list.map(Object.freeze))
      hub.dispatch({ type: 'photos', photos })
    }) ?? null

    return {
      close,
      hub,
      origin: origin.origin,
      guestPort: boundGuestPort,
      guestHost: initial.address,
      screenPort: boundScreenPort,
      screenOrigin: screenOrigin.origin,
      screenController: screenServer.controller,
      tvLink,
      controlSocket: controlLink?.socketPath ?? null,
      ...(farLink ? { evening: farLink.evening, far: farLink.owner } : {}),
      getSettings: () => settings,
    }
  } catch (error) {
    await close()
    throw error
  }

  function startWatcher() {
    if (watchIntervalMs <= 0) return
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
          const context = validateTLS(next, config.name)
          guestServer.setSecureContext(context)
          screenServer?.setSecureContext(context)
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
