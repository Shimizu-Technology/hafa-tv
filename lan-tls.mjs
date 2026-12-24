import { X509Certificate, createPrivateKey } from 'node:crypto'
import { constants, openSync, fstatSync, lstatSync, readFileSync, closeSync } from 'node:fs'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { createSecureContext } from 'node:tls'

const mode = stat => stat.mode & 0o7777

export class StartupError extends Error {}

export function checkStartup(message, check) {
  try { return check() } catch (error) {
    if (error instanceof StartupError) throw error
    throw new StartupError(message)
  }
}

export function localAddress(name) {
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

export function readTLS(config) {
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

export function validateTLS(pem, name) {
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

export function authority(name, port, error = 'invalid-control-address') {
  if (typeof name !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name) ||
      !Number.isInteger(port) || port < 0 || port > 65_535) throw new StartupError(error)
  const origin = checkStartup(error, () => new URL(`https://${name}:${port}`))
  if (origin.hostname !== name) throw new StartupError(error)
  return origin
}

export function closeServer(server, sockets) {
  if (!server?.listening) return Promise.resolve()
  return new Promise(resolve => {
    server.close(resolve)
    for (const socket of sockets) socket.destroy()
  })
}
