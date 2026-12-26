// Does the firewall hold the account that runs this? It calls itself on this computer, by TCP and by UDP. Nothing goes out
// to a network. far-run.sh runs it before the rule is in, when both must be "open", and after, when both must be "shut".
// "unknown" is when it couldn't even try.

import { createSocket } from 'node:dgram'
import { createConnection, createServer } from 'node:net'

const HERE = '127.0.0.1'
const WAIT_MS = 700

const answer = (start, end) => new Promise(resolve => {
  let timer = null
  const say = what => {
    clearTimeout(timer)
    end()
    resolve(what)
  }
  start(say, () => { timer = setTimeout(say, WAIT_MS, 'shut') })
})

export function tcp() {
  const server = createServer(socket => socket.destroy())
  let call = null
  return answer((say, go) => {
    server.on('error', () => say('unknown'))
    server.listen(0, HERE, () => {
      go()
      call = createConnection(server.address().port, HERE)
      call.on('connect', () => say('open'))
      call.on('error', () => {}) // Refused is shut too.
    })
  }, () => {
    call?.destroy()
    server.close(() => {})
  })
}

export function udp() {
  const socket = createSocket('udp4')
  return answer((say, go) => {
    socket.on('error', () => say('unknown'))
    socket.on('message', () => say('open'))
    socket.bind(0, HERE, () => {
      go()
      socket.send('x', socket.address().port, HERE, () => {})
    })
  }, () => socket.close())
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  console.log((await Promise.all([tcp(), udp()])).join(' '))
}
