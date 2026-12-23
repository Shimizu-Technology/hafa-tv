import { X509Certificate, createPrivateKey } from 'node:crypto'
import { once } from 'node:events'
import { constants, openSync, fstatSync, lstatSync, readFileSync, closeSync, mkdirSync, unlinkSync } from 'node:fs'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createSecureContext } from 'node:tls'
import { ControlError, deviceStore } from './devices.mjs'
import { controlHTTP } from './http.mjs'
import { listenAdmin } from './socket.mjs'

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

function closeServer(server, sockets) {
  if (!server?.listening) return Promise.resolve()
  return new Promise(resolve => {
    server.close(resolve)
    for (const socket of sockets) socket.destroy()
  })
}

export async function startControl(config, {
  now = Date.now, report = () => {}, beforeReply, address = localAddress, onAddressChange = () => {}, routes
} = {}) {
  const path = socketPath(config.state)
  const initial = config.private ? null : address(config.interface)
  let origin = authority(config.name, config.port)
  const getOrigin = () => origin
  const inviteLink = raw => new URL(`/join#${raw}`, origin).href
  const previousMask = process.umask(0o077)
  const sockets = new Set()
  let db, server, admin, timer, store, closing

  async function close() {
    if (closing) return closing
    closing = (async () => {
      clearInterval(timer)
      await Promise.all([closeServer(server, sockets), admin?.close()])
      db?.close()
    })()
    return closing
  }

  function transaction(job) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = job()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function command(input) {
    if (!store) throw new ControlError(503, 'try-again')
    const [command, argument] = Array.isArray(input) ? input : []
    if (command === 'devices' && input.length === 1) return store.devices()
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
    db = new DatabaseSync(join(config.state, 'control.sqlite'))
    db.exec('PRAGMA foreign_keys = ON; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE')
    store = deviceStore(db, now)
    db.exec('COMMIT')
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
      server = controlHTTP({
        tls: validateTLS(pem, config.name), getOrigin, allowedPeer: peer => peerInSubnet(initial.address, initial.netmask, peer),
        store, transaction, now, report, beforeReply, sockets, routes
      })
      server.listen({ host: initial.address, port: config.port })
      await once(server, 'listening')
      origin = authority(config.name, server.address().port)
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
            server.setSecureContext(validateTLS(next, config.name))
            pem = next
            report('controlTLSReloaded')
          }
          warned = false
        } catch {
          if (!warned) report('controlTLSRetained')
          warned = true
        }
      }, 1_000)
    }
    return { close, origin: origin.origin, port: server?.address().port ?? null, socket: path }
  } catch (error) {
    await close()
    throw error
  } finally {
    process.umask(previousMask)
  }
}
