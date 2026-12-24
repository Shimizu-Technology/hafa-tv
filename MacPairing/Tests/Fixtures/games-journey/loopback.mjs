// The real servers listen on fixed ports of the Mac's own address and know the TV and the phones by
// theirs. Here all of that is 127.0.0.1: each fixed port becomes a free one, which the browser is told
// about, and a connection gets the address the server expects on that port. Nothing else is changed.

import net from 'node:net'
import { once } from 'node:events'

export async function freePorts(wanted) {
  const servers = wanted.map(() => net.createServer().listen(0, '127.0.0.1'))
  await Promise.all(servers.map(server => once(server, 'listening')))
  const ports = Object.fromEntries(wanted.map((port, i) => [port, servers[i].address().port]))
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
  return ports
}

// `ports` is { fixed: free }, `peers` is { fixed: 'address of who connects there' }.
export function onLoopback(ports, peers) {
  const listen = net.Server.prototype.listen
  net.Server.prototype.listen = function (...args) {
    const first = args[0]
    const port = typeof first === 'object' ? first?.port : first
    if (!Object.hasOwn(ports, port)) return listen.apply(this, args)
    const peer = peers[port]
    const as = socket => Object.defineProperty(socket, 'remoteAddress', { value: peer, configurable: true })
    this.prependListener('connection', as)
    this.prependListener('secureConnection', as)
    const address = this.address
    this.address = () => { const real = address.call(this); return real && { ...real, port } }
    const done = args.find(arg => typeof arg === 'function')
    return listen.call(this, { host: '127.0.0.1', port: ports[port] }, done)
  }
}
