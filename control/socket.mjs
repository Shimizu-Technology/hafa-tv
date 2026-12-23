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
      if (bytes.length + chunk.length > 1024) socket.destroy()
      else bytes = Buffer.concat([bytes, chunk])
    })
    socket.on('end', async () => {
      socket.setTimeout(0)
      let result
      try {
        let input
        try { input = JSON.parse(bytes.toString('utf8')) } catch {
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
  if (args[0] !== 'import') socket.setTimeout(5_000, () => socket.destroy(Error('command-timeout')))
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
