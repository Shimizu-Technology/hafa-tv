// The real game server on this computer alone, with made-up people: a throwaway certificate, port 0,
// and a stand-in for the TV service on the other end of the private socket. Nothing here can reach a
// network: everything is on the loopback interface.
//
//   const server = await startServer({ moduleDirs, random, onChange })
//   server.phoneUrl, server.tvUrl, server.guestPort, server.screenPort, server.room(), server.hub
//   await server.openTv(), await server.matchTv()    what the TV service does before and after the TV signs in
//   server.daemon                                    what the game server told the TV service
//   photosDir                                        a folder with made-up photos (photos.mjs), for the games that need some
//   server.control('/start', {...})                  the control page's private socket
//   server.reports                                   what the server had to say (a rule that threw, a dropped stream)
//   await server.close()

import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { startGames } from '../server.mjs'

export const HOST = 'games.example.test'
export const TV_ADDRESS = '127.0.0.9'

export const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function until(check, what, timeoutMs = 10_000) {
  for (const end = Date.now() + timeoutMs; ;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`Waited ${timeoutMs / 1000} s for ${what}`)
    await pause(40)
  }
}

// Gets a helper ready that wakes this process `ms` after it was stopped, and resolves with stop(). That one stops
// the whole process, the server and everything around it, the way a very busy computer does, and returns how
// long that was. The browsers go on. The helper looks for 30 s at most, so nothing is left behind.
export async function readyToStop(ms) {
  const helper = spawn('/bin/sh', ['-c', `
    pid=$1; tries=0; echo ready
    until ps -o state= -p "$pid" | grep -q T; do
      tries=$((tries + 1)); [ $tries -gt 600 ] && exit; sleep 0.05
    done
    sleep "$2"; kill -CONT "$pid"`, 'sh', String(process.pid), String(ms / 1_000)], { stdio: ['ignore', 'pipe', 'ignore'] })
  await once(helper.stdout, 'data')
  return function stop() {
    const since = performance.now()
    process.kill(process.pid, 'SIGSTOP')
    // The signal may land a moment later, and it has to be here.
    while (performance.now() - since < ms / 2 && performance.now() - since < 1_000) { /* wait */ }
    return performance.now() - since
  }
}

export function makeCertificate(dir) {
  mkdirSync(dir, { mode: 0o750 })
  const config = join(dir, 'openssl.cnf')
  writeFileSync(config, `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=${HOST}\n[ext]\nsubjectAltName=DNS:${HOST}\n`)
  const [cert, key] = [join(dir, 'cert.pem'), join(dir, 'key.pem')]
  execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1', '-out', cert, '-keyout', key], { stdio: 'ignore' })
  writeFileSync(join(dir, 'identity.pem'), Buffer.concat([readFileSync(cert), readFileSync(key)]))
  chmodSync(join(dir, 'identity.pem'), 0o640)
  chmodSync(dir, 0o750)
  return dir
}

// The TV service's end of games.sock: it says when a TV may sign in and when it has.
async function startDaemon(dir) {
  mkdirSync(dir, { mode: 0o750 })
  chmodSync(dir, 0o750)
  const path = join(dir, 'games.sock')
  const messages = []
  let socket = null
  const server = createServer(next => {
    socket = next
    let text = ''
    next.on('error', () => next.destroy())
    next.on('data', chunk => {
      text += chunk
      const lines = text.split('\n')
      text = lines.pop()
      messages.push(...lines.map(line => JSON.parse(line)))
    })
  })
  server.listen(path)
  await once(server, 'listening')
  chmodSync(path, 0o660)
  return {
    path,
    messages,
    connected: () => socket !== null,
    send: message => socket.write(`${JSON.stringify(message)}\n`),
    close: () => new Promise(resolve => {
      socket?.destroy()
      server.close(resolve)
    }),
  }
}

export async function startServer({ moduleDirs, random, photosDir, cameraDir, nobodyMs, onChange = () => {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hafa-try-'))
  const reports = []
  let daemon = null
  let games = null

  async function close() {
    await games?.close()
    await daemon?.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }

  try {
    daemon = await startDaemon(join(root, 'socket'))
    const controlDir = join(root, 'control')
    mkdirSync(controlDir, { mode: 0o750 })
    chmodSync(controlDir, 0o750)
    const loopback = Object.keys(networkInterfaces()).find(name => networkInterfaces()[name].some(entry => entry.address === '127.0.0.1'))
    games = await startGames({
      screen: 'tv',
      name: HOST,
      interface: loopback,
      tlsDirectory: makeCertificate(join(root, 'tls')),
      tlsUid: process.geteuid(),
      tlsGid: process.getegid(),
      socketPath: daemon.path,
      controlDir,
      ...(photosDir ? { photosDir, photosUid: process.geteuid(), photosGid: process.getegid() } : {}),
      ...(cameraDir ? { cameraDir } : {}),
      guestPort: 0,
      screenPort: 0,
    }, {
      moduleDirs,
      showsHidden: true,
      ...(cameraDir ? { sharedPeer: '192.0.2.1' } : {}), // All phones here have one address, and yet they're at home.
      ...(random ? { random } : {}),
      ...(nobodyMs ? { nobodyMs } : {}),
      report: event => reports.push(event),
      socketReconnectMs: 25,
      watchIntervalMs: 0,
    })
    await until(daemon.connected, 'the game server to find its socket')
  } catch (error) {
    await close()
    throw error
  }

  const attempt = randomBytes(16).toString('hex')
  return {
    hub: games.hub,
    room: () => games.hub.getRoom(),
    phoneUrl: `${games.origin}/`,
    tvUrl: `${games.screenOrigin}/`,
    guestPort: games.guestPort,
    screenPort: games.screenPort,
    daemon,
    reports,
    close,
    readyToStop,
    // What the control page's server says over its private socket: { status, text }.
    control: (path, body) => new Promise((resolve, reject) => {
      const json = body && JSON.stringify(body)
      const call = request({
        socketPath: join(root, 'control', 'control.sock'), path, method: body ? 'POST' : 'GET',
        headers: json ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) } : {},
      }, answer => {
        let text = ''
        answer.on('data', chunk => { text += chunk })
        answer.on('end', () => resolve({ status: answer.statusCode, text }))
      })
      call.on('error', reject)
      call.end(json || undefined)
    }),
    async openTv() {
      daemon.send({ type: 'open', attempt, tv: TV_ADDRESS })
      await until(() => daemon.messages.some(message => message.type === 'armed'), 'the server to let a TV sign in')
    },
    async matchTv() {
      await until(() => daemon.messages.some(message => message.type === 'shown'), 'the TV page to sign in', 25_000)
      daemon.send({ type: 'matched', attempt })
      const room = await until(() => games.hub.getRoom(), 'the room')
      // Told of every change before anybody is sent anything about it.
      const dispatch = room.dispatch
      room.dispatch = (...args) => {
        const before = room.getState()
        const result = dispatch(...args)
        onChange({ before, after: result.state, command: args[0], result })
        return result
      }
      const tick = room.tick
      room.tick = (now, chance) => {
        const before = room.getState()
        const result = tick(now, chance)
        onChange({ before, after: result.state, command: { type: 'tick' }, result })
        return result
      }
      return room
    },
  }
}
