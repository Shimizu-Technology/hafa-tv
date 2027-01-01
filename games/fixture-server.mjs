// Thin local HTTP fixture server wrapping the real room hub, guest handler,
// and party screen handler, with simulated players and a stepped clock.

import http from 'node:http'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HOW_TO_MS } from './how-to.mjs'
import { encodeQR as encodeAny } from '../control/public/qr.js'
import { cameraQr, createHouseCamera } from './house-camera.mjs'
import { createRoom } from './room.mjs'
import { loadContent } from './content.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModules } from './modules.mjs'
import { encodeQR } from './qr.mjs'
import { createRoomHub } from './stream.mjs'
import { GAME_SECURITY_HEADERS, createGuestHandler, hashToken, loadGuestAssets } from './http.mjs'
import { PARTY_BIND_HOST, PARTY_RESTART_DELAY_MS, createPartyHandler, loadPartyAssets } from './party.mjs'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(MODULE_DIR, 'public')
const SCREEN_DIR = path.join(MODULE_DIR, 'screen')

function cryptoRandom() {
  return crypto.randomBytes(4).readUInt32BE(0) / 0x1_0000_0000
}

export async function startFixtureServer({
  guestPort = 0,
  screenPort = 0,
  random = cryptoRandom,
  extraPacks = [],
  restartDelayMs = PARTY_RESTART_DELAY_MS,
  manualClock = false,
  publicDir = PUBLIC_DIR,
  screenDir = SCREEN_DIR,
  moduleDirs,
  photos,
  howToMs = 0,
  sharedPeer = null, // The address phones over Tailscale have. Not known: nobody is at home for the camera.
  played = null, // What this house plays: {}, or as in shelf.mjs. null: nobody keeps it.
  cameraFile, // Where the house's camera stays: createCameraFile(). Without, it's forgotten with the server.
  cameraAssets = [], // What camera/assets.mjs loads. Without: no camera page, as on a server without the body model.
} = {}) {
  const content = loadContent()
  const packs = [...content.packs, ...extraPacks]
  const avatars = content.avatars
  const { modules, rejected } = await loadModules(moduleDirs)
  for (const { id, reason } of rejected) console.error(`Left out ${id}: ${reason}`)
  const guestAssets = loadGuestAssets({ publicDir, art: content.art, modules })
  for (const [route, asset] of cameraAssets) guestAssets.set(route, asset)
  const partyAssets = loadPartyAssets({ screenDir, art: content.art, modules })

  let timeOffsetMs = 0
  const baseMono = performance.now()
  const nowMs = () => (manualClock ? timeOffsetMs : Math.floor(performance.now() - baseMono) + timeOffsetMs)

  let guestBoundPort = 0
  let screenBoundPort = 0
  let guestUrl = ''
  let screenUrl = ''
  let restartTimer = null
  let closed = false

  let lastRoom = null
  function makeRoomAndMeta() {
    const room = createRoom({ now: nowMs(), random, packs, avatars, modules, used: lastRoom?.getState().used, photos, howToMs, played: lastRoom?.getState().played ?? played })
    lastRoom = room
    const code = room.getState().code
    const address = `${guestUrl}/`
    return {
      room,
      meta: { address, code, qr: encodeQR(`${address}#${code}`) },
    }
  }

  const hub = createRoomHub({
    now: nowMs,
    random,
    autoTimer: !manualClock,
    sseHeaders: GAME_SECURITY_HEADERS,
    report: event => console.error(event),
    houseCamera: guestAssets.has('/camera') ? createHouseCamera({ now: nowMs, ...(cameraFile && { file: cameraFile }) }) : null,
    cameraQr: code => cameraQr(encodeAny, guestUrl, code),
    onRoomClosed: () => {
      if (closed || restartDelayMs === null || restartDelayMs < 0) return
      if (restartTimer) clearTimeout(restartTimer)
      restartTimer = setTimeout(() => {
        restartTimer = null
        if (!closed) startFreshRoom()
      }, restartDelayMs)
      restartTimer.unref?.()
    },
  })

  function startFreshRoom() {
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    const { room, meta } = makeRoomAndMeta()
    hub.setRoom(room, meta)
    return room
  }

  const guestHandler = createGuestHandler({
    hub,
    now: nowMs,
    random,
    getOrigin: () => ({ host: `127.0.0.1:${guestBoundPort}`, origin: guestUrl }),
    allowedPeer: peer => peer === PARTY_BIND_HOST,
    assets: guestAssets,
    cookieName: 'hafagame',
    cameraCookieName: 'hafacamera',
    sharedPeer,
    cookieSecure: false,
    allowMissingOrigin: true,
  })

  const partyHandler = createPartyHandler({
    hub,
    getPort: () => screenBoundPort,
    assets: partyAssets,
    allowMissingOrigin: true,
  })

  const guestServer = http.createServer((req, res) => void guestHandler(req, res))
  const screenServer = http.createServer((req, res) => void partyHandler(req, res))

  await Promise.all([
    new Promise((resolve, reject) => {
      guestServer.once('error', reject)
      guestServer.listen(guestPort, PARTY_BIND_HOST, () => {
        guestServer.off('error', reject)
        resolve()
      })
    }),
    new Promise((resolve, reject) => {
      screenServer.once('error', reject)
      screenServer.listen(screenPort, PARTY_BIND_HOST, () => {
        screenServer.off('error', reject)
        resolve()
      })
    }),
  ])

  guestBoundPort = guestServer.address().port
  screenBoundPort = screenServer.address().port
  guestUrl = `http://${PARTY_BIND_HOST}:${guestBoundPort}`
  screenUrl = `http://${PARTY_BIND_HOST}:${screenBoundPort}`
  startFreshRoom()

  let botSeq = 0
  function addBotPlayer({ avatar, name = null, connected = true } = {}) {
    const state = hub.getRoom().getState()
    const taken = new Set(state.players.map(p => p.avatar))
    const chosenAvatar = avatar || avatars.find(a => !taken.has(a))
    if (!chosenAvatar) throw new Error('No free avatar for bot player')
    const tokenHash = hashToken(`bot-${++botSeq}-${crypto.randomBytes(8).toString('hex')}`)
    const connectionId = `bot-c-${botSeq}`
    const joinRes = hub.dispatch({ type: 'join', code: state.code, tokenHash, avatar: chosenAvatar, connectionId })
    if (!joinRes.ok) throw new Error(`Bot join failed: ${joinRes.code}`)
    if (name !== null) {
      const nameRes = hub.dispatch({ type: 'set-name', tokenHash, name })
      if (!nameRes.ok) throw new Error(`Bot set-name failed: ${nameRes.code}`)
    }
    if (!connected) {
      hub.dispatch({ type: 'disconnect', tokenHash, connectionId })
    }
    return { playerId: joinRes.reply.playerId, avatar: chosenAvatar, tokenHash, connectionId }
  }

  function botDispatch(bot, command) {
    return hub.dispatch({ ...command, tokenHash: bot.tokenHash })
  }

  function advanceTime(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
      throw new RangeError('advanceTime requires a non-negative finite number')
    }
    timeOffsetMs += ms
    hub.tick()
  }

  async function close() {
    closed = true
    if (restartTimer) clearTimeout(restartTimer)
    hub.destroy()
    guestServer.closeAllConnections?.()
    screenServer.closeAllConnections?.()
    await Promise.all([
      new Promise(resolve => guestServer.close(() => resolve())),
      new Promise(resolve => screenServer.close(() => resolve())),
    ])
  }

  return {
    hub,
    guestUrl,
    screenUrl,
    guestPort: guestBoundPort,
    screenPort: screenBoundPort,
    content,
    getRoom: () => hub.getRoom(),
    getCode: () => hub.getRoom()?.getState().code ?? null,
    now: nowMs,
    addBotPlayer,
    botDispatch,
    advanceTime,
    closeRoom: (reason = 'fixture-close') => hub.closeRoom(reason),
    restartRoom: startFreshRoom,
    close,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let guestPort = 0
  let screenPort = 0
  let moduleDirs = [MODULES_DIR]
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--guest-port' && args[i + 1]) guestPort = Number(args[++i])
    else if (args[i] === '--samples') moduleDirs = [MODULES_DIR, SAMPLES_DIR]
    else if (args[i] === '--screen-port' && args[i + 1]) screenPort = Number(args[++i])
  }
  const srv = await startFixtureServer({ guestPort, screenPort, moduleDirs, howToMs: HOW_TO_MS })
  console.log(`Hafa TV games fixture server`)
  console.log(`  Big screen: ${srv.screenUrl}/`)
  console.log(`  Phones:     ${srv.guestUrl}/#${srv.getCode()}`)
  console.log(`  Room code:  ${srv.getCode()}`)
  const shutdown = async () => {
    await srv.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
