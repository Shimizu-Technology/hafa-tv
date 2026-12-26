// messenger.mjs as a program at Cloudflare: the page's files, and one object for the one evening there can be. It stores
// nothing and logs nothing. build.mjs puts it together. It's been run on this computer only.

import { DurableObject } from 'cloudflare:workers'
import { createMessenger, visitorOf, whoComes } from './messenger.mjs'

const whoIs = (request, env) => {
  const { origin, pathname } = new URL(request.url)
  return whoComes({
    path: pathname, isUpgrade: request.method === 'GET' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket',
    origin: request.headers.get('Origin'), own: origin, authorization: request.headers.get('Authorization'), houseKey: env.HOUSE_KEY,
  })
}

export class Messenger extends DurableObject {
  #messenger = createMessenger({ now: () => Date.now() })

  fetch(request) {
    const who = whoIs(request, this.env)
    if (who === null) return new Response(null, { status: 404 })
    const { 0: theirs, 1: ours } = new WebSocketPair()
    const line = this.#messenger[who]({
      visitor: visitorOf(request.headers.get('CF-Connecting-IP')),
      send(text) { try { ours.send(text) } catch {} }, // It may just have gone.
      close() { try { ours.close(1000) } catch {} },
    })
    if (line === null) return new Response(null, { status: 429 })
    ours.accept()
    ours.addEventListener('message', ({ data }) => line.hear(data))
    for (const event of ['close', 'error']) ours.addEventListener(event, () => { line.gone(); try { ours.close(1000) } catch {} })
    return new Response(null, { status: 101, webSocket: theirs })
  }
}

export default {
  fetch(request, env) {
    if (whoIs(request, env) === null) {
      const url = new URL(request.url)
      if (url.pathname === '/') url.pathname = '/index.html' // Files go by exactly their own name there.
      return env.ASSETS.fetch(new Request(url, request))
    }
    // Where it runs is decided the first time anybody comes, for good. So it's never left to who that is.
    return env.MESSENGER.get(env.MESSENGER.idFromName('tonight'), { locationHint: 'apac' }).fetch(request)
  },
}
