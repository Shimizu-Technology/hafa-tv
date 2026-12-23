import { X509Certificate, createPrivateKey } from 'node:crypto'
import { constants, openSync, fstatSync, readFileSync, closeSync } from 'node:fs'
import { createSecureContext } from 'node:tls'

function privateFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== process.geteuid() || (stat.mode & 0o7777) !== 0o600 ||
        stat.nlink !== 1 || stat.size > 65536) throw Error()
    return readFileSync(fd)
  } finally { closeSync(fd) }
}

export function homeTLS({ NAME, CERT, KEY }, read = privateFile) {
  const cert = read(CERT), key = read(KEY)
  const leaf = new X509Certificate(cert)
  const now = Date.now()
  if (!leaf.checkHost(NAME) || !leaf.checkPrivateKey(createPrivateKey({ key, passphrase: '' })) ||
      now < Date.parse(leaf.validFrom) || now >= Date.parse(leaf.validTo)) throw Error()
  const options = { cert, key, minVersion: 'TLSv1.2' }
  createSecureContext(options)
  return options
}

// Compare the actual bytes, including intermediates. The keeper can update
// either file first. A broken pair is retried even if neither mtime advances.
export function reloadTLS(server, env, initial, report, read = privateFile) {
  let active = initial, warned = false
  return () => {
    try {
      const cert = read(env.CERT), key = read(env.KEY)
      if (!cert.equals(active.cert) || !key.equals(active.key)) {
        const next = homeTLS(env, path => path === env.CERT ? cert : key)
        server.setSecureContext(next)
        active = next
        report('tlsReloaded')
      }
      warned = false
    } catch {
      if (!warned) report('tlsRetained')
      warned = true
    }
  }
}
