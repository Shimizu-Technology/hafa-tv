// The guest's line to the house, and what to do when it's bad. The page never sees a socket.
//
//   const talk = createTalk({ link, hear, line })
//   hear(message)      every MESSAGE at the top of games/far/evening.mjs, in order
//   line(how)          'good', 'slow' (it still tries), or 'lost' (it's making a new one)
//   talk.say(m)        a knock or a wave. False when there's no line right now
//   talk.ask(command)  one of the commands. Resolves to { ok, code?, reply? }, with 'no-answer' when none came
//   talk.steer(thumb)  false when it couldn't go: an old thumb is worth nothing, so nothing waits in a queue
//
// Between this page and the messenger there are five lines that never get to the house:
//   { hello: { link, seat } }   first on every line. `seat` is null, or what the messenger gave this page before
//   { seat: '…' }               the answer: this page's own secret, to come back with. Any other link gets { out: true }.
//                               { out: 'elsewhere' }: a newer page has this seat
//   { ping: n } { pong: n }     is the line good?
//   { mark: '…' } { read: '…' } every so often from the messenger, and at once back: this page has read as far as that

import { MOST_LETTERS, isHeard, isPlain } from './heard.js'

const PING_MS = 1_000
const SLOW_MS = 2_200 // Nothing for so long, or an answer that took so long.
const DEAD_MS = 7_000
const FRESH_MS = 1_200 // A thumb goes only when something has just come.
const ANSWER_MS = 5_000
const MOST_UNSENT = 1_000
const PART_AGAIN_MS = 1_500
const AGAIN_MS = [300, 1_000, 2_000, 4_000]
const KEPT = 'hafa-far-seat'

export function createTalk({
  link, hear, line = () => {}, storage = null, now = () => performance.now(),
  open = () => new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/line`),
  every = (run, ms) => { const id = setInterval(run, ms); return () => clearInterval(id) },
  later = (run, ms) => { const id = setTimeout(run, ms); return () => clearTimeout(id) },
}) {
  let socket = null
  let seat = readSeat()
  let isReady = false
  let isOver = false
  let parting = null // What the house still has to hear.
  let stopParting = () => {}
  let tries = 0
  let how = null
  let heardAt = now()
  let pinged = { n: 0, at: 0, answered: true }
  let trip = null // How long there and back takes, in ms.
  let last = 0
  let stopWaiting = () => {}
  const asked = new Map() // n -> done

  // Only for this tab, so that loading the page again comes back to the same seat. Another link is another evening.
  function readSeat() {
    try {
      const kept = JSON.parse(storage.getItem(KEPT))
      return kept.link === link ? kept.seat : null
    } catch { return null }
  }
  function keepSeat() {
    try { storage.setItem(KEPT, JSON.stringify({ link, seat })) } catch {}
  }

  function tell(next) {
    if (next === how) return
    how = next
    line(next)
  }

  // The last word is said until the house has heard it: then it answers with { out }. The line is never closed under a
  // word that's still on its way, and when there's no line, a new one is made for it.
  function part() {
    if (isOver || !isReady) return
    send(parting)
    stopParting()
    stopParting = later(part, PART_AGAIN_MS)
  }

  function send(message) {
    if (!socket || socket.readyState !== 1) return false
    socket.send(JSON.stringify(message))
    return true
  }

  function connect() {
    stopWaiting()
    const mine = open()
    socket = mine
    heardAt = now()
    pinged = { ...pinged, answered: true, at: now() }
    mine.onopen = () => { if (mine === socket) send({ hello: { link, seat } }) }
    mine.onmessage = ({ data }) => {
      if (mine !== socket) return
      if (typeof data !== 'string' || data.length > MOST_LETTERS) return
      let message
      try { message = JSON.parse(data) } catch { return }
      if (!isPlain(message)) return
      heardAt = now()
      if (typeof message.mark === 'string') return void send({ read: message.mark })
      if (message.pong === pinged.n) {
        trip = trip === null ? heardAt - pinged.at : trip * 0.7 + (heardAt - pinged.at) * 0.3
        pinged.answered = true
      }
      if (typeof message.seat === 'string') {
        seat = message.seat
        if (!parting) keepSeat()
        isReady = true
        tries = 0
        if (parting) return part()
        tell('good')
        hear({ ready: true })
      } else if (isPlain(message.did)) {
        const { n, ...answer } = message.did
        asked.get(n)?.(answer)
      } else if (parting) {
        if (message.out) end()
      } else if (isHeard(message)) hear(message)
    }
    mine.onclose = () => { if (mine === socket) drop() }
    mine.onerror = () => {}
  }

  function drop() {
    const old = socket
    socket = null
    isReady = false
    try { old?.close() } catch {}
    for (const done of [...asked.values()]) done({ ok: false, code: 'no-answer' })
    if (isOver) return
    if (!parting) tell('lost')
    stopWaiting()
    stopWaiting = later(connect, AGAIN_MS[Math.min(tries++, AGAIN_MS.length - 1)])
  }

  function look() {
    if (!socket) return
    const time = now()
    const silent = time - heardAt
    if (silent > DEAD_MS) return void drop()
    if (!isReady) return
    if (pinged.answered && time - pinged.at >= PING_MS) {
      pinged = { n: pinged.n + 1, at: time, answered: false }
      send({ ping: pinged.n })
    }
    if (parting) return
    tell(silent > SLOW_MS || (!pinged.answered && time - pinged.at > SLOW_MS) ? 'slow' : 'good')
  }

  function end() {
    if (isOver) return
    isOver = true
    stopParting()
    stopLooking()
    stopWaiting()
    drop()
  }

  const stopLooking = every(look, 250)
  connect()

  return {
    say: message => isReady && send(message),
    ask(command) {
      const n = ++last
      return new Promise(resolve => {
        let stop = () => {}
        const done = answer => {
          stop()
          asked.delete(n)
          resolve(answer)
        }
        if (!isReady || !send({ do: { n, ...command } })) return done({ ok: false, code: 'no-answer' })
        asked.set(n, done)
        stop = later(() => done({ ok: false, code: 'no-answer' }), ANSWER_MS)
      })
    },
    steer: thumb => isReady && now() - heardAt < FRESH_MS && !(socket.bufferedAmount > MOST_UNSENT) && send({ thumb }),
    trip: () => trip ?? 0,
    // A new line, which brings everything there is.
    again() { if (!isOver) drop() },
    // Nothing more is heard, and this tab forgets the seat: whoever knocks after this is somebody new. With `last` it goes
    // on by itself, as long as the page is open, until the house has heard that too. With `keep` the seat is still this
    // tab's when its page is loaded again.
    end({ last = null, keep = false } = {}) {
      if (!keep) try { storage.removeItem(KEPT) } catch {}
      if (last === null || seat === null) return end()
      parting = last
      return part()
    },
  }
}
