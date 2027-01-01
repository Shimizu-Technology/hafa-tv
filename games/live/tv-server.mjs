// For tests and measurements: the real server in TV mode on port 0, with a made-up daemon that lets the TV in.
//
//   const tv = await startTvServer()
//   tv.games        what startGames returned       tv.matched()   the daemon says the screen is really the page
//   tv.sign(event)  the TV page's signed message, from Node, when there's no browser
//   await tv.close()

import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { Agent, request } from 'node:https'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { SAMPLES_DIR } from '../modules.mjs'
import { startGames } from '../server.mjs'

export const HOST = 'games.example.test'
const ATTEMPT = '11111111111111111111111111111111'

function makeTls(dir) {
  mkdirSync(dir, { mode: 0o750 })
  writeFileSync(join(dir, 'openssl.cnf'),
    `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=${HOST}\n[ext]\nsubjectAltName=DNS:${HOST}\n`)
  execFileSync('openssl', ['req', '-config', join(dir, 'openssl.cnf'), '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
    '-out', join(dir, 'cert.pem'), '-keyout', join(dir, 'key.pem')], { stdio: 'ignore' })
  writeFileSync(join(dir, 'identity.pem'), Buffer.concat(['cert.pem', 'key.pem'].map(name => readFileSync(join(dir, name)))), { mode: 0o640 })
  chmodSync(join(dir, 'identity.pem'), 0o640)
  chmodSync(dir, 0o750)
}

export async function until(check, what, timeoutMs = 30_000) { // Only against hanging.
  for (const end = Date.now() + timeoutMs; Date.now() < end; await delay(15)) if (check()) return
  throw new Error(`Waited for ${what}`)
}

// Host and origin are the made-up name, and the connection goes to this machine, `at` one of its addresses.
// `raw` is a body as it is, in place of JSON.
export function call(origin, path, { method = 'POST', body, raw, headers = {}, agent, at = '127.0.0.1' } = {}) {
  const bytes = raw ?? (body === undefined ? undefined : Buffer.from(JSON.stringify(body)))
  const { host, port } = new URL(origin)
  return new Promise((resolve, reject) => {
    const req = request({
      host: at, port, path, method, agent, rejectUnauthorized: false,
      headers: { Host: host, ...(method === 'POST' ? { Origin: origin } : {}), ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}), ...headers },
    }, res => {
      if (/event-stream/.test(res.headers['content-type'])) return resolve(res)
      const chunks = []
      res.on('data', chunk => chunks.push(chunk)).on('end', () => {
        const bytes = Buffer.concat(chunks)
        let data = null
        try { data = JSON.parse(bytes) } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, data, bytes })
      })
    })
    req.on('error', reject)
    req.end(bytes)
  })
}

export async function startTvServer({ report = () => {}, moduleDirs = [SAMPLES_DIR], config = {}, options = {}, tv = '127.0.0.1' } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'hl-'))
  makeTls(join(top, 'tls'))
  mkdirSync(join(top, 's'), { mode: 0o750 })
  const socketPath = join(top, 's', 'games.sock')
  const said = []
  let daemon = null
  const server = createServer(socket => {
    daemon = socket
    socket.on('error', () => {})
    socket.on('data', chunk => said.push(...String(chunk).split('\n').filter(Boolean).map(line => JSON.parse(line))))
  })
  server.listen(socketPath)
  await once(server, 'listening')
  chmodSync(socketPath, 0o660)
  const games = await startGames({
    screen: 'tv', name: HOST, interface: process.platform === 'darwin' ? 'lo0' : 'lo', tlsDirectory: join(top, 'tls'),
    tlsUid: process.geteuid(), tlsGid: process.getegid(), socketPath, guestPort: 0, screenPort: 0, ...config,
  }, { allowedPeer: peer => peer === '127.0.0.1', moduleDirs, socketReconnectMs: 25, watchIntervalMs: 0, report, ...options })
  await until(() => daemon, 'the daemon')
  const tell = message => daemon.write(`${JSON.stringify({ attempt: ATTEMPT, ...message })}\n`)
  tell({ type: 'open', tv })
  await until(() => said.some(({ type }) => type === 'armed'), 'armed')

  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const agent = new Agent({ keepAlive: true, maxSockets: 4 })
  let session = null
  return {
    games, said,
    tell, // Anything else the daemon says, also about another attempt.
    matched: () => tell({ type: 'matched' }),
    async sign(event) {
      session ??= (await call(games.screenOrigin, '/begin', { body: null, agent })).data
      const signature = sign('sha256', Buffer.from(JSON.stringify([games.screenOrigin, session.id, session.challenge, event])),
        { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')
      const key = event === 'focus' ? publicKey.export({ format: 'der', type: 'spki' }).toString('base64') : null
      const reply = await call(games.screenOrigin, '/event', { body: [event, key, signature], agent })
      if (reply.data) session.challenge = reply.data.challenge
      return reply
    },
    async close() {
      agent.destroy()
      await games.close()
      daemon?.destroy()
      await new Promise(resolve => server.close(resolve))
      rmSync(top, { recursive: true, force: true })
    },
  }
}
