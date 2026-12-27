import { X509Certificate, createPrivateKey } from 'node:crypto'
import { once } from 'node:events'
import { constants, openSync, fstatSync, lstatSync, readdirSync, readFileSync, closeSync, mkdirSync, unlinkSync } from 'node:fs'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { createSecureContext } from 'node:tls'
import { albumStore } from './albums.mjs'
import { followAddress, inTailscaleRange, ownAddress, tailscaleAddress } from './away.mjs'
import { ControlError, deviceStore } from './devices.mjs'
import { gamePhotoStore, validGamePhotosConfig } from './game-photos.mjs'
import { buildGuestUrl, createGamesClient, messengerOrigin } from './games.mjs'
import { changeMemory, controlHTTP, rateLimits, socketLimit } from './http.mjs'
import { createImmichClient, ImmichError, parseAddress, parseKey, parseStartDate } from './immich.mjs'
import { readDateList } from './photo-dates.mjs'
import { atomicPhotoFile, discardFile, syncDirectory } from './photo-files.mjs'
import { listenAdmin } from './socket.mjs'
import { movePhotos } from './photo-tables.mjs'
import { plainDoor } from './plain-door.mjs'
import { importPhotos, photoStore } from './photos.mjs'
import { can } from './public/rights.js'
import { readDecidedLists, reviewStore } from './review.mjs'
import { settingsStore } from './settings.mjs'
import { createTvClient } from './tv.mjs'
import { photoUploads } from './uploads.mjs'

const mode = stat => stat.mode & 0o7777
const uid = () => process.geteuid()

export class StartupError extends Error {}

function checkStartup(message, check) {
  try { return check() } catch (error) {
    if (error instanceof StartupError) throw error
    throw new StartupError(message)
  }
}

export function socketPath(state) {
  if (typeof state !== 'string' || !isAbsolute(state)) throw new StartupError('invalid-state-directory')
  return join(state, 'control.sock')
}

