import { once } from 'node:events'
import { chmodSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { ControlError } from './devices.mjs'

export async function listenAdmin(path, command, report) {
  const clients = new Set()
  const server = createServer({ allowHalfOpen: true }, socket => {
    clients.add(socket)
    socket.on('close', () => clients.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(5_000, () => socket.destroy())
    let bytes = Buffer.alloc(0)
    socket.on('data', chunk => {
      if (bytes.length + chunk.length > 8192) socket.destroy()
      else bytes = Buffer.concat([bytes, chunk])
    })
    socket.on('end', async () => {
      socket.setTimeout(0)
      let result
      try {
        let input
        try {
          const text = bytes.toString('utf8')
          bytes.fill(0)
          input = JSON.parse(text)
        } catch {
          bytes.fill(0)
          throw new ControlError(400, 'invalid-command')
        }
        result = { data: await command(input) }
      } catch (error) {
        if (!(error instanceof ControlError)) report('controlCommandFailed')
        result = { error: error instanceof ControlError ? error.message : 'try-again' }
      }
      socket.end(JSON.stringify(result))
    })
  })
  server.listen(path)
  await once(server, 'listening')
  function close() {
    for (const socket of clients) socket.destroy()
    return new Promise(resolve => server.close(resolve))
  }
  try {
    chmodSync(path, 0o600)
  } catch (error) {
    await close()
    throw error
  }
  return { close }
}

export async function adminCommand(path, args) {
  const socket = createConnection(path)
  const timeoutMs = ['import', 'photo-dates'].includes(args[0]) ? 0 : args[0] === 'immich-key' ? 15_000 : 5_000
  if (timeoutMs) socket.setTimeout(timeoutMs, () => socket.destroy(Error('command-timeout')))
  try {
    await once(socket, 'connect')
    socket.end(JSON.stringify(args))
    const chunks = []
    for await (const chunk of socket) chunks.push(chunk)
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally {
    socket.destroy()
  }
}
