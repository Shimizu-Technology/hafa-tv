/* On the page that draws the game: the camera's large picture, straight from the phone (games/camera/live-picture.mjs). It's only ever here,
 * in this page's memory, and only the newest.
 *
 *   const camera = HafaCameraPicture.create()
 *   await camera.take(sdp)      a phone's offer: gives the answer, and ends the line before it
 *   camera.show()               { frame, at, age, wide, people } for this picture of the game, or null while there's none.
 *                               `frame` is a VideoFrame that stays this module's. `people` are the joints of that very moment, x as in a mirror
 *   camera.close(), camera.stats
 *
 * The joints come a little after their picture, since the body model has to look first. The picture waits for them, but not for long:
 * the newest one that has them is shown. One that the model left out has them from the looks before and after it.
 */
(function (root) {
  'use strict'
  const HEADER = 20
  const MOST_PARTS = 60
  const MOST_PICTURE = 600_000
  const WAIT_MS = 70 // For the joints.
  const GONE_MS = 900 // Nothing new for so long: nobody is there.
  const MISSING_MS = 350 // Then it's given up, and a whole picture is asked for.
  const APART_MS = 250 // Joints from longer before or after a picture aren't where the person in it is.
  const MOST_HELD = 4
  const KEPT_LOOKS = 24

  // The phone says where they are in its picture. From here on it's as in a mirror, as everywhere on the TV.
  const mirrored = person => person && person.map((n, k) => (k % 2 || n < 0 ? n : 100 - n))

  // The joints at a moment between two looks. A joint that only one of them has is where that one saw it.
  function between(a, b, at) {
    const mix = b.at > a.at ? Math.min(1, Math.max(0, (at - a.at) / (b.at - a.at))) : 1
    return b.people.map((person, i) => {
      const old = a.people[i]
      if (!person || !old) return mix > 0.5 ? person : old
      return person.map((n, k) => (n < 0 || old[k] < 0 ? (mix > 0.5 ? n : old[k]) : old[k] + (n - old[k]) * mix))
    })
  }

  function create({ now = () => performance.now() } = {}) {
    let line = null // { pc, words, decoder, parts, next, needsKey }
    let held = [] // Decoded, oldest first: { frame, at, came }
    let shown = null
    let looks = []
    let sooner = null // The phone's clock minus this one's.
    let timer = null
    const stats = { lines: 0, pictures: 0, looks: 0, decode: [], lost: 0, exact: 0, mixed: 0, alone: 0 }

    function empty() {
      for (const { frame } of held) frame.close()
      shown?.frame.close()
      held = []
      looks = []
      shown = sooner = null
    }
    function drop() {
      clearInterval(timer)
      const mine = line
      line = null
      if (mine) {
        mine.pc.close()
        if (mine.decoder?.state !== 'closed') mine.decoder?.close()
      }
      empty()
    }
    const word = text => { if (line?.words?.readyState === 'open') line.words.send(text) }

    function begin(mine) {
      const fed = mine.fed = new Map()
      mine.decoder = new VideoDecoder({
        output(frame) {
          if (line !== mine) return frame.close()
          const { at, from } = fed.get(frame.timestamp) ?? {}
          for (const old of fed.keys()) { if (old <= frame.timestamp) fed.delete(old) }
          if (stats.decode.length < 5_000) stats.decode.push(now() - from)
          stats.pictures++
          held.push({ frame, at, came: now() })
          while (held.length > MOST_HELD) held.shift().frame.close()
        },
        error() { if (line === mine) { mine.needsKey = true; word('key'); begin(mine) } },
      })
      // A launchd service can't open the Mac's own one, and the processor needs 2 to 3 ms.
      mine.decoder.configure({ codec: 'avc1.42e020', optimizeForLatency: true, hardwareAcceleration: 'prefer-software' })
    }

    function part(mine, packet) {
      if (line !== mine || !(packet instanceof ArrayBuffer) || packet.byteLength <= HEADER) return
      const head = new DataView(packet), number = head.getUint32(0), at = head.getFloat64(4), isKey = head.getUint8(12) === 1, i = head.getUint8(13), count = head.getUint8(14)
      if (!count || count > MOST_PARTS || i >= count || !Number.isFinite(at) || number < mine.next) return
      let one = mine.parts.get(number)
      if (!one) mine.parts.set(number, one = { at, isKey, count, got: 0, size: 0, list: [], came: now() })
      if (one.count !== count || one.list[i]) return
      one.list[i] = new Uint8Array(packet, HEADER)
      one.size += packet.byteLength - HEADER
      one.got++
      if (one.size > MOST_PICTURE) return drop()
      feed(mine)
    }

    function feed(mine) {
      for (;;) {
        // A whole picture needs nothing before it.
        const keys = [...mine.parts].filter(([, one]) => one.isKey && one.got === one.count).map(([n]) => n)
        const from = mine.needsKey || keys.length ? Math.max(...keys, mine.needsKey ? -1 : mine.next) : mine.next
        if (from < 0) return
        const one = mine.parts.get(from)
        if (!one || one.got !== one.count) return
        for (const n of mine.parts.keys()) if (n <= from) mine.parts.delete(n)
        mine.next = from + 1
        mine.needsKey = false
        const data = new Uint8Array(one.size)
        let to = 0
        for (const piece of one.list) { data.set(piece, to); to += piece.length }
        const timestamp = Math.round(one.at * 1000)
        mine.fed.set(timestamp, { at: one.at, from: now() })
        mine.decoder.decode(new EncodedVideoChunk({ type: one.isKey ? 'key' : 'delta', timestamp, data }))
      }
    }

    function heard(mine, text) {
      if (line !== mine || typeof text !== 'string' || text.length > 1_000) return
      const clock = /^t(\d{1,12}):(\d{1,12}(?:\.\d)?)$/.exec(text)
      if (clock) {
        const back = now(), sent = Number(clock[1]), way = back - sent, offset = Number(clock[2]) - (sent + back) / 2
        if (way >= 0 && way < 2_000 && (!sooner || way <= sooner.way + 1 || back - sooner.at > 20_000)) sooner = { offset, way, at: back }
        return
      }
      let said
      try { said = JSON.parse(text) } catch { return }
      if (!Array.isArray(said) || said.length < 3 || said.length > 4) return
      const [at, wide, ...people] = said
      const isFine = one => one === null || (Array.isArray(one) && one.length === 26 && one.every(n => typeof n === 'number' && n >= -1 && n <= 100))
      if (!Number.isFinite(at) || !(wide >= 40 && wide <= 250) || !people.every(isFine)) return
      let to = looks.length
      while (to && looks[to - 1].at > at) to--
      looks.splice(to, 0, { at, wide, people: people.map(mirrored) })
      if (looks.length > KEPT_LOOKS) looks.shift()
      stats.looks++
    }

    async function take(sdp) {
      drop()
      stats.lines++
      const pc = new RTCPeerConnection({ iceServers: [] }), mine = line = { pc, words: null, parts: new Map(), next: 1, needsKey: true }
      begin(mine)
      pc.ondatachannel = ({ channel }) => {
        channel.binaryType = 'arraybuffer'
        channel.onclose = () => { if (line === mine) drop() }
        if (channel.label === 'pictures') channel.onmessage = ({ data }) => part(mine, data)
        else if (channel.label === 'words') { mine.words = channel; channel.onmessage = ({ data }) => heard(mine, data) }
        else channel.close()
      }
      pc.onconnectionstatechange = () => { if (line === mine && ['failed', 'closed'].includes(pc.connectionState)) drop() }
      timer = setInterval(() => {
        word(`t${Math.round(now())}`)
        // What was lost for good, or came without its beginning.
        const oldest = Math.min(...[...mine.parts.values()].map(one => one.came))
        if (now() - oldest < MISSING_MS) return
        stats.lost++
        mine.parts.clear()
        mine.needsKey = true
        word('key')
      }, 250)
      try {
        await pc.setRemoteDescription({ type: 'offer', sdp })
        await pc.setLocalDescription(await pc.createAnswer())
      } catch (error) {
        if (line === mine) drop()
        throw error
      }
      if (pc.iceGatheringState !== 'complete') await new Promise(done => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done() } })
      return line === mine ? pc.localDescription.sdp : null
    }

    function jointsOf(at) {
      const after = looks.findIndex(look => look.at >= at - 0.5)
      if (after < 0) return null
      const b = looks[after], a = looks[after - 1]
      if (Math.abs(b.at - at) <= 0.5) return { ...b, how: 'exact' }
      return a && b.at - a.at < 300 ? { wide: b.wide, people: between(a, b, at), how: 'mixed' } : null
    }

    function show() {
      const time = now()
      for (let i = held.length - 1; i >= 0; i--) {
        const one = held[i], joints = jointsOf(one.at)
        if (!joints && time - one.came < WAIT_MS) continue
        for (const old of held.splice(0, i + 1)) if (old !== one) old.frame.close()
        shown?.frame.close()
        const far = look => Math.abs(look.at - one.at), near = looks.reduce((best, look) => (!best || far(look) < far(best) ? look : best), null)
        const { wide, people, how } = joints ?? { wide: near?.wide ?? 100 * one.frame.displayWidth / one.frame.displayHeight, people: near && far(near) < APART_MS ? near.people : [], how: 'alone' }
        stats[how]++
        shown = { frame: one.frame, at: one.at, came: one.came, wide, people, age: 0 }
        break
      }
      if (!shown || time - shown.came > GONE_MS) return null
      shown.age = sooner ? time + sooner.offset - shown.at : null
      return shown
    }

    return { take, show, close: drop, stats, isOn: () => line !== null }
  }

  root.HafaCameraPicture = { create, between }
}(window))
