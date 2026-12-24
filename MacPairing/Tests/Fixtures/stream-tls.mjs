// macOS only. Compile a disposable copy whose only allowed destination is
// this loopback server. Never add test addresses to the app's allowlist.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const cwd = await mkdtemp(join(tmpdir(), 'htv-stream-'))
const run = (bin, args, timeout = 90000) => promisify(execFile)(bin, args, { cwd, timeout })
const source = new URL('../../Sources/HafaTVPairing/', import.meta.url)
let server
try {
  await run('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=synthetic.invalid', '-keyout', 'key.pem', '-out', 'leaf.pem'])
  const cert = await readFile(join(cwd, 'leaf.pem'))
  await writeFile(join(cwd, 'leaf.der'), new X509Certificate(cert).raw)
  const calls = []
  server = createServer({ cert, key: await readFile(join(cwd, 'key.pem')) }, (req, res) => {
    calls.push([req.method, req.url, Boolean(req.headers.auth)])
    if (req.url === '/key_command/') {
      let text = ''
      req.on('data', chunk => { text += chunk })
      req.on('end', () => {
        const { CODESET, CODE } = JSON.parse(text).KEYLIST[0]
        const key = CODESET + '/' + CODE
        calls.at(-1).push(key)
        if (key === '7/1') {
          res.statusCode = 404
          return res.end('{}')
        }
        if (key === '4/15') return req.socket.destroy() // Heard, and then the connection is gone.
        if (key === '4/0') return // Never answers.
        res.end(JSON.stringify({ STATUS: { RESULT: 'SUCCESS' } }))
      })
      return
    }
    req.resume()
    res.end(JSON.stringify({ STATUS: { RESULT: 'SUCCESS' }, ITEM: {
      VALUE: { MODEL_NAME: 'V655-G9', SERIAL_NUMBER: 'synthetic-A', VERSION: 'fixture-fw' }
    } }))
  })
  const files = (await readdir(source)).filter(f => f.endsWith('.swift'))
  for (const file of files) {
    let text = await readFile(new URL(file, source), 'utf8')
    if (file === 'VizioTransport.swift') {
      const start = text.indexOf('guard let ip = IPv4Address(address)')
      const end = text.indexOf('self.address = address', start)
      assert.ok(start > 0 && end > start)
      text = text.slice(0, start) + 'guard ["127.0.0.1", "10.254.253.252"].contains(address) else { throw PairingFailure.unavailable }\n        ' + text.slice(end)
      // Inject the race only at the I/O boundary in this disposable copy.
      // Both cancellation and a rejected pin must reach the real exchange catch.
      const read = 'let (stream, response) = try await session.bytes(for: request, delegate: peer)'
      assert.ok(text.includes(read))
      text = text.replace(read, `if request.url?.path == NativeAppLaunch.currentAppPath {
            var rotated = leafSHA256
            rotated[0] ^= 1
            precondition(!peer.evaluatePin(host: "127.0.0.1", port: peer.endpoint.selected.port, digest: rotated))
            withUnsafeCurrentTask { $0?.cancel() }
            try Task.checkCancellation()
        }
        ${read}`)
    }
    await writeFile(join(cwd, file), text)
  }
  await writeFile(join(cwd, 'StreamTLS.swift'), await readFile(new URL('StreamTLS.swift', import.meta.url)))
  await run('swiftc', ['-parse-as-library', '-swift-version', '6', '-package-name', 'HafaTVPairing',
    '-whole-module-optimization', ...files, 'StreamTLS.swift', '-o', 'probe'])
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  await run('./probe', [String(server.address().port)], 30000)
  assert.deepEqual(calls, [
    ['GET', '/state/device/deviceinfo', false],
    ['PUT', '/app/launch', true],
    ['GET', '/state/device/deviceinfo', false],
    ['GET', '/state/device/deviceinfo', true],
    ...['5/1', '7/1', '4/15', '4/0', '5/4'].map(key => ['PUT', '/key_command/', true, key]) // Each once.
  ])
  calls.length = 0
  await run('./probe', [String(server.address().port), '10.254.253.252'], 30000)
  assert.deepEqual(calls, [
    ['GET', '/state/device/deviceinfo', false],
    ['PUT', '/app/launch', true]
  ])
  console.log('Observed leaf, verified identity, launched once, pressed each key once, told a refused connection apart and refused wrong pin even during cancellation')
} finally {
  server?.close()
  server?.closeAllConnections()
  await rm(cwd, { recursive: true, force: true })
}