function verifyState(state) {
  try { mkdirSync(state, { mode: 0o700 }) } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const directory = lstatSync(state)
  if (!directory.isDirectory() || mode(directory) !== 0o700 || directory.uid !== uid()) {
    throw new StartupError('invalid-state-directory')
  }
  for (const file of ['control.sqlite', 'control.sqlite-journal', 'control.sqlite-shm', 'control.sqlite-wal']) {
    try {
      const stat = lstatSync(join(state, file))
      if (!stat.isFile() || stat.uid !== uid() || mode(stat) !== 0o600 || stat.nlink !== 1) {
        throw new StartupError('invalid-state-file')
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}

function validateImmichConfig(config) {
  if (config.immichFrom !== undefined) {
    try { parseStartDate(config.immichFrom) } catch {
      throw new StartupError('invalid-immich-start')
    }
  }
  if (config.immichAddress !== undefined) {
    try { parseAddress(config.immichAddress) } catch {
      throw new StartupError('invalid-immich-address')
    }
    if (config.immichFrom === undefined) throw new StartupError('invalid-immich-start')
    return { address: config.immichAddress, start: config.immichFrom }
  }
  return null
}

function validateGamesConfig(config) {
  const any = config.gamesHost !== undefined || config.gamesDir !== undefined ||
    config.gamesUid !== undefined || config.gamesGid !== undefined
  const { gamesMessenger } = config // Optional, and nothing without the games.
  if (gamesMessenger !== undefined && (!any || !messengerOrigin(gamesMessenger))) throw new StartupError('invalid-messenger')
  if (!any) return null
  // Phones join at this name, so it can't be the one for away from home.
  if (!buildGuestUrl(config.gamesHost) || config.gamesHost === config.awayName) throw new StartupError('invalid-games-host')
  if (typeof config.gamesDir !== 'string' || !isAbsolute(config.gamesDir)) {
    throw new StartupError('invalid-games-directory')
  }
  if (!Number.isInteger(config.gamesUid) || config.gamesUid < 0) {
    throw new StartupError('invalid-games-uid')
  }
  if (config.gamesGid !== undefined && (!Number.isInteger(config.gamesGid) || config.gamesGid < 0)) {
    throw new StartupError('invalid-games-gid')
  }
  return {
    gamesHost: config.gamesHost,
    gamesMessenger,
    gamesDir: config.gamesDir,
    gamesUid: config.gamesUid,
    ...(config.gamesGid !== undefined && { gamesGid: config.gamesGid })
  }
}

// An unusable key file is never used, but it must not stop photos and TV control from working.
function readImmichKey(state, report) {
  let fd
  try {
    fd = openSync(join(state, 'immich-key'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== uid() || mode(stat) !== 0o600 || stat.nlink !== 1 || stat.size > 4096) {
      throw Error('invalid-immich-key-file')
    }
    return parseKey(readFileSync(fd, 'utf8').replace(/\r?\n$/, ''))
  } catch (error) {
    if (error.code !== 'ENOENT') report('controlImmichKeyIgnored')
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function localAddress(name) {
  const addresses = networkInterfaces()[name]?.filter(entry => entry.family === 'IPv4' && entry.cidr)
  if (addresses?.length !== 1) throw new StartupError('unavailable-interface')
  return addresses[0]
}

function ipv4(address) {
  return address.split('.').reduce((bits, part) => (bits << 8) | Number(part), 0)
}

export function peerInSubnet(address, netmask, peer) {
  if (isIP(peer) !== 4) return false
  const mask = ipv4(netmask)
  return mask !== 0 && (ipv4(address) & mask) === (ipv4(peer) & mask)
}

function readTLS(config) {
  const parent = checkStartup('invalid-tls-directory', () => lstatSync(config.tlsDirectory))
  if (!parent.isDirectory() || parent.uid !== config.tlsUid ||
      parent.gid !== config.tlsGid || mode(parent) !== 0o750) throw new StartupError('invalid-tls-directory')
  const fd = checkStartup('invalid-tls-file', () => openSync(join(config.tlsDirectory, 'identity.pem'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== config.tlsUid || stat.gid !== config.tlsGid ||
        mode(stat) !== 0o640 || stat.nlink !== 1 || stat.size > 65_536) throw new StartupError('invalid-tls-file')
    return checkStartup('invalid-tls-file', () => readFileSync(fd))
  } finally {
    closeSync(fd)
  }
}

function validateTLS(pem, name) {
  return checkStartup('invalid-tls-pair', () => validatePair(pem, name))
}

function validatePair(pem, name) {
  const cert = new X509Certificate(pem)
  const match = isIP(name) ? cert.checkIP(name) : cert.checkHost(name)
  const now = Date.now()
  if (!match || !cert.checkPrivateKey(createPrivateKey({ key: pem, passphrase: '' })) ||
      now < Date.parse(cert.validFrom) || now >= Date.parse(cert.validTo)) throw new StartupError('invalid-tls-pair')
  const options = { cert: pem, key: pem, minVersion: 'TLSv1.2' }
  createSecureContext(options)
  return options
}

function authority(name, port) {
  if (typeof name !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name) ||
      !Number.isInteger(port) || port < 0 || port > 65_535) throw new StartupError('invalid-control-address')
  const origin = checkStartup('invalid-control-address', () => new URL(`https://${name}:${port}`))
  if (origin.hostname !== name) throw new StartupError('invalid-control-address')
  return origin
}

// The home address must work whatever is wrong with the second one, so this never stops the start.
function usableAwayName(config, home, report) {
  if (config.awayName === undefined) return null
  try {
    authority(config.awayName, config.port)
    if (config.awayName !== config.name && !inTailscaleRange(home.address)) return config.awayName
  } catch { /* Reported below. */ }
  report('controlAwayIgnored')
  return null
}

// The page's one address is a name without a port, at home and over Tailscale. Ports 443 and 80 are opened before this
// program starts and handed over (`config.doors`, see deploy/open-doors.pl). Whatever is wrong with them, the page
// still starts on the port it always had, which stays for bookmarks and icons from before.
function usableDoors(config, report) {
  if (config.tailscaleAddress === undefined) return null
  const tailscale = ownAddress(config.tailscaleAddress)
  if (!tailscale) report('controlTailscaleAddressIgnored')
  return tailscale ? { ...config.doors, address: tailscale } : null
}

function closeServer(server, sockets) {
  if (!server?.listening) return Promise.resolve()
  return new Promise(resolve => {
    server.close(resolve)
    for (const socket of sockets) socket.destroy()
  })
}

export async function startControl(config, {
  now = Date.now, report = () => {}, beforeReply, address = localAddress, onAddressChange = () => {}, routes,
  convertPhoto, availableBytes, uploadCheckpoint, photoCheckpoint = () => {}, warmUpStep, maxPhotos,
  reviewClock, reviewCheckpoint, immichLimits, tvOptions, gamesOptions, ran,
  awayAddress = tailscaleAddress, createGames = createGamesClient, convertGamePhoto, gamePhotoCheckpoint = () => {}
} = {}) {
  const path = socketPath(config.state)
  const immichConfig = validateImmichConfig(config)
  const gamesConfig = validateGamesConfig(config)
  if (!validGamePhotosConfig(config)) throw new StartupError('invalid-game-photos')
  const initial = config.private ? null : address(config.interface)
  let origin = authority(config.name, config.port)
  const getOrigin = () => origin
  const inviteLink = raw => new URL(`/join#${raw}`, origin).href
  const previousMask = process.umask(0o077)
  const sockets = new Set()
  const doors = [] // The listeners beside the one on `port`.
  let oldOrigin
  let db, server, admin, timer, photoTimer, store, photos, gamePhotos, review, tv, games, away, closing, reconciling, importing, keyChanging, uploads, warming
  const stopped = new AbortController()

  async function close() {
    if (closing) return closing
    closing = (async () => {
      stopped.abort()
      clearInterval(timer)
      clearInterval(photoTimer)
      await Promise.all([
        closeServer(server, sockets), ...doors.map(door => door.close()), away?.close(), admin?.close(), review?.close(), uploads?.close(), tv?.close(), games?.close(),
        gamePhotos?.close()
      ])
      await Promise.allSettled([importing, keyChanging, reconciling, warming])
      db?.close()
    })()
    return closing
  }

  function reconcile() {
    if (reconciling) return reconciling
    report('controlPhotosReconciling')
    reconciling = (async () => {
      for (let interval = 100; !stopped.signal.aborted; interval = Math.min(interval * 2, 5_000)) {
        try { await delay(interval, undefined, { signal: stopped.signal }) } catch { break }
        try {
          photos.finish({ recovering: true })
          return
        } catch { /* Retry from committed rows. */ }
      }
      throw new ControlError(503, 'photo-checking')
    })().finally(() => { reconciling = null })
    // A refresh or a disconnected writer may leave no caller waiting on this.
    void reconciling.catch(() => {})
    return reconciling
  }

  function photoReady() {
    if (reconciling) throw new ControlError(503, 'photo-checking')
  }

  function reconciled() {
    return reconciling ?? Promise.resolve()
  }

  function reviewTransaction(job) {
    if (reconciling) throw new ControlError(503, 'photo-checking')
    if (stopped.signal.aborted) throw new ControlError(503, 'try-again')
    return transaction(job)
  }

  function transaction(job, { waitForPublish = true, onPublishError } = {}) {
    db.exec('BEGIN IMMEDIATE')
    photos.begin()
    gamePhotos.begin()
    let result
    try {
      result = job()
      photos.beforeCommit()
      if (photos.changed || gamePhotos.changed) gamePhotos.withdraw()
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch (rollback) {
        if (!/no transaction is active/.test(rollback.message)) {
          report('controlRollbackFailed')
          void close().then(onAddressChange)
          throw new ControlError(503, 'photo-checking')
        }
      }
      photos.rolledBack()
      if (photos.changed || gamePhotos.changed) gamePhotos.settle()
      if (photos.renamed) {
        const recovery = reconcile()
        if (!waitForPublish) throw new ControlError(503, 'photo-publish-failed')
        return recovery.then(() => { throw new ControlError(503, 'photo-checking') })
      }
      if (photos.changed && !(error instanceof ControlError)) {
        throw new ControlError(503, 'photo-change-failed')
      }
      throw error
    }
    if (photos.changed || gamePhotos.changed) {
      gamePhotoCheckpoint('committed')
      gamePhotos.settle()
    }
    try {
      photos.committed()
      return result
    } catch {
      const recovery = reconcile()
      if (onPublishError) return onPublishError(result)
      if (!waitForPublish) throw new ControlError(503, 'photo-publish-failed')
      return recovery.then(() => result)
    }
  }

  function command(input) {
    if (!store || stopped.signal.aborted) throw new ControlError(503, 'try-again')
    const [command, argument] = Array.isArray(input) ? input : []
    if (command === 'devices' && input.length === 1) {
      return config.awayName === undefined ? store.devices() : store.devicesByAddress()
    }
    if (command === 'import') {
      if (!config.publishedDir) throw new ControlError(503, 'photos-unavailable')
      if (importing) throw new ControlError(409, 'import-in-progress')
      importing = importPhotos(input.slice(1), uploads.convert, (...prepared) => {
        if (reconciling) throw new ControlError(503, 'photo-checking')
        if (stopped.signal.aborted) throw new ControlError(503, 'try-again')
        // Report the failed publish to the operator while the server reconciles.
        return transaction(() => photos.importPhoto(...prepared), { waitForPublish: false })
      }).finally(() => { importing = null })
      return importing
    }
    if (command === 'immich-decided') {
      if (reconciling) throw new ControlError(503, 'photo-checking')
      const lists = readDecidedLists(input.slice(1))
      return transaction(() => review.decided(lists))
    }
    if (command === 'photo-dates' && input.length === 2) {
      photoReady()
      if (!config.publishedDir) throw new ControlError(503, 'photos-unavailable')
      const list = readDateList(argument)
      return transaction(() => photos.fillDates(list))
    }
    if (command === 'immich-key') {
      if (keyChanging) throw new ControlError(409, 'immich-key-in-progress')
      if (input.length === 2 && input[1] === 'remove') {
        keyChanging = (async () => {
          discardFile(join(config.state, 'immich-key'))
          syncDirectory(config.state)
          await review.setClient(null)
          return { configured: false }
        })().finally(() => { keyChanging = null })
        return keyChanging
      }
      if (input.length === 3 && input[1] === 'set' && typeof input[2] === 'string') {
        if (!immichConfig) throw new ControlError(409, 'immich-not-configured')
        let validKey
        try { validKey = parseKey(input[2]) } catch {
          throw new ControlError(400, 'invalid-immich-key')
        }
        keyChanging = (async () => {
          const candidate = createImmichClient({ ...immichConfig, key: validKey, limits: immichLimits })
          let info
          try {
            info = await candidate.checkKey({ signal: stopped.signal })
          } catch (err) {
            await candidate.close()
            if (stopped.signal.aborted) throw new ControlError(503, 'try-again')
            if (err instanceof ImmichError) {
              const status = (err.code === 'key-refused' || err.code === 'key-permissions') ? 403 : 503
              throw new ControlError(status, err.code)
            }
            throw new ControlError(503, 'unreachable')
          }
          if (stopped.signal.aborted) {
            await candidate.close()
            throw new ControlError(503, 'try-again')
          }
          try {
            atomicPhotoFile(config.state, 'immich-key', Buffer.from(validKey, 'utf8'), {
              permissions: 0o600, uid: uid()
            })
          } catch {
            await candidate.close()
            throw new ControlError(500, 'cannot-write-immich-key')
          }
          await review.setClient(candidate)
          return { configured: true, version: info.version, permissions: info.permissions }
        })().finally(() => { keyChanging = null })
        return keyChanging
      }
      throw new ControlError(400, 'invalid-command')
    }
    return transaction(() => {
      if (command === 'confirm' && input.length === 2 && typeof argument === 'string' && /^\d{4}$/.test(argument)) {
        return store.hostConfirm(argument)
      }
      if ((command === 'first-owner' && input.length === 1) ||
          (command === 'replace-owner' && input.length === 2 && typeof argument === 'string')) {
        const { secret, expires } = store.hostInvite(command, argument)
        return { link: inviteLink(secret), expires }
      }
      throw new ControlError(400, 'invalid-command')
    })
  }

  try {
    checkStartup('invalid-state-directory', () => verifyState(config.state))
    const initialKey = readImmichKey(config.state, report)
    db = new DatabaseSync(join(config.state, 'control.sqlite'))
    // On a Mac only a full sync survives a power cut.
    db.exec('PRAGMA fullfsync = ON; PRAGMA secure_delete = ON; PRAGMA locking_mode = EXCLUSIVE')
    movePhotos(db, photoCheckpoint)
    db.exec('PRAGMA foreign_keys = ON; BEGIN EXCLUSIVE')
    for (const name of readdirSync(config.state)) {
      if (/^\.immich-key\.[0-9a-f]{16}\.tmp$/.test(name)) discardFile(join(config.state, name))
    }
    store = deviceStore(db, now)
    let settings
    photos = checkStartup('invalid-photo-storage', () => photoStore(db, config, now, photoCheckpoint, {
      readSettings: time => settings.forManifest(time), maxPhotos, ran,
      photoGone: id => gamePhotos.forget(id)
    }))
    settings = settingsStore(db, config, now, {
      markChanged: () => photos.markChanged(),
      isPublished: (active, time) => !reconciling && photos.isSettingsPublished(active, time)
    })
    const albums = albumStore(db, now, photos)
    tv = createTvClient(config, { now, report, ...tvOptions })
    games = createGames(gamesConfig ?? {}, { now, report, ...gamesOptions })
    const logEvent = db.prepare('INSERT INTO events(actor, action, created) VALUES (?, ?, ?)')
    const loggedStep = (action, check) => (data, identity) => {
      const prepared = check(data, identity.id)
      logEvent.run(identity.id, action, now())
      return prepared
    }
    uploads = checkStartup('invalid-upload-storage', () => photoUploads(config, {
      convertPhoto, convertGamePhoto, availableBytes, checkpoint: uploadCheckpoint
    }))
    review = reviewStore(db, {
      clock: reviewClock ?? now,
      convert: uploads.convert ?? null,
      workDir: uploads.work,
      hasFreeSpace: uploads.hasFreeSpace,
      mayApprove: id => typeof id === 'string' && store.mayNow(id, 'photos'),
      transaction: reviewTransaction,
      reconciled,
      addPhoto: photos.addPhoto,
      photoStatus: photos.photoStatus,
      client: null,
      background: Boolean(initial),
      report,
      checkpoint: reviewCheckpoint ?? null
    })
    gamePhotos = gamePhotoStore(db, config, {
      now, photoStatus: photos.photoStatus, photoFile: photos.photoFile, photoPath: photos.photoPath,
      convert: uploads.convertForGames, hasFreeSpace: uploads.hasFreeSpace,
      report, checkpoint: gamePhotoCheckpoint
    })
    const requirePublished = () => {
      if (!config.publishedDir) throw new ControlError(503, 'photos-unavailable')
    }
    function listPhotos(identity) {
      const result = photos.listPhotos(identity)
      if (!can(identity, 'photos')) return withAlbumsToSee(result)
      const playable = new Set(result.shown.filter(photo => !photo.fileMissing).map(photo => photo.id))
      const { choice, albums: albumList } = albums.list(playable)
      const states = albums.photoStates(playable)
      const marks = gamePhotos.enabled ? gamePhotos.marks() : null
      const takenYears = gamePhotos.enabled ? gamePhotos.takenYears() : null
      const withAlbums = items => items.map(photo => {
        const state = states.get(photo.id)
        return {
          ...photo, albums: state?.albums ?? [], plays: state?.plays ?? false,
          ...(marks && { game: marks.get(photo.id) ?? null, takenYear: takenYears.get(photo.id) ?? null })
        }
      })
      return {
        ...result,
        shown: withAlbums(result.shown),
        hidden: withAlbums(result.hidden),
        choice,
        albums: albumList,
        ...(gamePhotos.behind() && { gamesBehind: true })
      }
    }
    // Whoever doesn't change photos may look at the albums, as far as they see their photos: an album is there with the
    // photos in this list, and one without any isn't there at all. So nobody hears that something is hidden.
    function withAlbumsToSee(result) {
      const { choice, albums: all } = albums.list()
      const states = albums.photoStates()
      const shown = result.shown.map(photo => ({ ...photo, albums: states.get(photo.id)?.albums ?? [] }))
      const count = id => shown.filter(photo => photo.albums.includes(id)).length
      return {
        ...result, shown,
        albums: all.map(({ id, name, onTv }) => ({ id, name, photos: count(id), onTv: onTv && choice.mode === 'albums' }))
          .filter(album => album.photos)
      }
    }
    // What's on the TV now, what plays and how fast. Which albums play is for whoever may see the albums.
    function readNow(identity) {
      const { mode, albums: names } = albums.playing()
      return {
        ...photos.onTvNow(identity),
        plays: {
          mode, count: photos.playingCount(),
          ...(can(identity, 'photos') && { albums: names })
        },
        seconds: settings.forManifest().seconds
      }
    }
    Object.assign(store, {
      listPhotos, readNow, visiblePhoto: photos.visiblePhoto,
      photoBytes: photos.photoBytes, changePhoto: photos.changePhoto, changePhotos: photos.changePhotos,
      removePhotos: photos.removePhotos, turnPhoto: photos.turnPhoto, setTaken: photos.setTaken, confirmPhotoResult: photos.confirmPhotoResult,
      uploadPhoto: photos.uploadPhoto, uploadReceipt: photos.uploadReceipt,
      useInGames: gamePhotos.use, stopUsingInGames: gamePhotos.stopUsing,
      listAlbums: () => { requirePublished(); return albums.list() },
      createAlbum: name => { requirePublished(); return albums.create(name) },
      renameAlbum: (id, version, name) => { requirePublished(); return albums.rename(id, version, name) },
      removeAlbum: (id, version, options) => { requirePublished(); return albums.remove(id, version, options) },
      changeAlbumPhotos: (id, options) => { requirePublished(); return albums.changePhotos(id, options) },
      chooseTv: (version, mode, ids, options) => { requirePublished(); return albums.choose(version, mode, ids, options) },
      reviewOverview: review.overview,
      listReviewSkipped: review.listSkipped,
      approveReview: review.approve,
      skipReview: review.skip,
      backReview: review.back,
      checkReview: review.checkNow,
      visibleReview: review.visible,
      readSettings: settings.readSettings, setSpeed: settings.setSpeed, setTheme: settings.setTheme, setDates: settings.setDates,
      setMessage: settings.setMessage, clearMessage: settings.clearMessage,
      prepareTvOpen: loggedStep('tv-open', tv.prepareOpen),
      prepareTvReturn: loggedStep('tv-return', tv.prepareReturn),
      prepareTvGame: loggedStep('tv-game', tv.prepareGame),
      prepareTvGo: loggedStep('tv-go', tv.prepareGo),
      prepareTvKey: tv.prepareKey, // Not kept in the log: it would be mostly volume.
      prepareTvPause: loggedStep('tv-pause', tv.preparePause),
      prepareTvResume: loggedStep('tv-resume', tv.prepareResume),
      // The request is logged once it goes to the TV (photos.showOnTv), not when it is refused.
      prepareTvShow(data, identity) {
        const { photo } = tv.prepareShow(data)
        const why = photos.showRefusal(photo, identity)
        return why ? { refused: why } : { photo }
      },
      showOnTv(id, identity) {
        photoReady()
        return transaction(() => photos.showOnTv(id, identity))
      },
      tvShowing: () => photos.showing(),
      prepareGamesGo: loggedStep('games-tv-go', tv.prepareGamesGo),
      prepareGames: (command, data, identity) =>
        loggedStep('games-' + command, value => games.prepare(command, value))(data, identity),
      prepareFar: (command, data, identity) =>
        loggedStep('games-far-' + command, value => games.prepareFar(command, value))(data, identity),
      prepareFarLink: data => games.prepareFar('link', data), // Read again and again while it's open.
      prepareGamesPass: data => games.prepare('pass', data) // Not kept in the log: a guest's code asks for a new one all evening.
    })
    db.exec('COMMIT')
    try {
      photos.finish({ starting: true })
    } catch (error) {
      if (!photos.renamed) throw new StartupError('photo-publish-failed')
      await reconcile()
    }
    gamePhotos.start()
    photoTimer = setInterval(() => {
      gamePhotos.maintain()
      if (reconciling) return
      if (photos.keptTimeDue()) {
        try { void Promise.resolve(transaction(() => photos.countKeptTime())).catch(() => {}) } catch { /* The next look retries. */ }
        return
      }
      if (!photos.needsMaintenance()) return
      photos.begin()
      try { photos.finish() } catch { void reconcile() }
    }, 1_000)
    // The exclusive database lock outlives the socket. A leftover socket can
    // only belong to a stopped instance once this process holds the lock.
    try {
      const leftover = lstatSync(path)
      if (!leftover.isSocket() || leftover.uid !== uid()) throw new StartupError('invalid-control-socket')
      unlinkSync(path)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    admin = await listenAdmin(path, command, report)
    if (initial) {
      let pem = readTLS(config)
      const memory = changeMemory()
      const shared = {
        memory, store, transaction, now, report, beforeReply, routes, photoReady, limits: rateLimits(now),
        readUpload: uploads.read, reviewPicture: review.picture, tv, games,
        async turnedPhoto(id, version, to, signal) {
          const { quarters, original } = photos.planTurn(id, version, to)
          return { quarters, ...(quarters && await uploads.turn(original, quarters, signal)) }
        }
      }
      const awayName = usableAwayName(config, initial, report)
      const one = usableDoors(config, report)
      const atHome = peer => peerInSubnet(initial.address, initial.netmask, peer)
      const byTailscale = peer => peer === one.address // Tailscale hands its callers on, so all of them come as this Mac itself.
      const gamesOrigin = one && gamesConfig ? new URL(buildGuestUrl(gamesConfig.gamesHost)).origin : null
      const oneAddress = () => one ? origin.origin : null

      // Opens one of the doors that were handed over. Null when it's not there or not what it should be.
      async function openDoor(where, expected, listener, closeIt, problem) {
        const broken = () => report(problem)
        try {
          if (!where) throw Error('no-door')
          listener.listen(where)
          await once(listener, 'listening')
          if ('fd' in where && listener.address().address !== expected) throw Error('wrong-address')
          listener.on('error', broken)
          doors.push({ close: closeIt, useCertificate: tls => listener.setSecureContext?.(tls) })
          return listener.address().port
        } catch (error) {
          await closeIt()
          // The home address changed since the doors were opened. The next start opens them on the new one.
          if (error.message === 'wrong-address' && expected === initial.address) throw new StartupError('controlAddressChanged')
          broken()
          return null
        }
      }

      async function openPage(where, expected, options, problem) {
        let doorOrigin = null
        const doorSockets = new Set()
        const listener = controlHTTP({
          ...shared, tls: validateTLS(pem, config.name), getOrigin: () => doorOrigin, sockets: doorSockets, address: oneAddress,
          strict: true, connectTo: gamesOrigin ? [gamesOrigin] : [], askedFrom: () => oldOrigin?.origin, ...options
        })
        const port = await openDoor(where, expected, listener, () => closeServer(listener, doorSockets), problem)
        return doorOrigin = port === null ? null : authority(config.name, port)
      }

      async function openPlain(where, expected, allowedPeer) {
        if (!where) return
        const listener = plainDoor({ name: config.name, allowedPeer, getOrigin })
        await openDoor(where, expected, listener, () => new Promise(resolve => {
          listener.close(resolve)
          listener.closeAllConnections()
        }), 'controlPlainPortUnavailable')
      }

      const newOrigin = one && await openPage(one.home, initial.address, { allowedPeer: atHome },
        'controlPort443Unavailable: the page runs on its old port. When 443 is free again, start the control job again.')
      if (newOrigin) origin = newOrigin
      server = controlHTTP({
        ...shared, tls: validateTLS(pem, config.name), getOrigin: () => oldOrigin, sockets, allowedPeer: atHome, address: oneAddress,
        otherAddress: awayName && !one ? { place: 'away', origin: () => away?.listener()?.origin ?? null } : null,
        // Before it leads to the address without a port, it looks whether that one answers.
        connectTo: one ? [newOrigin?.origin, gamesOrigin].filter(Boolean) : []
      })
      server.listen({ host: initial.address, port: config.port })
      await once(server, 'listening')
      oldOrigin = authority(config.name, server.address().port)
      if (!newOrigin) origin = oldOrigin
      if (one) {
        // Everybody over Tailscale has one address, so all of them together may have what one listener has. The home
        // address has as many of its own.
        await openPage(one.tailscale, one.address, {
          allowedPeer: byTailscale, way: 'tailscale', perPeer: socketLimit
        }, 'controlTailscaleUnavailable')
        await openPlain(one.homePlain, initial.address, atHome)
        await openPlain(one.tailscalePlain, one.address, byTailscale)
      }
      if (awayName) {
        away = followAddress({
          find: awayAddress, report,
          async open(host, broken) {
            let awayOrigin
            const awaySockets = new Set()
            const listener = controlHTTP({
              ...shared, tls: validateTLS(pem, awayName), getOrigin: () => awayOrigin, sockets: awaySockets,
              allowedPeer: inTailscaleRange, place: 'away', way: 'tailscale', address: oneAddress, otherAddress: { place: 'home', origin: getOrigin }
            })
            listener.listen({ host, port: config.port })
            await once(listener, 'listening')
            listener.on('error', broken)
            awayOrigin = authority(awayName, listener.address().port)
            return {
              origin: awayOrigin,
              close: () => closeServer(listener, awaySockets),
              // A certificate without this name closes the address. It's tried again with the next one.
              useCertificate() {
                try { listener.setSecureContext(validateTLS(pem, awayName)) } catch { broken() }
              }
            }
          }
        })
        await away.check()
      }
      let warned = false
      timer = setInterval(() => {
        let current
        try { current = address(config.interface) } catch { current = null }
        if (current?.address !== initial.address || current.netmask !== initial.netmask) {
          clearInterval(timer)
          report('controlAddressChanged')
          void close().then(onAddressChange)
          return
        }
        try {
          const next = readTLS(config)
          if (!next.equals(pem)) {
            const tls = validateTLS(next, config.name)
            server.setSecureContext(tls)
            for (const door of doors) door.useCertificate(tls)
            pem = next
            away?.listener()?.useCertificate()
            report('controlTLSReloaded')
          }
          warned = false
        } catch {
          if (!warned) report('controlTLSRetained')
          warned = true
        }
        void away?.check()
      }, 1_000)
    }
    if (immichConfig && initialKey) {
      review.setClient(createImmichClient({ ...immichConfig, key: initialKey, limits: immichLimits }))
    }
    warming = photos.warmUp(stopped.signal, warmUpStep)
    void warming.catch(() => {})
    return {
      close, origin: origin.origin, oldOrigin: oldOrigin?.origin ?? null, port: server?.address().port ?? null, socket: path,
      awayOrigin: () => away?.listener()?.origin.origin ?? null
    }
  } catch (error) {
    await close()
    throw error
  } finally {
    process.umask(previousMask)
  }
}
