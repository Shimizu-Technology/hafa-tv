// A Wi-Fi to the TV as bad as one likes, for games/test-show.mjs: a relay for the packets between the two browsers, with what
// real ones do to them. Both browsers keep their own line (ICE, DTLS, SCTP), so what it does about a hole is the real thing.
//
//   const line = await openLine({ address, ...LINES.holes })   both browsers on this computer, at that address
//   line.forTv, line.forStage                                  the ports, one for each line that the pages have at once: each page gets the other's words with its port changed
//   line.set({ loss: 1 })                                      from now on
//   await line.stats()                                         { sent, lost, late, most } of what went to the TV
//   await line.close()
//
// It has a thread of its own, or it would hold up the packets whenever the rest is busy.

import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'

// `hole` of ms nothing gets through, every `every` ms, and each `longEvery`-th is `long` ms. What's sent meanwhile comes after it, but
// `inHole` of it is lost. `loss` of the rest is lost anywhere. `rate` in bits a second, with room for `room` ms before it drops.
export const LINES = {
  clean: { delay: 2 },
  // What was measured to a real TV while the Mac's other radio hops: a hole every 2 s.
  hops: { delay: 2, rate: 40e6, room: 200, hole: 90, every: 2_000, inHole: 0.15 },
  // Worse than that, and what the game has to live with.
  holes: { delay: 2, rate: 12e6, room: 200, hole: 90, every: 500, long: 200, longEvery: 10, loss: 0.01 },
  // The same with less room than the pictures need, so they have to get smaller.
  worse: { delay: 2, rate: 8e6, room: 200, hole: 90, every: 500, long: 200, longEvery: 10, loss: 0.01 },
  // What's in a hole is gone, so the sender hears nothing afterwards either, until it tries again by itself.
  gone: { delay: 2, rate: 40e6, room: 200, hole: 90, every: 2_000, inHole: 1 },
  // No holes, and hardly any room.
  narrow: { delay: 5, rate: 7e6, room: 200, loss: 0.002 },
}

const AT_ONCE = 2 // The video has a line, and one that is ready (stage/show-video.js). They share the air.

export async function openLine({ address, ...how }) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { address, how } })
  const [{ forTv, forStage }] = await once(worker, 'message')
  return {
    forTv, forStage,
    set: change => worker.postMessage({ change }),
    async stats() {
      worker.postMessage({ stats: true })
      return (await once(worker, 'message'))[0]
    },
    close: () => worker.terminate(),
  }
}

async function relay({ address, how }) {
  let seed = 7
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const began = performance.now()
  // When a hole ends that `at` is in, or 0.
  function holeEnd(at) {
    if (!how.hole) return 0
    const n = Math.floor((at - began) / how.every), end = began + (n + 1) * how.every // It's at the end of each.
    return at >= end - (how.longEvery && n % how.longEvery === how.longEvery - 1 ? how.long : how.hole) ? end : 0
  }
  const stats = { sent: 0, lost: 0, late: 0, most: 0 }
  const bind = async () => {
    const socket = createSocket('udp4')
    socket.bind(0, address)
    await once(socket, 'listening')
    socket.setRecvBufferSize(4e6)
    socket.setSendBufferSize(4e6)
    return socket
  }
  const free = { tv: 0, stage: 0 }
  function way(from, to, at, mine, other, isCounted) {
    const queue = []
    let timer = null
    function go() {
      timer = null
      const now = performance.now()
      while (queue.length && queue[0].at <= now) { const { packet } = queue.shift(); if (at[other]) to.send(packet, at[other].port, at[other].address) }
      if (queue.length) timer = setTimeout(go, Math.max(1, queue[0].at - now))
    }
    from.on('message', (packet, sender) => {
      at[mine] = sender
      const now = performance.now(), hole = holeEnd(now)
      const starts = Math.max(now, free[mine], hole), isLost = random() < (how.loss ?? 0) || (hole && random() < (how.inHole ?? 0)) || starts - Math.max(now, hole) > (how.room ?? Infinity)
      if (isCounted) stats.sent++
      if (isLost) { if (isCounted) stats.lost++; return }
      free[mine] = starts + (how.rate ? packet.length * 8000 / how.rate : 0)
      const due = free[mine] + (how.delay ?? 0)
      if (isCounted) { stats.most = Math.max(stats.most, Math.round(due - now)); if (due - now > 50) stats.late++ }
      queue.push({ at: due, packet })
      if (!timer) timer = setTimeout(go, Math.max(1, queue[0].at - now))
    })
  }
  const ports = { forTv: [], forStage: [] }
  for (let i = 0; i < AT_ONCE; i++) {
    const tv = await bind(), stage = await bind(), at = { tv: null, stage: null } // Where each browser is: it changes with a new line.
    way(stage, tv, at, 'stage', 'tv', true)
    way(tv, stage, at, 'tv', 'stage', false)
    ports.forTv.push(tv.address().port)
    ports.forStage.push(stage.address().port)
  }
  parentPort.on('message', ({ change }) => { if (change) Object.assign(how, change); else parentPort.postMessage(stats) })
  parentPort.postMessage(ports)
}

if (!isMainThread && workerData?.how) await relay(workerData)
